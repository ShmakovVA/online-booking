import * as auth from './auth.js';
import { HttpError } from './errors.js';
import { createGoogle } from './google.js';
import { account } from './modules/account.js';
import { business, createBusinesses } from './modules/business.js';
import { integration } from './modules/integration.js';
import { deliverDue } from './modules/outbox.js';
import { rental } from './modules/rental.js';
import { report } from './modules/report.js';

/** Модули платформы. Новый модуль (CRM, финансы, расписание) добавляется строкой в этот список. */
const MODULES = [account, business, rental, integration, report];

/**
 * Маршрут: метод, адрес, обработчик и настройки. isRaw: обработчику нужен исходный текст, например для проверки подписи.
 * @typedef {[string, RegExp, (context: any) => any, { isRaw?: boolean }?]} Route
 *
 * Модуль объявляет свои маршруты и подписки на события других модулей (on). Модули не вызывают маршруты друг
 * друга, а о брони узнают из событий, поэтому новый модуль не требует правок в аренде.
 * @typedef {(core: any) => { routes: Route[], on?: Record<string, (type: string, data: any, context: any) => void> }} Module
 */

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

/**
 * Приложение без привязки к среде: принимает Request, возвращает Response.
 * @param {import('./schema.js').Db} db
 * @param {{ secureCookie?: boolean, customWebhooks?: boolean, google?: import('./google.js').GoogleConfig }} config
 */
export function createApp(db, config = {}) {
  const google = createGoogle(db, config.google);
  const businesses = createBusinesses(db);
  const listeners = new Map();

  const need = (user) => {
    if (!user) throw new HttpError(401, 'Войдите по номеру телефона');
    return user;
  };
  /** Права проверяются на каждый запрос: удалённый администратор теряет доступ сразу. */
  const access = ({ user, query }) => {
    const all = businesses.managedBy(need(user).id);
    const slug = query.get('business');
    const current = slug ? all.find((b) => b.slug === slug) : all[0];
    if (!current) throw new HttpError(403, 'Нет доступа к этому бизнесу');
    return { business: current, all };
  };
  const owner = (context) => {
    const { business: current } = access(context);
    if (current.owner_id !== context.user.id) throw new HttpError(403, 'Это может сделать только владелец');
    return current;
  };
  /** Событие обрабатывается сразу и в той же транзакции: либо сохранится всё, либо ничего. */
  const emit = (type, data, context) => {
    for (const listener of listeners.get(type) ?? []) listener(type, data, context);
  };

  const core = {
    db,
    config,
    google,
    businesses,
    need,
    access,
    owner,
    emit,
    json,
    self: (request) => fetchSafe(request),
  };
  /** @type {Route[]} */
  const routes = [];
  for (const module of MODULES) {
    const { routes: own, on = {} } = module(core);
    routes.push(...own);
    for (const [type, listener] of Object.entries(on)) listeners.set(type, [...(listeners.get(type) ?? []), listener]);
  }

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
  };

  /** @param {Request} request @returns {Promise<Response>} */
  async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const now = Date.now();

    const plain = PLAIN[`${request.method} ${path}`];
    if (plain) return plain(request, url, now);

    for (const [method, pattern, handler, { isRaw = false } = {}] of routes) {
      const match = method === request.method && pattern.exec(path);
      if (!match) continue;
      const cookies = auth.parseCookies(request);
      const raw = method === 'GET' ? '' : await readBody(request);
      const setCookies = [];
      const cookie = (name, token) => setCookies.push(auth.sessionCookie(name, token, Boolean(config.secureCookie)));
      const result = await handler({
        now,
        raw,
        request,
        body: method === 'GET' || isRaw ? undefined : parseJson(request, raw),
        googleUser: google.session(cookies.gid, now),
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
      const response = result instanceof Response ? result : json(200, result);
      for (const c of setCookies) response.headers.append('set-cookie', c);
      return response;
    }
    throw new HttpError(404, 'Не найдено');
  }

  /** @param {Request} request @returns {Promise<Response>} */
  async function fetchSafe(request) {
    try {
      return await handle(request);
    } catch (error) {
      if (error instanceof HttpError) return json(error.status, { error: error.message });
      console.error(error);
      return json(500, { error: 'Внутренняя ошибка' });
    }
  }

  return {
    fetch: fetchSafe,
    /** Отправляет накопившиеся события. Без внешнего адреса они приходят во встроенную имитацию. */
    deliver: ({ url, retryBaseMs } = /** @type {{ url?: string, retryBaseMs?: number }} */ ({})) => {
      const mock = 'http://localhost/mock/webhook';
      const send = (to, init) => (to === mock ? fetchSafe(new Request(to, init)) : fetch(to, init));
      return deliverDue(db, { url: url || mock, retryBaseMs, send });
    },
  };
}

function withHeaders(response) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value);
  return response;
}
