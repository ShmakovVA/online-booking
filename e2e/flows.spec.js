import { join } from 'node:path';

import {
  answer,
  apiClient,
  block,
  box,
  chip,
  confirmCode,
  dialogOf,
  expect,
  expectError,
  expectToast,
  fillPerson,
  hours,
  loginUi,
  logoutUi,
  makeStudio,
  missingTime,
  openDay,
  openTab,
  person,
  pickDate,
  pickSlot,
  ROOM,
  startEarlier,
  startServer,
  tempDir,
  test,
} from './helpers.js';

const title = (page) => page.getByRole('heading', { level: 1 });
const openRoom = async (page, name = 'Зал 1') => {
  await openTab(page, 'Залы');
  await page.getByRole('button', { name: `Изменить: ${name}` }).click();
  return dialogOf(page);
};

test('[M5][UF-306] владелец закрывает доступ коллеге: отказ в вопросе ничего не меняет, согласие действует сразу', async ({
  page,
  browser,
  app,
}, info) => {
  const c = await makeStudio(app.url);
  const helper = person('Елена', 'Орлова');
  await c.admin.post('/api/admin/admins', helper);
  const other = await (await browser.newContext({ ...info.project.use, baseURL: app.url })).newPage();
  await loginUi(other, helper.phone, '/admin');
  await openDay(other, c.date);

  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Бизнес');
  const row = box(page, 'Администраторы').locator('.row').filter({ hasText: 'Елена Орлова' });
  answer(page, false);
  await row.getByRole('button', { name: 'Удалить' }).click();
  await expect(row).toBeVisible();
  answer(page, true);
  await row.getByRole('button', { name: 'Удалить' }).click();
  await expectToast(page, 'Доступ закрыт: Елена Орлова');
  await expect(row).toHaveCount(0);

  // у коллеги экран ещё открыт, но сделать он уже ничего не может
  await other.getByRole('button', { name: 'Забронировать' }).click();
  await expectError(other, 'Нет доступа к этому бизнесу');
  await expect(dialogOf(other).getByText('Свободное время не загрузилось.')).toBeVisible();
  await expect(dialogOf(other).getByRole('button', { name: 'Забронировать' })).toBeHidden();
  await dialogOf(other).getByRole('button', { name: 'Повторить' }).click();
  await expectError(other, 'Нет доступа к этому бизнесу');
  expect(await c.bookings()).toEqual([]);
});

test('[M5][UF-307] ошибка при закрытии доступа видна на экране', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await c.admin.post('/api/admin/admins', person('Елена', 'Орлова'));
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Бизнес');
  await page.route('**/remove?*', (r) => r.abort());
  answer(page, true);
  await page.getByRole('button', { name: 'Удалить' }).click();
  await expect(page.getByText('Нет связи с сервером')).toBeVisible();
});

test('[M7][UF-303] «Назад» возвращает прежний бизнес вместе с экраном', async ({ page, app }) => {
  const c = await makeStudio(app.url, {}, 'Первая студия');
  await c.admin.post('/api/admin/businesses', { name: 'Вторая студия' });
  await loginUi(page, c.owner.phone, '/admin');
  await expect(title(page)).toHaveText('Первая студия');
  await page.getByLabel('Выбор бизнеса').selectOption('Вторая студия');
  await expect(title(page)).toHaveText('Вторая студия');
  await page.goBack();
  await expect(title(page)).toHaveText('Первая студия');
  await expect(page.locator('.planner')).toBeVisible();
  await page.goForward();
  await expect(title(page)).toHaveText('Вторая студия');
});

test('[R1.3][R1.4][UF-403] зал: убрать день, вернуть день, минимальная бронь, один новый зал', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  const form = await openRoom(page);
  const sunday = form.getByLabel('Вс', { exact: true });
  await sunday.uncheck();
  await expect(form.getByLabel('Воскресенье, открытие')).toBeDisabled();
  await sunday.check();
  await expect(form.getByLabel('Воскресенье, открытие')).toHaveValue('540');
  await form.getByLabel('Минимальная бронь').selectOption('2 ч');
  await form.getByLabel('Цена за час, ₽').fill('1250');
  await form.getByRole('button', { name: 'Сохранить' }).click();
  await expectToast(page, 'Зал сохранён');
  expect((await c.state()).rooms[0]).toMatchObject({ minMinutes: 120, price: 1250, hours: { 7: [540, 1320] } });
  await page.getByRole('button', { name: 'Добавить зал' }).click();
  await expect(form.getByLabel('Название зала')).toHaveValue('Зал 2'); // имя предложено
  await form.getByRole('button', { name: 'Создать', exact: true }).click();
  await expectToast(page, 'Зал создан: Зал 2');
});

test('[R1.4][UF-404] зал без единого рабочего дня не сохраняется', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  const form = await openRoom(page);
  for (const d of ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']) await form.getByLabel(d, { exact: true }).uncheck();
  await form.getByRole('button', { name: 'Одинаково для всех рабочих дней' }).click(); // нечего копировать
  await form.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByRole('alert')).toHaveText('Выберите хотя бы один рабочий день');
});

test('[R3.2][R3.3][UF-407] тариф и скидку можно изменить и убрать', async ({ page, app }) => {
  const rules = [
    { days: [1, 2, 3, 4, 5], from: 1080, to: 1320, price: 2000 },
    { days: [6, 7], from: 0, to: 1440, price: 1800 },
  ];
  const discounts = [
    { minutes: 180, percent: 10 },
    { minutes: 300, percent: 20 },
  ];
  const c = await makeStudio(app.url, { rules, discounts });
  await loginUi(page, c.owner.phone, '/admin');
  const form = await openRoom(page);
  await form.getByRole('button', { name: 'Убрать тариф 1' }).click();
  await form.getByRole('combobox', { name: 'До', exact: true }).selectOption('20:00');
  await form.getByRole('button', { name: 'Убрать скидку 1' }).click();
  await form.getByRole('combobox', { name: 'От', exact: true }).selectOption('6 ч');
  await form.getByRole('button', { name: 'Сохранить' }).click();
  await expectToast(page, 'Зал сохранён');
  expect((await c.state()).rooms[0]).toMatchObject({
    rules: [{ days: [6, 7], from: 0, to: 1200, price: 1800 }],
    discounts: [{ minutes: 360, percent: 20 }],
  });
});

test('[R6.1][UF-802] промокод без предела, повторное добавление и отказ от удаления', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Залы');
  const section = box(page, 'Промокоды');
  const code = section.getByLabel('Промокод', { exact: true });
  const add = section.getByRole('button', { name: 'Добавить промокод' });
  await code.fill('лето');
  await add.click();
  await expect(section.locator('.row')).toContainText('Использован: 0');
  await code.fill('ЛЕТО');
  await add.click();
  await expect(page.getByRole('alert')).toHaveText('Такой промокод уже есть');
  answer(page, false);
  await section.getByRole('button', { name: 'Удалить промокод ЛЕТО' }).click();
  await expect(section.locator('.row')).toHaveCount(1);
});

test('[R2.1][R1.3][UF-515] закрытый зал: брони остаются в календаре, новые создать негде', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await c.adminBook(12, person('Прежний', 'Клиент'));
  await c.saveRoom({ active: false });
  await loginUi(page, c.owner.phone, '/admin');
  await expect(page.getByText('Все залы закрыты для бронирования.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Забронировать' })).toBeHidden();
  await openDay(page, c.date);
  await expect(block(page, 'Прежний Клиент')).toBeVisible();
  await expect(page.locator('.free')).toHaveCount(0);
});

test('[R2.1][R6.5][UF-502] календарь: шкала с целого часа, залы без адреса, стрелки и «Сегодня»', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url, { hours: hours(9.5, 12), location: 'Арбат, 10' });
  await c.admin.post('/api/admin/rooms', { ...ROOM, name: 'Без улицы', hours: hours(9.5, 12) });
  await loginUi(page, c.owner.phone, '/admin');
  const date = page.locator('.calendar').getByLabel('Дата');
  const today = await date.inputValue();
  await page.getByRole('button', { name: 'Предыдущий день' }).click();
  await expect(date).not.toHaveValue(today);
  await expect(page.locator('.day-title')).not.toContainText('Сегодня');
  await page.getByRole('button', { name: 'Сегодня' }).click();
  await expect(date).toHaveValue(today);
  await expect(page.locator('.day-title')).toContainText('Сегодня, '); // дата показана один раз, словами
  await expect(page.getByRole('button', { name: 'Сегодня' })).toBeHidden();
  await openDay(page, c.date);
  await expect(page.locator('.head span').first()).toHaveText('09:00');
  await page.getByLabel('Адрес').selectOption('Без адреса');
  await expect(page.locator('.line:not(.head)')).toHaveCount(1);
  await expect(page.locator('.line:not(.head)')).toContainText('Без улицы');
  await page.getByLabel('Адрес').selectOption('Все адреса');
  await expect(page.locator('.line:not(.head)')).toHaveCount(2);
});

test('[R2.3][R2.1][UF-504] бронь через полночь видна в календаре в оба дня', async ({ page, app }) => {
  const c = await makeStudio(app.url, { hours: hours(0, 24) });
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await page.getByRole('button', { name: 'Зал 1, 23:00, свободно' }).click();
  await dialogOf(page).getByLabel('Длительность').selectOption('3 ч');
  await fillPerson(dialogOf(page), person('Ночной', 'Гость'));
  await dialogOf(page).getByRole('button', { name: 'Забронировать' }).click();
  await expect(block(page, 'Ночной Гость')).toContainText(/23:00–02:00, \d+ \p{L}+/u);
  await page.getByRole('button', { name: 'Следующий день' }).click();
  await expect(block(page, 'Ночной Гость')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Зал 1, 02:00, свободно' })).toBeVisible();
});

test('[R6.3][UF-512] идущая бронь: комментарий, завершена, неявка, перенос и отмена недоступны', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url, { hours: hours(0, 24) });
  const [id] = (await c.adminBook(12, { ...person('Иван', 'Смирнов'), comment: 'Нужна колонка' })).data.bookingIds;
  startEarlier(app.db, id);
  await loginUi(page, c.owner.phone, '/admin');
  await block(page, 'Иван Смирнов').click();
  const form = dialogOf(page);
  await expect(form).toContainText('Нужна колонка');
  await expect(form.getByRole('button', { name: 'Отменить' })).toHaveCount(0);
  await form.getByRole('button', { name: 'Завершена' }).click();
  await expectToast(page, 'Бронь завершена');
  await block(page, 'Иван Смирнов').click();
  await expect(form.getByRole('button', { name: 'Перенести' })).toHaveCount(0);
  await form.getByRole('button', { name: 'Неявка' }).click();
  await expectToast(page, 'Отмечена неявка');
  await expect(page.locator('.block.no-show')).toHaveCount(1);
});

test('[M4][UF-514] коллега изменил бронь, пока окно открыто: отказ с причиной, данные целы', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.slot(12), person('Анна', 'Орлова'))).data;
  await loginUi(page, c.owner.phone, '/admin');
  await box(page, 'Ждут подтверждения').getByRole('button', { name: 'Открыть' }).click();
  await c.admin.post(`/api/admin/bookings/${bookingId}/status`, { paymentStatus: 'paid' });
  await dialogOf(page).getByRole('button', { name: 'Подтвердить' }).click();
  await expect(dialogOf(page).getByRole('alert')).toContainText('Данные устарели');
  expect((await c.bookings())[0]).toMatchObject({ status: 'new', paymentStatus: 'paid' });
});

test('[R2.4][UF-516] время, которого нет из-за перевода часов, выбрать нельзя', async ({ page, app }) => {
  const c = await makeStudio(app.url, { hours: hours(0, 24) });
  await c.admin.put('/api/admin/business', { name: 'Берлин', timezone: 'Europe/Berlin' });
  const [date, minute] = missingTime('Europe/Berlin', c.date);
  const label = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  await loginUi(page, c.owner.phone, '/admin');
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await dialogOf(page).getByLabel('Дата').fill(date);
  const starts = dialogOf(page).getByLabel('Начало').getByRole('option');
  await expect(starts.filter({ hasText: label(minute + 60) })).toHaveCount(1);
  await expect(starts.filter({ hasText: label(minute) })).toHaveCount(0);
});

test('[R2.5][R6.1][UF-506] бронь сохраняет свой промокод при переносе', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await c.admin.post('/api/admin/promos', { code: 'ДРУГ', percent: 50, maxUses: 1 });
  await c.adminBook(12, { ...person('Иван', 'Смирнов'), promo: 'ДРУГ' });
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await block(page, 'Иван Смирнов').click();
  await dialogOf(page).getByRole('button', { name: 'Перенести' }).click();
  await dialogOf(page).getByLabel('Длительность').selectOption('2 ч');
  await expect(dialogOf(page).locator('.total').last()).toContainText(/1\s000/); // до сохранения та же цена, что и после
  await dialogOf(page).getByRole('button', { name: 'Перенести' }).click();
  await expectToast(page, 'Бронь перенесена');
  expect((await c.bookings())[0]).toMatchObject({ price: 1000, promo: 'ДРУГ' });
});

test('[N9][UF-1107] ссылку не удалось скопировать: подсказка, как сделать это вручную', async ({ page, app }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await page.locator('.share').getByRole('button', { name: 'Скопировать' }).click();
  await expectToast(page, 'Не получилось скопировать');
  await openTab(page, 'Связь');
  await page.getByRole('button', { name: 'Скопировать: Секрет подписи' }).click();
  await expect(page.locator('.toast').last()).toHaveText('Не получилось скопировать');
});

test('[N9][UF-1108] уведомление исчезает само и не мешает нажатиям', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Бизнес');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expectToast(page, 'Бизнес сохранён');
  expect(await page.locator('.toasts').evaluate((el) => globalThis.getComputedStyle(el).pointerEvents)).toBe('none');
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 8000 });
});

test('[R5.7][UF-912] ключ API: создать, скопировать, передумать, заменить', async ({ page, app, browserName }) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Связь');
  await expect(page.getByText('Создайте бронь, и здесь можно будет изменить её')).toBeVisible();
  await expect(box(page, 'Отправленные события').getByText('Событий пока нет.')).toHaveCount(2);
  await page.getByRole('button', { name: 'Создать ключ API' }).click();
  const shown = page.getByText(/^booking_[\w-]{32}$/);
  const first = await shown.textContent();
  if (browserName === 'chromium') {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'Скопировать: Новый ключ API' }).click();
    await expectToast(page, 'Скопировано');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(first);
  }
  const works = async (key) =>
    (await apiClient(app.url).send('GET', '/api/v1/rooms', undefined, { authorization: `Bearer ${key}` })).status;
  answer(page, false);
  await page.getByRole('button', { name: 'Заменить ключ API' }).click();
  expect(await works(first)).toBe(200);
  answer(page, true);
  await page.getByRole('button', { name: 'Заменить ключ API' }).click();
  await expect(shown).not.toHaveText(first);
  expect(await works(first)).toBe(401);
  expect(await works(await shown.textContent())).toBe(200);
});

test('[R5.7][M5][UF-913] приглашённый администратор ключей не видит', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const helper = person('Елена', 'Орлова');
  await c.admin.post('/api/admin/admins', helper);
  await loginUi(page, helper.phone, '/admin');
  await openTab(page, 'Связь');
  await expect(page.getByText('Ключи видит только владелец.')).toBeVisible();
  await expect(page.getByText('Секрет подписи')).toHaveCount(0);
});

test('[R5.7][UF-914] свой адрес для событий: сохранить, исправить ошибку, очистить', async ({ page }) => {
  const dir = tempDir();
  const server = await startServer({ dbPath: join(dir.path, 'x.db'), env: { WEBHOOK_CUSTOM: '1' } });
  try {
    const c = await makeStudio(server.url);
    await loginUi(page, c.owner.phone, `${server.url}/admin`);
    await openTab(page, 'Связь');
    const field = page.getByLabel(/Куда отправлять события/);
    const save = page.getByRole('button', { name: 'Сохранить адрес' });
    await field.fill('https://127.0.0.1/');
    await save.click();
    await expect(page.getByRole('alert').filter({ hasText: 'Нужен адрес сайта' })).toBeVisible();
    await field.fill('https://example.com/hook');
    await save.click();
    await expectToast(page, 'Адрес сохранён');
    await page.reload();
    await expect(field).toHaveValue('https://example.com/hook');
    await field.fill('');
    await save.click();
    await expectToast(page, 'Адрес сохранён');
    expect((await c.admin.get('/api/admin/integration')).data.url).toBeNull();
  } finally {
    await server.stop();
    dir.remove();
  }
});

test('[R5.3][R5.4][UF-910] имитация: оплата, отмена и отказ видны в ответе и журнале', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.slot(12), person('Анна', 'Орлова'))).data;
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Связь');
  const event = page.getByLabel('Событие', { exact: false }).last();
  const send = page.getByRole('button', { name: 'Отправить событие' });
  await event.selectOption('Отметить оплату');
  await send.click();
  await expect(page.getByText(/HTTP 200: .*оплата paid/)).toBeVisible();
  await event.selectOption('Отменить бронь');
  await send.click();
  await expect(page.getByText(/HTTP 200: статус cancelled/)).toBeVisible();
  await event.selectOption('Подтвердить бронь');
  await send.click();
  await expect(page.getByText(/HTTP 409: Статус нельзя изменить/)).toBeVisible();
  const journal = box(page, 'Полученные события');
  await expect(journal).toContainText('отклонено: Статус нельзя изменить');
  await expect(journal).toContainText(`Бронь ${bookingId}: отмена`);
  expect(await c.isFree()).toBe(true);
});

test('[R6.4][UF-809] отчёт: неверный период объяснён, исправление срабатывает', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Отчёт');
  await expect(page.locator('.tile')).toHaveCount(4); // период уже выбран: текущий месяц
  await page.getByLabel('По', { exact: true }).fill('2020-01-01');
  await expect(page.getByLabel('С', { exact: true })).toHaveValue('2020-01-01'); // начало не позже конца
  await expect(page.locator('.tile')).toHaveCount(4);
  await page.getByLabel('По', { exact: true }).fill(c.date);
  await expectError(page, 'Проверьте период: не больше года');
  await expect(page.locator('.tile')).toHaveCount(0);
  await page.getByLabel('С', { exact: true }).fill(c.date);
  await expect(page.locator('.tile')).toHaveCount(4);
});

test('[M6][R2.7][UF-521] клиент отменил бронь: она исчезает с экрана администратора сама', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const client = apiClient(app.url);
  const { bookingId } = (await client.book(c.slug, c.slot(12), person('Анна', 'Орлова'))).data;
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await expect(block(page, 'Анна Орлова')).toBeVisible();
  await client.post(`/api/my/bookings/${bookingId}/cancel`);
  await expect(block(page, 'Анна Орлова')).toHaveCount(0, { timeout: 8000 });
  await expect(page.locator('.badge')).toBeEmpty();
});

test('[P1][UF-1118] забытая вкладка обновляется реже, после возвращения снова часто', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await page.clock.install();
  await loginUi(page, c.owner.phone, '/admin');
  await expect(page.locator('.planner')).toBeVisible();
  let polls = 0;
  let waiting = 0;
  /** Часы идут шагами: следующий запрос не уходит, пока нет ответа на прежний. */
  const run = async (ms) => {
    for (let passed = 0; passed < ms; passed += 1000) {
      await page.clock.runFor(1000);
      await expect.poll(() => waiting).toBe(0);
    }
  };
  page.on('request', (r) => {
    if (!r.url().includes('/api/admin/day')) return;
    polls++;
    waiting++;
  });
  page.on('requestfinished', (r) => {
    if (r.url().includes('/api/admin/day')) waiting--;
  });
  await run(30_000);
  expect(polls).toBeGreaterThanOrEqual(9);
  await run(35_000);
  polls = 0;
  await run(60_000);
  expect(polls).toBeGreaterThanOrEqual(2);
  expect(polls).toBeLessThanOrEqual(3);
  await page.keyboard.press('Shift');
  polls = 0;
  await run(30_000);
  expect(polls).toBeGreaterThanOrEqual(9);
});

test('[N3][UF-115] вход закончился при открытом экране: понятный отказ, после входа работа продолжается', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Бизнес');
  app.db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE phone = ?)').run(c.owner.phone);
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Войдите по номеру телефона' })).toBeVisible();
  await page.reload();
  await box(page, 'Вход').getByLabel('Телефон').fill(c.owner.phone);
  await page.getByRole('button', { name: 'Получить код' }).click();
  await confirmCode(page);
  await expect(box(page, 'Администраторы')).toBeVisible(); // раздел из адреса открылся снова
});

test('[R4.2][UF-615] у бизнеса ещё нет залов: страница клиента открывается и говорит об этом', async ({
  page,
  app,
}) => {
  const owner = apiClient(app.url);
  await owner.post('/api/auth/register', { ...person(), businessName: 'Пустая', code: '0000' });
  const { slug } = (await owner.get('/api/admin')).data.business;
  await page.goto(`/c/${slug}`);
  await expect(title(page)).toHaveText('Пустая');
  await expect(page.getByText('Залов для бронирования пока нет.')).toBeVisible();
});

test('[R4.2][UF-616] занятый день, закрытый день и слишком короткий промежуток', async ({ page, app }) => {
  const c = await makeStudio(app.url, { hours: hours(10, 14), minMinutes: 120 });
  await c.adminBook(11, { minutes: 120 }); // остаются 10–11 и 13–14, а минимум два часа
  const weekday = new Date(`${c.date}T00:00:00Z`).getUTCDay() || 7;
  const closed = { ...ROOM, name: 'Выходной', hours: hours(10, 14, [(weekday % 7) + 1]) };
  await c.admin.post('/api/admin/rooms', closed);
  const [full] = (await c.admin.post('/api/admin/rooms', { ...ROOM, name: 'Занятый', hours: hours(10, 12) })).data
    .roomIds;
  await c.adminBook(10, { roomId: full, minutes: 120 });
  await page.goto(`/c/${c.slug}`);
  await pickDate(page, c.date);
  await expect(chip(page, 'Зал', 'Выходной')).toBeDisabled();
  await expect(chip(page, 'Зал', 'Выходной')).toContainText('закрыто');
  await expect(chip(page, 'Зал', 'Занятый')).toBeDisabled();
  await expect(chip(page, 'Зал', 'Занятый')).toContainText('В этот день свободного времени нет');
  await expect(chip(page, 'Зал', 'Зал 1')).toBeDisabled();
  await expect(chip(page, 'Зал', 'Зал 1')).toContainText('Свободно меньше 2 ч подряд');
});

test('[N4][UF-1002] нет связи при выборе даты: сообщение, вторая попытка срабатывает', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await page.goto(`/c/${c.slug}`);
  await expect(chip(page, 'Зал', 'Зал 1')).toBeVisible();
  await page.route('**/api/businesses/*?date=*', (r) => r.abort(), { times: 1 });
  await page.getByLabel('Другая дата').fill(c.date);
  await expectToast(page, 'Нет связи с сервером');
  await pickDate(page, new Date(c.at(36)).toISOString().slice(0, 10));
  await expect(chip(page, 'Зал', 'Зал 1')).toContainText('Свободно: 10:00–22:00');
});

test('[R4.3][UF-619] администратору виден комментарий клиента, клиенту видна оплата', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const p = person('Анна', 'Орлова');
  await pickSlot(page, c);
  await fillPerson(page, p);
  await page.getByLabel('Комментарий (необязательно)').fill('Придём с колонкой');
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await confirmCode(page);
  await expect(page.getByRole('heading', { name: 'Зал забронирован' })).toBeVisible();
  const [b] = await c.bookings();
  expect(b.comment).toBe('Придём с колонкой');
  await c.admin.post(`/api/admin/bookings/${b.id}/status`, { paymentStatus: 'paid', status: 'confirmed' });
  await page.goto('/my');
  await expect(page.locator('.row')).toContainText('оплачено');
  await expect(page.locator('.row')).toContainText('подтверждена');
});

test('[R4.5][UF-623] бронь началась, пока кабинет открыт: отмена объясняет отказ', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const p = person();
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.slot(12), p)).data;
  await loginUi(page, p.phone);
  const cancel = page.getByRole('button', { name: 'Отменить' });
  await expect(cancel).toBeVisible();
  startEarlier(app.db, bookingId);
  answer(page, true);
  await cancel.click();
  await expect(page.getByText('Начавшуюся бронь отменить нельзя')).toBeVisible();
  await expect(cancel).toBeEnabled();
});

test('[R4.4][UF-607] клиент исправляет номер на шаге с кодом, выбранное время сохраняется', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await pickSlot(page, c, '15:00');
  const p = person('Иван', 'Смирнов');
  await fillPerson(page, { ...p, phone: '+79005554433' });
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await page.getByRole('button', { name: 'Изменить номер или имя' }).click();
  await expect(page.getByLabel('Фамилия')).toHaveValue('Смирнов');
  await page.getByLabel('Телефон').fill(p.phone);
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await confirmCode(page);
  await expect(page.locator('main')).toContainText('15:00–16:00');
  expect((await c.bookings())[0].phone).toBe(p.phone);
});

test('[R4.4][UF-608] вошедший бронирует на другой номер: нужен код, вход меняется на новый', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const me = person('Первый', 'Человек');
  await apiClient(app.url).book(c.slug, c.slot(12), me);
  await loginUi(page, me.phone);
  await expect(page.locator('.row')).toHaveCount(1);
  await pickSlot(page, c, '14:00');
  const other = person('Второй', 'Человек');
  await fillPerson(page, other);
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await confirmCode(page);
  await expect(page.getByRole('heading', { name: 'Зал забронирован' })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Мои брони' }).click();
  await expect(page.locator('.row')).toHaveCount(1);
  await expect(page.locator('.row')).toContainText('14:00');
});

test('[R1.1][R4.5][UF-113] главная ведёт вошедшего администратора в календарь, клиента к регистрации бизнеса', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  const client = person('Анна', 'Орлова');
  await apiClient(app.url).book(c.slug, c.slot(12), client);
  await loginUi(page, c.owner.phone, '/');
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/admin$/);
  await logoutUi(page);
  await loginUi(page, client.phone, '/');
  await expect(page).toHaveURL(/\/my$/);
  await page.goto('/admin');
  await expect(box(page, 'Создать бизнес').getByLabel('Фамилия')).toHaveValue('Орлова');
});

test('[N4][UF-1003] администратор: нет связи при смене дня, затем связь вернулась', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await c.adminBook(12, person('Иван', 'Смирнов'));
  await loginUi(page, c.owner.phone, '/admin');
  await expect(page.locator('.planner')).toBeVisible(); // обрыв включаем, когда страница уже загружена
  await page.route('**/api/admin/day?*', (r) => r.abort());
  await page.getByRole('button', { name: 'Следующий день' }).click();
  await expectToast(page, 'Нет связи с сервером');
  await page.unroute('**/api/admin/day?*');
  await openDay(page, c.date);
  await expect(block(page, 'Иван Смирнов')).toBeVisible();
});

test('[R2.4][UF-517] пустая дата в окне брони: цены нет, отправить нельзя', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await page.getByRole('button', { name: 'Забронировать' }).click();
  const form = dialogOf(page);
  await expect(form.locator('.total')).toBeVisible();
  await form.getByLabel('Дата').fill('');
  await expect(form.locator('.total')).toHaveCount(0);
  await expect(form.getByText('Выберите дату.')).toBeVisible();
  await expect(form.getByRole('button', { name: 'Забронировать' })).toBeHidden();
  await form.getByLabel('Дата').fill(c.date);
  await expect(form.getByRole('button', { name: 'Забронировать' })).toBeVisible();
});

test('[R2.5][UF-507] цена выросла, пока открыто окно переноса: бронь не переносится молча', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await c.adminBook(12, person('Иван', 'Смирнов'));
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await block(page, 'Иван Смирнов').click();
  await dialogOf(page).getByRole('button', { name: 'Перенести' }).click();
  await dialogOf(page).getByLabel('Начало').selectOption('15:00');
  await expect(dialogOf(page).locator('.price').last()).toContainText('15:00–16:00');
  await c.saveRoom({ price: 3000 });
  await dialogOf(page).getByRole('button', { name: 'Перенести' }).click();
  await expect(dialogOf(page).getByRole('alert').first()).toContainText('Цена изменилась, теперь 3000 ₽');
  expect((await c.bookings())[0]).toMatchObject({ startsAt: c.at(12), price: 1000 });
});

test('[R6.5][UF-614] клиент отбирает залы без адреса', async ({ page, app }) => {
  const c = await makeStudio(app.url, { location: 'Арбат, 10' });
  await c.admin.post('/api/admin/rooms', { ...ROOM, name: 'Без улицы' });
  await page.goto(`/c/${c.slug}`);
  await page.getByLabel('Адрес').selectOption('Без адреса');
  const rooms = page.getByRole('group', { name: 'Зал' }).getByRole('button');
  await expect(rooms).toHaveCount(1);
  await expect(rooms).toContainText('Без улицы');
});

test('[R6.5][UF-413] адрес: выбрать готовый, переименовать у всех залов сразу, удалить ненужный', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url, { location: 'Арбат, 1' });
  await c.admin.post('/api/admin/rooms', { ...ROOM, name: 'Лофт', location: 'Арбат, 1' });
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Залы');
  await page.getByRole('button', { name: 'Добавить зал' }).click();
  await expect(dialogOf(page).locator('datalist option')).toHaveCount(1); // готовый адрес подсказан один раз
  await page.keyboard.press('Escape');

  const section = box(page, 'Адреса');
  await expect(section.locator('.row')).toHaveText(/Арбат, 1Залов: 2/);
  await expect(section.getByRole('button', { name: 'Удалить' })).toHaveCount(0); // адрес занят
  await section.getByRole('button', { name: 'Переименовать: Арбат, 1' }).click();
  await dialogOf(page).getByLabel('Адрес').fill('Арбат, 10');
  await dialogOf(page).getByRole('button', { name: 'Сохранить' }).click();
  await expectToast(page, 'Адрес сохранён: Арбат, 10');
  await expect(box(page, 'Залы: Студия').getByText(/Арбат, 10/)).toHaveCount(2);
  const { rooms } = (await apiClient(app.url).get(`/api/businesses/${c.slug}`)).data;
  expect(rooms.map((r) => r.location)).toEqual(['Арбат, 10', 'Арбат, 10']);

  // залы переехали: прежний адрес можно удалить
  for (const room of (await c.state()).rooms) {
    await c.admin.put(`/api/admin/rooms/${room.id}`, { ...room, location: 'Тверская, 1' });
  }
  await page.reload();
  const remove = section.getByRole('button', { name: 'Удалить: Арбат, 10' });
  await expect(remove).toBeVisible();
  // пока экран открыт, коллега вернул туда зал
  const [room] = (await c.state()).rooms;
  await c.admin.put(`/api/admin/rooms/${room.id}`, { ...room, location: 'Арбат, 10' });
  await remove.click();
  await expectToast(page, 'Сначала перенесите залы на другой адрес');
  await c.admin.put(`/api/admin/rooms/${room.id}`, { ...room, version: room.version + 1 });
  await remove.click();
  await expectToast(page, 'Адрес удалён: Арбат, 10');
  await expect(section.locator('.row')).toHaveCount(1);
});

test('[R6.5][R6.4][UF-812] отчёт показывает итоги по адресам, если их несколько', async ({ page, app }) => {
  const c = await makeStudio(app.url, { location: 'Арбат, 10' });
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Отчёт');
  await expect(page.locator('.report-row')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'По адресам' })).toHaveCount(0);
  await c.admin.post('/api/admin/rooms', { ...ROOM, name: 'Без улицы' });
  await c.adminBook(12, { minutes: 120 });
  await page.reload();
  await page.getByLabel('С', { exact: true }).fill(c.date);
  await page.getByLabel('По', { exact: true }).fill(c.date);
  await expect(page.getByRole('heading', { name: 'По адресам' })).toBeVisible();
  await expect(page.locator('.report-row').filter({ hasText: 'Арбат, 10' })).toContainText(/2\s000/);
  await expect(page.locator('.report-row').filter({ hasText: 'Без адреса' })).toContainText('Загрузка 0%');
});
