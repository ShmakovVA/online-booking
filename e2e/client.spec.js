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
  makeCalendar,
  person,
  pickSlot,
  test,
} from './helpers.js';

test('[R3.1] расписание открывается без входа, время в поясе бизнеса', async ({ page, app }) => {
  const c = await makeCalendar(app.url); // Москва, а браузер настроен на Бангкок
  await page.goto(`/c/${c.slug}`);
  await page.getByRole('group', { name: 'Дата' }).getByRole('button').last().click();
  await expect(page.getByRole('group', { name: 'Время', exact: true }).getByRole('button')).toHaveText([
    '10:00',
    '11:00',
    '12:00',
  ]);
  await expect(page.getByText('Europe/Moscow')).toBeVisible();
  await expect(page.getByText(/60 минут/)).toBeVisible();
});

test('[R3.1] неизвестная ссылка показывает понятную ошибку', async ({ page }) => {
  await page.goto('/c/net-takoy');
  await expect(page.getByText('Календарь не найден')).toBeVisible();
});

test('[R3.2][R3.3][R3.4] запись: дата, время, имя, фамилия, телефон, код', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  await bookUi(page, c.slug, person('Иван', 'Смирнов'), '12:00');
  await expect(page.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();
  await expect(page.locator('main')).toContainText('12:00');
  expect(await c.free()).toBe(0);
});

test('[R3.2] до выбора времени форма скрыта, смена даты сбрасывает выбор', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  await page.goto(`/c/${c.slug}`);
  await expect(page.getByLabel('Фамилия')).toHaveCount(0);
  await pickSlot(page, c.slug);
  await expect(page.getByLabel('Фамилия')).toBeVisible();
  await page.getByRole('group', { name: 'Дата' }).getByRole('button').nth(1).click();
  await expect(page.getByLabel('Фамилия')).toBeHidden();
});

for (const label of ['Имя', 'Фамилия', 'Телефон']) {
  test(`[R3.3] запись без поля «${label}» невозможна`, async ({ page, app }) => {
    const c = await makeCalendar(app.url);
    await pickSlot(page, c.slug);
    await fillPerson(page, person());
    await page.getByLabel(label, { exact: true }).fill('');
    await page.getByRole('button', { name: 'Записаться' }).click();
    await expect(page.getByLabel(label, { exact: true })).toBeFocused();
    expect(await c.free()).toBe(1);
  });
}

test('[R3.4] с неверным кодом запись не создаётся', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  await pickSlot(page, c.slug);
  await fillPerson(page, person());
  await page.getByRole('button', { name: 'Записаться' }).click();
  await confirmCode(page, '9999');
  await expect(page.getByRole('alert').filter({ hasText: 'Неверный код' })).toBeVisible();
  expect(await c.free()).toBe(1);
  await confirmCode(page);
  await expect(page.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();
});

test('[R2.3] индивидуальный формат: после записи время занято для других', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  await apiClient(app.url).book(c.slug, c.startsAt);
  await page.goto(`/c/${c.slug}`);
  await page.getByRole('group', { name: 'Дата' }).getByRole('button').last().click();
  await expect(chip(page, 'Время', '12:00')).toBeDisabled();
  await expect(chip(page, 'Время', '12:00')).toContainText('занято');
  await expect(chip(page, 'Время', '11:00')).toBeEnabled();
});

test('[R2.4] групповой формат: счётчик мест уменьшается до «занято»', async ({ page, app }) => {
  const c = await makeCalendar(app.url, { format: 'group', capacity: 2 });
  for (const text of ['мест: 2', 'мест: 1', 'занято']) {
    await page.goto(`/c/${c.slug}`);
    await page.getByRole('group', { name: 'Дата' }).getByRole('button').last().click();
    await expect(chip(page, 'Время', '12:00')).toContainText(text);
    await apiClient(app.url).book(c.slug, c.startsAt);
  }
});

test('[R3.5] место заняли, пока клиент заполнял форму: ошибка и свежее расписание', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  await pickSlot(page, c.slug);
  await fillPerson(page, person());
  await page.getByRole('button', { name: 'Записаться' }).click();
  expect((await apiClient(app.url).book(c.slug, c.startsAt)).status).toBe(200);
  await confirmCode(page);
  await expect(page.getByText('Свободных мест на это время не осталось')).toBeVisible();
  await expect(chip(page, 'Время', '12:00')).toBeDisabled();
});

test('[R3.5] двойной щелчок создаёт одну запись', async ({ page, app }) => {
  const c = await makeCalendar(app.url, { format: 'group', capacity: 5 });
  await pickSlot(page, c.slug);
  await fillPerson(page, person());
  await page.getByRole('button', { name: 'Записаться' }).click();
  await page.getByLabel('Код', { exact: true }).fill('0000');
  await page.getByRole('button', { name: 'Подтвердить' }).dblclick();
  await expect(page.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();
  expect(await c.free()).toBe(4);
});

test('[R4.1][R3.4] записи к разным администраторам в одном кабинете, вторая без кода', async ({ page, app }) => {
  const a = await makeCalendar(app.url, {}, 'Массаж');
  const b = await makeCalendar(app.url, { format: 'group', capacity: 3 }, 'Йога');
  await bookUi(page, a.slug, person('Иван', 'Смирнов'), '12:00');
  await expect(page.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();
  await pickSlot(page, b.slug, '11:00');
  await expect(page.getByLabel('Имя', { exact: true })).toHaveValue('Иван'); // данные подставлены
  await page.getByRole('button', { name: 'Записаться' }).click();
  await expect(page.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Мои записи' }).click();
  await expect(box(page, 'Предстоящие').locator('.row')).toHaveCount(2);
  await expect(page.locator('.row').filter({ hasText: 'Массаж' })).toContainText('12:00');
  await expect(page.locator('.row').filter({ hasText: 'Йога' })).toContainText('11:00');
});

test('[R4.1] записи видны после входа с другого устройства', async ({ page, app }) => {
  const c = await makeCalendar(app.url, {}, 'Барбершоп');
  const p = person();
  await apiClient(app.url).book(c.slug, c.startsAt, p);
  await loginUi(page, p.phone);
  await expect(page.locator('.row')).toContainText('Барбершоп');
});

test('[R4.2][R4.3] отмена: запись уходит в историю, место снова доступно другому', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  const p = person();
  await apiClient(app.url).book(c.slug, c.startsAt, p);
  await loginUi(page, p.phone);
  page.once('dialog', (d) => d.dismiss());
  await page.getByRole('button', { name: 'Отменить' }).click();
  expect(await c.free()).toBe(0); // отказ в диалоге ничего не меняет
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Отменить' }).click();
  await expect(page.getByText('Предстоящих записей нет.')).toBeVisible();
  await expect(box(page, 'Прошедшие и отменённые')).toContainText('отменена');
  expect(await c.free()).toBe(1);
  await logoutUi(page);
  await expect(box(page, 'Создать календарь')).toBeVisible();
  await bookUi(page, c.slug, person(), '12:00');
  await expect(page.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();
});

test('[R4.2] у прошедшей записи нет кнопки отмены', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  const p = person();
  const { data } = await apiClient(app.url).book(c.slug, c.startsAt, p);
  app.db.prepare('UPDATE bookings SET starts_at = ? WHERE id = ?').run(Date.now() - DAY, data.bookingId);
  await loginUi(page, p.phone);
  await expect(box(page, 'Прошедшие и отменённые')).toContainText('прошла');
  await expect(page.getByRole('button', { name: 'Отменить' })).toHaveCount(0);
});

test('[R1.4] клиент может стать администратором с тем же телефоном', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  const p = person('Иван', 'Смирнов');
  await bookUi(page, c.slug, p, '12:00');
  await page.getByRole('link', { name: 'Для бизнеса' }).click();
  await expect(page.getByLabel('Фамилия')).toHaveValue('Смирнов');
  await page.getByRole('button', { name: 'Продолжить' }).click();
  await confirmCode(page);
  await page.getByRole('button', { name: 'Сохранить и получить ссылку' }).click();
  await expect(box(page, 'Ссылка для клиентов')).toBeVisible();
  await page.getByRole('link', { name: 'Мои записи' }).click();
  await expect(box(page, 'Предстоящие').locator('.row')).toHaveCount(1);
});

test('[R4.1] администратору объяснено, что его клиенты в календаре, а не в «Моих записях»', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  await c.admin.post('/api/admin/bookings', { ...person('Иван', 'Смирнов'), startsAt: c.startsAt });
  await loginUi(page, c.owner.phone, '/my');
  await expect(page.getByText('Предстоящих записей нет.')).toBeVisible();
  await expect(page.getByText('куда записаны вы сами')).toBeVisible();
  await page.getByRole('link', { name: 'Записи ваших клиентов в календаре' }).click();
  await expect(box(page, 'Предстоящие записи')).toContainText('Иван Смирнов');
});
