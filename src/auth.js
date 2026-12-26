import { createHash, randomBytes } from 'node:crypto';

import { HttpError } from './errors.js';

export const SESSION_MS = 30 * 24 * 3_600_000;
export const sha = (s) => createHash('sha256').update(s).digest('hex');

export function normalizePhone(raw) {
  const text = String(raw ?? '').trim();
  let digits = text.replaceAll(/\D/g, '');
  if (!text.startsWith('+')) {
    if (digits.length === 11 && digits[0] === '8') digits = '7' + digits.slice(1);
    else if (digits.length === 10) digits = '7' + digits;
  }
  if (!/^[1-9]\d{9,14}$/.test(digits)) throw new HttpError(400, 'Проверьте номер телефона');
  return '+' + digits;
}

/** Единственная точка, которую нужно заменить при подключении настоящего SMS-провайдера. */
export function verifyCode(_phone, code) {
  if (String(code ?? '') !== '0000') throw new HttpError(401, 'Неверный код подтверждения');
}

export function requireName(value, label) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 60) throw new HttpError(400, `Укажите ${label}`);
  return name;
}

/** Имя, фамилия и телефон из тела запроса, уже проверенные. */
export const personFrom = (body) => ({
  firstName: requireName(body.firstName, 'имя'),
  lastName: requireName(body.lastName, 'фамилию'),
  phone: normalizePhone(body.phone),
});

export const findUser = (db, phone) => db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);

/**
 * Пользователь после подтверждения телефона кодом. Если номер раньше внёс администратор,
 * имя заменяется на то, что указал сам владелец номера.
 */
export function verifiedUser(db, { phone, firstName, lastName }, now) {
  const existing = findUser(db, phone);
  if (existing?.verified) return existing;
  return db
    .prepare(
      `INSERT INTO users (phone, first_name, last_name, verified, created_at) VALUES (?,?,?,1,?)
      ON CONFLICT (phone) DO UPDATE SET first_name = excluded.first_name, last_name = excluded.last_name, verified = 1
      RETURNING *`,
    )
    .get(phone, requireName(firstName, 'имя'), requireName(lastName, 'фамилию'), now);
}

/** Пользователь, которого вносит администратор. Данные существующего не меняются. */
export function invitedUser(db, { phone, firstName, lastName }, now) {
  return (
    findUser(db, phone) ??
    db
      .prepare('INSERT INTO users (phone, first_name, last_name, created_at) VALUES (?,?,?,?) RETURNING *')
      .get(phone, requireName(firstName, 'имя'), requireName(lastName, 'фамилию'), now)
  );
}

export function createSession(db, userId, now) {
  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(sha(token), userId, now + SESSION_MS);
  return token;
}

export const sessionUser = (db, token, now) =>
  token
    ? db
        .prepare(
          'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?',
        )
        .get(sha(token), now)
    : undefined;

export const deleteSession = (db, token) =>
  token && db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));

export const parseCookies = (request) =>
  Object.fromEntries(
    [...(request.headers.get('cookie') ?? '').matchAll(/(?:^|;\s*)(\w+)=([\w.-]+)/g)].map((m) => [m[1], m[2]]),
  );

export const sessionCookie = (name, token, secure) =>
  `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? SESSION_MS / 1000 : 0}${secure ? '; Secure' : ''}`;
