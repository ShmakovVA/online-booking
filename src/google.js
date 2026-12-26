import { createPublicKey, randomBytes, verify } from 'node:crypto';

import { parseCookies, SESSION_MS, sessionCookie, sha } from './auth.js';
import { HttpError } from './errors.js';

/**
 * @typedef {object} GoogleConfig
 * @property {boolean} required без входа через Google нельзя подтвердить телефон
 * @property {string} [clientId]
 * @property {string} publicUrl внешний адрес сервиса без завершающей косой черты
 * @property {string} [authUrl]
 * @property {string} [certsUrl]
 */

const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const FLOW_SECONDS = 600;
/** Иначе один человек мог бы занять все места чужого календаря, меняя выдуманные номера. */
const MAX_PHONES = 10;
// eslint-disable-next-line security/detect-unsafe-regex -- один необязательный блок без вложенных повторов
const safeNext = (path) => (/^\/(?:admin|my|c\/[\w-]+)?$/.test(path ?? '') ? path : '/');
/** Фото принимаем только с серверов Google: этот же адрес разрешён в CSP. */
const safePicture = (url) =>
  typeof url === 'string' && /^https:\/\/[\w-]+\.googleusercontent\.com\//.test(url) ? url : null;
const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

/**
 * Вход через Google по OpenID Connect: response_type=id_token, ответ приходит POST-формой.
 * Секрет клиента не нужен: подпись токена проверяется открытыми ключами Google.
 * @param {import('./schema.js').Db} db
 * @param {GoogleConfig} [config]
 */
export function createGoogle(db, config = { required: false, publicUrl: '' }) {
  const authUrl = config.authUrl || 'https://accounts.google.com/o/oauth2/v2/auth';
  const certsUrl = config.certsUrl || 'https://www.googleapis.com/oauth2/v3/certs';
  const redirectUri = `${config.publicUrl}/auth/google/callback`;
  const secure = config.publicUrl.startsWith('https:');
  let keys = [];

  async function signingKey(kid) {
    let key = keys.find((k) => k.kid === kid);
    if (!key) {
      const res = await fetch(certsUrl, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new HttpError(502, 'Google временно недоступен');
      keys = (await res.json()).keys;
      key = keys.find((k) => k.kid === kid);
    }
    if (!key) throw new HttpError(401, 'Не удалось проверить вход через Google');
    return createPublicKey({ key, format: 'jwk' });
  }

  async function verifyToken(token, nonce, now) {
    const fail = () => new HttpError(401, 'Не удалось проверить вход через Google');
    const [head, payload, signature] = String(token ?? '').split('.', 3);
    let header;
    let claims;
    try {
      header = decode(head);
      claims = decode(payload);
    } catch {
      throw fail();
    }
    if (header.alg !== 'RS256') throw fail();
    const key = await signingKey(header.kid);
    const valid =
      verify('RSA-SHA256', Buffer.from(`${head}.${payload}`), key, Buffer.from(signature ?? '', 'base64url')) &&
      ISSUERS.has(claims.iss) &&
      claims.aud === config.clientId &&
      claims.exp * 1000 > now &&
      claims.nonce === nonce &&
      claims.email_verified === true &&
      typeof claims.sub === 'string';
    if (!valid) throw fail();
    return { sub: claims.sub, email: claims.email, picture: safePicture(claims.picture) };
  }

  // Google возвращает пользователя межсайтовым POST, поэтому этой cookie нужен SameSite=None.
  const flowCookie = (value, maxAge) =>
    `gflow=${value}; Path=/auth/google; HttpOnly; Secure; SameSite=None; Max-Age=${maxAge}`;

  return {
    required: config.required,

    start(url) {
      if (!config.clientId) throw new HttpError(503, 'Вход через Google ещё не настроен');
      const nonce = randomBytes(24).toString('base64url');
      const next = Buffer.from(safeNext(url.searchParams.get('next'))).toString('base64url');
      const target = new URL(authUrl);
      target.search = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: redirectUri,
        response_type: 'id_token',
        response_mode: 'form_post',
        scope: 'openid email profile',
        prompt: 'select_account',
        nonce,
        state: nonce,
      }).toString();
      return new Response(null, {
        status: 302,
        headers: {
          location: target.href,
          'set-cookie': flowCookie(`${nonce}.${next}`, FLOW_SECONDS),
          'cache-control': 'no-store',
        },
      });
    },

    async callback(form, request, now) {
      const [nonce, next] = (parseCookies(request).gflow ?? '').split('.', 2);
      if (!nonce || form.get('state') !== nonce) throw new HttpError(401, 'Вход через Google устарел. Начните снова');
      const { sub, email, picture } = await verifyToken(form.get('id_token'), nonce, now);
      const token = randomBytes(32).toString('base64url');
      db.prepare('DELETE FROM google_sessions WHERE expires_at < ?').run(now);
      db.prepare('INSERT INTO google_sessions VALUES (?,?,?,?,?)').run(
        sha(token),
        sub,
        email,
        now + SESSION_MS,
        picture,
      );
      const response = new Response(null, {
        status: 303,
        headers: { location: safeNext(Buffer.from(next ?? '', 'base64url').toString()), 'cache-control': 'no-store' },
      });
      response.headers.append('set-cookie', sessionCookie('gid', token, secure));
      response.headers.append('set-cookie', flowCookie('', 0));
      return response;
    },

    session: (token, now) =>
      config.required && token // выключили Google: прежние входы через него ничего не значат
        ? db
            .prepare('SELECT sub, email, picture FROM google_sessions WHERE token_hash = ? AND expires_at > ?')
            .get(sha(token), now)
        : undefined,

    /** Номер, который этот аккаунт Google подтверждал последним: подсказка для повторного входа. */
    lastPhone: (googleUser) =>
      googleUser
        ? (db.prepare('SELECT phone FROM users WHERE google_sub = ? ORDER BY id DESC').get(googleUser.sub)?.phone ??
          null)
        : null,

    logout: (token) => token && db.prepare('DELETE FROM google_sessions WHERE token_hash = ?').run(sha(token)),

    /** Закрепляет номер за первым подтвердившим его аккаунтом Google; остальным отказывает. */
    bind(user, googleUser) {
      if (!config.required) return user;
      if (!googleUser) throw new HttpError(401, 'Сначала войдите через Google');
      if (!user) return user;
      if (user.google_sub && user.google_sub !== googleUser.sub) {
        throw new HttpError(403, 'Этот номер закреплён за другим аккаунтом Google');
      }
      if (user.google_sub) return user;
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM users WHERE google_sub = ?').get(googleUser.sub);
      if (n >= MAX_PHONES) {
        throw new HttpError(403, `К аккаунту Google можно привязать не больше ${MAX_PHONES} номеров`);
      }
      db.prepare('UPDATE users SET google_sub = ? WHERE id = ?').run(googleUser.sub, user.id);
      return user;
    },
  };
}
