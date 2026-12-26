// Проверка опубликованного сервиса. Ничего не создаёт и не меняет, данные клиентов не читает.
// Запуск: LIVE_URL=https://… npx playwright test --project=live
import { expect, test } from '@playwright/test';

const API = { 'content-type': 'application/json' };

test('[C1][UF-1202] живой сайт: главная открывается и предлагает вход по телефону', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Аренда залов без звонков');
  await expect(page.getByLabel('Телефон').first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Войти через Google' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Мои брони' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Мои брони');
  await expect(page.getByRole('button', { name: 'Получить код' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('[C1][UF-1203] живой сайт: неизвестная страница бронирования объясняет ошибку', async ({ page }) => {
  await page.goto('/c/net-takoy');
  await expect(page.getByText('Страница не найдена')).toBeVisible();
});

test('[R1.1][UF-1204] живой сайт: вход по номеру спрашивает код', async ({ page }) => {
  await page.goto('/my');
  await page.getByLabel('Телефон').fill('+7 900 000-00-00');
  await page.getByRole('button', { name: 'Получить код' }).click();
  await expect(page.getByText('Тестовый код: 0000')).toBeVisible();
  await page.getByLabel('Код', { exact: true }).fill('1111');
  await page.getByRole('button', { name: 'Подтвердить' }).click();
  await expect(page.getByRole('alert')).toContainText('Неверный код');
});

test('[N3][UF-1205] живой сайт: без входа и с неверным кодом закрыто всё', async ({ request }) => {
  const person = { firstName: 'Проверка', lastName: 'Сайта', phone: '+79000000000', businessName: 'Х', code: '1111' };
  const post = (url, data) => request.post(url, { data: JSON.stringify(data), headers: API });
  expect((await post('/api/auth/register', person)).status()).toBe(401);
  expect((await post('/api/auth/login', person)).status()).toBe(401);
  for (const url of ['/api/admin', '/api/my/bookings', '/api/v1/rooms', '/api/admin/integration']) {
    expect((await request.get(url)).status(), url).toBe(401);
  }
  expect((await post('/api/v1/businesses/net-takoy/events', { id: '1', type: 'booking.cancelled' })).status()).toBe(
    401,
  );
});

test('[N3][C1][UF-1206] живой сайт: здоровье и защитные заголовки', async ({ request }) => {
  expect(await (await request.get('/healthz')).json()).toEqual({ ok: true });
  const headers = (await request.get('/')).headers();
  expect(headers['content-security-policy']).toContain("default-src 'self'");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect((await request.get('/api/nope')).status()).toBe(404);
});
