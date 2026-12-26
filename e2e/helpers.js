import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { expect, test as base } from '@playwright/test';

import { addDays, dayStart, momentOf } from '../public/time.js';

export const DAY = 86_400_000;
export const HOUR = 3_600_000;
export const TZ = 'Europe/Moscow';

const listen = (server, port = 0) =>
  new Promise((r) => server.listen(port, '127.0.0.1', () => r(server.address().port)));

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
    WEBHOOK_RETRY_MS: '10',
    WEBHOOK_POLL_MS: '50',
    ...environment,
    ...(process.env.COVERAGE && { NODE_V8_COVERAGE: process.env.COVERAGE }),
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
export async function startReceiver(port = 0) {
  const receiver = { got: [], reply: () => 200 };
  const server = createServer(async (request, res) => {
    let body = '';
    for await (const x of request) body += x;
    const item = { body, headers: request.headers, event: JSON.parse(body) };
    receiver.got.push(item);
    const status = receiver.reply(item.event);
    if (status !== 'hang') res.writeHead(status).end();
  });
  receiver.url = `http://127.0.0.1:${await listen(server, port)}/hook`;
  receiver.stop = () => {
    server.close();
    server.closeAllConnections();
  };
  receiver.forPhone = (phone) => receiver.got.filter((g) => g.event.data.client.phone === phone);
  receiver.forBooking = (id) => receiver.got.filter((g) => g.event.data.bookingId === id);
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
  c.book = (slug, slot, p = person()) =>
    c.post(`/api/businesses/${slug}/bookings`, { minutes: 60, ...p, ...slot, code: '0000' });
  return c;
}

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
export const hours = (from, to, days = EVERY_DAY) => Object.fromEntries(days.map((d) => [d, [from * 60, to * 60]]));
export const ROOM = { name: 'Зал 1', hours: hours(10, 22), minMinutes: 60, price: 1000, rules: [], discounts: [] };

/** Бизнес с одним залом. slot(час): бронь через неделю, поэтому тесты не зависят от времени запуска. */
export async function makeStudio(url, room = {}, businessName = 'Студия') {
  const admin = apiClient(url);
  const owner = person('Ольга', 'Петрова');
  const registration = { ...owner, businessName, code: '0000', timezone: TZ };
  expect((await admin.post('/api/auth/register', registration)).status).toBe(200);
  const { status, data } = await admin.post('/api/admin/rooms', { ...ROOM, ...room });
  expect(status, data.error).toBe(200);
  const [roomId] = data.roomIds;
  const { business, day } = (await admin.get('/api/admin')).data;
  const date = addDays(day.today, 7);
  const at = (hour, days = 0) => dayStart(addDays(date, days), TZ) + hour * HOUR;
  const slot = (hour = 12, patch = {}) => ({ roomId, startsAt: at(hour), minutes: 60, ...patch });
  const state = async () => (await admin.get(`/api/admin?date=${date}`)).data;
  return {
    admin,
    owner,
    slug: business.slug,
    roomId,
    date,
    at,
    slot,
    state,
    /** Брони выбранного дня. */
    bookings: async () => (await state()).day.bookings,
    adminBook: (hour, patch = {}, session = admin) =>
      session.post(`/api/admin/bookings?business=${business.slug}`, { ...person(), ...slot(hour), ...patch }),
    /** Меняет зал, как интерфейс: с актуальной версией. */
    saveRoom: async (patch) => {
      const current = (await state()).rooms.find((r) => r.id === roomId);
      return admin.put(`/api/admin/rooms/${roomId}`, { ...current, ...patch });
    },
    isFree: async (hour = 12) => {
      const page = (await apiClient(url).get(`/api/businesses/${business.slug}?date=${date}`)).data;
      return page.rooms.find((r) => r.id === roomId)?.slots.find((s) => s.at === at(hour))?.minutes > 0;
    },
  };
}

/** Считает выполненный код страниц. Снимок делается перед каждым запросом: после перехода браузер забывает старую страницу. */
async function measure(page, id) {
  const session = await page.context().newCDPSession(page);
  await session.send('Profiler.enable');
  await session.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  let part = 0;
  const take = async () => {
    if (page.url() === 'about:blank') return;
    const file = join(process.env.COVERAGE, `page-${id}-${part++}.json`);
    const snapshot = session.send('Profiler.takePreciseCoverage').then(
      (data) => writeFileSync(file, JSON.stringify(data)),
      () => {}, // страница уже закрыта
    );
    await Promise.race([snapshot, new Promise((r) => setTimeout(r, 500))]);
  };
  await page.route(
    (url) => /^\/(?:$|admin$|my$|c\/|auth\/|api\/)/.test(url.pathname),
    async (route) => {
      await take();
      await route.fallback();
    },
  );
  return take;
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
  page: async ({ page, browserName }, use, info) => {
    const isMeasured = Boolean(process.env.COVERAGE) && browserName === 'chromium';
    const takeCoverage = isMeasured ? await measure(page, info.testId) : async () => {};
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
    await takeCoverage();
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
export async function registerUi(page, p, businessName = 'Студия') {
  await page.goto('/');
  const form = box(page, 'Создать бизнес');
  await fillPerson(form, p);
  await form.getByLabel(/Название бизнеса/).fill(businessName);
  await form.getByRole('button', { name: 'Продолжить' }).click();
  await confirmCode(page);
  await expect(page).toHaveURL(/\/admin$/);
}
export async function loginUi(page, phone, path = '/my') {
  await page.goto(path);
  const form = box(page, 'Вход');
  // Enter, а не щелчок: сразу после перехода Firefox под управлением Playwright изредка (2 раза на 480)
  // не передаёт странице нажатие кнопки мыши, приходит только отпускание. Кнопку проверяют другие тесты.
  await form.getByLabel('Телефон').fill(phone);
  await form.getByLabel('Телефон').press('Enter');
  await confirmCode(page);
}
/** Страница клиента: дата, зал и начало. */
export async function pickSlot(page, c, time = '12:00', room = 'Зал 1', origin = '') {
  await page.goto(`${origin}/c/${c.slug}`);
  await pickDate(page, c.date);
  await chip(page, 'Зал', room).click();
  await chip(page, 'Начало', time).click();
}
export async function pickDate(page, date) {
  const answer = page.waitForResponse((r) => r.url().includes(`date=${date}`));
  await page.getByLabel('Другая дата').fill(date);
  await answer;
  await expect(page.getByLabel('Другая дата')).toHaveValue(date);
}
export async function bookUi(page, c, p, time, room) {
  await pickSlot(page, c, time, room);
  await fillPerson(page, p);
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await confirmCode(page);
}
/** Открывает календарь администратора на нужном дне. */
export async function openDay(page, date) {
  const input = page.locator('.calendar').getByLabel('Дата');
  const answer = page.waitForResponse((r) => r.url().includes(`date=${date}`));
  await input.fill(date);
  await answer;
  await expect(input).toHaveValue(date);
}
export const block = (page, text) => page.locator('.block').filter({ hasText: text });

export { expect } from '@playwright/test';

export async function logoutUi(page) {
  await page.getByRole('button', { name: 'Профиль' }).click();
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** Переключает раздел на экране администратора. */
export async function openTab(page, name) {
  const link = page.getByRole('navigation', { name: 'Разделы бизнеса' }).getByRole('link', { name });
  await link.click();
  await expect(link).toHaveAttribute('aria-current', 'page');
}

/** Ссылка для клиентов на экране администратора. */
export const clientLink = (page) => page.locator('.share a');

export async function expectToast(page, text) {
  await expect(page.locator('.toast').filter({ hasText: text })).toBeVisible();
}

/** Ошибка: уведомление вверху экрана поверх всего, даже открытого окна. */
export async function expectError(page, text) {
  const item = page.getByRole('alert').filter({ hasText: text });
  await expect(item).toBeVisible();
  // Повтор той же ошибки заменяет уведомление, поэтому ищем его заново при каждой попытке.
  const isOnTop = () =>
    page.evaluate((wanted) => {
      const el = [...document.querySelectorAll('.toast')].find((x) => x.textContent.includes(wanted));
      if (!el) return false;
      const { top, bottom, left, width } = el.getBoundingClientRect();
      const layer = el.parentElement;
      layer.style.pointerEvents = 'auto'; // иначе уведомление прозрачно и для этой проверки
      const found = document.elementFromPoint(left + width / 2, (top + bottom) / 2);
      layer.style.pointerEvents = '';
      return top >= 0 && bottom < innerHeight / 2 && found === el;
    }, text);
  await expect.poll(isOnTop).toBe(true);
}

/** Пункт меню профиля. */
export async function openFromProfile(page, name) {
  await page.getByRole('button', { name: 'Профиль' }).click();
  await page.locator('.menu').getByRole('link', { name }).click();
}

/** Ближайшее местное время, которого нет из-за перевода часов: [дата, минута от полуночи]. */
export function missingTime(tz, from) {
  for (let day = 1; day < 366; day++) {
    const date = addDays(from, day);
    for (let minute = 0; minute < 1440; minute += 30) if (momentOf(date, minute, tz) === null) return [date, minute];
  }
  throw new Error(`в поясе ${tz} часы не переводят`);
}

/** Бронь, которая началась час назад и ещё идёт. */
export function startEarlier(db, bookingId) {
  const start = Math.floor(Date.now() / HOUR) * HOUR - HOUR;
  db.prepare('UPDATE bookings SET starts_at = ?, ends_at = ? WHERE id = ?').run(start, start + 3 * HOUR, bookingId);
}

export const dialogOf = (page) => page.getByRole('dialog');
/** Ответ на следующий вопрос браузера «вы уверены?». */
export const answer = (page, isYes) => page.once('dialog', (d) => (isYes ? d.accept() : d.dismiss()));
