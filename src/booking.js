import { randomBytes, randomUUID } from 'node:crypto';

import { HttpError } from './errors.js';
import { generateSlots, isTimezone } from './time.js';

const HORIZON_DAYS = 14;
const DURATION_MIN = 60;

const parse = (row) => row && { ...row, days: JSON.parse(row.days), hours: JSON.parse(row.hours) };

const ownCalendar = (db, userId) => db.prepare('SELECT * FROM calendars WHERE owner_id = ?').get(userId);

/** Календари, которыми управляет пользователь: сначала собственный. */
export const adminCalendars = (db, userId) =>
  db
    .prepare(
      `
  SELECT c.*, u.first_name, u.last_name FROM calendar_admins a
  JOIN calendars c ON c.id = a.calendar_id JOIN users u ON u.id = c.owner_id
  WHERE a.user_id = ? ORDER BY c.owner_id = a.user_id DESC, c.id`,
    )
    .all(userId)
    .map((row) => parse(row));

export function calendarBySlug(db, slug) {
  const row = db
    .prepare(
      `SELECT c.*, u.first_name, u.last_name FROM calendars c
    JOIN users u ON u.id = c.owner_id WHERE c.slug = ? AND c.configured = 1`,
    )
    .get(slug);
  if (!row) throw new HttpError(404, 'Календарь не найден');
  return parse(row);
}

export const calendarTitle = (c) => c.business_name || `${c.first_name} ${c.last_name}`;

const MAX_CALENDARS = 20;

export function createCalendar(db, owner, businessName, timezone) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM calendars WHERE owner_id = ?').get(owner.id);
  if (n >= MAX_CALENDARS) {
    throw new HttpError(409, `У одного владельца может быть не больше ${MAX_CALENDARS} календарей`);
  }
  const name = typeof businessName === 'string' ? businessName.trim().slice(0, 100) : '';
  const { id, slug } = db
    .prepare('INSERT INTO calendars (owner_id, slug, business_name, timezone) VALUES (?,?,?,?) RETURNING id, slug')
    .get(
      owner.id,
      randomBytes(6).toString('base64url'),
      name || null,
      isTimezone(timezone) ? timezone : 'Europe/Moscow',
    );
  addAdmin(db, id, owner, owner.first_name, owner.last_name);
  return slug;
}

/** Первый календарь при регистрации; повторный вызов ничего не меняет. */
export function ensureCalendar(db, owner, businessName, timezone) {
  if (!ownCalendar(db, owner.id)) createCalendar(db, owner, businessName, timezone);
}

export function addAdmin(db, calendarId, user, firstName, lastName) {
  db.prepare('INSERT INTO calendar_admins VALUES (?,?,?,?) ON CONFLICT DO NOTHING').run(
    calendarId,
    user.id,
    firstName,
    lastName,
  );
}

export const listAdmins = (db, calendar) =>
  db
    .prepare(
      `
  SELECT a.user_id AS id, a.first_name AS firstName, a.last_name AS lastName, u.phone, a.user_id = ? AS isOwner
  FROM calendar_admins a JOIN users u ON u.id = a.user_id
  WHERE a.calendar_id = ? ORDER BY isOwner DESC, a.rowid`,
    )
    .all(calendar.owner_id, calendar.id)
    .map((a) => ({ ...a, isOwner: Boolean(a.isOwner) }));

export function removeAdmin(db, calendar, userId) {
  if (userId === calendar.owner_id) throw new HttpError(409, 'Владельца календаря удалить нельзя');
  db.prepare('DELETE FROM calendar_admins WHERE calendar_id = ? AND user_id = ?').run(calendar.id, userId);
}

function intList(value, min, max, message) {
  const ok =
    Array.isArray(value) && value.length > 0 && value.every((v) => Number.isInteger(v) && v >= min && v <= max);
  if (!ok) throw new HttpError(400, message);
  return JSON.stringify([...new Set(value)].toSorted((a, b) => a - b));
}

export function saveSchedule(db, calendarId, { days, hours, format, capacity, timezone, version }) {
  const d = intList(days, 1, 7, 'Выберите хотя бы один рабочий день');
  const h = intList(hours, 0, 23, 'Выберите хотя бы одно время');
  if (!['individual', 'group'].includes(format)) throw new HttpError(400, 'Выберите формат записи');
  if (!isTimezone(timezone)) throw new HttpError(400, 'Неизвестный часовой пояс');
  const seats = format === 'individual' ? 1 : capacity;
  if (!Number.isInteger(seats) || seats < 1 || seats > 1000 || (format === 'group' && seats < 2)) {
    throw new HttpError(400, 'Для группы укажите от 2 до 1000 участников');
  }
  if (!Number.isInteger(version)) throw new HttpError(400, 'Не указана версия расписания');
  // Оптимистичная блокировка: сохранить можно только ту версию, которую администратор видел.
  const { changes } = db
    .prepare(
      `UPDATE calendars SET days=?, hours=?, format=?, capacity=?, timezone=?, configured=1, version=version+1
      WHERE id=? AND version=?`,
    )
    .run(d, h, format, seats, timezone, calendarId, version);
  if (!changes) throw new HttpError(409, 'Расписание уже изменил другой администратор. Обновите страницу');
}

export function availableSlots(db, calendar, now) {
  const taken = new Map(
    db
      .prepare(
        `SELECT starts_at, COUNT(*) AS n FROM bookings
    WHERE calendar_id = ? AND starts_at > ? AND cancelled_at IS NULL GROUP BY starts_at`,
      )
      .all(calendar.id, now)
      .map((r) => [r.starts_at, r.n]),
  );
  return generateSlots(calendar, now, HORIZON_DAYS).map((startsAt) => ({
    startsAt,
    free: Math.max(0, calendar.capacity - (taken.get(startsAt) ?? 0)),
  }));
}

export function createBooking(db, { slug, startsAt, resolveClient, now, adminId = null }) {
  return db.transaction(() => {
    // Настройки читаются внутри транзакции: вместимость могла измениться, пока клиент заполнял форму.
    const calendar = calendarBySlug(db, slug);
    if (!generateSlots(calendar, now, HORIZON_DAYS).includes(startsAt)) {
      throw new HttpError(409, 'Это время больше недоступно, выберите другое');
    }
    const { user, firstName, lastName } = resolveClient();
    const active = db
      .prepare(
        `SELECT seat, client_id FROM bookings
      WHERE calendar_id = ? AND starts_at = ? AND cancelled_at IS NULL`,
      )
      .all(calendar.id, startsAt);
    if (active.some((b) => b.client_id === user.id)) {
      throw new HttpError(409, adminId ? 'Этот клиент уже записан на это время' : 'Вы уже записаны на это время');
    }
    if (active.length >= calendar.capacity) throw new HttpError(409, 'Свободных мест на это время не осталось');

    const used = new Set(active.map((b) => b.seat));
    let seat = 1;
    while (used.has(seat)) seat++;
    const booking = db
      .prepare(
        `INSERT INTO bookings
      (calendar_id, client_id, first_name, last_name, starts_at, seat, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?) RETURNING *`,
      )
      .get(calendar.id, user.id, firstName, lastName, startsAt, seat, adminId, now);

    const eventId = randomUUID();
    db.prepare('INSERT INTO webhook_events (id, booking_id, payload, next_attempt_at) VALUES (?,?,?,?)').run(
      eventId,
      booking.id,
      JSON.stringify({
        id: eventId,
        type: 'booking.created',
        createdAt: new Date(now).toISOString(),
        data: {
          bookingId: booking.id,
          source: adminId ? 'admin' : 'client',
          calendar: { slug: calendar.slug, title: calendarTitle(calendar), format: calendar.format },
          startsAt: new Date(startsAt).toISOString(),
          durationMinutes: DURATION_MIN,
          timezone: calendar.timezone,
          client: { firstName, lastName, phone: user.phone },
        },
      }),
      now,
    );
    return { user, bookingId: booking.id };
  });
}

export const clientBookings = (db, userId) =>
  db
    .prepare(
      `
  SELECT b.id, b.starts_at AS startsAt, b.cancelled_at AS cancelledAt, c.slug, c.timezone,
         COALESCE(c.business_name, u.first_name || ' ' || u.last_name) AS title
  FROM bookings b JOIN calendars c ON c.id = b.calendar_id JOIN users u ON u.id = c.owner_id
  WHERE b.client_id = ? ORDER BY b.starts_at`,
    )
    .all(userId);

/** scope: { clientId } для клиента или { calendarId } для администратора. */
export function cancelBooking(db, scope, bookingId, now) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
  const allowed = b && (scope.clientId === b.client_id || scope.calendarId === b.calendar_id);
  // Чужая запись отвечает так же, как несуществующая.
  if (!allowed) throw new HttpError(404, 'Запись не найдена');
  if (b.cancelled_at) return;
  if (b.starts_at <= now) throw new HttpError(409, 'Прошедшую запись отменить нельзя');
  db.prepare('UPDATE bookings SET cancelled_at = ? WHERE id = ? AND cancelled_at IS NULL').run(now, bookingId);
}

export const calendarBookings = (db, calendarId, now) =>
  db
    .prepare(
      `
  SELECT b.id, b.starts_at AS startsAt, b.first_name AS firstName, b.last_name AS lastName, u.phone,
         a.first_name || ' ' || a.last_name AS createdBy,
         w.status AS webhookStatus, w.attempts AS webhookAttempts, w.last_result AS webhookResult
  FROM bookings b JOIN users u ON u.id = b.client_id LEFT JOIN webhook_events w ON w.booking_id = b.id
  LEFT JOIN users a ON a.id = b.created_by
  WHERE b.calendar_id = ? AND b.cancelled_at IS NULL AND b.starts_at > ?
  ORDER BY b.starts_at, b.seat`,
    )
    .all(calendarId, now - DURATION_MIN * 60_000);
