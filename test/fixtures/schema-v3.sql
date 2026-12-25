-- Таблицы версии 3 и пример данных: проверка обновления базы.
CREATE TABLE IF NOT EXISTS calendars (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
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
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES bookings(id),
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_result TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_seat
  ON bookings(calendar_id, starts_at, seat) WHERE cancelled_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_client_slot
  ON bookings(calendar_id, starts_at, client_id) WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_client ON bookings(client_id, starts_at);
CREATE INDEX IF NOT EXISTS ix_events_due ON webhook_events(status, next_attempt_at);
INSERT INTO users (id, phone, first_name, last_name, verified, created_at) VALUES
  (1, '+79000000001', 'Ольга', 'Петрова', 1, 1), (2, '+79000000002', 'Иван', 'Смирнов', 1, 1);
INSERT INTO calendars (id, owner_id, slug, business_name, timezone, days, hours, format, capacity, configured, version)
  VALUES (1, 1, 'first', 'Салон', 'Europe/Moscow', '[1]', '[10]', 'group', 3, 1, 4);
INSERT INTO calendar_admins VALUES (1, 2, 'Иван', 'Смирнов'), (1, 1, 'Ольга', 'Петрова');
INSERT INTO bookings (id, calendar_id, client_id, first_name, last_name, starts_at, seat, created_by, created_at, cancelled_at)
  VALUES (7, 1, 2, 'Иван', 'Смирнов', 900, 1, 1, 5, 6), (8, 1, 1, 'Ольга', 'Петрова', 1000, 1, NULL, 5, NULL);
INSERT INTO webhook_events (id, booking_id, payload, next_attempt_at) VALUES ('e1', 8, '{}', 0);
