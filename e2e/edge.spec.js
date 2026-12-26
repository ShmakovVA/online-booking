import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { momentOf } from '../public/time.js';
import { startFakeGoogle } from './fake-google.js';
import {
  apiClient,
  expect,
  HOUR,
  hours,
  makeStudio,
  missingTime,
  person,
  startReceiver,
  startServer,
  tempDir,
  test,
} from './helpers.js';

/** Свой сервер с нужными настройками на время одного теста. */
async function withServer(run, { env, prepare, webhookUrl } = {}) {
  const dir = tempDir();
  const dbPath = join(dir.path, 'x.db');
  if (prepare) prepare(dbPath);
  let server;
  try {
    server = await startServer({ dbPath, env, webhookUrl });
    await run(server, dbPath);
  } finally {
    await server?.stop();
    dir.remove();
  }
}

test('[R6.2][UF-806] серия, которая попадает на перевод часов: понятный отказ с датой', async ({ app }) => {
  const c = await makeStudio(app.url, { hours: hours(0, 24) });
  await c.admin.put('/api/admin/business', { name: 'Берлин', timezone: 'Europe/Berlin' });
  const [date, minute] = missingTime('Europe/Berlin', c.date);
  const weekBefore = new Date(Date.parse(date) - 7 * 24 * HOUR).toISOString().slice(0, 10);
  const startsAt = momentOf(weekBefore, minute, 'Europe/Berlin');
  const res = await c.adminBook(0, { startsAt, repeat: 2 });
  expect([res.status, res.data.error]).toEqual([
    409,
    expect.stringContaining('такого времени нет из-за перевода часов'),
  ]);
  expect((await c.adminBook(0, { startsAt, repeat: 1 })).status).toBe(200);
});

test('[R2.5][UF-510] отменённую и завершённую бронь перенести нельзя', async ({ app }) => {
  const c = await makeStudio(app.url);
  const [id] = (await c.adminBook(12)).data.bookingIds;
  await c.admin.post(`/api/admin/bookings/${id}/cancel`);
  const move = await c.admin.post(`/api/admin/bookings/${id}/move`, { ...c.slot(15), version: 2 });
  expect([move.status, move.data.error]).toEqual([409, 'Эту бронь уже нельзя перенести']);
});

test('[R1.2][UF-116] неизвестный часовой пояс: при регистрации заменяется, в настройках отклоняется', async ({
  app,
}) => {
  const c = apiClient(app.url);
  await c.post('/api/auth/register', { ...person(), businessName: 'Марс', code: '0000', timezone: 'Mars/Base' });
  expect((await c.get('/api/admin')).data.business.timezone).toBe('Europe/Moscow');
  for (const timezone of ['Mars/Base', '', null, 5]) {
    expect((await c.put('/api/admin/business', { name: 'Марс', timezone })).status).toBe(400);
  }
});

test('[R6.4][UF-810] отчёт: закрытый зал с бронями остаётся, без броней исчезает, выходные дают ноль', async ({
  app,
}) => {
  const c = await makeStudio(app.url);
  const extra = (name) =>
    c.admin.post('/api/admin/rooms', { name, hours: hours(10, 12, [1]), minMinutes: 60, price: 1 });
  const [empty] = (await extra('Без броней')).data.roomIds;
  await c.adminBook(12);
  for (const id of [c.roomId, empty]) {
    const room = (await c.state()).rooms.find((r) => r.id === id);
    await c.admin.put(`/api/admin/rooms/${id}`, { ...room, active: false });
  }
  await extra('Только понедельник');
  const monday = new Date(`${c.date}T00:00:00Z`).getUTCDay() === 1;
  const { rooms } = (await c.admin.get(`/api/admin/report?from=${c.date}&to=${c.date}`)).data;
  expect(rooms.map((r) => r.name)).toEqual(['Только понедельник', 'Зал 1']);
  expect(rooms[0]).toMatchObject({ openMinutes: monday ? 120 : 0, load: 0 });
});

test('[R5.4][R5.7][UF-907] запросы без подписи, ключа и данных отклоняются', async ({ app }) => {
  const c = await makeStudio(app.url);
  const anon = apiClient(app.url);
  expect((await anon.post(`/api/v1/businesses/${c.slug}/events`, { id: '1' })).status).toBe(401);
  expect((await anon.get('/api/v1/rooms')).status).toBe(401);
  expect((await anon.post('/mock/webhook', { business: { slug: c.slug } })).status).toBe(401);
  const empty = await c.admin.post('/api/admin/integration/simulate', { type: 'booking.cancelled' });
  expect(empty.data).toMatchObject({ httpStatus: 404, response: { error: 'Бронь не найдена' } });
});

test('[G5][UF-214] ключи Google недоступны: вход не удаётся, доступ не открывается', async () => {
  const google = await startFakeGoogle();
  await withServer(
    async ({ url }) => {
      const c = apiClient(url);
      expect((await google.signIn(c)).status).toBe(502);
      expect((await c.get('/api/me')).data.google.email).toBeNull();
      expect((await c.send('POST', '/auth/google/callback', 'id_token=x')).status).toBe(401); // без cookie начала входа
    },
    { env: { ...google.env, GOOGLE_CERTS_URL: `${google.env.GOOGLE_CERTS_URL}/net` } },
  );
  google.stop();
});

test('[N4][UF-1005] внутренняя ошибка: ответ 500 без подробностей, сервис продолжает работать', async () => {
  await withServer(async ({ url, log }, dbPath) => {
    const c = await makeStudio(url);
    const db = new DatabaseSync(dbPath);
    db.exec('ALTER TABLE promo_codes RENAME TO broken');
    const res = await c.admin.get('/api/admin');
    expect([res.status, res.data]).toEqual([500, { error: 'Внутренняя ошибка' }]);
    expect(log()).toContain('promo_codes'); // причина есть только в журнале сервера
    db.exec('ALTER TABLE broken RENAME TO promo_codes');
    db.close();
    expect((await c.admin.get('/api/admin')).status).toBe(200);
  });
});

test('[N4][UF-1006] испорченный HTTP-запрос не роняет сервис', async ({ app }) => {
  const { port } = new URL(app.url);
  const raw = (text) =>
    new Promise((resolve) => {
      const socket = createConnection(Number(port), '127.0.0.1', () => socket.end(text));
      let answer = '';
      socket.on('data', (d) => {
        answer += d;
      });
      socket.on('close', () => resolve(answer));
    });
  expect(await raw('GET //[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')).toMatch(/^HTTP\/1\.1 4\d\d/);
  expect(await raw('мусор\r\n\r\n')).toMatch(/^HTTP\/1\.1 400/);
  expect((await apiClient(app.url).get('/healthz')).status).toBe(200);
  expect((await apiClient(app.url).get('/favicon.ico')).status).toBe(204);
});

test('[N4][UF-1007] запуск на базе первой версии: брони на месте, работа продолжается', async () => {
  const future = Date.now() + 7 * 24 * HOUR;
  const at = future - (future % HOUR);
  await withServer(
    async ({ url }) => {
      const admin = apiClient(url);
      expect((await admin.post('/api/auth/login', { phone: '+79000000001', code: '0000' })).status).toBe(200);
      const { business, rooms, day } = (await admin.get('/api/admin')).data;
      expect([business.name, rooms.map((r) => r.name)]).toEqual(['Салон', ['Зал 1']]);
      expect(day.waiting).toEqual([]);
      const client = apiClient(url);
      await client.post('/api/auth/login', { phone: '+79000000002', code: '0000' });
      const list = (await client.get('/api/my/bookings')).data.bookings;
      expect(list.map((b) => [b.id, b.status, b.startsAt === at])).toEqual([[7, 'confirmed', true]]);
      expect((await client.post('/api/my/bookings/7/cancel')).status).toBe(200);
    },
    { prepare: (path) => firstVersion(path, at) },
  );
});

function firstVersion(path, at) {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES ('schema', '3');
    CREATE TABLE users (id INTEGER PRIMARY KEY, phone TEXT NOT NULL UNIQUE, first_name TEXT NOT NULL,
      last_name TEXT NOT NULL, google_sub TEXT, verified INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
      expires_at INTEGER NOT NULL);
    CREATE TABLE google_sessions (token_hash TEXT PRIMARY KEY, sub TEXT NOT NULL, email TEXT NOT NULL,
      expires_at INTEGER NOT NULL);`);
  db.exec(readFileSync('test/fixtures/schema-v3.sql', 'utf8'));
  db.prepare('UPDATE bookings SET starts_at = ?, cancelled_at = NULL WHERE id = 7').run(at);
  db.close();
}

test('[N4][UF-1008] незнакомая база: сервис не запускается и ничего в ней не меняет', async () => {
  const dir = tempDir();
  const dbPath = join(dir.path, 'x.db');
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES ('schema', '99')");
  db.exec('CREATE TABLE businesses (id INTEGER PRIMARY KEY)');
  await expect(startServer({ dbPath })).rejects.toThrow(/сервер не запустился/);
  expect(db.prepare('SELECT COUNT(*) AS n FROM sqlite_master WHERE type = ?').get('table').n).toBe(2);
  db.close();
  dir.remove();
});

test('[R5.4][UF-919] внешняя система выключена: причина видна в журнале, после её запуска событие доходит', async () => {
  const receiver = await startReceiver();
  const { port } = new URL(receiver.url);
  receiver.stop();
  await withServer(
    async ({ url }) => {
      const c = await makeStudio(url);
      await c.adminBook(12);
      const last = async () => (await c.admin.get('/api/admin/integration')).data.outbound[0];
      await expect.poll(async () => (await last()).result).toBe('ECONNREFUSED');
      const back = await startReceiver(Number(port));
      await expect.poll(async () => (await last()).status, { timeout: 15_000 }).toBe('delivered');
      expect(back.got).toHaveLength(1);
      back.stop();
    },
    { webhookUrl: receiver.url, env: { WEBHOOK_RETRY_MS: '100' } },
  );
});

test('[G4][UF-207] токен Google неправильного вида отклоняется', async () => {
  const google = await startFakeGoogle();
  await withServer(
    async ({ url }) => {
      for (const token of ['', 'x', 'a.b', 'a.b.c', 'e30.e30.e30']) {
        const c = apiClient(url);
        await c.get('/auth/google?next=/');
        const state = /gflow=([\w-]+)/.exec(c.cookie)[1];
        const body = new URLSearchParams({ id_token: token, state }).toString();
        const type = { 'content-type': 'application/x-www-form-urlencoded' };
        expect((await c.send('POST', '/auth/google/callback', body, type)).status, token).toBe(401);
        expect((await c.get('/api/me')).data.google.email).toBeNull();
      }
    },
    { env: google.env },
  );
  google.stop();
});
