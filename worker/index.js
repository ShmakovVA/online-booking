import { DurableObject } from 'cloudflare:workers';

import { createApp, serveStatic } from '../src/app.js';
import { migrate } from '../src/schema.js';
import { deliverDue, nextAttemptAt } from '../src/webhook.js';
import files from './public.gen.js';

/**
Тот же интерфейс базы, что и в src/db.js, поверх SQLite внутри Durable Object.
*/
function durableDatabase(storage) {
  const { sql } = storage;
  return {
    prepare: (text) => ({
      get: (...p) => sql.exec(text, ...p).toArray()[0],
      all: (...p) => sql.exec(text, ...p).toArray(),
      run: (...p) => {
        sql.exec(text, ...p).toArray();
        return { changes: Number(sql.exec('SELECT changes() AS n').one().n) };
      },
    }),
    exec: (text) => sql.exec(text),
    transaction: (function_) => storage.transactionSync(function_),
  };
}

/**
Единственный экземпляр: все записи идут через один поток и одну базу, гонок между машинами нет.
*/
export class BookingService extends DurableObject {
  constructor(context, environment) {
    super(context, environment);
    this.db = durableDatabase(context.storage);
    migrate(this.db);
    this.app = createApp(this.db, {
      webhookSecret: environment.WEBHOOK_SECRET,
      secureCookie: true,
      onMockWebhook: (raw) => console.log('[внешняя система] получено событие', JSON.parse(raw).id), // без личных данных
      google: {
        required: true, // тестовый код 0000 известен всем, поэтому в интернете нужен второй барьер
        clientId: environment.GOOGLE_CLIENT_ID,
        publicUrl: environment.PUBLIC_URL,
        authUrl: environment.GOOGLE_AUTH_URL,
        certsUrl: environment.GOOGLE_CERTS_URL,
      },
    });
  }

  async fetch(request) {
    const response = await this.app.fetch(request);
    await this.schedule();
    return response;
  }

  async schedule() {
    const at = nextAttemptAt(this.db);
    if (at !== null) await this.ctx.storage.setAlarm(at);
  }

  /**
  Вместо постоянного опроса очереди: просыпаемся ровно к следующей попытке.
  */
  async alarm() {
    const external = this.env.WEBHOOK_URL;
    await deliverDue(this.db, {
      url: external || `${this.env.PUBLIC_URL}/mock/webhook`,
      secret: this.env.WEBHOOK_SECRET,
      send: external ? undefined : (url, init) => this.app.fetch(new Request(url, init)),
    });
    await this.schedule();
  }
}

export default {
  fetch(request, environment) {
    return environment.WEBHOOK_SECRET
      ? (serveStatic(files, request) ?? environment.BOOKING.get(environment.BOOKING.idFromName('main')).fetch(request))
      : new Response('WEBHOOK_SECRET не задан', { status: 503 });
  },
};
