import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { expect, test as base } from '@playwright/test';

export const SECRET = 'e2e-secret';
export const DAY = 86_400_000;
export const HOUR = 3_600_000;
const TZ = 'Europe/Moscow';

const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

export async function freePort() {
  const s = createServer();
  const port = await listen(s);
  await new Promise((r) => s.close(r));
  return port;
}

/** Настоящий процесс сервиса, как в `npm start`. */
export async function startServer({ dbPath, webhookUrl, env: environment = {} }) {
  const port = await freePort();
  const childEnvironment = {
    PUBLIC_URL: `http://localhost:${port}`,
    ...process.env,
    PORT: String(port),
    DB_PATH: dbPath,
    WEBHOOK_SECRET: SECRET,
    WEBHOOK_RETRY_MS: '10',
    WEBHOOK_POLL_MS: '50',
    ...environment,
  };
  if (webhookUrl) childEnvironment.WEBHOOK_URL = webhookUrl;
  else delete childEnvironment.WEBHOOK_URL;
  const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    env: childEnvironment,
  });
  let log = '';
  proc.stdout.on('data', (d) => {
    log += d;
  });
  proc.stderr.on('data', (d) => {
    log += d;
  });
  await expect.poll(() => log, { message: 'сервер не запустился' }).toContain('Webhook отправляется');
  return {
    url: `http://127.0.0.1:${port}`,
    log: () => log,
    stop: (signal = 'SIGTERM') =>
      new Promise((r) => {
        if (proc.exitCode !== null || proc.signalCode) return r();
        proc.once('exit', r);
        proc.kill(signal);
      }),
  };
}

/** Внешняя система под управлением теста. reply(event) возвращает HTTP-статус или 'hang'. */
export async function startReceiver() {
  const receiver = { got: [], reply: () => 200 };
  const server = createServer(async (request, res) => {
    let body = '';
    for await (const x of request) body += x;
    const item = { body, headers: request.headers, event: JSON.parse(body) };
    receiver.got.push(item);
    const status = receiver.reply(item.event);
    if (status !== 'hang') res.writeHead(status).end();
  });
  receiver.url = `http://127.0.0.1:${await listen(server)}/hook`;
  receiver.stop = () => {
    server.close();
    server.closeAllConnections();
  };
  receiver.forPhone = (phone) => receiver.got.filter((g) => g.event.data.client.phone === phone);
  return receiver;
}

export function tempDir() {
  const path = mkdtempSync(join(tmpdir(), 'booking-e2e-'));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

let seq = 0;
export const person = (firstName = 'Анна', lastName = 'Иванова') => ({
  firstName,
  lastName,
  phone: `+7900${String(++seq).padStart(7, '0')}`,
});

/** HTTP-клиент со своей сессией, без браузера. */
export function apiClient(url) {
  const jar = new Map();
  const c = {
    get cookie() {
      return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    set cookie(text) {
      jar.clear();
      for (const pair of text.split('; ').filter(Boolean)) {
        jar.set(pair.split('=', 1)[0], pair.slice(pair.indexOf('=') + 1));
      }
    },
  };
  c.send = async (method, path, body, headers = {}) => {
    const res = await fetch(url + path, {
      method,
      redirect: 'manual',
      headers: { 'content-type': 'application/json', cookie: c.cookie, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    for (const set of res.headers.getSetCookie()) {
      const [, name, value] = /^(\w+)=([^;]*)/.exec(set);
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, headers: res.headers, data };
  };
  c.get = (path) => c.send('GET', path);
  c.post = (path, body = {}) => c.send('POST', path, body);
  c.put = (path, body) => c.send('PUT', path, body);
  c.book = (slug, startsAt, p = person()) =>
    c.post(`/api/calendars/${slug}/bookings`, { ...p, startsAt, code: '0000' });
  return c;
}

export const SCHEDULE = {
  days: [1, 2, 3, 4, 5, 6, 7],
  hours: [10, 11, 12],
  format: 'individual',
  capacity: 1,
  timezone: TZ,
};

export async function makeCalendar(url, schedule = {}, businessName = 'Студия') {
  const admin = apiClient(url);
  const owner = person('Ольга', 'Петрова');
  expect((await admin.post('/api/auth/register', { ...owner, businessName, code: '0000', timezone: TZ })).status).toBe(
    200,
  );
  /** Сохраняет расписание с актуальной версией, как интерфейс. */
  const save = async (patch) => {
    const { version } = (await admin.get('/api/admin')).data.calendar;
    return admin.put('/api/admin/schedule', { ...SCHEDULE, ...patch, version });
  };
  expect((await save(schedule)).status).toBe(200);
  const { slug } = (await admin.get('/api/admin')).data.calendar;
  const slots = async () => (await apiClient(url).get(`/api/calendars/${slug}`)).data.slots;
  const startsAt = (await slots()).at(-1).startsAt; // последний день: не зависит от времени запуска
  return {
    admin,
    owner,
    slug,
    slots,
    startsAt,
    save,
    free: async (at = startsAt) => (await slots()).find((s) => s.startsAt === at)?.free,
  };
}

/** app: свой сервер, своя база и своя внешняя система на каждый worker. */
export const test = base.extend({
  app: [
    async ({}, use) => {
      const dir = tempDir();
      const databasePath = join(dir.path, 'e2e.db');
      const receiver = await startReceiver();
      const server = await startServer({ dbPath: databasePath, webhookUrl: receiver.url });
      const db = new DatabaseSync(databasePath);
      db.exec('PRAGMA busy_timeout = 5000');
      await use({ url: server.url, db, receiver, log: server.log });
      db.close();
      await server.stop();
      receiver.stop();
      dir.remove();
    },
    { scope: 'worker' },
  ],
  baseURL: async ({ app }, use) => use(app.url),
  /** Любая ошибка JavaScript или нарушение CSP в браузере валит тест. */
  page: async ({ page }, use, info) => {
    const errors = [];
    const history = [];
    const started = Date.now();
    const note = (text) => history.push(`${String(Date.now() - started).padStart(6)} мс  ${text}`);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text());
    });
    page.on('request', (r) => note(`-> ${r.method()} ${r.url()}`));
    page.on('requestfinished', (r) => note(`<- ${r.method()} ${r.url()}`));
    page.on('requestfailed', (r) => note(`!! ${r.method()} ${r.url()} ${r.failure()?.errorText}`));
    await use(page);
    if (info.status !== info.expectedStatus) {
      // Причина падения видна прямо в журнале CI, без скачивания отчёта.
      const text = await page
        .locator('body')
        .ariaSnapshot({ timeout: 2000 })
        .catch((error) => error.message);
      console.log(`Последние события:\n${history.slice(-25).join('\n')}\nНа странице ${page.url()}:\n${text}`);
    }
    expect(errors).toEqual([]);
  },
});

// ---- действия в интерфейсе ----
export const box = (page, heading) =>
  page.locator('section').filter({ has: page.getByRole('heading', { name: heading }) });
export const chip = (page, group, name) =>
  page.getByRole('group', { name: group, exact: true }).getByRole('button', { name });

export async function fillPerson(scope, p) {
  await scope.getByLabel('Имя', { exact: true }).fill(p.firstName);
  await scope.getByLabel('Фамилия').fill(p.lastName);
  await scope.getByLabel('Телефон').fill(p.phone);
}
export async function confirmCode(page, code = '0000') {
  await page.getByLabel('Код', { exact: true }).fill(code);
  await page.getByRole('button', { name: 'Подтвердить' }).click();
}
export async function registerUi(page, p, businessName) {
  await page.goto('/');
  const form = box(page, 'Создать календарь');
  await fillPerson(form, p);
  if (businessName) await form.getByLabel(/Название бизнеса/).fill(businessName);
  await form.getByRole('button', { name: 'Продолжить' }).click();
  await confirmCode(page);
  await expect(page).toHaveURL(/\/admin$/);
}
export async function loginUi(page, phone, path = '/my') {
  await page.goto(path);
  const form = box(page, 'Вход');
  await form.getByLabel('Телефон').fill(phone);
  await form.getByRole('button', { name: 'Получить код' }).click();
  await confirmCode(page);
}
/** Открывает календарь и выбирает последнюю дату и указанное время. */
export async function pickSlot(page, slug, time = '12:00') {
  await page.goto(`/c/${slug}`);
  await page.getByRole('group', { name: 'Дата' }).getByRole('button').last().click();
  await chip(page, 'Время', time).click();
}
export async function bookUi(page, slug, p, time) {
  await pickSlot(page, slug, time);
  await fillPerson(page, p);
  await page.getByRole('button', { name: 'Записаться' }).click();
  await confirmCode(page);
}

export { expect } from '@playwright/test';

export async function logoutUi(page) {
  await page.getByRole('button', { name: 'Профиль' }).click();
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** Переключает раздел на экране администратора. */
export async function openTab(page, name) {
  const link = page.getByRole('navigation', { name: 'Разделы календаря' }).getByRole('link', { name });
  await link.click();
  await expect(link).toHaveAttribute('aria-current', 'page');
}

/** Ссылка для клиентов на экране администратора. */
export const clientLink = (page) => page.locator('.share a');

export async function expectToast(page, text) {
  await expect(page.locator('.toast').filter({ hasText: text })).toBeVisible();
}

/** Пункт меню профиля. */
export async function openFromProfile(page, name) {
  await page.getByRole('button', { name: 'Профиль' }).click();
  await page.locator('.menu').getByRole('link', { name }).click();
}
