import { join } from 'node:path';

import { apiClient, DAY, expect, HOUR, hours, makeStudio, person, startServer, tempDir, test } from './helpers.js';

const count = (results, status) => results.filter((r) => r.status === status).length;
const register = async (url, p = person()) => {
  const c = apiClient(url);
  await c.post('/api/auth/register', { ...p, businessName: 'Студия', code: '0000' });
  return c;
};

test('[R1.1][UF-104] телефон: допустимые и недопустимые написания', async ({ app }) => {
  const c = apiClient(app.url);
  for (const [input, phone] of [
    ['8 (900) 111-22-33', '+79001112233'],
    ['9001112233', '+79001112233'],
    ['+66 81 234 5678', '+66812345678'],
  ]) {
    expect((await c.post('/api/auth/code', { phone: input })).data.phone).toBe(phone);
  }
  for (const phone of ['', null, 'abc', '123', '+0123456789', '1'.repeat(16), {}, []]) {
    expect((await c.post('/api/auth/code', { phone })).status, JSON.stringify(phone)).toBe(400);
  }
});

test('[R1.1][R1.2][UF-105] регистрация отклоняет пустые, длинные и нестроковые названия и имена', async ({ app }) => {
  const good = { ...person(), businessName: 'Студия', code: '0000' };
  for (const bad of [undefined, '', ' '.repeat(3), 'x'.repeat(61), 5, null, {}]) {
    for (const key of ['firstName', 'lastName', 'businessName']) {
      expect((await apiClient(app.url).post('/api/auth/register', { ...good, [key]: bad })).status, key).toBe(400);
    }
  }
});

test('[R1.1][UF-106] любой код кроме 0000 отклоняется', async ({ app }) => {
  for (const code of [undefined, '', '000', '00000', '1234', 0, null]) {
    expect((await apiClient(app.url).post('/api/auth/register', { ...person(), code })).status).toBe(401);
  }
});

test('[R1.6][UF-111] одновременная регистрация одного номера создаёт один бизнес', async ({ app }) => {
  const p = { ...person(), businessName: 'Студия', code: '0000' };
  const res = await Promise.all(Array.from({ length: 10 }, () => apiClient(app.url).post('/api/auth/register', p)));
  expect(count(res, 200)).toBe(10);
  const sql = 'SELECT COUNT(*) n FROM businesses b JOIN users u ON u.id = b.owner_id WHERE phone = ?';
  expect(app.db.prepare(sql).get(p.phone).n).toBe(1);
});

test('[R1.3][R1.4][R3.1][R3.2][R3.3][UF-408] неверные настройки зала отклоняются и не портят прежние', async ({
  app,
}) => {
  const c = await makeStudio(app.url);
  const rule = { days: [1], from: 600, to: 720, price: 500 };
  const bad = [
    { name: '' },
    { name: 5 },
    { hours: {} },
    { hours: null },
    { hours: { 8: [600, 700] } },
    { hours: { 1: [700, 600] } },
    { hours: { 1: [600, 600] } },
    { hours: { 1: [610, 720] } },
    { hours: { 1: [600, 1470] } },
    { hours: { 1: 600 } },
    { price: -1 },
    { price: 1.5 },
    { price: '1000' },
    { minMinutes: 45 },
    { minMinutes: 0 },
    { rules: 'x' },
    { rules: [{ ...rule, days: [] }] },
    { rules: [{ ...rule, days: [0] }] },
    { rules: [{ ...rule, to: 600 }] },
    { rules: [{ ...rule, price: null }] },
    { rules: [rule, { ...rule, days: [1, 2], from: 690, to: 780 }] },
    { rules: Array.from({ length: 21 }, () => rule) },
    { discounts: [{ minutes: 30, percent: 10 }] },
    { discounts: [{ minutes: 120, percent: 100 }] },
    {
      discounts: [
        { minutes: 120, percent: 5 },
        { minutes: 120, percent: 10 },
      ],
    },
  ];
  for (const patch of bad) expect((await c.saveRoom(patch)).status, JSON.stringify(patch)).toBe(400);
  expect((await c.state()).rooms[0]).toMatchObject({ name: 'Зал 1', price: 1000, hours: hours(10, 22), version: 0 });
  expect((await c.saveRoom({ rules: [rule, { ...rule, from: 720, to: 780 }] })).status).toBe(200); // встык можно
});

test('[R1.3][UF-405] тридцать залов одним запросом, предел 200 на бизнес', async ({ app }) => {
  const c = await makeStudio(app.url);
  const create = (n) =>
    c.admin.post('/api/admin/rooms', { name: 'Зал', hours: hours(9, 23), minMinutes: 60, price: 1, count: n });
  expect((await create(29)).data.roomIds).toHaveLength(29);
  const { rooms } = await c.state();
  expect(rooms).toHaveLength(30);
  expect(rooms[29].name).toBe('Зал 29');
  for (const n of [0, 51, 1.5, '2']) expect((await create(n)).status).toBe(400);
  for (let i = 0; i < 3; i++) expect((await create(50)).status).toBe(200);
  expect((await create(21)).status).toBe(409);
  expect((await create(20)).status).toBe(200);
});

test('[R4.1][UF-1121] ссылки уникальны, неизвестная не работает', async ({ app }) => {
  const slugs = new Set();
  for (let i = 0; i < 10; i++) slugs.add((await makeStudio(app.url)).slug);
  expect(slugs.size).toBe(10);
  expect((await apiClient(app.url).get('/api/businesses/net-takoy')).status).toBe(404);
});

test('[R4.2][R2.2][UF-602] клиент видит залы, цены и занятость, но не чужие данные', async ({ app }) => {
  const evening = { days: [1, 2, 3, 4, 5, 6, 7], from: 1080, to: 1320, price: 2000 };
  const c = await makeStudio(app.url, { location: 'Тверская, 1', rules: [evening] });
  const p = person('Секретное', 'Имя');
  expect((await apiClient(app.url).book(c.slug, c.slot(12, { minutes: 90 }), p)).status).toBe(200);
  const { data } = await apiClient(app.url).get(`/api/businesses/${c.slug}?date=${c.date}`);
  expect(data.rooms).toHaveLength(1);
  const { slots, location } = data.rooms[0];
  expect(location).toBe('Тверская, 1');
  expect(slots).toHaveLength(24); // 10:00–22:00 по полчаса
  expect(slots.filter((s) => s.minutes === 0).map((s) => (s.at - c.at(0)) / HOUR)).toEqual([12, 12.5, 13]);
  expect(new Set(slots.map((s) => s.price))).toEqual(new Set([1000, 2000]));
  for (const secret of [p.firstName, p.phone, c.owner.phone]) expect(JSON.stringify(data)).not.toContain(secret);
});

test('[R2.3][R4.3][UF-701] разная длительность, встык можно, вне расписания и сетки нельзя', async ({ app }) => {
  const c = await makeStudio(app.url);
  const book = (slot) => apiClient(app.url).book(c.slug, slot);
  expect((await book(c.slot(10, { minutes: 60 }))).status).toBe(200);
  expect((await book(c.slot(11, { minutes: 150 }))).status).toBe(200); // начинается ровно в конце прошлой
  expect((await book(c.slot(13.5, { minutes: 510 }))).status).toBe(200); // до закрытия
  const wrong = [
    [c.slot(12, { minutes: 30 }), 400],
    [c.slot(12, { minutes: 75 }), 400],
    [c.slot(12, { minutes: '60' }), 400],
    [c.slot(12, { minutes: 1470 }), 400],
    [c.slot(12.25), 400],
    [{ ...c.slot(12), startsAt: String(c.at(12)) }, 400],
    [{ ...c.slot(12), startsAt: null }, 400],
    [c.slot(9), 409],
    [c.slot(21.5), 409],
    [{ ...c.slot(12), startsAt: c.at(12, -30) }, 409],
    [{ ...c.slot(12), startsAt: c.at(12, 60) }, 409],
    [{ ...c.slot(12), roomId: 999_999 }, 404],
    [{ ...c.slot(12), roomId: null }, 404],
  ];
  for (const [slot, status] of wrong) expect((await book(slot)).status, JSON.stringify(slot)).toBe(status);
});

test('[R2.3][UF-702] бронь через полночь в круглосуточном зале занимает оба дня', async ({ app }) => {
  const c = await makeStudio(app.url, { hours: hours(0, 24) });
  expect((await apiClient(app.url).book(c.slug, c.slot(23, { minutes: 180 }))).status).toBe(200);
  expect((await apiClient(app.url).book(c.slug, c.slot(25))).status).toBe(409);
  const next = (await c.admin.get(`/api/admin/day?date=${new Date(c.at(36)).toISOString().slice(0, 10)}`)).data;
  expect(next.bookings).toHaveLength(1);
  expect(await c.bookings()).toHaveLength(1);
});

test('[R2.6][UF-705] 40 одновременных запросов на пересекающееся время: одна бронь', async ({ app }) => {
  const c = await makeStudio(app.url);
  const res = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      apiClient(app.url).book(c.slug, c.slot(12 + (i % 3) / 2, { minutes: 120 + (i % 2) * 30 })),
    ),
  );
  expect([count(res, 200), count(res, 409)]).toEqual([1, 39]);
});

test('[R2.6][A3][UF-706] два процесса на одной базе: пересечений нет', async () => {
  const dir = tempDir();
  const servers = [];
  try {
    for (let i = 0; i < 2; i++) servers.push(await startServer({ dbPath: join(dir.path, 'x.db') }));
    const c = await makeStudio(servers[0].url);
    const res = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        apiClient(servers[i % 2].url).book(c.slug, c.slot(10 + (i % 23) / 2, { minutes: 60 + (i % 4) * 30 })),
      ),
    );
    expect(count(res, 200) + count(res, 409)).toBe(60);
    const list = await c.bookings();
    expect(list).toHaveLength(count(res, 200));
    for (const [i, b] of list.slice(1).entries()) expect(b.startsAt).toBeGreaterThanOrEqual(list[i].endsAt);
  } finally {
    await Promise.all(servers.map((s) => s.stop()));
    dir.remove();
  }
});

test('[R2.5][R2.6][UF-508] перенос: новая цена, свежая версия, чужое время не занять', async ({ app }) => {
  const c = await makeStudio(app.url, { rules: [{ days: [1, 2, 3, 4, 5, 6, 7], from: 1080, to: 1320, price: 2000 }] });
  const [first] = (await c.adminBook(12)).data.bookingIds;
  await c.adminBook(15);
  const move = (slot, version) => c.admin.post(`/api/admin/bookings/${first}/move`, { ...slot, version });
  expect((await move(c.slot(14.5), 1)).status).toBe(409); // задевает соседа
  expect((await move(c.slot(12.5), 1)).data).toEqual({ version: 2, price: 1000 }); // себе не мешает
  expect((await move(c.slot(17), 1)).status).toBe(409); // версия устарела
  expect((await move(c.slot(17, { minutes: 120 }), 2)).data).toEqual({ version: 3, price: 3000 });
  expect((await move({ ...c.slot(18), expectedTotal: 1 }, 3)).data.error).toContain('Цена изменилась');
  expect(await c.isFree(12)).toBe(true);
  expect(await c.isFree(17)).toBe(false);
});

test('[R2.5][R2.6][UF-509] встречный перенос на занятое время отклоняется, на свободное проходит один', async ({
  app,
}) => {
  const c = await makeStudio(app.url);
  const ids = [];
  for (const hour of [12, 14]) ids.push((await c.adminBook(hour)).data.bookingIds[0]);
  const res = await Promise.all(
    [14, 12].map((hour, i) => c.admin.post(`/api/admin/bookings/${ids[i]}/move`, { ...c.slot(hour), version: 1 })),
  );
  expect(count(res, 409)).toBe(2);
  // оба рвутся на одно свободное место: проходит один
  const race = await Promise.all(
    ids.map((id) => c.admin.post(`/api/admin/bookings/${id}/move`, { ...c.slot(18), version: 1 })),
  );
  expect([count(race, 200), count(race, 409)]).toEqual([1, 1]);
});

test('[R2.7][R2.6][UF-709] поток броней и отмен никогда не даёт двух активных', async ({ app }) => {
  const c = await makeStudio(app.url);
  const sql = "SELECT COUNT(*) n FROM bookings WHERE room_id = ? AND status <> 'cancelled'";
  let peak = 0;
  await Promise.all(
    Array.from({ length: 10 }, async () => {
      const client = apiClient(app.url);
      const p = person();
      for (let i = 0; i < 5; i++) {
        const r = await client.book(c.slug, c.slot(12), p);
        peak = Math.max(peak, app.db.prepare(sql).get(c.roomId).n);
        if (r.status !== 200) continue;
        expect((await client.post(`/api/my/bookings/${r.data.bookingId}/cancel`)).status).toBe(200);
      }
    }),
  );
  expect(peak).toBe(1);
  expect(await c.isFree()).toBe(true);
});

test('[R3.5][UF-704] новый тариф не меняет старую бронь, а бронь по старой цене не проходит', async ({ app }) => {
  const c = await makeStudio(app.url);
  const { total } = (await apiClient(app.url).book(c.slug, { ...c.slot(12), expectedTotal: 1000 })).data;
  expect(total).toBe(1000);
  await c.saveRoom({ price: 3000 });
  const stale = await apiClient(app.url).book(c.slug, { ...c.slot(14), expectedTotal: 1000 });
  expect([stale.status, stale.data.error]).toEqual([
    409,
    'Цена изменилась, теперь 3000 ₽. Проверьте и подтвердите ещё раз',
  ]);
  expect(await c.isFree(14)).toBe(true);
  expect((await c.bookings())[0]).toMatchObject({ price: 1000, status: 'new' });
});

test('[R3.4][UF-703] цена на странице, в кабинете администратора и в броне одна и та же', async ({ app }) => {
  const c = await makeStudio(app.url, {
    rules: [{ days: [1, 2, 3, 4, 5, 6, 7], from: 1080, to: 1320, price: 1700 }],
    discounts: [{ minutes: 180, percent: 15 }],
  });
  const slot = c.slot(16.5, { minutes: 210 });
  const query = new URLSearchParams({ room: String(slot.roomId), startsAt: String(slot.startsAt), minutes: '210' });
  const seen = (await apiClient(app.url).get(`/api/businesses/${c.slug}/quote?${query}`)).data;
  const own = (await c.admin.get(`/api/admin/quote?${query}`)).data;
  expect(seen).toEqual(own);
  expect(seen).toMatchObject({ subtotal: 1500 + 3400, discountPercent: 15, total: 4165 });
  expect((await apiClient(app.url).book(c.slug, slot)).data.total).toBe(4165);
});

test('[R1.4][UF-409] закрытый день и закрытый зал: прежние брони целы, новые не принимаются', async ({ app }) => {
  const c = await makeStudio(app.url);
  await apiClient(app.url).book(c.slug, c.slot(12));
  await c.saveRoom({ hours: hours(18, 20) });
  expect((await apiClient(app.url).book(c.slug, c.slot(14))).status).toBe(409);
  await c.saveRoom({ active: false });
  expect((await apiClient(app.url).book(c.slug, c.slot(18))).status).toBe(409);
  expect((await apiClient(app.url).get(`/api/businesses/${c.slug}`)).data.rooms).toEqual([]);
  expect(await c.bookings()).toHaveLength(1);
});

test('[R4.5][UF-624] повторная отмена безопасна, начавшуюся бронь отменить нельзя', async ({ app }) => {
  const c = await makeStudio(app.url);
  const client = apiClient(app.url);
  const p = person();
  const { bookingId } = (await client.book(c.slug, c.slot(12), p)).data;
  const cancel = (id) => client.post(`/api/my/bookings/${id}/cancel`);
  expect((await cancel(bookingId)).status).toBe(200);
  expect((await client.book(c.slug, c.slot(12), p)).status).toBe(200);
  expect((await cancel(bookingId)).status).toBe(200);
  expect(await c.isFree()).toBe(false); // повторная отмена старой брони не трогает новую
  const other = (await client.book(c.slug, c.slot(15), p)).data.bookingId;
  const past = Date.now() - HOUR;
  app.db.prepare('UPDATE bookings SET starts_at = ?, ends_at = ? WHERE id = ?').run(past, past + 2 * HOUR, other);
  expect((await cancel(other)).status).toBe(409);
});

test('[R4.3][UF-625] один клиент не займёт всё расписание: не больше 20 предстоящих броней', async ({ app }) => {
  const c = await makeStudio(app.url, { hours: hours(0, 24) });
  const client = apiClient(app.url);
  const p = person();
  const statuses = [];
  for (let i = 0; i < 21; i++) statuses.push((await client.book(c.slug, c.slot(i), p)).status);
  expect(statuses.filter((s) => s === 200)).toHaveLength(20);
  expect(statuses.at(-1)).toBe(409);
});

test('[R6.1][UF-803] промокод: скидка, предел использований, чужой и неизвестный', async ({ app }) => {
  const c = await makeStudio(app.url);
  const add = (body) => c.admin.post('/api/admin/promos', body);
  expect((await add({ code: ' лето ', percent: 20, maxUses: 1 })).status).toBe(200);
  expect((await add({ code: 'ЛЕТО', percent: 5 })).status).toBe(409);
  for (const bad of [
    { code: '' },
    { code: 'a b' },
    { percent: 0 },
    { percent: 101 },
    { maxUses: 0 },
    { percent: '5' },
  ]) {
    expect((await add({ code: 'X', percent: 5, ...bad })).status, JSON.stringify(bad)).toBe(400);
  }
  const book = (hour, promo) => apiClient(app.url).book(c.slug, { ...c.slot(hour), promo });
  expect((await book(12, 'нет')).status).toBe(409);
  // два клиента одновременно за последним использованием
  const race = await Promise.all([book(12, 'лето'), book(14, 'Лето')]);
  expect([count(race, 200), count(race, 409)]).toEqual([1, 1]);
  expect(race.find((r) => r.status === 200).data.total).toBe(800);
  const [b] = await c.bookings();
  expect((await c.admin.post(`/api/admin/bookings/${b.id}/cancel`)).status).toBe(200);
  expect((await book(16, 'ЛЕТО')).status).toBe(200); // отмена вернула использование
  const other = await makeStudio(app.url);
  expect((await apiClient(app.url).book(other.slug, { ...other.slot(12), promo: 'ЛЕТО' })).status).toBe(409);
});

test('[R6.2][UF-805] серия создаётся целиком или не создаётся совсем', async ({ app }) => {
  const c = await makeStudio(app.url);
  const occupied = await c.adminBook(12, { startsAt: c.at(12, 14) });
  expect(occupied.status).toBe(200);
  const failed = await c.adminBook(12, { repeat: 4 });
  expect(failed.status).toBe(409);
  expect(failed.data.error).toMatch(/^Серия не создана\. \d+ \p{L}+: это время уже занято/u);
  expect(await c.isFree(12)).toBe(true);
  const { bookingIds, total } = (await c.adminBook(15, { repeat: 4 })).data;
  expect([bookingIds.length, total]).toEqual([4, 4000]);
  for (const repeat of [0, 53, 1.5, 'x']) expect((await c.adminBook(18, { repeat })).status).toBe(400);
  // отмена с третьей недели оставляет первые две
  expect((await c.admin.post(`/api/admin/bookings/${bookingIds[2]}/cancel`, { series: true })).status).toBe(200);
  const sql = `SELECT status FROM bookings WHERE id IN (${bookingIds.join(',')}) ORDER BY id`;
  expect(
    app.db
      .prepare(sql)
      .all()
      .map((r) => r.status),
  ).toEqual(['confirmed', 'confirmed', 'cancelled', 'cancelled']);
});

test('[R6.3][UF-513] статусы и оплата: допустимые переходы и версия', async ({ app }) => {
  const c = await makeStudio(app.url);
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.slot(12))).data;
  const change = (body) => c.admin.post(`/api/admin/bookings/${bookingId}/status`, body);
  expect((await change({ status: 'confirmed', version: 1 })).data.version).toBe(2);
  expect((await change({ paymentStatus: 'paid', version: 1 })).status).toBe(409); // коллега уже изменил
  expect((await change({ paymentStatus: 'paid', version: 2 })).data.version).toBe(3);
  expect((await change({ paymentStatus: 'paid' })).data.version).toBe(3); // то же значение ничего не меняет
  expect((await change({ status: 'completed' })).status).toBe(409); // ещё не началась
  for (const bad of [{}, { status: 'x' }, { status: 'cancelled' }, { status: 'toString' }, { paymentStatus: 'x' }]) {
    expect((await change(bad)).status, JSON.stringify(bad)).toBe(400);
  }
  expect((await change({ status: 'new' })).status).toBe(409);
  const past = Date.now() - 2 * HOUR;
  app.db.prepare('UPDATE bookings SET starts_at = ?, ends_at = ? WHERE id = ?').run(past, past + HOUR, bookingId);
  expect((await change({ status: 'no_show' })).status).toBe(200);
  expect((await change({ status: 'completed' })).status).toBe(200);
});

test('[R6.4][UF-808] отчёт совпадает с ручным расчётом', async ({ app }) => {
  const c = await makeStudio(app.url);
  const paid = (await c.adminBook(12, { minutes: 120 })).data.bookingIds[0];
  await c.adminBook(15, { minutes: 90 });
  const cancelled = (await c.adminBook(18)).data.bookingIds[0];
  await c.admin.post(`/api/admin/bookings/${paid}/status`, { paymentStatus: 'paid' });
  await c.admin.post(`/api/admin/bookings/${cancelled}/cancel`);
  const report = (from, to) => c.admin.get(`/api/admin/report?from=${from}&to=${to}`);
  const { rooms, total } = (await report(c.date, c.date)).data;
  // открыто 12 часов, занято 3,5: загрузка 29%
  expect(rooms[0]).toMatchObject({ bookings: 2, minutes: 210, openMinutes: 720, load: 29, revenue: 3500, paid: 2000 });
  expect(total).toEqual({ bookings: 2, minutes: 210, openMinutes: 720, revenue: 3500, paid: 2000, load: 29 });
  for (const [from, to] of [
    ['x', c.date],
    [c.date, '2020-01-01'],
    ['2020-01-01', '2027-01-01'],
  ]) {
    expect((await report(from, to)).status).toBe(400);
  }
});

test('[A2][N3][UF-1009] данные другой компании недоступны ни одним запросом', async ({ app }) => {
  const c = await makeStudio(app.url, { location: 'Арбат, 10' });
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.slot(12))).data;
  const evil = await makeStudio(app.url, {}, 'Чужая');
  const q = `?business=${c.slug}`;
  const slot = { ...person(), ...c.slot(15), version: 1 };
  const room = (await c.state()).rooms[0];
  const locationId = (await c.state()).locations[0].id;
  /** Маршруты администратора: с чужим бизнесом в адресе 403, с чужим номером в своём бизнесе 404. */
  const calls = [
    ['GET', '/api/admin'],
    ['GET', '/api/admin/day'],
    ['GET', '/api/admin/report'],
    ['GET', '/api/admin/integration'],
    ['GET', '/api/admin/quote'],
    ['GET', '/api/admin/slots'],
    ['PUT', '/api/admin/business'],
    ['PUT', '/api/admin/integration'],
    ['POST', '/api/admin/integration/key'],
    ['POST', '/api/admin/integration/simulate'],
    ['POST', '/api/admin/admins'],
    ['POST', '/api/admin/rooms'],
    ['PUT', `/api/admin/rooms/${c.roomId}`, room],
    ['POST', `/api/admin/locations/${locationId}`, { name: 'Х' }],
    ['POST', `/api/admin/locations/${locationId}/remove`],
    ['POST', '/api/admin/promos', { code: 'X', percent: 5 }],
    ['POST', '/api/admin/promos/remove'],
    ['POST', '/api/admin/bookings', slot],
    ['POST', `/api/admin/bookings/${bookingId}/move`, slot],
    ['POST', `/api/admin/bookings/${bookingId}/status`, { status: 'confirmed' }],
    ['POST', `/api/admin/bookings/${bookingId}/cancel`],
  ];
  const outsider = apiClient(app.url);
  const send = (session, [method, path, body = {}], query) =>
    session.send(method, path + query, method === 'GET' ? undefined : body);
  for (const call of calls) {
    expect((await send(evil.admin, call, q)).status, call[1]).toBe(403);
    expect((await send(outsider, call, q)).status, call[1]).toBe(401);
  }
  for (const call of calls.filter(([, path, body]) => /\d/.test(path) || body?.roomId)) {
    expect((await send(evil.admin, call, '')).status, call[1]).toBe(404);
  }
  expect(await evil.bookings()).toHaveLength(0);
  expect((await c.bookings())[0]).toMatchObject({ id: bookingId, status: 'new', version: 1 });
});

test('[N3][UF-1010] чужие брони клиенту недоступны', async ({ app }) => {
  const c = await makeStudio(app.url);
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.slot(12))).data;
  const stranger = await register(app.url);
  expect((await stranger.post(`/api/my/bookings/${bookingId}/cancel`)).status).toBe(404);
  expect((await stranger.get('/api/my/bookings')).data.bookings).toEqual([]);
  expect((await apiClient(app.url).get('/api/my/bookings')).status).toBe(401);
  const clientOnly = apiClient(app.url);
  await clientOnly.book(c.slug, c.slot(14));
  expect((await clientOnly.get('/api/admin')).status).toBe(403);
});

test('[N3][R4.4][UF-1011] бронь на чужой номер требует кода даже при активной сессии', async ({ app }) => {
  const c = await makeStudio(app.url);
  const attacker = await register(app.url);
  const res = await attacker.post(`/api/businesses/${c.slug}/bookings`, { ...person(), ...c.slot(12) });
  expect(res.status).toBe(401);
});

test('[N3][UF-1012] сессия: флаги cookie, выход, истечение, подделка', async ({ app }) => {
  const p = person();
  const c = apiClient(app.url);
  const res = await c.post('/api/auth/register', { ...p, businessName: 'Студия', code: '0000' });
  expect(res.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Lax/);
  const token = c.cookie;
  expect(app.db.prepare('SELECT COUNT(*) n FROM sessions WHERE token_hash = ?').get(token.slice(4)).n).toBe(0); // в базе только хеш
  await c.post('/api/auth/logout');
  c.cookie = token;
  expect((await c.get('/api/admin')).status).toBe(401);
  await c.post('/api/auth/login', { phone: p.phone, code: '0000' });
  app.db
    .prepare('UPDATE sessions SET expires_at = 1 WHERE user_id = (SELECT id FROM users WHERE phone = ?)')
    .run(p.phone);
  expect((await c.get('/api/admin')).status).toBe(401);
  c.cookie = 'sid=forged';
  expect((await c.get('/api/me')).data.user).toBeNull();
});

test('[N3][UF-1013] защита от CSRF, неверных и слишком больших запросов', async ({ app }) => {
  const c = await register(app.url);
  expect((await c.send('POST', '/api/auth/logout', '{}', { 'content-type': 'text/plain' })).status).toBe(415);
  for (const raw of ['{', 'null', '5', '""']) {
    expect((await c.send('POST', '/api/auth/login', raw)).status, raw).toBe(400);
  }
  expect((await c.send('POST', '/api/auth/login', JSON.stringify({ phone: 'x'.repeat(70_000) }))).status).toBe(413);
  expect((await c.get('/api/nope')).status).toBe(404);
  expect((await c.send('DELETE', '/api/admin')).status).toBe(404);
  expect((await c.get('/healthz')).data).toEqual({ ok: true });
  for (const path of ['/../src/server.js', '/%2e%2e/package.json', '/data/booking.db', '/src/app.js']) {
    expect((await c.get(path)).status, path).toBe(404);
  }
  const home = await c.get('/');
  expect(home.headers.get('content-security-policy')).toContain("default-src 'self'");
  expect(home.headers.get('x-content-type-options')).toBe('nosniff');
});

test('[N3][UF-1014] SQL-инъекция сохраняется как обычный текст', async ({ app }) => {
  const evil = "'); DROP TABLE bookings;--";
  const c = await makeStudio(app.url);
  const slot = { ...c.slot(12), comment: evil };
  expect((await apiClient(app.url).book(c.slug, slot, person(evil, evil))).status).toBe(200);
  expect((await c.bookings())[0]).toMatchObject({ firstName: evil, comment: evil });
});

test('[N4][UF-1004] данные и сессия переживают перезапуск', async () => {
  const dir = tempDir();
  const databasePath = join(dir.path, 'x.db');
  let server = await startServer({ dbPath: databasePath });
  try {
    const c = await makeStudio(server.url);
    const client = apiClient(server.url);
    await client.book(c.slug, c.slot(12));
    await server.stop('SIGKILL');
    server = await startServer({ dbPath: databasePath });
    const again = apiClient(server.url);
    again.cookie = client.cookie;
    expect((await again.get('/api/my/bookings')).data.bookings).toHaveLength(1);
  } finally {
    await server.stop();
    dir.remove();
  }
});

test('[N4][UF-1016] HEAD отвечает как GET, но без тела', async ({ app }) => {
  const res = await fetch(app.url, { method: 'HEAD' });
  expect([res.status, await res.text()]).toEqual([200, '']);
});

test('[R4.2][UF-618] даты вне срока бронирования заменяются сегодняшней', async ({ app }) => {
  const c = await makeStudio(app.url);
  for (const date of ['2020-01-01', '2099-01-01', 'x', '']) {
    const { data } = await apiClient(app.url).get(`/api/businesses/${c.slug}?date=${date}`);
    expect(data.date).toBe(data.today);
    expect(Date.parse(data.lastDate) - Date.parse(data.today)).toBe(59 * DAY);
  }
});

test('[R6.5][R6.4][UF-811] отчёт по адресам: выручка и загрузка складываются из залов', async ({ app }) => {
  const c = await makeStudio(app.url, { location: 'Арбат, 10' });
  const room = { name: 'Зал', hours: hours(10, 22), minMinutes: 60, price: 2000 };
  const [second] = (await c.admin.post('/api/admin/rooms', { ...room, location: 'Арбат, 10' })).data.roomIds;
  const [third] = (await c.admin.post('/api/admin/rooms', room)).data.roomIds;
  await c.adminBook(12, { minutes: 180 });
  await c.adminBook(12, { roomId: second, minutes: 180 });
  await c.adminBook(12, { roomId: third });
  const { locations, total } = (await c.admin.get(`/api/admin/report?from=${c.date}&to=${c.date}`)).data;
  expect(locations.map((l) => [l.name, l.rooms, l.revenue, l.load])).toEqual([
    ['', 1, 2000, 8],
    ['Арбат, 10', 2, 9000, 25], // 6 часов из 24
  ]);
  expect(total).toMatchObject({ revenue: 11_000, bookings: 3, load: 19 }); // 7 часов из 36
});

test('[R6.5][M4][UF-412] адрес: пустой, повторный, занятый залами; старая форма зала не вернёт прежнее название', async ({
  app,
}) => {
  const c = await makeStudio(app.url, { location: 'Арбат, 10' });
  await c.admin.post('/api/admin/rooms', { ...(await c.state()).rooms[0], name: 'Лофт', location: 'Тверская, 1' });
  const { rooms, locations } = await c.state();
  const [arbat, tverskaya] = ['Арбат, 10', 'Тверская, 1'].map((name) => locations.find((l) => l.name === name));
  const rename = (name) => c.admin.post(`/api/admin/locations/${arbat.id}`, { name });
  for (const bad of ['', '  ', null, 5]) expect((await rename(bad)).status).toBe(400);
  expect((await rename(tverskaya.name)).status).toBe(409);
  expect((await c.admin.post(`/api/admin/locations/${arbat.id}/remove`)).status).toBe(409);
  expect((await rename('Старый Арбат, 10')).status).toBe(200);
  const stale = rooms.find((r) => r.id === c.roomId);
  expect((await c.admin.put(`/api/admin/rooms/${c.roomId}`, stale)).status).toBe(409);
  expect((await c.state()).locations.map((l) => l.name)).toEqual(['Старый Арбат, 10', 'Тверская, 1']);
});
