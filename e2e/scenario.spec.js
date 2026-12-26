import {
  apiClient,
  block,
  bookUi,
  box,
  chip,
  clientLink,
  expect,
  fillPerson,
  openDay,
  openTab,
  person,
  pickDate,
  registerUi,
  test,
} from './helpers.js';

/** Сквозная история из задания; при ARTIFACTS=1 сохраняет снимки экрана в docs/artifacts. */
test('[R7.2][UF-1101] демонстрационный сценарий целиком', async ({ page, browser, app }, info) => {
  test.setTimeout(90_000); // весь путь из задания, три человека и снимки экрана: в WebKit на CI обычно 25 секунд
  const shot = async (p, name) => {
    if (!process.env.ARTIFACTS) return;
    await expect(p.locator('.toast')).toHaveCount(0, { timeout: 10_000 });
    await p.screenshot({ path: `docs/artifacts/${info.project.name}-${name}.png` });
  };
  const visitor = async () => (await browser.newContext({ ...info.project.use, baseURL: app.url })).newPage();

  // администратор: регистрация, первый зал, ещё два по образцу, вечерний тариф
  await registerUi(page, person('Ольга', 'Петрова'), 'Студия «Пример»');
  await page.getByLabel('Название зала').fill('Большой зал');
  await page.getByLabel('Адрес (необязательно)').fill('Тверская, 1');
  await page.getByRole('button', { name: 'Создать', exact: true }).click();
  const slug = (await clientLink(page).getAttribute('href')).split('/c/', 2)[1];
  await openTab(page, 'Залы');
  await page.getByRole('button', { name: 'Изменить: Большой зал' }).click();
  const form = page.getByRole('dialog');
  await form.getByRole('button', { name: 'Добавить тариф' }).click();
  for (const d of ['Пн', 'Вт', 'Ср', 'Чт', 'Пт']) await chip(page, 'Дни тарифа 1', d).click();
  await form.getByRole('combobox', { name: 'С', exact: true }).selectOption('18:00');
  await form.getByLabel('₽ за час').fill('2000');
  await shot(page, '1-room');
  await form.getByRole('button', { name: 'Сохранить' }).click();
  await expect(form).toHaveCount(0);
  await page.getByRole('button', { name: 'Добавить зал' }).click();
  await form.getByLabel('Взять настройки из зала').selectOption('Большой зал');
  await form.getByLabel('Название зала').fill('Зал');
  await form.getByLabel('Сколько одинаковых залов создать').fill('3');
  await form.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(box(page, 'Залы: Студия').locator('.row')).toHaveCount(4);

  // клиент: бронь через границу тарифов
  const client = await visitor();
  const { today, timezone, rooms } = (await apiClient(app.url).get(`/api/businesses/${slug}`)).data;
  expect(timezone).toBe('Asia/Bangkok');
  const date = new Date(Date.parse(today) + 7 * 86_400_000).toISOString().slice(0, 10);
  await client.goto(`/c/${slug}`);
  await pickDate(client, date);
  await chip(client, 'Зал', 'Большой зал').click();
  await chip(client, 'Начало', '17:00').click();
  await chip(client, 'Длительность', '3 ч').click();
  await expect(client.locator('.total')).toContainText(/5\s000/);
  await client.getByRole('heading', { name: 'Время' }).scrollIntoViewIfNeeded();
  await shot(client, '3-client');
  await fillPerson(client, person('Мария', 'Кузнецова'));
  await client.getByRole('button', { name: 'Забронировать' }).click();
  await client.getByLabel('Код', { exact: true }).fill('0000');
  await client.getByRole('button', { name: 'Подтвердить' }).click();
  await expect(client.getByRole('heading', { name: 'Зал забронирован' })).toBeVisible();

  // наполняем день и подтверждаем бронь из «внешней системы»
  await page.goto('/admin');
  await openDay(page, date);
  const session = apiClient(app.url);
  session.cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const { from } = (await session.get(`/api/admin/day?date=${date}`)).data;
  const plan = [
    [0, 10, 120, 'Иван', 'Смирнов'],
    [1, 12, 180, 'Анна', 'Орлова'],
    [1, 18, 90, 'Елена', 'Морозова'],
    [2, 9, 60, 'Пётр', 'Новиков'],
    [2, 14, 240, 'Олег', 'Волков'],
    [3, 11, 90, 'Школа', 'Танго'],
    [3, 19, 120, 'Дарья', 'Белова'],
  ];
  for (const [i, hour, minutes, firstName, lastName] of plan) {
    const booked = { ...person(firstName, lastName), roomId: rooms[i].id, startsAt: from + hour * 3_600_000, minutes };
    expect((await session.post('/api/admin/bookings', booked)).status).toBe(200);
  }
  await expect(page.locator('.block')).toHaveCount(8, { timeout: 8000 });
  await shot(page, '2-calendar');
  if (process.env.ARTIFACTS && info.project.name === 'desktop') {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.screenshot({ path: 'docs/artifacts/hero.png' }); // первая страница README
  }
  await openTab(page, 'Связь');
  await page.getByRole('button', { name: 'Отправить событие' }).click();
  await expect(page.getByText(/HTTP 200: статус confirmed/)).toBeVisible();
  await shot(page, '4-integration');
  await openTab(page, 'Отчёт');
  await expect(page.locator('.tile').first()).toContainText('₽');
  await page.getByLabel('С', { exact: true }).fill(date);
  await page.getByLabel('По', { exact: true }).fill(date);
  await expect(page.locator('.tile').nth(2)).toContainText('8');
  await shot(page, '5-report');

  // клиент видит подтверждение и отменяет, время достаётся другому
  await client.getByRole('main').getByRole('link', { name: 'Мои брони' }).click();
  await expect(client.locator('.row')).toContainText('подтверждена');
  await shot(client, '6-my-bookings');
  client.once('dialog', (d) => d.accept());
  await client.getByRole('button', { name: 'Отменить' }).click();
  await expect(client.getByText('Предстоящих броней нет.')).toBeVisible();
  const other = await visitor();
  await bookUi(other, { slug, date }, person('Новый', 'Арендатор'), '17:00', 'Большой зал');
  await expect(other.getByRole('heading', { name: 'Зал забронирован' })).toBeVisible();
  await openTab(page, 'Календарь');
  await openDay(page, date);
  await expect(block(page, 'Новый Арендатор')).toBeVisible();
  await expect(block(page, 'Мария Кузнецова')).toHaveCount(0);
});
