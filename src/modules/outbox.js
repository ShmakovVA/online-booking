import { randomUUID } from 'node:crypto';

import { signedHeaders } from './signature.js';

const MAX_ATTEMPTS = 8;
const TIMEOUT_MS = 5000;
const LEASE_MS = 30_000;

/** Состояние брони целиком: получателю не нужно собирать его из прошлых событий. */
export const bookingData = (b, business) => ({
  bookingId: b.id,
  externalId: b.external_id,
  version: b.version,
  status: b.status,
  paymentStatus: b.payment_status,
  room: { id: b.room_id, name: b.room_name, location: b.location },
  startsAt: new Date(b.starts_at).toISOString(),
  endsAt: new Date(b.ends_at).toISOString(),
  timezone: business.timezone,
  price: b.price,
  currency: 'RUB',
  promo: b.promo,
  seriesId: b.series_id,
  comment: b.comment,
  client: { firstName: b.first_name, lastName: b.last_name, phone: b.phone },
});

export const fullBooking = (db, id) =>
  db
    .prepare(
      `SELECT b.*, r.name AS room_name, COALESCE(l.name, '') AS location, u.phone FROM bookings b
       JOIN rooms r ON r.id = b.room_id LEFT JOIN locations l ON l.id = r.location_id JOIN users u ON u.id = b.client_id WHERE b.id = ?`,
    )
    .get(id);

/** Ставит событие в очередь. Вызывается внутри транзакции, которая меняет бронь. */
export function enqueue(db, type, bookingId, { business, source, now }) {
  const id = randomUUID();
  const event = {
    id,
    type,
    createdAt: new Date(now).toISOString(),
    source,
    business: { slug: business.slug, name: business.name },
    data: bookingData(fullBooking(db, bookingId), business),
  };
  db.prepare(
    `INSERT INTO webhook_events (id, business_id, booking_id, type, payload, next_attempt_at, created_at)
     VALUES (?,?,?,?,?,?,?)`,
  ).run(id, business.id, bookingId, type, JSON.stringify(event), now, now);
}

/** Событие ждёт, пока не уйдут предыдущие события той же брони: порядок для получателя сохраняется. */
const IS_FIRST = `status = 'pending' AND NOT EXISTS (
  SELECT 1 FROM webhook_events p WHERE p.booking_id = e.booking_id AND p.status = 'pending' AND p.rowid < e.rowid)`;

/** Доставка «минимум один раз»: получатель отсекает дубли по X-Webhook-Id. */
export async function deliverDue(db, { url, retryBaseMs = 2000, send = fetch }) {
  const due = db
    .prepare(
      `SELECT e.*, b.webhook_url, b.webhook_secret FROM webhook_events e JOIN businesses b ON b.id = e.business_id
       WHERE ${IS_FIRST} AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT 20`,
    )
    .all(Date.now());
  await Promise.all(
    due.map(async (event) => {
      // Аренда события: второй экземпляр сервиса не возьмёт его, а после падения оно вернётся в очередь.
      const claimed = db
        .prepare(
          `UPDATE webhook_events SET next_attempt_at = ?, attempts = attempts + 1
      WHERE id = ? AND status = 'pending' AND attempts = ?`,
        )
        .run(Date.now() + LEASE_MS, event.id, event.attempts).changes;
      if (!claimed) return;

      const attempt = event.attempts + 1;
      let isOk = false;
      let result;
      try {
        const res = await send(event.webhook_url ?? url, {
          method: 'POST',
          headers: {
            ...signedHeaders(event.payload, event.webhook_secret, Date.now()),
            'x-webhook-id': event.id,
          },
          body: event.payload,
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        await res.body?.cancel();
        isOk = res.ok;
        result = `HTTP ${res.status}`;
      } catch (error) {
        result = error.name === 'TimeoutError' ? 'таймаут' : (error.cause?.code ?? error.message);
      }
      let status = 'pending';
      if (isOk) status = 'delivered';
      else if (attempt >= MAX_ATTEMPTS) status = 'failed';
      db.prepare(
        'UPDATE webhook_events SET status = ?, next_attempt_at = ?, last_result = ?, payload = ? WHERE id = ?',
      ).run(
        status,
        Date.now() + retryBaseMs * 2 ** (attempt - 1),
        result,
        isOk ? '' : event.payload, // доставленное событие не хранит копию личных данных
        event.id,
      );
    }),
  );
}

/** Когда нужно проснуться для следующей попытки; null, если очередь пуста. */
export const nextAttemptAt = (db) =>
  db.prepare(`SELECT MIN(next_attempt_at) AS at FROM webhook_events e WHERE ${IS_FIRST}`).get().at;

export function startWorker(deliver, pollMs) {
  let isStopped = false;
  let timer;
  const loop = async () => {
    try {
      await deliver();
    } catch (error) {
      console.error('webhook worker:', error);
    }
    if (!isStopped) timer = setTimeout(loop, pollMs);
  };
  timer = setTimeout(loop, 0);
  return () => {
    isStopped = true;
    clearTimeout(timer);
  };
}
