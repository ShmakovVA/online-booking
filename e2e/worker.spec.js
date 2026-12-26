import { spawn } from 'node:child_process';
import { join } from 'node:path';

import { startFakeGoogle } from './fake-google.js';
import { apiClient, expect, freePort, HOUR, person, ROOM, startReceiver, tempDir, test } from './helpers.js';

test.setTimeout(90_000);

/** Проверяет сборку для Cloudflare в настоящей среде workerd, а не в Node.js. */
test('[C1][C3][M2][R2.6][UF-1201] Worker: Google, залы, 40 параллельных броней, события в обе стороны, предел запросов', async () => {
  const dir = tempDir();
  const google = await startFakeGoogle();
  const receiver = await startReceiver();
  receiver.reply = () => (receiver.got.length === 1 ? 500 : 200);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const variables = { ...google.env, PUBLIC_URL: url, WEBHOOK_URL: receiver.url };
  const proc = spawn(
    'npx',
    [
      'wrangler',
      'dev',
      '--port',
      String(port),
      '--inspector-port',
      String(await freePort()),
      '--persist-to',
      join(dir.path, 'state'),
      ...Object.entries(variables).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
    ],
    { detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } },
  );
  let log = '';
  for (const s of [proc.stdout, proc.stderr]) {
    s.on('data', (d) => {
      log += d;
    });
  }
  try {
    await expect
      .poll(
        async () =>
          fetch(`${url}/healthz`).then(
            (r) => r.status,
            () => log,
          ),
        { timeout: 60_000 },
      )
      .toBe(200);
    expect(await (await fetch(url)).text()).toContain('Аренда залов');

    const admin = apiClient(url);
    expect((await admin.post('/api/auth/register', { ...person(), businessName: 'Студия', code: '0000' })).status).toBe(
      401,
    );
    expect((await google.signIn(admin)).status).toBe(303);
    expect((await admin.post('/api/auth/register', { ...person(), businessName: 'Студия', code: '0000' })).status).toBe(
      200,
    );
    const [roomId] = (await admin.post('/api/admin/rooms', ROOM)).data.roomIds;
    expect((await admin.put(`/api/admin/rooms/${roomId}`, { ...ROOM, price: 2000, version: 0 })).status).toBe(200);
    expect((await admin.put(`/api/admin/rooms/${roomId}`, { ...ROOM, version: 0 })).status).toBe(409);
    const { business, day } = (await admin.get('/api/admin')).data;
    const startsAt = day.from + 8 * 24 * HOUR + 12 * HOUR;

    const res = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        admin.post('/api/admin/bookings', { ...person(), roomId, startsAt: startsAt + (i % 2) * HOUR, minutes: 120 }),
      ),
    );
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    expect(res.filter((r) => r.status === 409)).toHaveLength(39);

    const { bookingIds, total } = res.find((r) => r.status === 200).data;
    expect(total).toBe(4000);
    const event = { type: 'booking.cancelled', bookingId: bookingIds[0], id: 'crm-1' };
    const simulate = async () => (await admin.post('/api/admin/integration/simulate', event)).data;
    expect(await simulate()).toMatchObject({ httpStatus: 200, response: { status: 'cancelled', version: 2 } });
    expect((await simulate()).response.duplicate).toBe(true);
    const page = (await apiClient(url).get(`/api/businesses/${business.slug}`)).data;
    expect(page.rooms[0].slots.length).toBeGreaterThan(0);

    // первая доставка получила 500, повтор по будильнику доводит все события, порядок сохраняется
    await expect
      .poll(async () => (await admin.get('/api/admin/integration')).data.outbound.map((e) => e.status), {
        timeout: 20_000,
      })
      .toEqual(['delivered', 'delivered']);
    expect(receiver.got.map((g) => g.event.type)).toEqual(['booking.created', 'booking.created', 'booking.cancelled']);

    // предел запросов: лишние отклоняются до базы, страницы продолжают открываться
    const flood = await Promise.all(Array.from({ length: 80 }, () => apiClient(url).post('/api/auth/logout')));
    expect(flood.filter((r) => r.status === 429).length).toBeGreaterThan(0);
    expect((await fetch(url)).status).toBe(200);
  } finally {
    if (proc.exitCode === null) {
      process.kill(-proc.pid, 'SIGTERM');
      await new Promise((r) => proc.once('exit', r));
    } else {
      console.error(`wrangler завершился сам, код ${proc.exitCode}:\n${log}`);
    }
    google.stop();
    receiver.stop();
    dir.remove();
  }
});
