import { randomBytes, randomUUID } from 'node:crypto';

import { DAY_MS } from '../../public/time.js';
import * as auth from '../auth.js';
import { HttpError } from '../errors.js';
import * as bookings from './bookings.js';
import { bookingData, enqueue, fullBooking } from './outbox.js';
import { listRooms } from './rooms.js';
import { isSigned, signedHeaders } from './signature.js';

const isId = (value) => typeof value === 'string' && /^[\w.:-]{1,100}$/.test(value);

/** Адрес для событий: только https и только имя сайта, чтобы сервис не отправили во внутреннюю сеть. */
function checkUrl(value) {
  if (value === '' || value === null) return null;
  const url = URL.canParse(value) ? new URL(value) : null;
  const isPublic = url?.protocol === 'https:' && /\.[a-z][a-z\d-]+$/i.test(url.hostname) && !url.username && !url.port;
  if (!isPublic || /\.(?:local|internal|localhost)$/i.test(url.hostname)) {
    throw new HttpError(400, 'Нужен адрес сайта, который начинается с https://');
  }
  return url.href;
}

/** Модуль «Связь»: события в обе стороны и API для внешних систем. @type {import('../app.js').Module} */
export const integration = ({ db, emit, access, owner, json, self, config }) => {
  /** Разбирает входящее событие и применяет его к брони. Вызывается внутри транзакции. */
  function apply(business, event, now) {
    const data = event.data ?? {};
    const { bookingId, externalId, version, status, paymentStatus } = data;
    const found = externalId
      ? db
          .prepare('SELECT id FROM bookings WHERE business_id = ? AND external_id = ?')
          .get(business.id, String(externalId))
      : { id: bookingId };
    const id = found?.id ?? 0;
    const context = { source: 'external', now, version };
    return event.type === 'booking.cancelled'
      ? bookings.cancelBooking(db, emit, { businessId: business.id }, id, context)
      : bookings.changeStatus(db, emit, business, id, { ...context, status, paymentStatus });
  }

  /**
   * Приём события. Ответ сохраняется в той же транзакции, что и изменение брони: повтор с тем же id получит его же.
   * Отказ по правилам (например, бронь уже началась) тоже сохраняется: повторять такое событие бесполезно.
   */
  function receive(business, raw, now) {
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'Некорректный JSON');
    }
    if (!isId(event?.id)) throw new HttpError(400, 'Нужен id события: до 100 латинских букв, цифр и знаков . _ : -');
    if (!['booking.status_changed', 'booking.cancelled'].includes(event.type)) {
      throw new HttpError(400, 'Неизвестный тип события');
    }
    const hash = auth.sha(raw);
    return db.transaction(() => {
      const seen = db
        .prepare('SELECT * FROM inbound_events WHERE business_id = ? AND id = ?')
        .get(business.id, event.id);
      if (seen) {
        // eslint-disable-next-line security/detect-possible-timing-attacks -- хеш тела не секрет, подпись уже проверена
        if (seen.body_hash !== hash) throw new HttpError(409, 'Этот id уже использован для другого события');
        db.prepare('UPDATE inbound_events SET repeats = repeats + 1 WHERE business_id = ? AND id = ?').run(
          business.id,
          event.id,
        );
        return { status: seen.http_status, data: { ...JSON.parse(seen.response), duplicate: true } };
      }
      let status = 200;
      let data;
      let bookingId = null;
      try {
        const b = apply(business, event, now);
        bookingId = b.id;
        data = { bookingId: b.id, status: b.status, paymentStatus: b.payment_status, version: b.version };
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        status = error.status;
        data = { error: error.message };
      }
      db.prepare(
        `INSERT INTO inbound_events (business_id, id, type, booking_id, body_hash, http_status, response, received_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      ).run(business.id, event.id, event.type, bookingId, hash, status, JSON.stringify(data), now);
      return { status, data };
    });
  }

  /** Бизнес по ключу API. Ключ хранится только в виде хеша. */
  function byKey({ request }) {
    const key = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
    const business = key && db.prepare('SELECT * FROM businesses WHERE api_key_hash = ?').get(auth.sha(key));
    if (!business) throw new HttpError(401, 'Неверный ключ API');
    return business;
  }

  const time = (text, fallback) => {
    if (text === null || text === undefined) return fallback;
    const ms = Date.parse(text);
    if (Number.isNaN(ms) || !/(?:Z|[+-]\d\d:\d\d)$/.test(text)) {
      throw new HttpError(400, 'Время передаётся в формате ISO 8601 с поясом, например 2027-01-15T18:00:00+03:00');
    }
    return ms;
  };

  /** Повтор с тем же externalId возвращает уже созданную бронь: сеть может оборваться после записи. */
  function createFromApi(context) {
    const business = byKey(context);
    const { body, now } = context;
    if (!isId(body.externalId)) throw new HttpError(400, 'Нужен externalId: номер брони в вашей системе');
    if (body.price !== undefined && !(Number.isInteger(body.price) && body.price >= 0 && body.price <= 100_000_000)) {
      throw new HttpError(400, 'Цена должна быть целым числом рублей');
    }
    const startsAt = time(body.startsAt);
    const client = auth.personFrom(body.client ?? {});
    const view = (id) => bookingData(fullBooking(db, id), business);
    const existing = db
      .prepare('SELECT * FROM bookings WHERE business_id = ? AND external_id = ?')
      .get(business.id, body.externalId);
    if (existing) {
      const isSame =
        existing.room_id === body.roomId &&
        existing.starts_at === startsAt &&
        existing.ends_at === startsAt + body.minutes * 60_000;
      if (!isSame && existing.version === 1) throw new HttpError(409, 'Этот externalId уже занят другой бронью');
      return { booking: view(existing.id), duplicate: true };
    }
    const { bookingIds } = bookings.createBooking(db, emit, business, {
      roomId: body.roomId,
      startsAt,
      minutes: body.minutes,
      promo: body.promo,
      price: body.price,
      comment: body.comment,
      externalId: body.externalId,
      source: 'api',
      now,
      resolveClient: () => ({ ...client, user: auth.invitedUser(db, client, now) }),
    });
    return { booking: view(bookingIds[0]), duplicate: false };
  }

  return {
    on: {
      'booking.created': (type, b, context) => enqueue(db, type, b.id, context),
      'booking.updated': (type, b, context) => enqueue(db, type, b.id, context),
      'booking.cancelled': (type, b, context) => enqueue(db, type, b.id, context),
    },
    routes: [
      [
        'POST',
        /^\/api\/v1\/businesses\/([\w-]+)\/events$/,
        ({ params, raw, request, now }) => {
          const business = db.prepare('SELECT * FROM businesses WHERE slug = ?').get(params[0]);
          // Неизвестный бизнес отвечает так же, как неверная подпись.
          if (!isSigned(raw, request.headers, business?.webhook_secret ?? 'нет', now)) {
            throw new HttpError(401, 'Неверная или просроченная подпись');
          }
          const { status, data } = receive(business, raw, now);
          return json(status, data);
        },
        { isRaw: true },
      ],
      [
        'GET',
        /^\/api\/v1\/rooms$/,
        (context) => {
          const business = byKey(context);
          return { timezone: business.timezone, rooms: listRooms(db, business.id) };
        },
      ],
      [
        'GET',
        /^\/api\/v1\/bookings$/,
        (context) => {
          const business = byKey(context);
          const from = time(context.query.get('from'), context.now);
          const to = time(context.query.get('to'), from + 31 * DAY_MS);
          const list = bookings.bookingsBetween(db, business.id, from, to, 1000);
          return { bookings: list.map((b) => bookingData(fullBooking(db, b.id), business)) };
        },
      ],
      ['POST', /^\/api\/v1\/bookings$/, createFromApi],
      [
        // Для систем, которые не умеют подписывать события, но могут прислать ключ в заголовке.
        'POST',
        /^\/api\/v1\/bookings\/cancel$/,
        (context) => {
          const business = byKey(context);
          const externalId = String(context.body.externalId);
          const found = db
            .prepare('SELECT id FROM bookings WHERE business_id = ? AND external_id = ?')
            .get(business.id, externalId);
          const scope = { businessId: business.id };
          const change = { source: 'api', now: context.now };
          db.transaction(() => bookings.cancelBooking(db, emit, scope, found?.id ?? 0, change));
          return { booking: bookingData(fullBooking(db, found.id), business) };
        },
      ],

      [
        'GET',
        /^\/api\/admin\/integration$/,
        (context) => {
          const { business } = access(context);
          const isOwner = business.owner_id === context.user.id;
          return {
            isOwner,
            canSetUrl: Boolean(config.customWebhooks),
            url: business.webhook_url,
            secret: isOwner ? business.webhook_secret : null, // ключи видит только владелец
            hasKey: Boolean(business.api_key_hash),
            outbound: db
              .prepare(
                `SELECT id, type, booking_id AS bookingId, status, attempts, last_result AS result, created_at AS at
                 FROM webhook_events WHERE business_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20`,
              )
              .all(business.id),
            inbound: db
              .prepare(
                `SELECT id, type, booking_id AS bookingId, http_status AS httpStatus, response, repeats, received_at AS at
                 FROM inbound_events WHERE business_id = ? ORDER BY received_at DESC, rowid DESC LIMIT 20`,
              )
              .all(business.id)
              .map((e) => ({ ...e, response: JSON.parse(e.response) })),
          };
        },
      ],
      [
        'PUT',
        /^\/api\/admin\/integration$/,
        (context) => {
          const { id } = owner(context);
          if (!config.customWebhooks) throw new HttpError(403, 'Свой адрес отключён в настройках сервера');
          db.prepare('UPDATE businesses SET webhook_url = ? WHERE id = ?').run(checkUrl(context.body.url), id);
          return { ok: true };
        },
      ],
      [
        'POST',
        /^\/api\/admin\/integration\/key$/,
        (context) => {
          const { id } = owner(context);
          const key = `booking_${randomBytes(24).toString('base64url')}`;
          db.prepare('UPDATE businesses SET api_key_hash = ? WHERE id = ?').run(auth.sha(key), id);
          return { key }; // показывается один раз
        },
      ],
      [
        // Имитация внешней системы: подписывает событие и отправляет его через тот же вход, что и настоящая.
        'POST',
        /^\/api\/admin\/integration\/simulate$/,
        async (context) => {
          const { business } = access(context);
          const { type, bookingId, status, paymentStatus, id = randomUUID() } = context.body;
          const body = JSON.stringify({ id, type, data: { bookingId, status, paymentStatus } });
          const response = await self(
            new Request(`http://localhost/api/v1/businesses/${business.slug}/events`, {
              method: 'POST',
              headers: signedHeaders(body, business.webhook_secret, context.now),
              body,
            }),
          );
          return { id, httpStatus: response.status, response: await response.json() };
        },
      ],
      [
        // Вторая половина имитации: принимает исходящие события и проверяет подпись.
        'POST',
        /^\/mock\/webhook$/,
        ({ raw, request, now }) => {
          const slug = /"slug":"([\w-]+)"/.exec(raw)?.[1];
          const business = slug && db.prepare('SELECT webhook_secret FROM businesses WHERE slug = ?').get(slug);
          if (!business || !isSigned(raw, request.headers, business.webhook_secret, now)) {
            throw new HttpError(401, 'Неверная подпись');
          }
          const { id, type } = JSON.parse(raw);
          console.log(`[внешняя система] получено ${type} ${id}`); // без личных данных
          return { received: true };
        },
        { isRaw: true },
      ],
    ],
  };
};
