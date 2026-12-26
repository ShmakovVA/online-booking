import { randomBytes } from 'node:crypto';

/**
 * Минимальный интерфейс базы, общий для Node.js и Cloudflare Durable Object.
 * @typedef {object} Db
 * @property {(sql: string) => { get(...p: any[]): any, all(...p: any[]): any[], run(...p: any[]): { changes: number } }} prepare
 * @property {(sql: string) => void} exec
 * @property {<T>(fn: () => T) => T} transaction атомарно и с исключительной записью
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  phone TEXT NOT NULL UNIQUE,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  google_sub TEXT, -- аккаунт Google, который первым подтвердил номер
  verified INTEGER NOT NULL DEFAULT 0, -- 0: номер внёс администратор, владелец ещё не входил
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS google_sessions (
  token_hash TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  picture TEXT
);
-- Бизнес: граница, которую не пересекают данные разных компаний.
CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  timezone TEXT NOT NULL,
  webhook_url TEXT,                   -- NULL: общий адрес сервиса или встроенная имитация
  webhook_secret TEXT NOT NULL,       -- подпись событий в обе стороны
  api_key_hash TEXT UNIQUE
);
-- Все администраторы бизнеса, включая владельца.
CREATE TABLE IF NOT EXISTS business_admins (
  business_id INTEGER NOT NULL REFERENCES businesses(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  PRIMARY KEY (business_id, user_id)
);
-- Адрес, по которому находятся залы. Переименование сразу видно у всех его залов.
CREATE TABLE IF NOT EXISTS locations (
  id INTEGER PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL,
  UNIQUE (business_id, name)
);
CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL,
  hours TEXT NOT NULL,                -- {"1":[540,1320]}: день недели и минуты от полуночи
  min_minutes INTEGER NOT NULL,
  price INTEGER NOT NULL,             -- рублей за час, если не подошло ни одно правило
  rules TEXT NOT NULL DEFAULT '[]',   -- [{days,from,to,price}], не пересекаются
  discounts TEXT NOT NULL DEFAULT '[]', -- [{minutes,percent}] за длительность
  active INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 0, -- растёт при каждом сохранении: защита от потерянных правок
  location_id INTEGER REFERENCES locations(id), -- NULL: адрес не указан
  UNIQUE (id, business_id)
);
CREATE TABLE IF NOT EXISTS promo_codes (
  business_id INTEGER NOT NULL REFERENCES businesses(id),
  code TEXT NOT NULL,
  percent INTEGER NOT NULL CHECK (percent BETWEEN 1 AND 100),
  max_uses INTEGER,
  PRIMARY KEY (business_id, code)
);
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY,
  business_id INTEGER NOT NULL,
  room_id INTEGER NOT NULL,
  client_id INTEGER NOT NULL REFERENCES users(id),
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  starts_at INTEGER NOT NULL,         -- UTC, мс
  ends_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('new','confirmed','completed','no_show','cancelled')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid','refunded')),
  price INTEGER NOT NULL,             -- цена на момент брони, новый тариф её не меняет
  quote TEXT NOT NULL,                -- из каких частей сложилась цена
  promo TEXT,
  comment TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,               -- client, admin, api
  created_by INTEGER REFERENCES users(id),
  series_id TEXT,
  external_id TEXT,                   -- номер во внешней системе: повтор запроса не создаёт дубль
  created_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK (ends_at > starts_at),
  FOREIGN KEY (room_id, business_id) REFERENCES rooms(id, business_id) -- бронь не может попасть в чужой зал
);
-- Зал нельзя отнести к адресу другой компании.
CREATE TRIGGER IF NOT EXISTS own_location_insert BEFORE INSERT ON rooms WHEN NEW.location_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'foreign location') WHERE NOT EXISTS (
    SELECT 1 FROM locations WHERE id = NEW.location_id AND business_id = NEW.business_id);
END;
CREATE TRIGGER IF NOT EXISTS own_location_update BEFORE UPDATE OF location_id ON rooms WHEN NEW.location_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'foreign location') WHERE NOT EXISTS (
    SELECT 1 FROM locations WHERE id = NEW.location_id AND business_id = NEW.business_id);
END;
-- Второй рубеж защиты: даже при ошибке в коде база не примет пересекающиеся брони одного зала.
-- Бронь не длиннее суток, поэтому проверяется только соседний отрезок, а не вся история зала.
CREATE TRIGGER IF NOT EXISTS no_overlap_insert BEFORE INSERT ON bookings WHEN NEW.status <> 'cancelled'
BEGIN
  SELECT RAISE(ABORT, 'overlap') WHERE EXISTS (
    SELECT 1 FROM bookings WHERE room_id = NEW.room_id AND status <> 'cancelled'
      AND starts_at < NEW.ends_at AND starts_at > NEW.starts_at - 86400000 AND ends_at > NEW.starts_at);
END;
CREATE TRIGGER IF NOT EXISTS no_overlap_update BEFORE UPDATE OF room_id, starts_at, ends_at, status ON bookings
WHEN NEW.status <> 'cancelled'
BEGIN
  SELECT RAISE(ABORT, 'overlap') WHERE EXISTS (
    SELECT 1 FROM bookings WHERE room_id = NEW.room_id AND status <> 'cancelled' AND id <> NEW.id
      AND starts_at < NEW.ends_at AND starts_at > NEW.starts_at - 86400000 AND ends_at > NEW.starts_at);
END;
CREATE UNIQUE INDEX IF NOT EXISTS uq_external ON bookings(business_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_room_time ON bookings(room_id, starts_at) WHERE status <> 'cancelled';
CREATE INDEX IF NOT EXISTS ix_business_time ON bookings(business_id, starts_at);
CREATE INDEX IF NOT EXISTS ix_client ON bookings(client_id, starts_at);
CREATE INDEX IF NOT EXISTS ix_promo ON bookings(business_id, promo) WHERE promo IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_series ON bookings(series_id) WHERE series_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_admin ON business_admins(user_id);
CREATE INDEX IF NOT EXISTS ix_google ON users(google_sub);
CREATE INDEX IF NOT EXISTS ix_owner ON businesses(owner_id);
CREATE INDEX IF NOT EXISTS ix_room ON rooms(business_id);
CREATE INDEX IF NOT EXISTS ix_room_location ON rooms(location_id);
-- Исходящие события (transactional outbox): пишутся в одной транзакции с изменением брони.
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id),
  booking_id INTEGER NOT NULL REFERENCES bookings(id),
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_result TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_event_booking ON webhook_events(booking_id);
CREATE INDEX IF NOT EXISTS ix_event_business ON webhook_events(business_id, created_at);
CREATE INDEX IF NOT EXISTS ix_events_due ON webhook_events(status, next_attempt_at);
-- Входящие события: ответ хранится, чтобы повтор получил его же и ничего не изменил.
CREATE TABLE IF NOT EXISTS inbound_events (
  business_id INTEGER NOT NULL REFERENCES businesses(id),
  id TEXT NOT NULL,
  type TEXT NOT NULL,
  booking_id INTEGER,
  body_hash TEXT NOT NULL,
  http_status INTEGER NOT NULL,
  response TEXT NOT NULL,
  repeats INTEGER NOT NULL DEFAULT 0,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (business_id, id)
);
CREATE INDEX IF NOT EXISTS ix_inbound ON inbound_events(business_id, received_at);
`;

const VERSION = '7';

/**
 * SQLite не умеет снимать UNIQUE со столбца, а удалить таблицу, на которую ссылаются, нельзя.
 * Поэтому календари и зависимые от них таблицы пересобираются вместе, со всеми строками.
 * @param {Db} db
 */
function allowSeveralCalendars(db) {
  const tables = ['calendars', 'calendar_admins', 'bookings', 'webhook_events']; // от родителей к потомкам
  for (const table of tables) {
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    const next = sql
      .replace(`CREATE TABLE ${table}`, () => `CREATE TABLE ${table}_next`)
      .replaceAll(/REFERENCES (calendars|bookings)\b/g, 'REFERENCES $1_next')
      .replace('owner_id INTEGER NOT NULL UNIQUE', 'owner_id INTEGER NOT NULL');
    db.exec(next);
    db.exec(`INSERT INTO ${table}_next SELECT * FROM ${table} ORDER BY rowid`);
  }
  for (const table of tables.toReversed()) db.exec(`DROP TABLE ${table}`);
  for (const table of tables) db.exec(`ALTER TABLE ${table}_next RENAME TO ${table}`);
  // Индексы удалены вместе с таблицами, их заново создаст SCHEMA.
}

/**
 * Запись на приём становится арендой залов. Календарь превращается в бизнес, а каждое место группы в отдельный
 * зал: так ни одна прежняя запись не теряется и не пересекается с другой.
 * @param {Db} db
 */
function calendarsToRooms(db) {
  const indexes = ['ix_admin', 'ix_google', 'ix_owner', 'ix_client', 'ix_event_booking', 'ix_events_due'];
  for (const index of indexes) db.exec(`DROP INDEX IF EXISTS ${index}`);
  db.exec('ALTER TABLE bookings RENAME TO old_bookings');
  db.exec('ALTER TABLE webhook_events RENAME TO old_webhook_events');
  db.exec(SCHEMA);
  const addRoom = db.prepare(
    'INSERT INTO rooms (business_id, name, hours, min_minutes, price) VALUES (?,?,?,60,0) RETURNING id',
  );
  const calendars = db
    .prepare('SELECT c.*, u.first_name, u.last_name FROM calendars c JOIN users u ON u.id = c.owner_id ORDER BY c.id')
    .all();
  for (const c of calendars) {
    db.prepare('INSERT INTO businesses (id, owner_id, slug, name, timezone, webhook_secret) VALUES (?,?,?,?,?,?)').run(
      c.id,
      c.owner_id,
      c.slug,
      c.business_name || `${c.first_name} ${c.last_name}`,
      c.timezone,
      randomBytes(24).toString('base64url'),
    );
    if (!c.configured) continue;
    const list = JSON.parse(c.hours);
    const range = [Math.min(...list) * 60, (Math.max(...list) + 1) * 60];
    const hours = JSON.stringify(Object.fromEntries(JSON.parse(c.days).map((day) => [day, range])));
    const { seats } = db.prepare('SELECT MAX(seat) AS seats FROM old_bookings WHERE calendar_id = ?').get(c.id);
    for (let seat = 1; seat <= (seats ?? 1); seat++) {
      const room = addRoom.get(c.id, `Зал ${seat}`, hours);
      db.prepare(
        `INSERT INTO bookings (id, business_id, room_id, client_id, first_name, last_name, starts_at, ends_at,
           status, price, quote, source, created_by, created_at)
         SELECT id, calendar_id, ?, client_id, first_name, last_name, starts_at, starts_at + 3600000,
           CASE WHEN cancelled_at IS NULL THEN 'confirmed' ELSE 'cancelled' END, 0, '{}',
           CASE WHEN created_by IS NULL THEN 'client' ELSE 'admin' END, created_by, created_at
         FROM old_bookings WHERE calendar_id = ? AND seat = ?`,
      ).run(room.id, c.id, seat);
    }
  }
  db.exec('INSERT INTO business_admins SELECT calendar_id, user_id, first_name, last_name FROM calendar_admins');
  db.exec(`INSERT INTO webhook_events
    SELECT w.id, b.calendar_id, w.booking_id, 'booking.created', w.payload, w.status, w.attempts, w.next_attempt_at,
      w.last_result, b.created_at
    FROM old_webhook_events w JOIN old_bookings b ON b.id = w.booking_id ORDER BY w.rowid`);
  for (const table of ['old_webhook_events', 'old_bookings', 'calendar_admins', 'calendars']) {
    db.exec(`DROP TABLE ${table}`);
  }
}

/**
 * Адрес был текстом у каждого зала, теперь это отдельная запись. База старше версии 6 приходит сюда уже с новыми
 * таблицами: их создал предыдущий шаг.
 * @param {Db} db
 */
function addressesToTable(db) {
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'rooms'").get();
  if (!sql.includes('location TEXT')) return;
  db.exec(/CREATE TABLE IF NOT EXISTS locations \([^;]+;/.exec(SCHEMA)[0]);
  db.exec(
    "INSERT INTO locations (business_id, name) SELECT DISTINCT business_id, location FROM rooms WHERE location <> ''",
  );
  db.exec('ALTER TABLE rooms ADD COLUMN location_id INTEGER REFERENCES locations(id)');
  db.exec(`UPDATE rooms SET location_id =
    (SELECT id FROM locations l WHERE l.business_id = rooms.business_id AND l.name = rooms.location)`);
  db.exec('ALTER TABLE rooms DROP COLUMN location');
}

/**
 * Как перевести базу предыдущей версии на следующую без потери данных. @type {Record<string, (db: Db) => void>}
 */
const UPGRADES = {
  3: (db) => db.exec('ALTER TABLE google_sessions ADD COLUMN picture TEXT'),
  4: allowSeveralCalendars,
  5: calendarsToRooms,
  6: addressesToTable,
};

/**
 * Создаёт таблицы, обновляет базу прежней версии и не запускает сервис на незнакомой.
 * @param {Db} db
 */
export function migrate(db) {
  db.transaction(() => {
    const has = (name) => db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
    const readVersion = () => db.prepare("SELECT value FROM meta WHERE key = 'schema'").get()?.value;
    if (has('calendars') || has('businesses')) {
      let version = has('meta') && readVersion();
      while (version !== VERSION) {
        const upgrade = UPGRADES[version];
        if (!upgrade) throw new Error('База создана другой версией прототипа. Удалите её и запустите сервис снова.');
        upgrade(db);
        version = String(Number(version) + 1);
        db.prepare("UPDATE meta SET value = ? WHERE key = 'schema'").run(version);
      }
    }
    db.exec(SCHEMA);
    db.prepare("INSERT INTO meta VALUES ('schema', ?) ON CONFLICT DO NOTHING").run(VERSION);
  });
}
