import { createHmac, timingSafeEqual } from 'node:crypto';

const MAX_ATTEMPTS = 8;
const TIMEOUT_MS = 5000;
const LEASE_MS = 30_000;

const sign = (body, secret) => 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');

export function validSignature(body, header, secret) {
  const a = Buffer.from(sign(body, secret));
  const b = Buffer.from(String(header ?? ''));
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Доставка «минимум один раз»: получатель отсекает дубли по X-Webhook-Id. */
export async function deliverDue(db, { url, secret, retryBaseMs = 2000, send = fetch }) {
  const due = db
    .prepare(
      `SELECT * FROM webhook_events WHERE status = 'pending' AND next_attempt_at <= ?
    ORDER BY next_attempt_at LIMIT 20`,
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
        const res = await send(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-webhook-id': event.id,
            'x-webhook-signature': sign(event.payload, secret),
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
  db.prepare("SELECT MIN(next_attempt_at) AS at FROM webhook_events WHERE status = 'pending'").get().at;

export function startWorker(db, options) {
  let isStopped = false;
  let timer;
  const loop = async () => {
    try {
      await deliverDue(db, options);
    } catch (error) {
      console.error('webhook worker:', error);
    }
    if (!isStopped) timer = setTimeout(loop, options.pollMs ?? 1000);
  };
  timer = setTimeout(loop, 0);
  return () => {
    isStopped = true;
    clearTimeout(timer);
  };
}
