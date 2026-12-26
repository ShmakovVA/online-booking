import { createHmac, timingSafeEqual } from 'node:crypto';

const MAX_AGE_MS = 5 * 60_000;

const sign = (body, timestamp, secret) =>
  'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

/** Заголовки подписи, одинаковые для событий в обе стороны. */
export const signedHeaders = (body, secret, now) => ({
  'content-type': 'application/json',
  'x-webhook-timestamp': String(now),
  'x-webhook-signature': sign(body, now, secret),
});

/** Время входит в подпись: перехваченный запрос через пять минут уже не примут. */
export function isSigned(body, headers, secret, now) {
  const timestamp = headers.get('x-webhook-timestamp') ?? '';
  if (!/^\d{13}$/.test(timestamp) || Math.abs(now - Number(timestamp)) > MAX_AGE_MS) return false;
  const expected = Buffer.from(sign(body, timestamp, secret));
  const given = Buffer.from(headers.get('x-webhook-signature') ?? '');
  return expected.length === given.length && timingSafeEqual(expected, given);
}
