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
-- Календарь администратора. Один человек (телефон) может быть и администратором, и клиентом.
CREATE TABLE IF NOT EXISTS calendars (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  slug TEXT NOT NULL UNIQUE,
  business_name TEXT,
  timezone TEXT NOT NULL,
  days TEXT NOT NULL DEFAULT '[]',    -- ISO-дни недели, 1 = понедельник
  hours TEXT NOT NULL DEFAULT '[]',   -- часы начала записи, 0..23
  format TEXT NOT NULL DEFAULT 'individual' CHECK (format IN ('individual','group')),
  capacity INTEGER NOT NULL DEFAULT 1 CHECK (capacity >= 1),
  configured INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0  -- растёт при каждом сохранении: защита от потерянных правок
);
-- Все администраторы календаря, включая владельца.
CREATE TABLE IF NOT EXISTS calendar_admins (
  calendar_id INTEGER NOT NULL REFERENCES calendars(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  PRIMARY KEY (calendar_id, user_id)
);
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY,
  calendar_id INTEGER NOT NULL REFERENCES calendars(id),
  client_id INTEGER NOT NULL REFERENCES users(id),
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  starts_at INTEGER NOT NULL,         -- UTC, мс
  seat INTEGER NOT NULL,              -- номер места в слоте
  created_by INTEGER REFERENCES users(id), -- администратор; NULL, если клиент записался сам
  created_at INTEGER NOT NULL,
  cancelled_at INTEGER
);
-- Второй рубеж защиты: даже при ошибке в коде БД не даст занять одно место дважды.
CREATE UNIQUE INDEX IF NOT EXISTS uq_seat
  ON bookings(calendar_id, starts_at, seat) WHERE cancelled_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_client_slot
  ON bookings(calendar_id, starts_at, client_id) WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_admin ON calendar_admins(user_id);
CREATE INDEX IF NOT EXISTS ix_google ON users(google_sub);
CREATE INDEX IF NOT EXISTS ix_owner ON calendars(owner_id);
CREATE INDEX IF NOT EXISTS ix_client ON bookings(client_id, starts_at);
-- Transactional outbox: событие пишется в одной транзакции с записью.
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES bookings(id),
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_result TEXT
);
CREATE INDEX IF NOT EXISTS ix_event_booking ON webhook_events(booking_id);
CREATE INDEX IF NOT EXISTS ix_events_due ON webhook_events(status, next_attempt_at);
`;

const VERSION = '5';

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
 * Как перевести базу предыдущей версии на следующую без потери данных. @type {Record<string, (db: Db) => void>}
 */
const UPGRADES = {
  3: (db) => db.exec('ALTER TABLE google_sessions ADD COLUMN picture TEXT'),
  4: allowSeveralCalendars,
};

/**
 * Создаёт таблицы, обновляет базу прежней версии и не запускает сервис на незнакомой.
 * @param {Db} db
 */
export function migrate(db) {
  db.transaction(() => {
    const has = (name) => db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
    const readVersion = () => db.prepare("SELECT value FROM meta WHERE key = 'schema'").get()?.value;
    if (has('calendars')) {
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
