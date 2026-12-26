import { createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { apiClient, expect, HOUR, makeStudio, person, startReceiver, startServer, tempDir, test } from './helpers.js';

test.setTimeout(45_000);

const signature = (body, timestamp, secret) =>
  'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

/** Внешняя система: знает адрес и секрет, подписывает события сама, без кода сервиса. */
async function outside(url, c) {
  const { secret } = (await c.admin.get('/api/admin/integration')).data;
  const path = `/api/v1/businesses/${c.slug}/events`;
  const send = (event, { key = secret, timestamp = Date.now(), body = JSON.stringify(event), to = path } = {}) =>
    apiClient(url).send('POST', to, body, {
      'x-webhook-timestamp': String(timestamp),
      'x-webhook-signature': signature(body, timestamp, key),
    });
  const status = (bookingId, data) => ({
    id: randomUUID(),
    type: 'booking.status_changed',
    data: { bookingId, ...data },
  });
  const cancel = (bookingId, data = {}) => ({
    id: randomUUID(),
    type: 'booking.cancelled',
    data: { bookingId, ...data },
  });
  return { secret, send, status, cancel };
}
const lastEvent = (db, bookingId) =>
  db
    .prepare(
      'SELECT status, attempts, last_result, payload FROM webhook_events WHERE booking_id = ? ORDER BY rowid DESC',
    )
    .get(bookingId);

/** Отдельный сервер и внешняя система: сбои одного теста не влияют на другие. */
const isolated = test.extend({
  own: async ({}, use) => {
    const dir = tempDir();
    const databasePath = join(dir.path, 'x.db');
    const receiver = await startReceiver();
    const own = {
      dbPath: databasePath,
      receiver,
      server: await startServer({ dbPath: databasePath, webhookUrl: receiver.url }),
    };
    own.db = new DatabaseSync(databasePath);
    await use(own);
    own.db.close();
    await own.server.stop();
    receiver.stop();
    dir.remove();
  },
});

test('[R5.1][UF-901] событие содержит всё о брони и верную подпись', async ({ app }) => {
  const c = await makeStudio(app.url, { location: 'Тверская, 1' }, 'Танцы');
  const p = person('Иван', 'Смирнов');
  const slot = c.slot(12, { minutes: 90, comment: 'Нужна колонка' });
  const { bookingId } = (await apiClient(app.url).book(c.slug, slot, p)).data;
  await expect.poll(() => app.receiver.forBooking(bookingId).length).toBe(1);
  const { body, headers, event } = app.receiver.forBooking(bookingId)[0];
  expect(event).toEqual({
    id: headers['x-webhook-id'],
    type: 'booking.created',
    createdAt: expect.any(String),
    source: 'client',
    business: { slug: c.slug, name: 'Танцы' },
    data: {
      bookingId,
      externalId: null,
      version: 1,
      status: 'new',
      paymentStatus: 'unpaid',
      room: { id: c.roomId, name: 'Зал 1', location: 'Тверская, 1' },
      startsAt: new Date(slot.startsAt).toISOString(),
      endsAt: new Date(slot.startsAt + 1.5 * HOUR).toISOString(),
      timezone: 'Europe/Moscow',
      price: 1500,
      currency: 'RUB',
      promo: null,
      seriesId: null,
      comment: 'Нужна колонка',
      client: p,
    },
  });
  const { secret } = await outside(app.url, c);
  expect(headers['x-webhook-signature']).toBe(signature(body, headers['x-webhook-timestamp'], secret));
});

test('[R5.1][UF-902] создание, изменение и отмена приходят по порядку, отказ событий не создаёт', async ({ app }) => {
  const c = await makeStudio(app.url);
  const [id] = (await c.adminBook(12)).data.bookingIds;
  expect((await c.adminBook(12)).status).toBe(409);
  await c.admin.post(`/api/admin/bookings/${id}/move`, { ...c.slot(15), version: 1 });
  await c.admin.post(`/api/admin/bookings/${id}/status`, { paymentStatus: 'paid' });
  await c.admin.post(`/api/admin/bookings/${id}/cancel`);
  await expect.poll(() => app.receiver.forBooking(id).length).toBe(4);
  expect(app.receiver.forBooking(id).map(({ event }) => [event.type, event.data.version, event.data.status])).toEqual([
    ['booking.created', 1, 'confirmed'],
    ['booking.updated', 2, 'confirmed'],
    ['booking.updated', 3, 'confirmed'],
    ['booking.cancelled', 4, 'cancelled'],
  ]);
  const ofBusiness = app.receiver.got.filter((g) => g.event.business.slug === c.slug);
  expect(ofBusiness).toHaveLength(4);
});

test('[R5.2][R5.3][UF-903] внешняя система меняет статус и оплату, затем отменяет: время свободно', async ({ app }) => {
  const c = await makeStudio(app.url);
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.slot(12))).data;
  const crm = await outside(app.url, c);
  const confirmed = await crm.send(crm.status(bookingId, { status: 'confirmed', paymentStatus: 'paid', version: 1 }));
  expect([confirmed.status, confirmed.data]).toEqual([
    200,
    { bookingId, status: 'confirmed', paymentStatus: 'paid', version: 2 },
  ]);
  expect((await c.bookings())[0]).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
  expect((await crm.send(crm.cancel(bookingId))).data).toMatchObject({ status: 'cancelled', version: 3 });
  expect(await c.isFree()).toBe(true);
  // наружу уходит и результат, с пометкой, что изменение пришло извне
  await expect.poll(() => app.receiver.forBooking(bookingId).length).toBe(3);
  expect(app.receiver.forBooking(bookingId).map((g) => g.event.source)).toEqual(['client', 'external', 'external']);
});

test('[R5.5][UF-904] повтор события: тот же ответ, никаких изменений, одно исходящее событие', async ({ app }) => {
  const c = await makeStudio(app.url);
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.slot(12))).data;
  const crm = await outside(app.url, c);
  const event = crm.status(bookingId, { status: 'confirmed' });
  const res = await Promise.all(Array.from({ length: 10 }, () => crm.send(event)));
  expect(res.map((r) => r.status)).toEqual(Array.from({ length: 10 }, () => 200));
  expect(res.filter((r) => r.data.duplicate)).toHaveLength(9);
  expect(new Set(res.map((r) => r.data.version))).toEqual(new Set([2]));
  // повтор после других изменений не откатывает их
  await c.admin.post(`/api/admin/bookings/${bookingId}/cancel`);
  expect((await crm.send(event)).data).toMatchObject({ status: 'confirmed', duplicate: true });
  expect(await c.bookings()).toEqual([]);
  // тот же id с другим содержимым: ошибка отправителя, а не повтор
  expect((await crm.send({ ...event, data: { bookingId, status: 'completed' } })).status).toBe(409);
  const { n } = app.db.prepare('SELECT COUNT(*) n FROM webhook_events WHERE booking_id = ?').get(bookingId);
  expect(n).toBe(3); // создание, подтверждение, отмена
  expect((await c.admin.get('/api/admin/integration')).data.inbound[0]).toMatchObject({ repeats: 10, httpStatus: 200 });
});

test('[R5.4][UF-905] подделка, просрочка, чужой бизнес и мусор отклоняются без следа', async ({ app }) => {
  const c = await makeStudio(app.url);
  const other = await makeStudio(app.url);
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.slot(12))).data;
  const crm = await outside(app.url, c);
  const evil = await outside(app.url, other);
  const event = crm.cancel(bookingId);
  expect((await crm.send(event, { key: evil.secret })).status).toBe(401);
  expect((await crm.send(event, { timestamp: Date.now() - 6 * 60_000 })).status).toBe(401);
  expect((await crm.send(event, { timestamp: Date.now() + 6 * 60_000 })).status).toBe(401);
  expect((await crm.send(event, { to: '/api/v1/businesses/net-takoy/events' })).status).toBe(401);
  expect((await evil.send(event)).status).toBe(404); // своя подпись, но чужая бронь
  for (const body of ['', '{', 'null', '5', '[]', '{}']) {
    expect((await crm.send(null, { body })).status, body).toBe(400);
  }
  for (const bad of [{ id: '' }, { id: 5 }, { id: 'я' }, { id: 'x'.repeat(101) }, { type: 'booking.deleted' }]) {
    expect((await crm.send({ ...event, ...bad })).status, JSON.stringify(bad)).toBe(400);
  }
  expect((await c.bookings())[0].status).toBe('new');
  const count = (id) => app.db.prepare('SELECT COUNT(*) n FROM inbound_events WHERE id = ?').get(id).n;
  expect(count(event.id)).toBe(1); // только отказ чужому бизнесу, в его журнале
  expect((await crm.send(event)).status).toBe(200); // подделка не сожгла id
});

test('[R5.4][UF-906] отказ по правилам хранится, устаревшая версия не проходит', async ({ app }) => {
  const c = await makeStudio(app.url);
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.slot(12))).data;
  const crm = await outside(app.url, c);
  await c.admin.post(`/api/admin/bookings/${bookingId}/status`, { status: 'confirmed' });
  const stale = crm.cancel(bookingId, { version: 1 });
  for (let i = 0; i < 2; i++) {
    const { status, data } = await crm.send(stale);
    expect([status, data.error, Boolean(data.duplicate)]).toEqual([409, 'Данные устарели: у брони версия 2', i === 1]);
  }
  expect((await crm.send(crm.status(bookingId, { status: 'completed' }))).data.error).toBe('Бронь ещё не началась');
  expect((await crm.send(crm.status(bookingId, {}))).status).toBe(400);
  expect((await crm.send(crm.status(987_654, { status: 'confirmed' }))).status).toBe(404);
  // половина события не применяется, если вторая половина неверна
  const half = crm.status(bookingId, { paymentStatus: 'paid', status: 'completed' });
  expect((await crm.send(half)).status).toBe(409);
  expect((await c.bookings())[0]).toMatchObject({ status: 'confirmed', paymentStatus: 'unpaid', version: 2 });
});

test('[R5.7][R5.5][UF-908] API: ключ, залы, список, создание без дублей', async ({ app }) => {
  const c = await makeStudio(app.url);
  const other = await makeStudio(app.url);
  const { key } = (await c.admin.post('/api/admin/integration/key')).data;
  const call = (method, path, body, token = key) =>
    apiClient(app.url).send(method, `/api/v1${path}`, body, { authorization: `Bearer ${token}` });
  expect((await call('GET', '/rooms')).data.rooms.map((r) => r.id)).toEqual([c.roomId]);
  for (const token of ['', 'x', key + '1']) expect((await call('GET', '/rooms', undefined, token)).status).toBe(401);

  const iso = (hour) => new Date(c.at(hour)).toISOString();
  const request = { externalId: 'bukza-15', roomId: c.roomId, startsAt: iso(12), minutes: 120, client: person() };
  const res = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/bookings', request)));
  expect(res.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
  expect(res.filter((r) => !r.data.duplicate)).toHaveLength(1);
  expect(new Set(res.map((r) => r.data.booking.bookingId)).size).toBe(1);
  expect((await call('POST', '/bookings', { ...request, minutes: 60 })).status).toBe(409); // номер занят другой бронью
  expect((await call('POST', '/bookings', { ...request, externalId: 'b-2' })).status).toBe(409); // время занято
  expect((await call('POST', '/bookings', { ...request, externalId: 'b-3', roomId: other.roomId })).status).toBe(404);
  // согласованная раньше цена переносится как есть, даже вне часов работы
  const imported = { ...request, externalId: 'b-4', startsAt: iso(8), price: 777 };
  expect((await call('POST', '/bookings', { ...imported, price: undefined })).status).toBe(409);
  expect((await call('POST', '/bookings', imported)).data.booking).toMatchObject({ price: 777, status: 'confirmed' });
  for (const bad of [{ externalId: '' }, { startsAt: '2030-01-01' }, { price: -1 }, { client: null }, { minutes: 5 }]) {
    expect(
      (await call('POST', '/bookings', { ...request, externalId: 'b-9', ...bad })).status,
      JSON.stringify(bad),
    ).toBe(400);
  }
  const range = `?from=${iso(0)}&to=${iso(24)}`;
  expect((await call('GET', `/bookings${range}`)).data.bookings.map((b) => b.externalId)).toEqual(['b-4', 'bukza-15']);

  // событие по внешнему номеру
  const crm = await outside(app.url, c);
  expect((await crm.send(crm.cancel(undefined, { externalId: 'bukza-15' }))).data.status).toBe('cancelled');
  // отмена по ключу, без подписи: повтор безопасен
  for (let i = 0; i < 2; i++) {
    expect((await call('POST', '/bookings/cancel', { externalId: 'b-4' })).data.booking.status).toBe('cancelled');
  }
  expect((await call('POST', '/bookings/cancel', { externalId: 'нет' })).status).toBe(404);
  // новый ключ отключает прежний
  const next = (await c.admin.post('/api/admin/integration/key')).data.key;
  expect((await call('GET', '/rooms')).status).toBe(401);
  expect((await call('GET', '/rooms', undefined, next)).status).toBe(200);
});

test('[R5.7][N3][UF-915] ключи видит только владелец, свой адрес проверяется', async ({ app }) => {
  const c = await makeStudio(app.url);
  const p = person();
  await c.admin.post('/api/admin/admins', p);
  const helper = apiClient(app.url);
  await helper.post('/api/auth/login', { phone: p.phone, code: '0000' });
  expect((await helper.get('/api/admin/integration')).data).toMatchObject({ isOwner: false, secret: null });
  expect((await helper.post('/api/admin/integration/key')).status).toBe(403);
  expect((await c.admin.put('/api/admin/integration', { url: 'https://example.com/' })).status).toBe(403); // выключено в контейнере
  const dir = tempDir();
  const server = await startServer({ dbPath: join(dir.path, 'x.db'), env: { WEBHOOK_CUSTOM: '1' } });
  try {
    const own = await makeStudio(server.url);
    const save = async (url) => (await own.admin.put('/api/admin/integration', { url })).status;
    for (const bad of [
      'http://example.com', // eslint-disable-line unicorn/prefer-https -- проверяется отказ от http
      'https://127.0.0.1/',
      'https://[::1]/',
      'https://localhost/',
      'https://a.internal/',
      'https://2130706433/',
      'https://example.com:8443/',
      'https://u:p@example.com/',
      'file:///etc/passwd',
      'x',
      5,
    ]) {
      expect(await save(bad), String(bad)).toBe(400);
    }
    expect(await save('https://example.com/hook')).toBe(200);
    expect((await own.admin.get('/api/admin/integration')).data.url).toBe('https://example.com/hook');
    expect(await save('')).toBe(200);
  } finally {
    await server.stop();
    dir.remove();
  }
});

test('[R5.6][UF-911] без внешнего адреса работает встроенная имитация в обе стороны', async () => {
  const dir = tempDir();
  const server = await startServer({ dbPath: join(dir.path, 'x.db') });
  try {
    const c = await makeStudio(server.url);
    const p = person();
    const { bookingId } = (await apiClient(server.url).book(c.slug, c.slot(12), p)).data;
    await expect.poll(server.log).toContain('внешняя система] получено booking.created');
    expect(server.log()).not.toContain(p.phone); // личных данных в журнале нет
    const simulate = (body) => c.admin.post('/api/admin/integration/simulate', body);
    const first = (await simulate({ type: 'booking.status_changed', bookingId, status: 'confirmed' })).data;
    expect(first).toMatchObject({ httpStatus: 200, response: { status: 'confirmed', version: 2 } });
    const again = await simulate({ type: 'booking.status_changed', bookingId, status: 'confirmed', id: first.id });
    expect(again.data.response).toMatchObject({ duplicate: true, version: 2 });
    await expect
      .poll(async () => (await c.admin.get('/api/admin/integration')).data.outbound.map((e) => e.status))
      .toEqual(['delivered', 'delivered']);
    const forged = await apiClient(server.url).send('POST', '/mock/webhook', `{"business":{"slug":"${c.slug}"}}`, {
      'x-webhook-timestamp': String(Date.now()),
      'x-webhook-signature': 'sha256=00',
    });
    expect(forged.status).toBe(401);
  } finally {
    await server.stop();
    dir.remove();
  }
});

isolated('[R5.4][N4][UF-916] временный сбой: повторы с тем же id, следующие события ждут очереди', async ({ own }) => {
  own.receiver.reply = () => (own.receiver.got.length < 3 ? 503 : 200);
  const c = await makeStudio(own.server.url);
  const [id] = (await c.adminBook(12)).data.bookingIds;
  await c.admin.post(`/api/admin/bookings/${id}/cancel`);
  await expect.poll(() => lastEvent(own.db, id).status).toBe('delivered');
  expect(own.receiver.got.map((g) => g.event.type)).toEqual([
    'booking.created',
    'booking.created',
    'booking.created',
    'booking.cancelled',
  ]);
  expect(new Set(own.receiver.got.map((g) => g.headers['x-webhook-id'])).size).toBe(2);
  expect(lastEvent(own.db, id).payload).toBe(''); // после доставки копия личных данных не хранится
});

isolated('[R5.4][N4][UF-917] постоянный сбой: 8 попыток, статус failed, бронь сохранена', async ({ own }) => {
  own.receiver.reply = () => 500;
  const c = await makeStudio(own.server.url);
  const [id] = (await c.adminBook(12)).data.bookingIds;
  await expect.poll(() => lastEvent(own.db, id).status, { timeout: 20_000 }).toBe('failed');
  expect(lastEvent(own.db, id)).toMatchObject({ attempts: 8, last_result: 'HTTP 500' });
  expect(own.receiver.got).toHaveLength(8);
  expect(await c.isFree()).toBe(false);
});

isolated('[N4][UF-918] зависшая внешняя система не задерживает клиента, через 5 секунд повтор', async ({ own }) => {
  own.receiver.reply = () => (own.receiver.got.length === 1 ? 'hang' : 200);
  const c = await makeStudio(own.server.url);
  const started = Date.now();
  const { data } = await apiClient(own.server.url).book(c.slug, c.slot(12));
  expect(Date.now() - started).toBeLessThan(1500);
  await expect.poll(() => lastEvent(own.db, data.bookingId).status, { timeout: 15_000 }).toBe('delivered');
  expect(lastEvent(own.db, data.bookingId).attempts).toBe(2);
});

isolated('[N4][UF-920] событие, не отправленное до падения сервиса, уходит после запуска', async ({ own }) => {
  await own.server.stop();
  own.server = await startServer({
    dbPath: own.dbPath,
    webhookUrl: own.receiver.url,
    env: { WEBHOOK_POLL_MS: '600000' },
  });
  await new Promise((r) => setTimeout(r, 200)); // единственный опрос пустой очереди уже прошёл
  const c = await makeStudio(own.server.url);
  const { bookingId } = (await apiClient(own.server.url).book(c.slug, c.slot(12))).data;
  await own.server.stop('SIGKILL');
  expect(own.receiver.got).toHaveLength(0);
  own.server = await startServer({ dbPath: own.dbPath, webhookUrl: own.receiver.url });
  await expect.poll(() => lastEvent(own.db, bookingId).status).toBe('delivered');
  expect(own.receiver.got).toHaveLength(1);
});
