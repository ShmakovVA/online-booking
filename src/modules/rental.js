import { addDays, dayStart, localTime, parseDate } from '../../public/time.js';
import * as auth from '../auth.js';
import { HttpError } from '../errors.js';
import * as bookings from './bookings.js';
import { createRooms, listLocations, listRooms, removeLocation, renameLocation, updateRoom } from './rooms.js';

/** Модуль «Аренда залов»: залы, тарифы, календарь, брони и промокоды. @type {import('../app.js').Module} */
export const rental = ({ db, emit, google, businesses, access, need }) => {
  const promos = (businessId) =>
    db
      .prepare(
        `SELECT code, percent, max_uses AS maxUses,
           (SELECT COUNT(*) FROM bookings b
            WHERE b.business_id = p.business_id AND b.promo = p.code AND b.status <> 'cancelled') AS used
         FROM promo_codes p WHERE business_id = ? ORDER BY code`,
      )
      .all(businessId);

  /** Один день календаря, брони без подтверждения и последние созданные: всё, что обновляется на экране само. */
  function day(business, wanted, now) {
    const today = localTime(now, business.timezone).date;
    const date = parseDate(wanted) === null ? today : wanted;
    const from = dayStart(date, business.timezone);
    const to = dayStart(addDays(date, 1), business.timezone);
    return {
      today,
      date,
      from,
      to,
      now,
      bookings: bookings.bookingsBetween(db, business.id, from, to),
      waiting: bookings.waiting(db, business.id, now),
      nearest: bookings.nearestFree(db, business, { date, now }),
    };
  }
  const adminBody = ({ body }) => ({ roomId: body.roomId, startsAt: body.startsAt, minutes: body.minutes });
  const ofAdmin = (context) => ({ source: 'admin', now: context.now });

  return {
    routes: [
      [
        'GET',
        /^\/api\/admin$/,
        (context) => {
          const { business: b, all } = access(context);
          return {
            businesses: all.map((x) => ({ slug: x.slug, name: x.name })),
            business: {
              slug: b.slug,
              name: b.name,
              timezone: b.timezone,
              isOwner: b.owner_id === context.user.id,
            },
            rooms: listRooms(db, b.id),
            locations: listLocations(db, b.id),
            admins: businesses.admins(b),
            promos: promos(b.id),
            day: day(b, context.query.get('date'), context.now),
          };
        },
      ],
      [
        'GET',
        /^\/api\/admin\/day$/,
        (context) => day(access(context).business, context.query.get('date'), context.now),
      ],
      [
        'POST',
        /^\/api\/admin\/rooms$/,
        (context) => ({ roomIds: createRooms(db, access(context).business.id, context.body) }),
      ],
      [
        'PUT',
        /^\/api\/admin\/rooms\/(\d+)$/,
        (context) => {
          updateRoom(db, access(context).business.id, context.params[0], context.body);
          return { ok: true };
        },
      ],
      [
        'POST',
        /^\/api\/admin\/locations\/(\d+)$/,
        (context) => {
          renameLocation(db, access(context).business.id, Number(context.params[0]), context.body.name);
          return { ok: true };
        },
      ],
      [
        'POST',
        /^\/api\/admin\/locations\/(\d+)\/remove$/,
        (context) => {
          removeLocation(db, access(context).business.id, Number(context.params[0]));
          return { ok: true };
        },
      ],
      [
        'POST',
        /^\/api\/admin\/promos$/,
        (context) => {
          const code = bookings.promoCode(context.body.code);
          const { percent, maxUses = null } = context.body;
          if (!code || !/^[\p{L}\d-]+$/u.test(code)) {
            throw new HttpError(400, 'Промокод состоит из букв, цифр и дефиса');
          }
          if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
            throw new HttpError(400, 'Скидка должна быть от 1 до 100 процентов');
          }
          if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
            throw new HttpError(400, 'Число использований должно быть больше нуля');
          }
          const { changes } = db
            .prepare('INSERT INTO promo_codes VALUES (?,?,?,?) ON CONFLICT DO NOTHING')
            .run(access(context).business.id, code, percent, maxUses);
          if (!changes) throw new HttpError(409, 'Такой промокод уже есть');
          return { ok: true };
        },
      ],
      [
        'POST',
        /^\/api\/admin\/promos\/remove$/,
        (context) => {
          db.prepare('DELETE FROM promo_codes WHERE business_id = ? AND code = ?').run(
            access(context).business.id,
            String(context.body.code),
          );
          return { ok: true };
        },
      ],
      [
        'GET',
        /^\/api\/admin\/slots$/,
        (context) => {
          const { business } = access(context);
          const { roomId, exceptId } = quoteQuery(context.query);
          const request = { roomId, exceptId, date: context.query.get('date'), now: context.now };
          return bookings.possibleStarts(db, business, request);
        },
      ],
      [
        'GET',
        /^\/api\/admin\/quote$/,
        (context) => {
          const { business } = access(context);
          return bookings.adminQuote(db, business, { ...quoteQuery(context.query), now: context.now });
        },
      ],
      [
        'POST',
        /^\/api\/admin\/bookings$/,
        (context) => {
          const { business } = access(context);
          const client = auth.personFrom(context.body);
          const { bookingIds, total } = bookings.createBooking(db, emit, business, {
            ...adminBody(context),
            promo: context.body.promo,
            comment: context.body.comment,
            repeat: context.body.repeat,
            expectedTotal: context.body.expectedTotal,
            ...ofAdmin(context),
            adminId: context.user.id,
            resolveClient: () => ({ ...client, user: auth.invitedUser(db, client, context.now) }),
          });
          return { bookingIds, total };
        },
      ],
      [
        'POST',
        /^\/api\/admin\/bookings\/(\d+)\/move$/,
        (context) => {
          const { version, expectedTotal } = context.body;
          const request = { ...adminBody(context), version, expectedTotal, now: context.now };
          const b = bookings.moveBooking(db, emit, access(context).business, context.params[0], request);
          return { version: b.version, price: b.price };
        },
      ],
      [
        'POST',
        /^\/api\/admin\/bookings\/(\d+)\/status$/,
        (context) => {
          const { business } = access(context);
          const { status, paymentStatus, version } = context.body;
          const change = { status, paymentStatus, version, ...ofAdmin(context) };
          const b = db.transaction(() => bookings.changeStatus(db, emit, business, context.params[0], change));
          return { version: b.version };
        },
      ],
      [
        'POST',
        /^\/api\/admin\/bookings\/(\d+)\/cancel$/,
        (context) => {
          const scope = { businessId: access(context).business.id };
          const cancel = context.body.series ? bookings.cancelSeries : bookings.cancelBooking;
          db.transaction(() => cancel(db, emit, scope, context.params[0], ofAdmin(context)));
          return { ok: true };
        },
      ],

      [
        'GET',
        /^\/api\/businesses\/([\w-]+)$/,
        ({ params, query, now }) => {
          const business = businesses.bySlug(params[0]);
          const today = localTime(now, business.timezone).date;
          const lastDate = addDays(today, bookings.CLIENT_DAYS - 1);
          const wanted = query.get('date');
          const date = parseDate(wanted) === null || wanted < today || wanted > lastDate ? today : wanted;
          return {
            name: business.name,
            timezone: business.timezone,
            today,
            lastDate,
            date,
            freeDates: bookings.freeDates(db, business, { date: today, days: 7, now }),
            rooms: bookings.dayForClients(db, business, date, now),
          };
        },
      ],
      [
        'GET',
        /^\/api\/businesses\/([\w-]+)\/quote$/,
        ({ params, query, now }) =>
          bookings.quote(db, businesses.bySlug(params[0]), {
            ...quoteQuery(query),
            exceptId: 0,
            now,
            days: bookings.CLIENT_DAYS,
          }).quote,
      ],
      [
        'POST',
        /^\/api\/businesses\/([\w-]+)\/bookings$/,
        ({ params, body, user, login, googleUser, now }) => {
          const business = businesses.bySlug(params[0]);
          const client = auth.personFrom(body);
          const isVerified = user?.phone === client.phone; // вошедшему клиенту код повторно не нужен
          if (!isVerified) auth.verifyCode(client.phone, body.code);
          const result = bookings.createBooking(db, emit, business, {
            roomId: body.roomId,
            startsAt: body.startsAt,
            minutes: body.minutes,
            promo: body.promo,
            comment: body.comment,
            expectedTotal: body.expectedTotal,
            source: 'client',
            now,
            resolveClient: () => ({
              ...client,
              user: isVerified ? user : google.bind(auth.verifiedUser(db, client, now), googleUser),
            }),
          });
          if (!isVerified) login(result.user);
          return { bookingId: result.bookingIds[0], total: result.total };
        },
      ],
      ['GET', /^\/api\/my\/bookings$/, ({ user }) => ({ bookings: bookings.clientBookings(db, need(user).id) })],
      [
        'POST',
        /^\/api\/my\/bookings\/(\d+)\/cancel$/,
        ({ user, params, now }) => {
          const scope = { clientId: need(user).id };
          db.transaction(() => bookings.cancelBooking(db, emit, scope, params[0], { source: 'client', now }));
          return { ok: true };
        },
      ],
    ],
  };
};

const quoteQuery = (query) => ({
  roomId: Number(query.get('room')),
  startsAt: Number(query.get('startsAt')),
  minutes: Number(query.get('minutes')),
  exceptId: Number(query.get('except')) || 0,
  promo: bookings.promoCode(query.get('promo')),
});
