import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { createApp } from '../src/app.js';
import { normalizePhone } from '../src/auth.js';
import { adminCalendars, availableSlots, calendarBookings, clientBookings } from '../src/booking.js';
import { openDb as openDatabase } from '../src/db.js';
import { createGoogle } from '../src/google.js';
import { migrate } from '../src/schema.js';
import { generateSlots } from '../src/time.js';
import { deliverDue, nextAttemptAt, validSignature } from '../src/webhook.js';

let db,
  app,
  seq = 1_000_000;
before(async () => {
  db = openDatabase(':memory:');
  app = createApp(db, { webhookSecret: 's' });
});
after(() => db.close());

function client(origin) {
  let cookie = '';
  return async (method, path, body) => {
    const request = new Request((origin ?? 'http://localhost') + '/api' + path, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const res = origin ? await fetch(request) : await app.fetch(request);
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';', 1)[0];
    return { status: res.status, ...(await res.json()) };
  };
}
const newPhone = () => `+7900${seq++}`;
const person = () => ({ firstName: 'Анна', lastName: 'Иванова', phone: newPhone(), code: '0000' });
const everyDay = { days: [1, 2, 3, 4, 5, 6, 7], hours: [10, 11, 12], timezone: 'Europe/Moscow' };

async function newCalendar(settings, origin) {
  const admin = client(origin);
  assert.equal((await admin('POST', '/auth/register', { ...person(), timezone: 'Europe/Moscow' })).status, 200);
  assert.equal((await admin('PUT', '/admin/schedule', { ...everyDay, ...settings, version: 0 })).status, 200);
  const { calendar } = await admin('GET', '/admin');
  const { slots } = await client(origin)('GET', `/calendars/${calendar.slug}`);
  return { admin, slug: calendar.slug, slots, startsAt: slots.at(-1).startsAt };
}
const free = async (slug, startsAt) =>
  (await client()('GET', `/calendars/${slug}`)).slots.find((s) => s.startsAt === startsAt).free;

test('телефон приводится к одному виду', () => {
  for (const p of ['89001234567', '+7 (900) 123-45-67', '9001234567']) assert.equal(normalizePhone(p), '+79001234567');
  assert.equal(normalizePhone('+66 81 234 5678'), '+66812345678');
  assert.throws(() => normalizePhone('123'));
});

test('неверный код и пустое имя отклоняются', async () => {
  assert.equal((await client()('POST', '/auth/register', { ...person(), code: '1111' })).status, 401);
  assert.equal((await client()('POST', '/auth/register', { ...person(), firstName: ' ' })).status, 400);
  assert.equal((await client()('GET', '/admin')).status, 401);
});

test('ссылка не работает, пока расписание не настроено', async () => {
  const admin = client();
  await admin('POST', '/auth/register', person());
  const { calendar } = await admin('GET', '/admin');
  assert.equal((await client()('GET', `/calendars/${calendar.slug}`)).status, 404);
});

test('индивидуальный формат: запись, отказ второму, отмена освобождает место', async () => {
  const { slug, startsAt } = await newCalendar({ format: 'individual' });
  const first = client();
  const second = client();
  const booked = await first('POST', `/calendars/${slug}/bookings`, { ...person(), startsAt });
  assert.equal(booked.status, 200);
  assert.equal((await second('POST', `/calendars/${slug}/bookings`, { ...person(), startsAt })).status, 409);
  assert.equal(await free(slug, startsAt), 0);

  const stranger = client();
  await stranger('POST', '/auth/register', person());
  assert.equal((await stranger('POST', `/my/bookings/${booked.bookingId}/cancel`, {})).status, 404);

  assert.equal((await first('POST', `/my/bookings/${booked.bookingId}/cancel`, {})).status, 200);
  assert.equal(await free(slug, startsAt), 1);
  assert.equal((await second('POST', `/calendars/${slug}/bookings`, { ...person(), startsAt })).status, 200);
});

test('клиент видит записи к разным администраторам и не может записаться дважды', async () => {
  const a = await newCalendar({ format: 'group', capacity: 5 });
  const b = await newCalendar({ format: 'individual' });
  const c = client();
  const p = person();
  assert.equal((await c('POST', `/calendars/${a.slug}/bookings`, { ...p, startsAt: a.startsAt })).status, 200);
  assert.equal(
    (await c('POST', `/calendars/${b.slug}/bookings`, { ...p, code: undefined, startsAt: b.startsAt })).status,
    200,
  );
  assert.equal((await c('POST', `/calendars/${a.slug}/bookings`, { ...p, startsAt: a.startsAt })).status, 409);
  const { bookings } = await c('GET', '/my/bookings');
  assert.deepEqual(new Set(bookings.map((x) => x.slug)), new Set([a.slug, b.slug]));
});

test('нельзя записаться вне расписания', async () => {
  const { slug, startsAt } = await newCalendar({ format: 'individual' });
  for (const bad of [startsAt + 1, startsAt + 7 * 3_600_000, Date.now() - 1000, null, 'x']) {
    assert.equal((await client()('POST', `/calendars/${slug}/bookings`, { ...person(), startsAt: bad })).status, 409);
  }
});

test('уменьшение вместимости сохраняет записи и закрывает слот', async () => {
  const { admin, slug, startsAt } = await newCalendar({ format: 'group', capacity: 3 });
  for (let index = 0; index < 2; index++) {
    await client()('POST', `/calendars/${slug}/bookings`, { ...person(), startsAt });
  }
  await admin('PUT', '/admin/schedule', { ...everyDay, format: 'individual', version: 1 });
  assert.equal(await free(slug, startsAt), 0);
  assert.equal((await admin('GET', '/admin')).bookings.length, 2);
});

test('слоты учитывают пояс и перевод часов', () => {
  const cal = { timezone: 'Europe/Berlin', days: [7], hours: [2, 10] };
  // 29 марта 2026: в Берлине 02:00 не существует, 10:00 — уже летнее время (UTC+2)
  const slots = generateSlots(cal, Date.UTC(2026, 2, 28, 12), 2);
  assert.deepEqual(
    slots.map((s) => new Date(s).toISOString()),
    ['2026-03-29T08:00:00.000Z'],
  );
});

test('webhook подписан и повторяется после ошибки', async () => {
  db.exec("UPDATE webhook_events SET status = 'delivered'");
  const got = [];
  const receiver = createServer(async (request, res) => {
    let body = '';
    for await (const x of request) body += x;
    got.push({ body, headers: request.headers });
    res.writeHead(got.length === 1 ? 500 : 200).end();
  });
  await new Promise((r) => receiver.listen(0, r));
  const options = { url: `http://127.0.0.1:${receiver.address().port}`, secret: 's', retryBaseMs: 0 };
  const { slug, startsAt } = await newCalendar({ format: 'individual' });
  const p = person();
  await client()('POST', `/calendars/${slug}/bookings`, { ...p, startsAt });

  await deliverDue(db, options);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM webhook_events WHERE status='pending'").get().n, 1);
  await deliverDue(db, options);
  await deliverDue(db, options);
  receiver.close();
  receiver.closeAllConnections();

  assert.equal(got.length, 2);
  assert.equal(got[0].headers['x-webhook-id'], got[1].headers['x-webhook-id']);
  assert.ok(validSignature(got[1].body, got[1].headers['x-webhook-signature'], 's'));
  const event = JSON.parse(got[1].body);
  assert.equal(event.type, 'booking.created');
  assert.equal(event.data.client.phone, p.phone);
  assert.equal(event.data.startsAt, new Date(startsAt).toISOString());
});

test('два процесса на одной БД: 40 одновременных запросов на 5 мест', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'booking-'));
  const ports = [18_411, 18_412];
  const procs = [];
  try {
    for (const port of ports) {
      const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
        env: { ...process.env, PORT: port, DB_PATH: join(dir, 'x.db') },
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      procs.push(proc);
      await new Promise((ok, fail) => {
        proc.stdout.once('data', ok);
        proc.once('exit', () => fail(new Error('не запустился')));
      });
    }
    const origins = ports.map((p) => `http://127.0.0.1:${p}`);
    const { admin, slug, startsAt } = await newCalendar({ format: 'group', capacity: 5 }, origins[0]);
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        client(origins[index % 2])('POST', `/calendars/${slug}/bookings`, { ...person(), startsAt }),
      ),
    );
    assert.equal(results.filter((r) => r.status === 200).length, 5);
    assert.equal(results.filter((r) => r.status === 409).length, 35);
    assert.equal((await admin('GET', '/admin')).bookings.length, 5);
  } finally {
    await Promise.all(
      procs.map(
        (p) =>
          new Promise((r) => {
            p.once('exit', r);
            p.kill();
          }),
      ),
    );
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[N4] база прежней версии обновляется без потери данных, незнакомая отклоняется', () => {
  const old = openDatabase(':memory:');
  // Возвращаем базу к виду версии 3, которая работала на живом сайте.
  old.exec('DROP TABLE webhook_events; DROP TABLE bookings; DROP TABLE calendar_admins; DROP TABLE calendars');
  old.exec("ALTER TABLE google_sessions DROP COLUMN picture; UPDATE meta SET value = '3'");
  old.exec(readFileSync('test/fixtures/schema-v3.sql', 'utf8'));
  const tables = ['users', 'calendars', 'calendar_admins', 'bookings', 'webhook_events'];
  const dump = () =>
    tables.map((t) =>
      old
        .prepare(`SELECT * FROM ${t}`)
        .all()
        .map((row) => ({ ...row })),
    );
  const original = dump();
  assert.ok(original.every((rows) => rows.length > 0));
  migrate(old);
  migrate(old); // повторный запуск безопасен
  assert.deepEqual(dump(), original);
  assert.deepEqual(old.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(old.prepare("SELECT value FROM meta WHERE key = 'schema'").get().value, '5');

  const add = (sql) => () => old.exec(sql);
  add("INSERT INTO calendars (owner_id, slug, timezone) VALUES (1, 'second', 'UTC')")(); // теперь можно
  assert.throws(add("INSERT INTO calendar_admins VALUES (99, 1, 'A', 'B')"), /FOREIGN KEY/);
  const booking = 'INSERT INTO bookings (calendar_id, client_id, first_name, last_name, starts_at, seat, created_at)';
  assert.throws(add(`${booking} VALUES (1, 2, 'A', 'B', 1000, 1, 1)`), /UNIQUE/); // защита мест на месте

  old.exec("UPDATE meta SET value = '99'");
  assert.throws(() => migrate(old), /другой версией/);
  old.close();
});

test('[P1] частые запросы идут по индексам и не перебирают таблицы целиком', () => {
  const real = openDatabase(':memory:');
  const plans = [];
  const spy = {
    ...real,
    prepare: (sql) => {
      if (/^\s*SELECT/i.test(sql)) plans.push([sql, real.prepare(`EXPLAIN QUERY PLAN ${sql}`)]);
      return real.prepare(sql);
    },
  };
  adminCalendars(spy, 1);
  calendarBookings(spy, 1, 0);
  availableSlots(spy, { id: 1, days: [1], hours: [1], capacity: 1, timezone: 'UTC' }, 0);
  clientBookings(spy, 1);
  nextAttemptAt(spy);
  createGoogle(spy, { required: true, publicUrl: '' }).lastPhone({ sub: 'x' });
  assert.equal(plans.length, 6);
  for (const [sql, plan] of plans) {
    const count = sql.split('?').length - 1;
    const steps = plan.all(...Array.from({ length: count }, () => 1)).map((row) => row.detail);
    assert.ok(
      steps.every((step) => !step.startsWith('SCAN')),
      `${sql}\n${steps.join('\n')}`,
    );
  }
  real.close();
});
