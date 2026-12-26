import { randomUUID } from 'node:crypto';

import { addDays, DAY_MS, dayStart, localTime, parseDate, plusWeeks, STEP_MIN, STEP_MS } from '../../public/time.js';
import { HttpError } from '../errors.js';
import { calculate, isOpen, rateAt } from './pricing.js';
import { activeRooms, findRoom } from './rooms.js';

export const CLIENT_DAYS = 60;
const ADMIN_DAYS = 366;
const MAX_MINUTES = 1440;
const SEARCH_DAYS = 14; // на сколько дней вперёд искать ближайший свободный
const MAX_REPEAT = 52;
const MAX_UPCOMING = 20;

/** Куда можно перейти из каждого статуса. Отменённую бронь не вернуть: её время уже свободно для других. */
const TRANSITIONS = {
  new: ['confirmed', 'completed', 'no_show'],
  confirmed: ['completed', 'no_show'],
  completed: ['no_show'],
  no_show: ['completed'],
  cancelled: [],
};
const PAYMENTS = new Set(['unpaid', 'paid', 'refunded']);
const BUSY = 'Это время уже занято, выберите другое';

const booking = (row) => row && { ...row, quote: JSON.parse(row.quote) };
const byId = (db, id) => booking(db.prepare('SELECT * FROM bookings WHERE id = ?').get(id));

const overlaps = (db, roomId, from, to, exceptId = 0) =>
  db
    .prepare(
      `SELECT id FROM bookings WHERE room_id = ? AND status <> 'cancelled' AND id <> ?
       AND starts_at < ? AND starts_at > ? AND ends_at > ? LIMIT 1`,
    )
    .get(roomId, exceptId, to, from - DAY_MS, from);

function promoPercent(db, businessId, code) {
  if (!code) return 0;
  const promo = db.prepare('SELECT * FROM promo_codes WHERE business_id = ? AND code = ?').get(businessId, code);
  if (!promo) throw new HttpError(409, 'Промокод не найден');
  if (promo.max_uses !== null) {
    const { n } = db
      .prepare("SELECT COUNT(*) AS n FROM bookings WHERE business_id = ? AND promo = ? AND status <> 'cancelled'")
      .get(businessId, code);
    if (n >= promo.max_uses) throw new HttpError(409, 'Промокод больше не действует');
  }
  return promo.percent;
}

export const promoCode = (value) => (typeof value === 'string' ? value.trim().toUpperCase().slice(0, 30) : '') || null;

function checkTime(room, { startsAt, minutes, now, timezone, days }) {
  const isWhole = Number.isInteger(minutes) && minutes % STEP_MIN === 0 && minutes <= MAX_MINUTES;
  if (!isWhole || minutes < room.minMinutes) {
    throw new HttpError(400, `Минимальная длительность: ${room.minMinutes} минут, шаг ${STEP_MIN} минут`);
  }
  const isValid = Number.isSafeInteger(startsAt) && Math.abs(startsAt) < 8e15;
  const local = isValid && localTime(startsAt, timezone);
  if (!local || !local.isExact || local.minute % STEP_MIN) throw new HttpError(400, 'Проверьте время начала');
  if (startsAt <= now) throw new HttpError(409, 'Это время уже прошло');
  if (startsAt > now + days * DAY_MS) throw new HttpError(409, `Бронь открыта на ${days} дней вперёд`);
}

/**
 * Проверяет время и считает цену. Та же функция работает для просмотра, создания и переноса.
 * @param {{ roomId: number, startsAt: number, minutes: number, now: number, days: number, promo?: string | null,
 *   exceptId?: number, price?: number }} request price: цена, согласованная во внешней системе
 */
export function quote(db, business, request) {
  const { roomId, startsAt, minutes, promo, now, days, exceptId, price } = request;
  const room = findRoom(db, business.id, roomId);
  if (!room.active) throw new HttpError(409, 'Зал закрыт для бронирования');
  checkTime(room, { startsAt, minutes, now, timezone: business.timezone, days });
  const isImport = price !== undefined; // цена из внешней системы: бронь уже согласована там
  const result = calculate(room, {
    startsAt,
    minutes,
    timezone: business.timezone,
    promoPercent: promoPercent(db, business.id, promo),
    ignoreHours: isImport,
  });
  if (overlaps(db, room.id, startsAt, startsAt + minutes * 60_000, exceptId)) throw new HttpError(409, BUSY);
  return { room, quote: isImport ? { ...result, total: price } : result };
}

const agreed = (expected, total) => {
  if (expected !== undefined && expected !== total) {
    throw new HttpError(409, `Цена изменилась, теперь ${total} ₽. Проверьте и подтвердите ещё раз`);
  }
};

/** Время каждой брони серии: то же местное время раз в неделю. */
function seriesTimes(startsAt, repeat, timezone) {
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > MAX_REPEAT) {
    throw new HttpError(400, `Серия может длиться от 1 до ${MAX_REPEAT} недель`);
  }
  return Array.from({ length: repeat }, (_, week) => (week ? plusWeeks(startsAt, week, timezone) : startsAt));
}

const shortDate = (ms, timeZone) =>
  new Intl.DateTimeFormat('ru-RU', { timeZone, day: 'numeric', month: 'long' }).format(ms);

/**
 * Создаёт бронь или еженедельную серию. Проверка, расчёт цены и вставка идут в одной транзакции,
 * поэтому двое не займут одно время, а серия создаётся целиком или не создаётся совсем.
 */
export function createBooking(db, emit, business, request) {
  const { now, source, adminId = null, repeat = 1, minutes, externalId = null, resolveClient } = request;
  const promo = promoCode(request.promo);
  const days = source === 'client' ? CLIENT_DAYS : ADMIN_DAYS;
  const insertAll = () => {
    const client = resolveClient();
    if (source === 'client') checkClientLimit(db, business.id, client.user.id, now);
    const seriesId = repeat === 1 ? null : randomUUID();
    const taken = [];
    let total = 0;
    const items = seriesTimes(request.startsAt, repeat, business.timezone).map((startsAt, week) => {
      try {
        if (week > 0 && startsAt === null) throw new HttpError(409, 'Такого времени нет из-за перевода часов');
        const q = quote(db, business, { ...request, promo, startsAt, days });
        total += q.quote.total;
        const { id } = db
          .prepare(
            `INSERT INTO bookings (business_id, room_id, client_id, first_name, last_name, starts_at, ends_at, status,
               price, quote, promo, comment, source, created_by, series_id, external_id, created_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`,
          )
          .get(
            business.id,
            q.room.id,
            client.user.id,
            client.firstName,
            client.lastName,
            startsAt,
            startsAt + minutes * 60_000,
            source === 'client' ? 'new' : 'confirmed',
            q.quote.total,
            JSON.stringify(q.quote),
            promo,
            typeof request.comment === 'string' ? request.comment.trim().slice(0, 500) : '',
            source,
            adminId,
            seriesId,
            externalId,
            now,
          );
        emit('booking.created', byId(db, id), { business, source, now });
        return id;
      } catch (error) {
        if (repeat === 1 || !(error instanceof HttpError) || error.status !== 409) throw error;
        const week1 = request.startsAt + week * 7 * DAY_MS;
        const date = shortDate(startsAt ?? week1, business.timezone);
        taken.push(`${date}: ${error.message.toLowerCase()}`);
        return null;
      }
    });
    if (taken.length > 0) throw new HttpError(409, `Серия не создана. ${taken.slice(0, 5).join('; ')}`);
    agreed(request.expectedTotal, total);
    return { user: client.user, bookingIds: items, total };
  };
  return db.transaction(insertAll);
}

/** Один человек не может занять всё расписание публичной страницы. */
function checkClientLimit(db, businessId, clientId, now) {
  const { n } = db
    .prepare(
      `SELECT COUNT(*) AS n FROM bookings
       WHERE client_id = ? AND business_id = ? AND starts_at > ? AND status <> 'cancelled' AND source = 'client'`,
    )
    .get(clientId, businessId, now);
  if (n >= MAX_UPCOMING) throw new HttpError(409, `Можно держать не больше ${MAX_UPCOMING} предстоящих броней`);
}

/** Бронь своего бизнеса. Чужая отвечает так же, как несуществующая. */
function owned(db, scope, bookingId) {
  const b = byId(db, Number(bookingId) || 0);
  if (!b || (scope.clientId !== b.client_id && scope.businessId !== b.business_id)) {
    throw new HttpError(404, 'Бронь не найдена');
  }
  return b;
}

function save(db, emit, before, changes, { type = 'booking.updated', business, source, now }) {
  const names = Object.keys(changes);
  const columns = names.map((name) => `${name} = ?, `).join(''); // имена столбцов задаёт только код ниже
  db.prepare(`UPDATE bookings SET ${columns}version = version + 1 WHERE id = ?`).run(
    ...Object.values(changes),
    before.id,
  );
  const after = byId(db, before.id);
  emit(type, after, { business, source, now, before });
  return after;
}

/** Цена переноса. Свой промокод бронь сохраняет, даже если он успел закончиться. */
function quoteMove(db, business, b, request) {
  const { room, quote: base } = quote(db, business, { ...request, days: ADMIN_DAYS, exceptId: b.id });
  const share = b.quote.promoPercent ?? 0;
  if (!share) return { room, quote: base };
  const { startsAt, minutes } = request;
  return { room, quote: calculate(room, { startsAt, minutes, timezone: business.timezone, promoPercent: share }) };
}

/**
 * Цена для экрана администратора: новой брони или переноса существующей.
 * @param {{ roomId: number, startsAt: number, minutes: number, now: number, promo?: string | null, exceptId?: number }} request
 */
export function adminQuote(db, business, request) {
  return request.exceptId
    ? quoteMove(db, business, owned(db, { businessId: business.id }, request.exceptId), request).quote
    : quote(db, business, { ...request, days: ADMIN_DAYS }).quote;
}

/** Перенос: другой зал, время или длительность. Цена считается заново по текущему тарифу. */
export function moveBooking(db, emit, business, bookingId, { roomId, startsAt, minutes, version, expectedTotal, now }) {
  return db.transaction(() => {
    const b = owned(db, { businessId: business.id }, bookingId);
    if (b.version !== version) throw new HttpError(409, 'Бронь уже изменили. Посмотрите свежие данные');
    if (!['new', 'confirmed'].includes(b.status)) throw new HttpError(409, 'Эту бронь уже нельзя перенести');
    const { room, quote: fresh } = quoteMove(db, business, b, { roomId, startsAt, minutes, now });
    agreed(expectedTotal, fresh.total);
    return save(
      db,
      emit,
      b,
      {
        room_id: room.id,
        starts_at: startsAt,
        ends_at: startsAt + minutes * 60_000,
        price: fresh.total,
        quote: JSON.stringify(fresh),
      },
      { business, source: 'admin', now },
    );
  });
}

const checkVersion = (b, version) => {
  if (version !== undefined && version !== b.version) {
    throw new HttpError(409, `Данные устарели: у брони версия ${b.version}`);
  }
};

function checkTransition(b, status, now) {
  if (!Object.hasOwn(TRANSITIONS, status) || status === 'cancelled') throw new HttpError(400, 'Неизвестный статус');
  if (!TRANSITIONS[b.status].includes(status)) throw new HttpError(409, `Статус нельзя изменить: сейчас ${b.status}`);
  if (['completed', 'no_show'].includes(status) && b.starts_at > now) throw new HttpError(409, 'Бронь ещё не началась');
}

/**
 * Меняет статус и оплату. Вызывается внутри транзакции; сначала проверяет всё, потом пишет.
 * Повтор уже установленного значения ничего не меняет и событий не создаёт.
 */
export function changeStatus(db, emit, business, bookingId, { status, paymentStatus, version, source, now }) {
  const b = owned(db, { businessId: business.id }, bookingId);
  checkVersion(b, version);
  if (status === undefined && paymentStatus === undefined) throw new HttpError(400, 'Укажите статус или оплату');
  const changes = {};
  if (status !== undefined && status !== b.status) {
    checkTransition(b, status, now);
    changes.status = status;
  }
  if (paymentStatus !== undefined && paymentStatus !== b.payment_status) {
    if (!PAYMENTS.has(paymentStatus)) throw new HttpError(400, 'Неизвестный статус оплаты');
    changes.payment_status = paymentStatus;
  }
  return Object.keys(changes).length > 0 ? save(db, emit, b, changes, { business, source, now }) : b;
}

/**
 * scope: { clientId } для клиента, { businessId } для администратора и внешней системы.
 * @param {{ source: string, now: number, version?: number }} context
 */
export function cancelBooking(db, emit, scope, bookingId, context) {
  const { source, now, version } = context;
  const b = owned(db, scope, bookingId);
  if (b.status === 'cancelled') return b;
  checkVersion(b, version);
  if (b.starts_at <= now) throw new HttpError(409, 'Начавшуюся бронь отменить нельзя');
  const business = db.prepare('SELECT * FROM businesses WHERE id = ?').get(b.business_id);
  return save(db, emit, b, { status: 'cancelled' }, { type: 'booking.cancelled', business, source, now });
}

/** Отменяет эту и все следующие брони серии. */
export function cancelSeries(db, emit, scope, bookingId, context) {
  const b = owned(db, scope, bookingId);
  const rest = db
    .prepare("SELECT id FROM bookings WHERE series_id = ? AND starts_at >= ? AND status <> 'cancelled'")
    .all(b.series_id, b.starts_at);
  for (const { id } of rest) cancelBooking(db, emit, scope, id, context);
  return rest.length;
}

const VIEW = `
  SELECT b.id, b.room_id AS roomId, r.name AS roomName, COALESCE(l.name, '') AS location, b.starts_at AS startsAt, b.ends_at AS endsAt,
         b.status, b.payment_status AS paymentStatus, b.price, b.quote, b.promo, b.comment, b.source,
         b.first_name AS firstName, b.last_name AS lastName, u.phone, b.series_id AS seriesId, b.version,
         b.external_id AS externalId, a.first_name || ' ' || a.last_name AS createdBy
  FROM bookings b JOIN rooms r ON r.id = b.room_id JOIN users u ON u.id = b.client_id
  LEFT JOIN locations l ON l.id = r.location_id
  LEFT JOIN users a ON a.id = b.created_by`;

/** Брони, которые задевают отрезок времени, во всех залах бизнеса. */
export const bookingsBetween = (db, businessId, from, to, limit = 2000) =>
  db
    .prepare(
      `${VIEW} WHERE b.business_id = ? AND b.starts_at < ? AND b.starts_at > ? AND b.ends_at > ?
       AND b.status <> 'cancelled' ORDER BY b.starts_at, b.id LIMIT ?`,
    )
    .all(businessId, to, from - DAY_MS, from, limit)
    .map((b) => booking(b));

export const waiting = (db, businessId, now) =>
  db
    .prepare(
      `${VIEW} WHERE b.business_id = ? AND b.status = 'new' AND b.starts_at > ? ORDER BY b.starts_at, b.id LIMIT 50`,
    )
    .all(businessId, now)
    .map((b) => booking(b));

export const clientBookings = (db, userId) =>
  db
    .prepare(
      `SELECT b.id, b.starts_at AS startsAt, b.ends_at AS endsAt, b.status, b.payment_status AS paymentStatus, b.price,
              r.name AS roomName, COALESCE(l.name, '') AS location, c.slug, c.timezone, c.name AS title
       FROM bookings b JOIN businesses c ON c.id = b.business_id JOIN rooms r ON r.id = b.room_id
       LEFT JOIN locations l ON l.id = r.location_id
       WHERE b.client_id = ? ORDER BY b.starts_at`,
    )
    .all(userId);

/**
 * Получасы залов за days дней: цена и сколько минут подряд свободно, если начать в этот момент (0: начать нельзя).
 * Учитывает часы работы, прошедшее время, брони и сутки после последнего дня: бронь может идти через полночь.
 */
function roomSlots(db, business, rooms, { date, days = 1, now, exceptId = 0 }) {
  const from = dayStart(date, business.timezone);
  const to = dayStart(addDays(date, days), business.timezone);
  const end = to + DAY_MS;
  const cells = [];
  for (let at = from; at < end; at += STEP_MS) cells.push({ at, ...localTime(at, business.timezone) });
  const taken = Map.groupBy(
    db
      .prepare(
        `SELECT room_id, starts_at, ends_at FROM bookings
         WHERE business_id = ? AND starts_at < ? AND starts_at > ? AND ends_at > ? AND status <> 'cancelled' AND id <> ?`,
      )
      .all(business.id, end, from - DAY_MS, from, exceptId),
    (b) => b.room_id,
  );
  return rooms.map((room) => {
    const busy = taken.get(room.id) ?? [];
    const slots = [];
    let minutes = 0;
    for (const cell of cells.toReversed()) {
      const isFree = cell.at > now && busy.every((b) => !(b.starts_at <= cell.at && b.ends_at > cell.at));
      minutes = isFree && isOpen(room, cell) ? Math.min(minutes + STEP_MIN, MAX_MINUTES) : 0;
      if (cell.at < to && isOpen(room, cell)) {
        slots.push({ at: cell.at, date: cell.date, price: rateAt(room, cell), minutes });
      }
    }
    return slots.toReversed();
  });
}

/** Помещается ли бронь: не короче минимальной для зала и не дальше разрешённого срока. */
const fits = (room, slot, lastAt) => slot.minutes >= room.minMinutes && slot.at <= lastAt;

/** Для каждого открытого зала: ближайший день, начиная с date, когда его можно забронировать, либо null. */
export function nearestFree(db, business, { date, now, days = ADMIN_DAYS, exceptId = 0 }) {
  const today = localTime(now, business.timezone).date;
  const [, from] = [date, today].toSorted((a, b) => a.localeCompare(b));
  const lastAt = now + days * DAY_MS;
  const found = new Map(activeRooms(db, business.id).map((room) => [room.id, { room, date: null }]));
  // Обычно свободное время есть в тот же день, поэтому дальше ищем только для оставшихся залов.
  for (const step of [
    { date: from, days: 1 },
    { date: addDays(from, 1), days: SEARCH_DAYS },
  ]) {
    const left = [...found.values()].filter((x) => !x.date);
    if (left.length === 0) break;
    const rooms = left.map((x) => x.room);
    const slots = roomSlots(db, business, rooms, { ...step, now, exceptId });
    for (const [i, x] of left.entries()) x.date = slots[i].find((slot) => fits(x.room, slot, lastAt))?.date ?? null;
  }
  return [...found].map(([roomId, x]) => ({ roomId, date: x.date }));
}

/** Залы и их свободное время для страницы клиента. Кто занял время, клиент не видит. */
export function dayForClients(db, business, date, now) {
  const rooms = activeRooms(db, business.id);
  const slots = roomSlots(db, business, rooms, { date, now });
  const nearest = nearestFree(db, business, { date, now, days: CLIENT_DAYS });
  return rooms.map(({ id, name, location, minMinutes, discounts }, i) => ({
    id,
    name,
    location,
    minMinutes,
    discounts,
    nextDate: nearest[i].date,
    slots: slots[i].map(({ at, price, minutes }) => ({ at, price, minutes })),
  }));
}

/** Дни из ближайших days, когда свободен хотя бы один зал. */
export function freeDates(db, business, { date, days, now }) {
  const rooms = activeRooms(db, business.id);
  const slots = roomSlots(db, business, rooms, { date, days, now });
  return [
    ...new Set(rooms.flatMap((room, i) => slots[i].filter((s) => fits(room, s, Infinity)).map((s) => s.date))),
  ].toSorted((a, b) => a.localeCompare(b));
}

/** Когда в этом зале можно начать и на сколько: только возможные варианты. exceptId: бронь, которую переносят. */
export function possibleStarts(db, business, { roomId, date, exceptId, now }) {
  if (parseDate(date) === null) throw new HttpError(400, 'Проверьте дату');
  const room = findRoom(db, business.id, roomId);
  const [slots] = room.active ? roomSlots(db, business, [room], { date, now, exceptId }) : [[]];
  const starts = slots.filter((slot) => fits(room, slot, now + ADMIN_DAYS * DAY_MS));
  const nearest = nearestFree(db, business, { date, now, exceptId });
  return {
    starts: starts.map(({ at, minutes }) => ({ at, minutes })),
    nextDate: nearest.find((x) => x.roomId === room.id)?.date ?? null,
  };
}
