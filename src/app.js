import * as auth from './auth.js';
import * as booking from './booking.js';
import { HttpError } from './errors.js';
import { createGoogle } from './google.js';
import { validSignature } from './webhook.js';

const TYPES = { js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml' };
const isPage = (path) => ['/', '/admin', '/my'].includes(path) || /^\/c\/[\w-]+$/.test(path);
const MAX_BODY = 64 * 1024;

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'content-security-policy':
    "default-src 'self'; img-src 'self' https://*.googleusercontent.com; base-uri 'none'; object-src 'none'; frame-ancestors 'none'",
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

const respond = (status, body, headers = {}) =>
  new Response(body, { status, headers: { ...SECURITY_HEADERS, ...headers } });
const json = (status, data) =>
  respond(status, JSON.stringify(data), {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });

/** Страницы и файлы интерфейса. @param {Record<string, string>} files имя файла -> содержимое */
export function serveStatic(files, request) {
  const path = new URL(request.url).pathname;
  const name = isPage(path) ? 'index.html' : path.slice(1);
  // HEAD присылают мессенджеры и проверки доступности
  if (!['GET', 'HEAD'].includes(request.method) || !Object.hasOwn(files, name)) return null;
  const type = TYPES[name.split('.').pop()];
  const body = request.method === 'HEAD' ? null : files[name];
  return respond(200, body, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache' });
}

async function readBody(request) {
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for await (const chunk of request.body ?? []) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Слишком большой запрос');
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

function parseJson(request, raw) {
  // Требование JSON вместе с SameSite-cookie закрывает CSRF через обычные HTML-формы.
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new HttpError(415, 'Ожидается JSON');
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Некорректный JSON');
  }
  if (!body || typeof body !== 'object') throw new HttpError(400, 'Некорректный JSON');
  return body;
}

const publicUser = (u) => (u ? { firstName: u.first_name, lastName: u.last_name, phone: u.phone } : null);

/** Имя, фамилия и телефон из тела запроса, уже проверенные. */
const personFrom = (body) => ({
  firstName: auth.requireName(body.firstName, 'имя'),
  lastName: auth.requireName(body.lastName, 'фамилию'),
  phone: auth.normalizePhone(body.phone),
});

/**
 * Приложение без привязки к среде: принимает Request, возвращает Response.
 * @param {import('./schema.js').Db} db
 * @param {{ webhookSecret: string, secureCookie?: boolean, onMockWebhook?: (raw: string) => void,
 * google?: import('./google.js').GoogleConfig }} config
 */
export function createApp(db, { webhookSecret, secureCookie = false, onMockWebhook = () => {}, google: googleConfig }) {
  const google = createGoogle(db, googleConfig);

  const need = (user) => {
    if (!user) throw new HttpError(401, 'Войдите по номеру телефона');
    return user;
  };
  /** Права проверяются на каждый запрос: удалённый администратор теряет доступ сразу. */
  const needCalendar = ({ user, query }) => {
    const calendars = booking.adminCalendars(db, need(user).id);
    const slug = query.get('calendar');
    const calendar = slug ? calendars.find((c) => c.slug === slug) : calendars[0];
    if (!calendar) throw new HttpError(403, 'Нет доступа к календарю');
    return { calendar, calendars };
  };
  const needOwner = (context) => {
    const { calendar } = needCalendar(context);
    if (calendar.owner_id !== context.user.id) throw new HttpError(403, 'Это может сделать только владелец календаря');
    return calendar;
  };
  const isAdmin = (user) => booking.adminCalendars(db, user.id).length > 0;

  /** @type {[string, RegExp, (ctx: any) => object][]} */
  const routes = [
    [
      'GET',
      /^\/api\/me$/,
      ({ user, googleUser }) => ({
        user: publicUser(user),
        isAdmin: Boolean(user && isAdmin(user)),
        google: {
          required: google.required,
          email: googleUser?.email ?? null,
          picture: googleUser?.picture ?? null,
          phone: google.lastPhone(googleUser),
        },
      }),
    ],

    ['POST', /^\/api\/auth\/code$/, ({ body }) => ({ phone: auth.normalizePhone(body.phone) })],

    [
      'POST',
      /^\/api\/auth\/login$/,
      ({ body, login, googleUser }) => {
        const phone = auth.normalizePhone(body.phone);
        auth.verifyCode(phone, body.code);
        const user = db.transaction(() => google.bind(auth.findUser(db, phone), googleUser));
        if (!user) throw new HttpError(404, 'Этот номер ещё не зарегистрирован');
        login(user);
        return { isAdmin: isAdmin(user) };
      },
    ],

    [
      'POST',
      /^\/api\/auth\/register$/,
      ({ body, login, googleUser, now }) => {
        const phone = auth.normalizePhone(body.phone);
        auth.verifyCode(phone, body.code);
        login(
          db.transaction(() => {
            const user = google.bind(auth.verifiedUser(db, { ...body, phone }, now), googleUser);
            booking.ensureCalendar(db, user, body.businessName, body.timezone);
            return user;
          }),
        );
        return { ok: true };
      },
    ],

    [
      'POST',
      /^\/api\/auth\/logout$/,
      ({ logout }) => {
        logout();
        return { ok: true };
      },
    ],

    [
      'GET',
      /^\/api\/admin$/,
      (context) => {
        const { calendar: c, calendars } = needCalendar(context);
        return {
          calendars: calendars.map((x) => ({ slug: x.slug, title: booking.calendarTitle(x) })),
          calendar: {
            slug: c.slug,
            title: booking.calendarTitle(c),
            timezone: c.timezone,
            days: c.days,
            hours: c.hours,
            format: c.format,
            capacity: c.capacity,
            configured: Boolean(c.configured),
            version: c.version,
            isOwner: c.owner_id === context.user.id,
          },
          admins: booking.listAdmins(db, c),
          bookings: booking.calendarBookings(db, c.id, context.now),
          slots: booking.availableSlots(db, c, context.now),
        };
      },
    ],

    [
      'POST',
      /^\/api\/admin\/calendars$/,
      (ctx) => {
        const { user } = ctx;
        needCalendar(ctx); // новый бизнес добавляет тот, кто уже ведёт календарь
        const name = auth.requireName(ctx.body.businessName, 'название бизнеса');
        return { slug: db.transaction(() => booking.createCalendar(db, user, name, ctx.body.timezone)) };
      },
    ],

    [
      'PUT',
      /^\/api\/admin\/schedule$/,
      (context) => {
        booking.saveSchedule(db, needCalendar(context).calendar.id, context.body);
        return { ok: true };
      },
    ],

    [
      'POST',
      /^\/api\/admin\/bookings$/,
      (context) => {
        const { calendar } = needCalendar(context);
        const client = personFrom(context.body);
        const { bookingId } = booking.createBooking(db, {
          slug: calendar.slug,
          startsAt: context.body.startsAt,
          now: context.now,
          adminId: context.user.id,
          resolveClient: () => ({ ...client, user: auth.invitedUser(db, client, context.now) }),
        });
        return { bookingId };
      },
    ],

    [
      'POST',
      /^\/api\/admin\/bookings\/(\d+)\/cancel$/,
      (context) => {
        booking.cancelBooking(
          db,
          { calendarId: needCalendar(context).calendar.id },
          Number(context.params[0]),
          context.now,
        );
        return { ok: true };
      },
    ],

    [
      'POST',
      /^\/api\/admin\/admins$/,
      (context) => {
        const calendar = needOwner(context);
        const person = personFrom(context.body);
        db.transaction(() => {
          const user = auth.invitedUser(db, person, context.now);
          booking.addAdmin(db, calendar.id, user, person.firstName, person.lastName);
        });
        return { ok: true };
      },
    ],

    [
      'POST',
      /^\/api\/admin\/admins\/(\d+)\/remove$/,
      (context) => {
        booking.removeAdmin(db, needOwner(context), Number(context.params[0]));
        return { ok: true };
      },
    ],

    [
      'GET',
      /^\/api\/calendars\/([\w-]+)$/,
      ({ params, now }) => {
        const c = booking.calendarBySlug(db, params[0]);
        return {
          title: booking.calendarTitle(c),
          timezone: c.timezone,
          format: c.format,
          slots: booking.availableSlots(db, c, now),
        };
      },
    ],

    [
      'POST',
      /^\/api\/calendars\/([\w-]+)\/bookings$/,
      ({ params, body, user, login, googleUser, now }) => {
        const client = personFrom(body);
        const isVerified = user?.phone === client.phone; // вошедшему клиенту код повторно не нужен
        if (!isVerified) auth.verifyCode(client.phone, body.code);
        const result = booking.createBooking(db, {
          slug: params[0],
          startsAt: body.startsAt,
          now,
          resolveClient: () => ({
            ...client,
            user: isVerified ? user : google.bind(auth.verifiedUser(db, client, now), googleUser),
          }),
        });
        if (!isVerified) login(result.user);
        return { bookingId: result.bookingId };
      },
    ],

    ['GET', /^\/api\/my\/bookings$/, ({ user }) => ({ bookings: booking.clientBookings(db, need(user).id) })],

    [
      'POST',
      /^\/api\/my\/bookings\/(\d+)\/cancel$/,
      ({ user, params, now }) => {
        booking.cancelBooking(db, { clientId: need(user).id }, Number(params[0]), now);
        return { ok: true };
      },
    ],
  ];

  /** Маршруты с точным адресом, которым не нужна сессия. */
  const PLAIN = {
    'GET /healthz': () => {
      db.prepare('SELECT 1 AS ok').get();
      return json(200, { ok: true });
    },
    'GET /favicon.ico': () => respond(204, null),
    'GET /auth/google': (_request, url) => withHeaders(google.start(url)),
    'POST /auth/google/callback': async (request, _url, now) =>
      withHeaders(await google.callback(new URLSearchParams(await readBody(request)), request, now)),
    // Локальная имитация внешней системы.
    'POST /mock/webhook': async (request) => {
      const raw = await readBody(request);
      if (!validSignature(raw, request.headers.get('x-webhook-signature'), webhookSecret)) {
        throw new HttpError(401, 'Неверная подпись');
      }
      onMockWebhook(raw);
      return json(200, { received: true });
    },
  };

  /** @param {Request} request @returns {Promise<Response>} */
  async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const now = Date.now();

    const plain = PLAIN[`${request.method} ${path}`];
    if (plain) return plain(request, url, now);

    for (const [method, pattern, handler] of routes) {
      const match = method === request.method && pattern.exec(path);
      if (!match) continue;
      const cookies = auth.parseCookies(request);
      const body = method === 'GET' ? undefined : parseJson(request, await readBody(request));
      const setCookies = [];
      const cookie = (name, token) => setCookies.push(auth.sessionCookie(name, token, secureCookie));
      const googleUser = google.session(cookies.gid, now);
      const result = handler({
        now,
        body,
        googleUser,
        params: match.slice(1),
        query: url.searchParams,
        user: auth.sessionUser(db, cookies.sid, now),
        login: (u) => cookie('sid', auth.createSession(db, u.id, now)),
        logout: () => {
          auth.deleteSession(db, cookies.sid);
          google.logout(cookies.gid);
          cookie('sid', '');
          cookie('gid', '');
        },
      });
      const response = json(200, result);
      for (const c of setCookies) response.headers.append('set-cookie', c);
      return response;
    }
    throw new HttpError(404, 'Не найдено');
  }

  return {
    /** @param {Request} request @returns {Promise<Response>} */
    async fetch(request) {
      try {
        return await handle(request);
      } catch (error) {
        if (error instanceof HttpError) return json(error.status, { error: error.message });
        console.error(error);
        return json(500, { error: 'Внутренняя ошибка' });
      }
    },
  };
}

function withHeaders(response) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value);
  return response;
}
