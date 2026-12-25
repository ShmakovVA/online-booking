import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { createApp, serveStatic } from './app.js';
import { openDb as openDatabase } from './db.js';
import { startWorker } from './webhook.js';

const { env } = process;
const port = Number(env.PORT ?? 3000);
const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, '');
const webhookUrl = env.WEBHOOK_URL || `http://127.0.0.1:${port}/mock/webhook`;
const webhookSecret = env.WEBHOOK_SECRET || 'dev-secret';
if (env.NODE_ENV === 'production' && webhookSecret === 'dev-secret') {
  console.error('В продакшене задайте WEBHOOK_SECRET');
  process.exit(1);
}

const publicDir = new URL('../public/', import.meta.url);
const files = Object.fromEntries(
  readdirSync(publicDir).map((name) => [name, readFileSync(new URL(name, publicDir), 'utf8')]),
);
const db = openDatabase(env.DB_PATH ?? 'data/booking.db');
const app = createApp(db, {
  webhookSecret,
  secureCookie: publicUrl.startsWith('https:'),
  onMockWebhook: (raw) => console.log('[внешняя система] получено:', raw),
  google: {
    required: Boolean(env.GOOGLE_CLIENT_ID) || env.GOOGLE_REQUIRED === '1',
    clientId: env.GOOGLE_CLIENT_ID,
    publicUrl,
    authUrl: env.GOOGLE_AUTH_URL,
    certsUrl: env.GOOGLE_CERTS_URL,
  },
});

/** Переводит запрос Node.js в стандартный Request. Заголовок Host не используется намеренно. */
function toRequest(request) {
  const hasBody = !['GET', 'HEAD'].includes(request.method);
  return new Request(new URL(`http://localhost${request.url}`), {
    method: request.method,
    headers: Object.entries(request.headers).map(([k, v]) => /** @type {[string, string]} */ ([k, String(v)])),
    ...(hasBody && { body: /** @type {any} */ (Readable.toWeb(request)), duplex: 'half' }),
  });
}

const server = createServer(async (request_, res) => {
  try {
    const request = toRequest(request_);
    const response = serveStatic(files, request) ?? (await app.fetch(request));
    res.statusCode = response.status;
    for (const [k, v] of response.headers) if (k !== 'set-cookie') res.setHeader(k, v);
    if (response.headers.getSetCookie().length > 0) res.setHeader('set-cookie', response.headers.getSetCookie());
    if (response.status === 413) res.setHeader('connection', 'close');
    if (response.body) await pipeline(Readable.fromWeb(/** @type {any} */ (response.body)), res);
    else res.end();
  } catch {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
});
server.requestTimeout = 30_000;

server.listen(port, () => {
  console.log(`Сервис запущен: ${publicUrl}`);
  console.log(`Webhook отправляется на: ${webhookUrl}`);
  const stop = startWorker(db, {
    url: webhookUrl,
    secret: webhookSecret,
    retryBaseMs: Number(env.WEBHOOK_RETRY_MS ?? 2000),
    pollMs: Number(env.WEBHOOK_POLL_MS ?? 1000),
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      stop();
      server.close(() => process.exit(0));
      server.closeIdleConnections();
      setTimeout(() => server.closeAllConnections(), 3000).unref();
    });
  }
});
