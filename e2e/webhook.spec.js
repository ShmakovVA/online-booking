import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  apiClient,
  expect,
  makeCalendar,
  person,
  SECRET,
  startReceiver,
  startServer,
  tempDir,
  test,
} from './helpers.js';

test.setTimeout(45_000);

const statusOf = (db, bookingId) =>
  db.prepare('SELECT status, attempts, last_result FROM webhook_events WHERE booking_id = ?').get(bookingId);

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

test('[R5.1] webhook содержит все данные брони и верную подпись', async ({ app }) => {
  const c = await makeCalendar(app.url, { format: 'group', capacity: 4 }, 'Йога');
  const p = person('Иван', 'Смирнов');
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.startsAt, p)).data;
  await expect.poll(() => app.receiver.forPhone(p.phone).length).toBe(1);
  const { body, headers, event } = app.receiver.forPhone(p.phone)[0];
  expect(event).toEqual({
    id: headers['x-webhook-id'],
    type: 'booking.created',
    createdAt: expect.any(String),
    data: {
      bookingId,
      source: 'client',
      calendar: { slug: c.slug, title: 'Йога', format: 'group' },
      startsAt: new Date(c.startsAt).toISOString(),
      durationMinutes: 60,
      timezone: 'Europe/Moscow',
      client: p,
    },
  });
  expect(headers['x-webhook-signature']).toBe('sha256=' + createHmac('sha256', SECRET).update(body).digest('hex'));
});

test('[R5.1] отклонённая запись и отмена не отправляют событий', async ({ app }) => {
  const c = await makeCalendar(app.url);
  const winner = apiClient(app.url);
  const p = person();
  const loser = person();
  const { bookingId } = (await winner.book(c.slug, c.startsAt, p)).data;
  expect((await apiClient(app.url).book(c.slug, c.startsAt, loser)).status).toBe(409);
  await winner.post(`/api/my/bookings/${bookingId}/cancel`);
  await expect.poll(() => app.receiver.forPhone(p.phone).length).toBe(1);
  await new Promise((r) => setTimeout(r, 300));
  expect(app.receiver.forPhone(p.phone)).toHaveLength(1);
  expect(app.receiver.forPhone(loser.phone)).toHaveLength(0);
});

test('[R5.2] без настройки webhook уходит во встроенную имитацию', async () => {
  const dir = tempDir();
  const server = await startServer({ dbPath: join(dir.path, 'x.db') });
  try {
    const c = await makeCalendar(server.url);
    const p = person();
    await apiClient(server.url).book(c.slug, c.startsAt, p);
    await expect.poll(server.log).toMatch(new RegExp(`внешняя система.*${p.phone.slice(1)}`));
    await expect.poll(async () => (await c.admin.get('/api/admin')).data.bookings[0].webhookStatus).toBe('delivered');
    const forged = await apiClient(server.url).send('POST', '/mock/webhook', '{}', {
      'x-webhook-signature': 'sha256=00',
    });
    expect(forged.status).toBe(401);
  } finally {
    await server.stop();
    dir.remove();
  }
});

isolated('[N4] временный сбой: повторы с тем же id до успеха', async ({ own }) => {
  own.receiver.reply = () => (own.receiver.got.length < 3 ? 503 : 200);
  const c = await makeCalendar(own.server.url);
  const { bookingId } = (await apiClient(own.server.url).book(c.slug, c.startsAt)).data;
  await expect.poll(() => statusOf(own.db, bookingId).status).toBe('delivered');
  expect(statusOf(own.db, bookingId).attempts).toBe(3);
  const { payload } = own.db.prepare('SELECT payload FROM webhook_events WHERE booking_id = ?').get(bookingId);
  expect(payload).toBe(''); // после доставки копия личных данных не хранится
  expect(new Set(own.receiver.got.map((g) => g.headers['x-webhook-id'])).size).toBe(1);
});

isolated('[N4] постоянный сбой: 8 попыток, статус failed, запись сохранена', async ({ own }) => {
  own.receiver.reply = () => 500;
  const c = await makeCalendar(own.server.url);
  const { bookingId } = (await apiClient(own.server.url).book(c.slug, c.startsAt)).data;
  await expect.poll(() => statusOf(own.db, bookingId).status, { timeout: 20_000 }).toBe('failed');
  expect(statusOf(own.db, bookingId)).toMatchObject({ attempts: 8, last_result: 'HTTP 500' });
  expect(own.receiver.got).toHaveLength(8);
  expect(await c.free()).toBe(0);
});

isolated('[N4] зависшая внешняя система не задерживает клиента, через 5 секунд повтор', async ({ own }) => {
  own.receiver.reply = () => (own.receiver.got.length === 1 ? 'hang' : 200);
  const c = await makeCalendar(own.server.url);
  const started = Date.now();
  const { data } = await apiClient(own.server.url).book(c.slug, c.startsAt);
  expect(Date.now() - started).toBeLessThan(1500);
  await expect.poll(() => statusOf(own.db, data.bookingId).status, { timeout: 15_000 }).toBe('delivered');
  expect(statusOf(own.db, data.bookingId).attempts).toBe(2);
});

isolated('[N4] событие, не отправленное до падения сервиса, уходит после запуска', async ({ own }) => {
  await own.server.stop();
  own.server = await startServer({
    dbPath: own.dbPath,
    webhookUrl: own.receiver.url,
    env: { WEBHOOK_POLL_MS: '600000' },
  });
  await new Promise((r) => setTimeout(r, 200)); // единственный опрос пустой очереди уже прошёл
  const c = await makeCalendar(own.server.url);
  const { bookingId } = (await apiClient(own.server.url).book(c.slug, c.startsAt)).data;
  await own.server.stop('SIGKILL');
  expect(own.receiver.got).toHaveLength(0);
  own.server = await startServer({ dbPath: own.dbPath, webhookUrl: own.receiver.url });
  await expect.poll(() => statusOf(own.db, bookingId).status).toBe('delivered');
  expect(own.receiver.got).toHaveLength(1);
});
