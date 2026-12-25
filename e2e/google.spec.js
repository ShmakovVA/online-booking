import { join } from 'node:path';

import { CLIENT_ID, startFakeGoogle } from './fake-google.js';
import { apiClient, box, expect, person, SCHEDULE, startServer, tempDir, test as base } from './helpers.js';

const test = base.extend({
  secured: async ({}, use) => {
    const dir = tempDir();
    const google = await startFakeGoogle();
    const server = await startServer({ dbPath: join(dir.path, 'x.db'), env: google.env });
    // localhost, а не 127.0.0.1: браузер принимает на нём Secure-cookie и совпадает адрес возврата
    await use({ google, url: server.url.replace('127.0.0.1', 'localhost') });
    await server.stop();
    google.stop();
    dir.remove();
  },
});

async function securedCalendar({ google, url }) {
  const admin = apiClient(url);
  await google.signIn(admin);
  const owner = person('Ольга', 'Петрова');
  expect((await admin.post('/api/auth/register', { ...owner, code: '0000', timezone: SCHEDULE.timezone })).status).toBe(
    200,
  );
  await admin.put('/api/admin/schedule', { ...SCHEDULE, version: 0 });
  const { calendar, slots } = (await admin.get('/api/admin')).data;
  return { admin, owner, slug: calendar.slug, startsAt: slots.at(-1).startsAt };
}

test('[G1] вход через Google в браузере, затем регистрация по телефону', async ({ page, secured, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit не принимает Secure-cookie на http://localhost');
  await page.goto(secured.url);
  await expect(page.getByLabel('Телефон')).toHaveCount(0);
  await page.getByRole('link', { name: 'Войти через Google' }).click();
  await page.getByRole('button', { name: 'Продолжить как anna@example.com' }).click();
  await expect(box(page, 'Создать календарь')).toBeVisible();
  expect(secured.google.lastRequest).toMatchObject({
    client_id: CLIENT_ID,
    response_type: 'id_token',
    response_mode: 'form_post',
    scope: 'openid email profile',
    redirect_uri: `${secured.url}/auth/google/callback`,
  });
  await page.getByRole('button', { name: 'Профиль' }).click();
  await expect(page.getByText('anna@example.com')).toBeVisible();
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(page.getByRole('link', { name: 'Войти через Google' })).toBeVisible();
});

test('[G1] клиент возвращается на страницу записи и записывается', async ({ page, secured, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit не принимает Secure-cookie на http://localhost');
  const c = await securedCalendar(secured);
  secured.google.account = { sub: 'g-2', email: 'ivan@example.com' };
  await page.goto(`${secured.url}/c/${c.slug}`); // расписание видно без входа
  await page.getByRole('group', { name: 'Время', exact: true }).getByRole('button').last().click();
  await page.getByRole('link', { name: 'Войти через Google' }).click();
  await page.getByRole('button', { name: /Продолжить/ }).click();
  await expect(page).toHaveURL(`${secured.url}/c/${c.slug}`);
  await page.getByRole('group', { name: 'Дата' }).getByRole('button').last().click();
  await page.getByRole('group', { name: 'Время', exact: true }).getByRole('button').last().click();
  await page.getByLabel('Имя', { exact: true }).fill('Иван');
  await page.getByLabel('Фамилия').fill('Смирнов');
  await page.getByLabel('Телефон').fill(person().phone);
  await page.getByRole('button', { name: 'Записаться' }).click();
  await page.getByLabel('Код', { exact: true }).fill('0000');
  await page.getByRole('button', { name: 'Подтвердить' }).click();
  await expect(page.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();
});

test('[G2] без Google код 0000 бесполезен', async ({ secured }) => {
  const c = await securedCalendar(secured);
  const anon = apiClient(secured.url);
  expect((await anon.post('/api/auth/register', { ...person(), code: '0000' })).status).toBe(401);
  expect((await anon.post('/api/auth/login', { phone: c.owner.phone, code: '0000' })).status).toBe(401);
  expect((await anon.book(c.slug, c.startsAt)).status).toBe(401);
  expect((await anon.get(`/api/calendars/${c.slug}`)).data.slots.at(-1).free).toBe(1); // откат полный
});

test('[G3] номер закреплён за первым аккаунтом Google', async ({ secured }) => {
  const c = await securedCalendar(secured);
  secured.google.account = { sub: 'g-evil', email: 'evil@example.com' };
  const evil = apiClient(secured.url);
  await secured.google.signIn(evil);
  for (const res of [
    await evil.post('/api/auth/login', { phone: c.owner.phone, code: '0000' }),
    await evil.post('/api/auth/register', { ...c.owner, code: '0000' }),
    await evil.book(c.slug, c.startsAt, c.owner),
  ]) {
    expect(res.status).toBe(403);
  }
  expect((await evil.get('/api/admin')).status).toBe(401);
});

test('[G4] поддельные и просроченные токены отклоняются', async ({ secured }) => {
  const bad = {
    'чужая подпись': { forged: true },
    'чужой получатель': { claims: { aud: 'other' } },
    'чужой издатель': { claims: { iss: 'https://evil.example' } },
    'истёк срок': { claims: { exp: 1 } },
    'чужой nonce': { nonce: 'x' },
    'чужой state': { state: 'x' },
    'почта не подтверждена': { claims: { email_verified: false } },
    'алгоритм none': { header: { alg: 'none' } },
    'неизвестный ключ': { header: { kid: 'k9' } },
  };
  for (const [name, options] of Object.entries(bad)) {
    const c = apiClient(secured.url);
    expect((await secured.google.signIn(c, options)).status, name).toBe(401);
    expect((await c.get('/api/me')).data.google.email, name).toBeNull();
  }
  const good = apiClient(secured.url);
  expect((await secured.google.signIn(good)).status).toBe(303);
  expect((await good.get('/api/me')).data.google.email).toBe('anna@example.com');
});

test('[G4] возврат только на свои страницы, cookie защищены', async ({ secured }) => {
  for (const next of ['https://evil.example', '//evil.example', String.raw`/\evil.example`, '/auth/google']) {
    const res = await apiClient(secured.url).get(`/auth/google?next=${encodeURIComponent(next)}`);
    expect(res.headers.get('set-cookie')).toMatch(/HttpOnly; Secure; SameSite=None/);
    const value = /gflow=[^.]+\.([\w-]+)/.exec(res.headers.get('set-cookie'))[1];
    expect(Buffer.from(value, 'base64url').toString()).toBe('/');
  }
});

test('[G5] без идентификатора клиента вход закрыт, а не открыт', async () => {
  const dir = tempDir();
  const server = await startServer({ dbPath: join(dir.path, 'x.db'), env: { GOOGLE_REQUIRED: '1' } });
  try {
    const c = apiClient(server.url);
    expect((await c.get('/auth/google')).status).toBe(503);
    expect((await c.post('/api/auth/register', { ...person(), code: '0000' })).status).toBe(401);
  } finally {
    await server.stop();
    dir.remove();
  }
});

test('[G6] повторный вход: форма входа первая, номер подставлен', async ({ page, secured, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit не принимает Secure-cookie на http://localhost');
  const c = await securedCalendar(secured);
  await page.goto(secured.url);
  await page.getByRole('link', { name: 'Войти через Google' }).click();
  await page.getByRole('button', { name: /Продолжить/ }).click();
  await expect(page.locator('section h2')).toHaveText(['Вход', 'Создать календарь']);
  await expect(box(page, 'Вход').getByLabel('Телефон')).toHaveValue(c.owner.phone);
  await page.getByRole('button', { name: 'Получить код' }).click();
  await page.getByLabel('Код', { exact: true }).fill('0000');
  await page.getByRole('button', { name: 'Подтвердить' }).click();
  await expect(page).toHaveURL(/\/admin$/);
});

test('[G6] подсказка с номером не видна другому аккаунту Google', async ({ secured }) => {
  const c = await securedCalendar(secured);
  expect((await c.admin.get('/api/me')).data.google.phone).toBe(c.owner.phone);
  expect((await apiClient(secured.url).get('/api/me')).data.google.phone).toBeNull();
  secured.google.account = { sub: 'g-other', email: 'other@example.com' };
  const other = apiClient(secured.url);
  await secured.google.signIn(other);
  expect((await other.get('/api/me')).data.google.phone).toBeNull();
});

const PICTURE = 'https://lh3.googleusercontent.com/a/photo=s96-c';
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

for (const loads of [true, false]) {
  test(`[G7] фото из Google в шапке: ${loads ? 'показано' : 'не загрузилось, осталась буква'}`, async ({
    page,
    secured,
    browserName,
  }) => {
    test.skip(browserName === 'webkit', 'WebKit не принимает Secure-cookie на http://localhost');
    await page.route('https://lh3.googleusercontent.com/**', (route) =>
      loads ? route.fulfill({ contentType: 'image/png', body: PIXEL }) : route.abort(),
    );
    secured.google.account = { sub: 'g-1', email: 'anna@example.com', picture: PICTURE };
    await page.goto(secured.url);
    await page.getByRole('link', { name: 'Войти через Google' }).click();
    await page.getByRole('button', { name: /Продолжить/ }).click();
    const profile = page.getByRole('button', { name: 'Профиль' });
    await expect(profile).toHaveText('A');
    if (loads) await expect.poll(() => profile.locator('img').evaluate((el) => el.naturalWidth)).toBe(1);
    else await expect(profile.locator('img')).toHaveCount(0);
  });
}

test('[G7] фото принимается только с серверов Google', async ({ secured }) => {
  const signIn = async (picture) => {
    const client = apiClient(secured.url);
    await secured.google.signIn(client, { claims: { picture } });
    return (await client.get('/api/me')).data.google.picture;
  };
  expect(await signIn(PICTURE)).toBe(PICTURE);
  const foreign = [
    'https://evil.example/a.png',
    'https://lh3.googleusercontent.com.evil.example/a',
    PICTURE.replace('https:', 'http:'),
  ];
  for (const bad of [...foreign, 5, undefined]) expect(await signIn(bad), String(bad)).toBeNull();
});

test('[G3] к одному аккаунту Google привязывается не больше 10 номеров', async ({ secured }) => {
  const c = await securedCalendar(secured);
  secured.google.account = { sub: 'g-many', email: 'many@example.com' };
  const many = apiClient(secured.url);
  await secured.google.signIn(many);
  const statuses = [];
  for (let i = 0; i < 12; i++) {
    const res = await many.post('/api/auth/register', { ...person(), code: '0000' });
    statuses.push(res.status);
  }
  expect(statuses).toEqual([...Array.from({ length: 10 }, () => 200), 403, 403]);
  expect((await many.book(c.slug, c.startsAt)).status).toBe(403);
  expect((await apiClient(secured.url).get(`/api/calendars/${c.slug}`)).data.slots.at(-1).free).toBe(1);
});
