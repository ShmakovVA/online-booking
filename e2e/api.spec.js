import { join } from 'node:path';

import { apiClient, DAY, expect, HOUR, makeCalendar, person, SCHEDULE, startServer, tempDir, test } from './helpers.js';

const count = (results, status) => results.filter((r) => r.status === status).length;
const register = async (url, p = person()) => {
  const c = apiClient(url);
  await c.post('/api/auth/register', { ...p, code: '0000' });
  return c;
};

test('[R1.1] телефон: допустимые и недопустимые написания', async ({ app }) => {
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

test('[R1.1] регистрация отклоняет пустые, длинные и нестроковые имена', async ({ app }) => {
  for (const bad of [undefined, '', ' '.repeat(3), 'x'.repeat(61), 5, null, {}]) {
    for (const key of ['firstName', 'lastName']) {
      expect(
        (await apiClient(app.url).post('/api/auth/register', { ...person(), [key]: bad, code: '0000' })).status,
      ).toBe(400);
    }
  }
});

test('[R1.3] любой код кроме 0000 отклоняется', async ({ app }) => {
  for (const code of [undefined, '', '000', '00000', '1234', 0, null]) {
    expect((await apiClient(app.url).post('/api/auth/register', { ...person(), code })).status).toBe(401);
  }
});

test('[R1.4] одновременная регистрация одного номера создаёт один календарь', async ({ app }) => {
  const p = person();
  const res = await Promise.all(
    Array.from({ length: 10 }, () => apiClient(app.url).post('/api/auth/register', { ...p, code: '0000' })),
  );
  expect(count(res, 200)).toBe(10);
  expect(
    app.db.prepare('SELECT COUNT(*) n FROM calendars c JOIN users u ON u.id = c.owner_id WHERE phone = ?').get(p.phone)
      .n,
  ).toBe(1);
});

test('[R2.1][R2.2][R2.3][R2.4] неверные настройки отклоняются и не портят прежние', async ({ app }) => {
  const c = await makeCalendar(app.url);
  const bad = [
    { days: [] },
    { days: [0] },
    { days: [8] },
    { days: [1.5] },
    { days: ['1'] },
    { days: 'пн' },
    { days: null },
    { hours: [] },
    { hours: [-1] },
    { hours: [24] },
    { hours: ['10'] },
    { format: 'other' },
    { format: undefined },
    { timezone: 'Mars/Base' },
    { timezone: '' },
    { format: 'group', capacity: 1 },
    { format: 'group', capacity: 0 },
    { format: 'group', capacity: -3 },
    { format: 'group', capacity: 2.5 },
    { format: 'group', capacity: '5' },
    { format: 'group', capacity: 1001 },
    { format: 'group', capacity: null },
  ];
  for (const patch of bad) {
    expect((await c.save(patch)).status, JSON.stringify(patch)).toBe(400);
  }
  expect((await c.admin.get('/api/admin')).data.calendar).toMatchObject({
    days: SCHEDULE.days,
    hours: SCHEDULE.hours,
    format: 'individual',
  });
});

test('[R2.3] индивидуальный формат всегда означает одно место', async ({ app }) => {
  const c = await makeCalendar(app.url, { format: 'individual', capacity: 50 });
  expect(await c.free()).toBe(1);
});

test('[R2.5] соседние записи идут через 60 минут', async ({ app }) => {
  const c = await makeCalendar(app.url);
  const last = (await c.slots()).slice(-3).map((s) => s.startsAt);
  expect([last[1] - last[0], last[2] - last[1]]).toEqual([HOUR, HOUR]);
});

test('[R2.6] ссылки уникальны, до настройки не работают', async ({ app }) => {
  const slugs = new Set();
  for (let index = 0; index < 10; index++) slugs.add((await makeCalendar(app.url)).slug);
  expect(slugs.size).toBe(10);
  const fresh = await register(app.url);
  const { slug } = (await fresh.get('/api/admin')).data.calendar;
  expect((await apiClient(app.url).get(`/api/calendars/${slug}`)).status).toBe(404);
  expect((await apiClient(app.url).book(slug, Date.now() + DAY)).status).toBe(404);
});

test('[R3.1] только будущие слоты в пределах 14 дней, без телефона владельца', async ({ app }) => {
  const c = await makeCalendar(app.url, { hours: Array.from({ length: 24 }, (_, index) => index) });
  const { data } = await apiClient(app.url).get(`/api/calendars/${c.slug}`);
  expect(data.slots.length).toBeGreaterThan(13 * 24 - 1);
  for (const s of data.slots) {
    expect(s.startsAt).toBeGreaterThan(Date.now() - 5000);
    expect(s.startsAt).toBeLessThan(Date.now() + 14 * DAY);
  }
  expect(JSON.stringify(data)).not.toContain(c.owner.phone);
});

test('[R3.2] нельзя записаться вне расписания', async ({ app }) => {
  const c = await makeCalendar(app.url);
  for (const at of [
    c.startsAt + 1,
    c.startsAt + 5 * HOUR,
    c.startsAt - 30 * DAY,
    c.startsAt + 7 * DAY,
    String(c.startsAt),
    null,
    undefined,
    {},
  ]) {
    expect((await apiClient(app.url).book(c.slug, at)).status, String(at)).toBe(409);
  }
});

test('[R3.5] 40 одновременных запросов на одно место: одна запись', async ({ app }) => {
  const c = await makeCalendar(app.url);
  const res = await Promise.all(Array.from({ length: 40 }, () => apiClient(app.url).book(c.slug, c.startsAt)));
  expect([count(res, 200), count(res, 409)]).toEqual([1, 39]);
});

test('[R3.5] два процесса на одной базе: 60 запросов на 7 мест, ровно 7 записей', async () => {
  const dir = tempDir();
  const servers = [];
  try {
    for (let index = 0; index < 2; index++) servers.push(await startServer({ dbPath: join(dir.path, 'x.db') }));
    const c = await makeCalendar(servers[0].url, { format: 'group', capacity: 7 });
    const res = await Promise.all(
      Array.from({ length: 60 }, (_, index) => apiClient(servers[index % 2].url).book(c.slug, c.startsAt)),
    );
    expect([count(res, 200), count(res, 409)]).toEqual([7, 53]);
    expect(await c.free()).toBe(0);
  } finally {
    await Promise.all(servers.map((s) => s.stop()));
    dir.remove();
  }
});

test('[R3.5] один клиент не занимает два места в одном слоте', async ({ app }) => {
  const c = await makeCalendar(app.url, { format: 'group', capacity: 10 });
  const p = person();
  const res = await Promise.all(Array.from({ length: 10 }, () => apiClient(app.url).book(c.slug, c.startsAt, p)));
  expect(count(res, 200)).toBe(1);
  expect(await c.free()).toBe(9);
});

test('[R3.5][R4.3] поток записей и отмен никогда не превышает лимит', async ({ app }) => {
  const c = await makeCalendar(app.url, { format: 'group', capacity: 3 });
  const active = () =>
    app.db
      .prepare(
        'SELECT COUNT(*) n FROM bookings b JOIN calendars k ON k.id = b.calendar_id WHERE slug = ? AND cancelled_at IS NULL',
      )
      .get(c.slug).n;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      const client = apiClient(app.url);
      const p = person();
      for (let index = 0; index < 5; index++) {
        const r = await client.book(c.slug, c.startsAt, p);
        peak = Math.max(peak, active());
        if (r.status === 200) {
          expect((await client.post(`/api/my/bookings/${r.data.bookingId}/cancel`)).status).toBe(200);
        }
      }
    }),
  );
  expect(peak).toBeGreaterThan(0);
  expect(peak).toBeLessThanOrEqual(3);
  expect(await c.free()).toBe(3);
});

test('[R2.4] снижение максимума сохраняет записи и закрывает слот', async ({ app }) => {
  const c = await makeCalendar(app.url, { format: 'group', capacity: 4 });
  for (let index = 0; index < 3; index++) await apiClient(app.url).book(c.slug, c.startsAt);
  await c.save({ format: 'group', capacity: 2 });
  expect(await c.free()).toBe(0);
  expect((await apiClient(app.url).book(c.slug, c.startsAt)).status).toBe(409);
  expect((await c.admin.get('/api/admin')).data.bookings).toHaveLength(3);
});

test('[R2.1] исключение дня не удаляет существующую запись', async ({ app }) => {
  const c = await makeCalendar(app.url);
  const client = apiClient(app.url);
  await client.book(c.slug, c.startsAt);
  await c.save({ hours: [10] });
  expect(await c.free()).toBeUndefined();
  expect((await client.get('/api/my/bookings')).data.bookings).toHaveLength(1);
});

test('[R4.2] повторная отмена безопасна, прошедшую отменить нельзя', async ({ app }) => {
  const c = await makeCalendar(app.url);
  const client = apiClient(app.url);
  const p = person();
  const { bookingId } = (await client.book(c.slug, c.startsAt, p)).data;
  const cancel = (id) => client.post(`/api/my/bookings/${id}/cancel`);
  expect((await cancel(bookingId)).status).toBe(200);
  expect((await client.book(c.slug, c.startsAt, p)).status).toBe(200);
  expect((await cancel(bookingId)).status).toBe(200);
  expect(await c.free()).toBe(0); // повторная отмена старой записи не трогает новую
  const other = await client.book(c.slug, c.startsAt - HOUR, p);
  app.db.prepare('UPDATE bookings SET starts_at = ? WHERE id = ?').run(Date.now() - HOUR, other.data.bookingId);
  expect((await cancel(other.data.bookingId)).status).toBe(409);
});

test('[N3] чужие данные недоступны', async ({ app }) => {
  const c = await makeCalendar(app.url);
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.startsAt)).data;
  const stranger = await register(app.url);
  const anon = apiClient(app.url);
  expect((await stranger.post(`/api/my/bookings/${bookingId}/cancel`)).status).toBe(404);
  expect((await stranger.get('/api/my/bookings')).data.bookings).toEqual([]);
  expect((await stranger.get('/api/admin')).data.bookings).toEqual([]);
  for (const [m, path] of [
    ['GET', '/api/admin'],
    ['PUT', '/api/admin/schedule'],
    ['GET', '/api/my/bookings'],
    ['POST', `/api/my/bookings/${bookingId}/cancel`],
  ]) {
    expect((await anon.send(m, path, m === 'GET' ? undefined : {})).status, path).toBe(401);
  }
  const clientOnly = apiClient(app.url);
  await clientOnly.book(c.slug, c.startsAt - HOUR);
  expect((await clientOnly.get('/api/admin')).status).toBe(403);
});

test('[N3] запись на чужой номер требует кода даже при активной сессии', async ({ app }) => {
  const c = await makeCalendar(app.url);
  const attacker = await register(app.url);
  const res = await attacker.post(`/api/calendars/${c.slug}/bookings`, { ...person(), startsAt: c.startsAt });
  expect(res.status).toBe(401);
});

test('[N3] сессия: флаги cookie, выход, истечение, подделка', async ({ app }) => {
  const p = person();
  const c = apiClient(app.url);
  const res = await c.post('/api/auth/register', { ...p, code: '0000' });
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

test('[N3] защита от CSRF, неверных и слишком больших запросов', async ({ app }) => {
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

test('[N3] SQL-инъекция сохраняется как обычный текст', async ({ app }) => {
  const evil = "'); DROP TABLE bookings;--";
  const c = await makeCalendar(app.url);
  expect((await apiClient(app.url).book(c.slug, c.startsAt, person(evil, evil))).status).toBe(200);
  expect((await c.admin.get('/api/admin')).data.bookings[0].firstName).toBe(evil);
});

test('[N4] данные и сессия переживают перезапуск', async () => {
  const dir = tempDir();
  const databasePath = join(dir.path, 'x.db');
  let server = await startServer({ dbPath: databasePath });
  try {
    const c = await makeCalendar(server.url);
    const client = apiClient(server.url);
    await client.book(c.slug, c.startsAt);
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

test('[N4] HEAD отвечает как GET, но без тела', async ({ app }) => {
  const res = await fetch(app.url, { method: 'HEAD' });
  expect([res.status, await res.text()]).toEqual([200, '']);
});
