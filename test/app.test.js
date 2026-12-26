import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';

import { dayStart, localTime, parseDate, plusWeeks } from '../public/time.js';
import { createApp } from '../src/app.js';
import { normalizePhone } from '../src/auth.js';
import { openDb as openDatabase } from '../src/db.js';
import { createGoogle } from '../src/google.js';
import * as bookings from '../src/modules/bookings.js';
import { createBusinesses } from '../src/modules/business.js';
import { nextAttemptAt } from '../src/modules/outbox.js';
import { calculate } from '../src/modules/pricing.js';
import { listRooms } from '../src/modules/rooms.js';
import { isSigned, signedHeaders } from '../src/modules/signature.js';
import { migrate } from '../src/schema.js';

const HOUR = 3_600_000;
const TZ = 'Europe/Moscow';
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const allDay = (from = 0, to = 1440) => Object.fromEntries(EVERY_DAY.map((d) => [d, [from, to]]));
const ROOM = { name: 'Зал', hours: allDay(), minMinutes: 60, price: 1000, rules: [], discounts: [] };

let db;
let app;
let seq = 1_000_000;
before(() => {
  db = openDatabase(':memory:');
  app = createApp(db);
});
after(() => db.close());

function client() {
  let cookie = '';
  return async (method, path, body) => {
    const res = await app.fetch(
      new Request(`http://localhost/api${path}`, {
        method,
        headers: { cookie, 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      }),
    );
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';', 1)[0];
    return { status: res.status, ...(await res.json()) };
  };
}
const person = () => ({ firstName: 'Анна', lastName: 'Иванова', phone: `+7900${seq++}`, code: '0000' });

/** Бизнес с одним залом и время завтра в полдень по Москве. */
async function studio(room = {}) {
  const admin = client();
  await admin('POST', '/auth/register', { ...person(), businessName: 'Студия', timezone: TZ });
  const { roomIds, error } = await admin('POST', '/admin/rooms', { ...ROOM, ...room });
  assert.equal(error, undefined);
  const { business } = await admin('GET', '/admin');
  const noon = dayStart(localTime(Date.now() + 24 * HOUR, TZ).date, TZ) + 12 * HOUR;
  const book = (patch) =>
    client()('POST', `/businesses/${business.slug}/bookings`, {
      ...person(),
      roomId: roomIds[0],
      startsAt: noon,
      minutes: 60,
      ...patch,
    });
  return { admin, slug: business.slug, roomId: roomIds[0], noon, book };
}

test('нормализация телефона', () => {
  for (const raw of ['+7 900 123-45-67', '8 (900) 123-45-67', '9001234567']) {
    assert.equal(normalizePhone(raw), '+79001234567');
  }
  for (const bad of ['', '123', 'abc', undefined, '+0000000000']) assert.throws(() => normalizePhone(bad));
});

// 15 января 2027 года: пятница
const friday = Date.UTC(2027, 0, 15, 14); // 17:00 в Москве
const evening = { days: [1, 2, 3, 4, 5], from: 1080, to: 1440, price: 2000 };
const price = (room, startsAt, minutes, extra = {}) =>
  calculate({ ...ROOM, ...room }, { startsAt, minutes, timezone: TZ, ...extra });

test('[R3.4] бронь через границу тарифов считается по частям', () => {
  const q = price({ rules: [evening] }, friday, 150); // 17:00–19:30: час по 1000 и полтора по 2000
  assert.deepEqual(
    q.segments.map((s) => [s.rate, (s.endsAt - s.startsAt) / HOUR, s.amount]),
    [
      [1000, 1, 1000],
      [2000, 1.5, 3000],
    ],
  );
  assert.equal(q.total, 4000);
});

test('[R3.2] цена зависит от дня недели и времени, полночь переключает день', () => {
  assert.equal(price({ rules: [evening] }, friday + 24 * HOUR, 120).total, 2000); // суббота: правило не действует
  const saturday = { days: [6], from: 0, to: 1440, price: 3000 };
  assert.equal(price({ rules: [evening, saturday] }, friday + 6 * HOUR, 120).total, 2000 + 3000); // 23:00–01:00
});

test('[R3.3][R6.1] скидка за длительность и промокод применяются по очереди, итог в целых рублях', () => {
  const discounts = [
    { minutes: 120, percent: 10 },
    { minutes: 240, percent: 20 },
  ];
  assert.equal(price({ discounts }, friday, 90).total, 1500);
  assert.equal(price({ discounts }, friday, 120).total, 1800);
  assert.equal(price({ discounts }, friday, 240).total, 3200);
  assert.equal(price({ discounts }, friday, 120, { promoPercent: 50 }).total, 900);
  assert.equal(price({ price: 333 }, friday, 90, { promoPercent: 10 }).total, 450); // 499,5 минус 10% = 449,55
});

test('[R1.4] закрытое время не считается и не продаётся', () => {
  const hours = { 5: [600, 1080] };
  assert.equal(price({ hours }, friday, 60).total, 1000); // 17:00–18:00, ровно до закрытия
  assert.throws(() => price({ hours }, friday, 90), /закрыт/);
  assert.throws(() => price({ hours }, friday + 24 * HOUR, 60), /закрыт/);
});

test('[R3.4] перевод часов: платится прошедшее время, серия держит местное время', () => {
  const zone = 'Europe/Berlin';
  const night = dayStart('2027-03-28', zone); // в 02:00 часы переводят на 03:00
  const q = calculate({ ...ROOM, price: 1000 }, { startsAt: night, minutes: 180, timezone: zone });
  assert.equal(q.total, 3000);
  assert.equal(localTime(night + 3 * HOUR, zone).minute, 240);
  const wednesday = dayStart('2027-03-24', zone) + 18 * HOUR;
  assert.equal(localTime(plusWeeks(wednesday, 1, zone), zone).minute, 1080);
  assert.equal(plusWeeks(wednesday, 1, zone) - wednesday, 7 * 24 * HOUR - HOUR);
});

test('даты: проверка и начало суток', () => {
  assert.equal(parseDate('2027-02-30'), null);
  for (const bad of [null, '', '2027-1-1', 'x']) assert.equal(parseDate(bad), null);
  assert.equal(new Date(dayStart('2027-01-15', TZ)).toISOString(), '2027-01-14T21:00:00.000Z');
  assert.equal(localTime(dayStart('2027-03-28', 'Asia/Beirut'), 'Asia/Beirut').minute, 60); // полуночи в этот день нет
});

test('[R2.6][A3] база сама отклоняет пересечение и чужой зал, даже если ошибётся код', async () => {
  const one = await studio();
  const two = await studio();
  assert.equal((await one.book()).status, 200);
  const row = db.prepare('SELECT * FROM bookings WHERE room_id = ?').get(one.roomId);
  const insert = (patch) => {
    const values = { ...row, ...patch };
    delete values.id;
    const names = Object.keys(values);
    return db
      .prepare(`INSERT INTO bookings (${names.join(',')}) VALUES (${names.map(() => '?').join(',')}) RETURNING id`)
      .get(...Object.values(values));
  };
  const at = (from, to) => ({ starts_at: one.noon + from * HOUR, ends_at: one.noon + to * HOUR });
  for (const range of [at(0, 1), at(-1, 0.5), at(0.5, 2), at(-1, 2), at(0.25, 0.5)]) {
    assert.throws(() => insert(range), /overlap/);
  }
  const next = insert(at(1, 2)); // встык можно
  assert.throws(() => db.prepare('UPDATE bookings SET starts_at = ? WHERE id = ?').run(one.noon, next.id), /overlap/);
  const cancelled = insert({ status: 'cancelled' });
  assert.throws(() => db.prepare("UPDATE bookings SET status = 'new' WHERE id = ?").run(cancelled.id), /overlap/);
  assert.throws(() => insert({ ...at(5, 6), room_id: two.roomId }), /FOREIGN KEY/);
});

test('[R5.4] подпись: время и тело защищены от подмены и повтора', () => {
  const now = 1_800_000_000_000;
  const headers = new Headers(signedHeaders('{"a":1}', 'ключ', now));
  assert.ok(isSigned('{"a":1}', headers, 'ключ', now + 4 * 60_000));
  assert.ok(!isSigned('{"a":1}', headers, 'ключ', now + 6 * 60_000));
  assert.ok(!isSigned('{"a":2}', headers, 'ключ', now));
  assert.ok(!isSigned('{"a":1}', headers, 'другой', now));
  headers.set('x-webhook-timestamp', String(now + 1));
  assert.ok(!isSigned('{"a":1}', headers, 'ключ', now));
  assert.ok(!isSigned('{"a":1}', new Headers(), 'ключ', now));
});

test('[N4] запись на приём из версии 3 становится арендой без потери данных', () => {
  const old = openDatabase(':memory:');
  // Возвращаем базу к виду версии 3, которая работала на живом сайте.
  old.exec(`DROP TABLE inbound_events; DROP TABLE webhook_events; DROP TABLE bookings; DROP TABLE promo_codes;
    DROP TABLE rooms; DROP TABLE locations; DROP TABLE business_admins; DROP TABLE businesses;
    ALTER TABLE google_sessions DROP COLUMN picture; UPDATE meta SET value = '3'`);
  old.exec(readFileSync('test/fixtures/schema-v3.sql', 'utf8'));
  old.exec(`INSERT INTO bookings (id, calendar_id, client_id, first_name, last_name, starts_at, seat, created_at)
    VALUES (9, 1, 2, 'Иван', 'Смирнов', 1000, 2, 5)`); // второе место группы на то же время
  migrate(old);
  migrate(old); // повторный запуск безопасен
  const all = (sql) =>
    old
      .prepare(sql)
      .all()
      .map((row) => ({ ...row }));
  assert.deepEqual(all('SELECT id, owner_id, slug, name, timezone FROM businesses'), [
    { id: 1, owner_id: 1, slug: 'first', name: 'Салон', timezone: TZ },
  ]);
  assert.deepEqual(all('SELECT name, hours, min_minutes FROM rooms'), [
    { name: 'Зал 1', hours: '{"1":[600,660]}', min_minutes: 60 },
    { name: 'Зал 2', hours: '{"1":[600,660]}', min_minutes: 60 },
  ]);
  assert.deepEqual(all('SELECT id, room_id, client_id, starts_at, ends_at, status, source FROM bookings ORDER BY id'), [
    { id: 7, room_id: 1, client_id: 2, starts_at: 900, ends_at: 3_600_900, status: 'cancelled', source: 'admin' },
    { id: 8, room_id: 1, client_id: 1, starts_at: 1000, ends_at: 3_601_000, status: 'confirmed', source: 'client' },
    { id: 9, room_id: 2, client_id: 2, starts_at: 1000, ends_at: 3_601_000, status: 'confirmed', source: 'client' },
  ]);
  assert.equal(all('SELECT * FROM business_admins').length, 2);
  assert.deepEqual(all('SELECT id, business_id, type, status FROM webhook_events'), [
    { id: 'e1', business_id: 1, type: 'booking.created', status: 'pending' },
  ]);
  assert.deepEqual(all('PRAGMA foreign_key_check'), []);
  assert.equal(all("SELECT name FROM sqlite_master WHERE name LIKE 'old_%' OR name LIKE 'calendar%'").length, 0);
  // Обновлённая база устроена так же, как новая.
  const shape = (d) =>
    d
      .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map(({ type, name, sql }) => [type, name, sql.replaceAll(/\s+|"/g, ' ')])
      .filter(([, name]) => !['google_sessions', 'users'].includes(name));
  assert.deepEqual(shape(old), shape(db));

  old.exec("UPDATE meta SET value = '99'");
  assert.throws(() => migrate(old), /другой версией/);
  old.close();
});

test('[N4][R6.5] адреса из версии 6 становятся отдельным списком, брони и залы целы', async () => {
  const old = openDatabase(':memory:');
  const oldApp = createApp(old);
  const call = (path, body) =>
    oldApp.fetch(
      new Request(`http://localhost/api${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  for (const phone of ['+79000000031', '+79000000032']) {
    await call('/auth/register', { ...person(), phone, businessName: 'Студия' });
  }
  // Возвращаем таблицу залов к виду версии 6, которая работала на живом сайте.
  old.exec(`DROP TRIGGER own_location_insert; DROP TRIGGER own_location_update; DROP INDEX ix_room_location;
    ALTER TABLE rooms DROP COLUMN location_id; DROP TABLE locations;
    ALTER TABLE rooms ADD COLUMN location TEXT NOT NULL DEFAULT ''; UPDATE meta SET value = '6'`);
  const add = old.prepare(
    "INSERT INTO rooms (business_id, name, hours, min_minutes, price, location) VALUES (?,?,'{}',60,100,?)",
  );
  for (const [business, name, address] of [
    [1, 'А', 'Арбат, 10'],
    [1, 'Б', 'Арбат, 10'],
    [1, 'В', ''],
    [2, 'Г', 'Арбат, 10'],
  ]) {
    add.run(business, name, address);
  }
  old.exec(`INSERT INTO bookings (business_id, room_id, client_id, first_name, last_name, starts_at, ends_at, status, price,
    quote, source, created_at) VALUES (1, 1, 1, 'А', 'Б', 1, 2, 'new', 5, '{}', 'client', 1)`);
  migrate(old);
  migrate(old);
  assert.deepEqual(
    listRooms(old, 1).map((r) => [r.name, r.location, r.price]),
    [
      ['В', '', 100],
      ['А', 'Арбат, 10', 100],
      ['Б', 'Арбат, 10', 100],
    ],
  );
  assert.equal(listRooms(old, 2)[0].location, 'Арбат, 10');
  assert.equal(old.prepare('SELECT COUNT(*) AS n FROM locations').get().n, 2); // у каждой компании свой адрес
  assert.equal(old.prepare('SELECT COUNT(*) AS n FROM bookings').get().n, 1);
  assert.equal(old.prepare('PRAGMA foreign_key_check').all().length, 0);
  // зал нельзя отнести к адресу другой компании даже в обход кода
  const foreign = old.prepare('SELECT id FROM locations WHERE business_id = 2').get().id;
  assert.throws(() => old.prepare('UPDATE rooms SET location_id = ? WHERE id = 1').run(foreign), /foreign location/);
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
  const business = { id: 1, timezone: TZ };
  createBusinesses(spy).managedBy(1);
  listRooms(spy, 1);
  bookings.bookingsBetween(spy, 1, 0, 1);
  bookings.waiting(spy, 1, 0);
  bookings.clientBookings(spy, 1);
  bookings.freeDates(spy, business, { date: '2027-01-15', days: 7, now: 0 });
  nextAttemptAt(spy);
  createGoogle(spy, { required: true, publicUrl: '' }).lastPhone({ sub: 'x' });
  assert.equal(plans.length, 9);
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

test('[A1] новый модуль узнаёт о бронях из событий, а сбой в нём отменяет всю операцию', async () => {
  const { book, roomId } = await studio();
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM bookings WHERE room_id = ?').get(roomId).n;
  const seen = [];
  const row = db.prepare('SELECT * FROM businesses ORDER BY id DESC').get();
  const user = db.prepare('SELECT * FROM users LIMIT 1').get();
  const request = {
    roomId,
    startsAt: dayStart(localTime(Date.now() + 48 * HOUR, TZ).date, TZ),
    minutes: 60,
    now: Date.now(),
    source: 'admin',
    resolveClient: () => ({ user, firstName: 'А', lastName: 'Б' }),
  };
  bookings.createBooking(db, (type, b, context) => seen.push([type, b.price, context.source]), row, request);
  assert.deepEqual(seen, [['booking.created', 1000, 'admin']]);
  const broken = () => {
    throw new Error('сбой модуля');
  };
  assert.throws(() => bookings.createBooking(db, broken, row, { ...request, startsAt: request.startsAt + HOUR }));
  assert.equal(count(), 1);
  assert.equal((await book()).status, 200);
});
