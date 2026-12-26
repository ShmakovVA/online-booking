import {
  apiClient,
  bookUi,
  box,
  chip,
  confirmCode,
  DAY,
  expect,
  fillPerson,
  loginUi,
  logoutUi,
  makeStudio,
  openDay,
  openFromProfile,
  person,
  pickDate,
  pickSlot,
  ROOM,
  test,
} from './helpers.js';

const done = (page) => expect(page.getByRole('heading', { name: 'Зал забронирован' })).toBeVisible();
const evening = [{ days: [1, 2, 3, 4, 5, 6, 7], from: 1080, to: 1320, price: 2000 }];

test('[R4.2][UF-601] залы, цены и свободное время видны без входа, время в поясе бизнеса', async ({ page, app }) => {
  const c = await makeStudio(app.url, { rules: evening }); // Москва, а браузер настроен на Бангкок
  await c.admin.post('/api/admin/rooms', { ...ROOM, name: 'Лофт', price: 2500 });
  await c.adminBook(12, { minutes: 120 });
  await page.goto(`/c/${c.slug}`);
  await pickDate(page, c.date);
  const rooms = page.getByRole('group', { name: 'Зал' }).getByRole('button');
  await expect(rooms).toHaveCount(2);
  await expect(rooms.first()).toContainText(/от 1\s000/);
  await expect(rooms.first()).toContainText('Свободно: 10:00–12:00, 14:00–22:00');
  await expect(rooms.last()).toContainText('Свободно: 10:00–22:00');
  await rooms.first().click();
  await expect(chip(page, 'Начало', '11:00')).toBeVisible();
  await expect(chip(page, 'Начало', '11:30')).toHaveCount(0); // до занятого времени осталось меньше часа
  await expect(chip(page, 'Начало', '18:00')).toContainText(/2\s000/);
  await expect(page.getByText('Europe/Moscow')).toBeVisible();
});

test('[R4.1][UF-617] неизвестная ссылка показывает понятную ошибку', async ({ page }) => {
  await page.goto('/c/net-takoy');
  await expect(page.getByText('Страница не найдена')).toBeVisible();
});

test('[R4.3][R4.4][R3.4][UF-603] бронь: дата, зал, начало, длительность, цена, данные, код', async ({ page, app }) => {
  const c = await makeStudio(app.url, { rules: evening });
  await pickSlot(page, c, '17:00');
  await chip(page, 'Длительность', '2,5 ч').click();
  const lines = page.locator('.price-line');
  await expect(lines).toHaveText([/17:00–18:00.*1\s000/, /18:00–19:30.*3\s000/, /Итого.*4\s000/]);
  await fillPerson(page, person('Иван', 'Смирнов'));
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await confirmCode(page);
  await done(page);
  await expect(page.locator('main')).toContainText(/17:00–19:30, 4\s000/);
  expect((await c.bookings())[0]).toMatchObject({ price: 4000, status: 'new', firstName: 'Иван' });
});

test('[R4.3][UF-604] до выбора времени формы нет, смена даты сбрасывает время', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await page.goto(`/c/${c.slug}`);
  await expect(page.getByLabel('Фамилия')).toHaveCount(0);
  await pickSlot(page, c);
  await expect(page.getByLabel('Фамилия')).toBeVisible();
  await chip(page, 'Дата', /./).nth(1).click();
  await expect(page.getByLabel('Фамилия')).toBeHidden();
});

for (const label of ['Имя', 'Фамилия', 'Телефон']) {
  test(`[R4.3][UF-605] бронь без поля «${label}» невозможна`, async ({ page, app }) => {
    const c = await makeStudio(app.url);
    await pickSlot(page, c);
    await fillPerson(page, person());
    await page.getByLabel(label, { exact: true }).fill('');
    await page.getByRole('button', { name: 'Забронировать' }).click();
    await expect(page.getByLabel(label, { exact: true })).toBeFocused();
    expect(await c.isFree()).toBe(true);
  });
}

test('[R4.4][UF-606] с неверным кодом бронь не создаётся', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await pickSlot(page, c);
  await fillPerson(page, person());
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await confirmCode(page, '9999');
  await expect(page.getByRole('alert').filter({ hasText: 'Неверный код' })).toBeVisible();
  expect(await c.isFree()).toBe(true);
  await confirmCode(page);
  await done(page);
});

test('[R3.3][R6.1][UF-609] скидка за длительность и промокод видны до брони', async ({ page, app }) => {
  const c = await makeStudio(app.url, { discounts: [{ minutes: 180, percent: 10 }] });
  await c.admin.post('/api/admin/promos', { code: 'ДРУГ', percent: 50 });
  await pickSlot(page, c);
  await chip(page, 'Длительность', /^3 ч/).click();
  await expect(page.locator('.price')).toContainText('−10%');
  await expect(page.locator('.total')).toContainText(/2\s700/);
  const promo = page.getByLabel('Промокод (необязательно)');
  await promo.fill('нет');
  await promo.blur();
  await expect(page.getByText('Промокод не найден')).toBeVisible();
  await expect(page.getByLabel('Фамилия')).toBeHidden();
  await promo.fill('друг');
  await promo.blur();
  await expect(page.locator('.total')).toContainText(/1\s350/);
  await expect(page.getByLabel('Фамилия')).toBeVisible();
});

test('[R2.6][UF-610] время заняли, пока клиент заполнял форму: ошибка и свежее расписание', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await pickSlot(page, c);
  await fillPerson(page, person());
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await expect(page.getByLabel('Код', { exact: true })).toBeVisible();
  expect((await apiClient(app.url).book(c.slug, c.slot(12))).status).toBe(200);
  await confirmCode(page);
  await expect(page.getByText('Это время уже занято, выберите другое')).toBeVisible();
  await expect(chip(page, 'Начало', '12:00')).toHaveCount(0);
});

test('[R3.5][UF-611] цена выросла, пока клиент заполнял форму: бронь не создаётся, новая цена на экране', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  await pickSlot(page, c);
  await expect(page.locator('.total')).toContainText(/1\s000/);
  await fillPerson(page, person());
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await expect(page.getByLabel('Код', { exact: true })).toBeVisible();
  await c.saveRoom({ price: 3000 });
  await confirmCode(page);
  await expect(page.getByText('Цена изменилась, теперь 3000 ₽')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Зал' })).toContainText(/3\s000/);
  expect(await c.isFree()).toBe(true);
});

test('[R2.6][UF-612] двойной щелчок создаёт одну бронь', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await pickSlot(page, c);
  await fillPerson(page, person());
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await page.getByLabel('Код', { exact: true }).fill('0000');
  await page.getByRole('button', { name: 'Подтвердить' }).dblclick();
  await done(page);
  expect(await c.bookings()).toHaveLength(1);
});

test('[R4.5][R4.4][UF-620] брони в разных компаниях в одном кабинете, вторая без кода', async ({ page, app }) => {
  const a = await makeStudio(app.url, { location: 'Арбат, 10' }, 'Танцы');
  const b = await makeStudio(app.url, {}, 'Йога');
  await bookUi(page, a, person('Иван', 'Смирнов'), '12:00');
  await done(page);
  await pickSlot(page, b, '11:00');
  await expect(page.getByLabel('Имя', { exact: true })).toHaveValue('Иван'); // данные подставлены
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await done(page);
  await page.getByRole('main').getByRole('link', { name: 'Мои брони' }).click();
  await expect(box(page, 'Предстоящие').locator('.row')).toHaveCount(2);
  await expect(page.locator('.row').filter({ hasText: 'Танцы' })).toContainText('12:00–13:00');
  await expect(page.locator('.row').filter({ hasText: 'Танцы' })).toContainText('Арбат, 10');
  await expect(page.locator('.row').filter({ hasText: 'Йога' })).toContainText('ждёт подтверждения');
});

test('[R4.5][R2.7][UF-621] отмена: бронь уходит в историю, время снова доступно другому', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const p = person();
  await apiClient(app.url).book(c.slug, c.slot(12), p);
  await loginUi(page, p.phone);
  page.once('dialog', (d) => d.dismiss());
  await page.getByRole('button', { name: 'Отменить' }).click();
  expect(await c.isFree()).toBe(false); // отказ в диалоге ничего не меняет
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Отменить' }).click();
  await expect(page.getByText('Предстоящих броней нет.')).toBeVisible();
  await expect(box(page, 'Прошедшие и отменённые')).toContainText('отменена');
  expect(await c.isFree()).toBe(true);
  await logoutUi(page);
  await expect(box(page, 'Создать бизнес')).toBeVisible();
  await bookUi(page, c, person(), '12:00');
  await done(page);
});

test('[R4.5][UF-622] у прошедшей брони нет кнопки отмены', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const p = person();
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.slot(12), p)).data;
  const sql = "UPDATE bookings SET starts_at = ?, ends_at = ?, status = 'completed' WHERE id = ?";
  app.db.prepare(sql).run(Date.now() - 2 * DAY, Date.now() - DAY, bookingId);
  await loginUi(page, p.phone);
  await expect(box(page, 'Прошедшие и отменённые')).toContainText('завершена');
  await expect(page.getByRole('button', { name: 'Отменить' })).toHaveCount(0);
});

test('[R1.6][UF-112] клиент может стать администратором с тем же телефоном', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await bookUi(page, c, person('Иван', 'Смирнов'), '12:00');
  await done(page);
  await openFromProfile(page, 'Создать бизнес');
  await expect(page.getByLabel('Фамилия')).toHaveValue('Смирнов');
  await page.getByLabel('Название бизнеса').fill('Свой зал');
  await page.getByRole('button', { name: 'Продолжить' }).click();
  await confirmCode(page);
  await page.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(box(page, 'Ссылка для клиентов')).toBeVisible();
  await openFromProfile(page, 'Мои брони');
  await expect(box(page, 'Предстоящие').locator('.row')).toHaveCount(1);
});

test('[R4.5][UF-626] администратору объяснено, что его клиенты в календаре, а не в «Моих бронях»', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  await c.adminBook(12, person('Иван', 'Смирнов'));
  await loginUi(page, c.owner.phone, '/my');
  await expect(page.getByText('Предстоящих броней нет.')).toBeVisible();
  await page.getByRole('link', { name: 'Брони ваших клиентов в календаре' }).click();
  await openDay(page, c.date);
  await expect(page.locator('.block')).toContainText('Иван Смирнов');
});

test('[R6.5][UF-613] клиент выбирает адрес и видит только его залы', async ({ page, app }) => {
  const c = await makeStudio(app.url, { location: 'Арбат, 10' });
  await c.admin.post('/api/admin/rooms', { ...ROOM, name: 'Лофт', location: 'Тверская, 1' });
  await page.goto(`/c/${c.slug}`);
  const rooms = page.getByRole('group', { name: 'Зал' }).getByRole('button');
  await expect(rooms).toHaveCount(2);
  await page.getByLabel('Адрес').selectOption('Тверская, 1');
  await expect(rooms).toHaveCount(1);
  await expect(rooms).toContainText('Лофт');
});
