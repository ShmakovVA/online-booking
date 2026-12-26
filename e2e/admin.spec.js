import {
  apiClient,
  block,
  box,
  chip,
  clientLink,
  confirmCode,
  expect,
  expectToast,
  fillPerson,
  hours,
  loginUi,
  logoutUi,
  makeStudio,
  openDay,
  openTab,
  person,
  registerUi,
  ROOM,
  test,
} from './helpers.js';

const title = (page) => page.getByRole('heading', { level: 1 });
const dialog = (page) => page.getByRole('dialog');
const create = (page) => page.getByRole('button', { name: 'Создать', exact: true }).click();

test('[R1.1][R1.2][UF-101] регистрация: имя, фамилия, телефон, бизнес, код 0000', async ({ page }) => {
  await registerUi(page, person('Ольга', 'Петрова'), 'Студия танцев');
  await expect(title(page)).toHaveText('Студия танцев');
  await expect(box(page, 'Первый зал')).toBeVisible();
});

for (const label of ['Имя', 'Фамилия', 'Телефон', 'Название бизнеса']) {
  test(`[R1.1][R1.2][UF-102] без поля «${label}» форма не отправляется`, async ({ page }) => {
    await page.goto('/');
    const form = box(page, 'Создать бизнес');
    await fillPerson(form, person());
    await form.getByLabel('Название бизнеса').fill('Студия');
    await form.getByLabel(label, { exact: true }).fill('');
    await form.getByRole('button', { name: 'Продолжить' }).click();
    await expect(form.getByLabel(label, { exact: true })).toBeFocused();
    await expect(page.getByLabel('Код', { exact: true })).toHaveCount(0);
  });
}

test('[R1.1][UF-103] неверный телефон и неверный код: понятная ошибка, данные сохраняются', async ({ page }) => {
  await page.goto('/');
  const form = box(page, 'Создать бизнес');
  await fillPerson(form, { ...person('Ольга'), phone: '123' });
  await form.getByLabel('Название бизнеса').fill('Студия');
  await form.getByRole('button', { name: 'Продолжить' }).click();
  await expect(page.getByRole('alert')).toHaveText('Проверьте номер телефона');
  await form.getByLabel('Телефон').fill(person().phone);
  await form.getByRole('button', { name: 'Продолжить' }).click();
  await confirmCode(page, '1234');
  await expect(page.getByRole('alert').filter({ hasText: 'Неверный код' })).toBeVisible();
  await page.getByRole('button', { name: 'Изменить номер или имя' }).click();
  await expect(page.getByLabel('Имя', { exact: true })).toHaveValue('Ольга');
  await expect(page.getByLabel('Название бизнеса')).toHaveValue('Студия');
});

test('[R1.1][UF-107] выход и вход по телефону в другом написании', async ({ page }) => {
  const p = person();
  await registerUi(page, p, 'Мой бизнес');
  await logoutUi(page);
  await expect(box(page, 'Создать бизнес')).toBeVisible();
  await loginUi(page, p.phone.replace('+7', '8 '), '/admin');
  await expect(title(page)).toHaveText('Мой бизнес');
});

test('[R1.5][UF-108] незнакомый номер при входе: показан крупно, его можно исправить', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const typo = c.owner.phone.replace('+7900', '+7600');
  await loginUi(page, typo);
  await expect(page.getByRole('heading', { name: 'Номер не найден' })).toBeVisible();
  await expect(page.locator('.phone')).toHaveText(typo.replace(/(\+7)(\d{3})(\d{3})(\d\d)(\d\d)/, '$1 $2 $3-$4-$5'));
  await page.getByRole('button', { name: 'Исправить номер' }).click();
  await expect(page.getByLabel('Телефон')).toHaveValue(typo);
  await page.getByLabel('Телефон').fill(c.owner.phone);
  await page.getByRole('button', { name: 'Получить код' }).click();
  await confirmCode(page);
  await expect(page.getByRole('button', { name: 'Профиль' })).toBeVisible();
});

for (const path of ['/', '/my', '/admin']) {
  test(`[R1.5][UF-109] незнакомый номер можно сразу зарегистрировать: вход с ${path}`, async ({ page }) => {
    const p = person('Ольга', 'Петрова');
    await loginUi(page, p.phone, path);
    await page.getByRole('button', { name: 'Зарегистрировать этот номер' }).click();
    const form = box(page, 'Создать бизнес');
    await expect(form.getByLabel('Телефон')).toHaveValue(p.phone);
    await form.getByLabel('Имя', { exact: true }).fill(p.firstName);
    await form.getByLabel('Фамилия').fill(p.lastName);
    await form.getByLabel('Название бизнеса').fill('Новая студия');
    await form.getByRole('button', { name: 'Продолжить' }).click();
    await confirmCode(page);
    await expect(title(page)).toHaveText('Новая студия');
  });
}

test('[R1.6][UF-110] повторная регистрация того же номера открывает прежний бизнес', async ({ page, app }) => {
  const c = await makeStudio(app.url, {}, 'Исходное название');
  await registerUi(page, c.owner, 'Другое название');
  await expect(title(page)).toHaveText('Исходное название');
  await expect(clientLink(page)).toHaveAttribute('href', `${app.url}/c/${c.slug}`);
});

test('[R1.3][R1.4][UF-401] зал: название, адрес, часы по дням; настройки сохраняются', async ({ page, app }) => {
  await registerUi(page, person());
  await page.getByLabel('Название зала').fill('Зеркальный');
  await page.getByLabel('Адрес (необязательно)').fill('Арбат, 10');
  await page.getByLabel('Цена за час, ₽').fill('1500');
  await page.getByLabel('Сб', { exact: true }).uncheck();
  await page.getByLabel('Вс', { exact: true }).uncheck();
  await page.getByLabel('Понедельник, открытие').selectOption('12:00');
  await page.getByLabel('Понедельник, закрытие').selectOption('24:00');
  await create(page);
  const slug = (await clientLink(page).getAttribute('href')).split('/c/', 2)[1];
  expect(slug).toMatch(/^[\w-]{8}$/);
  await openTab(page, 'Залы');
  await expect(box(page, 'Залы и тарифы: Студия')).toContainText('Арбат, 10 · Пн, Вт, Ср, Чт, Пт, часы по дням');
  await page.reload();
  await page.getByRole('button', { name: 'Изменить: Зеркальный' }).click();
  await expect(dialog(page).getByLabel('Понедельник, закрытие')).toHaveValue('1440');
  await expect(dialog(page).getByLabel('Сб', { exact: true })).not.toBeChecked();
  await dialog(page).getByRole('button', { name: 'Одинаково для всех рабочих дней' }).click();
  await expect(dialog(page).getByLabel('Пятница, открытие')).toHaveValue('720');
  await dialog(page).getByRole('button', { name: 'Сохранить' }).click();
  await expectToast(page, 'Зал сохранён: Зеркальный');
  await expect(box(page, 'Залы и тарифы: Студия')).toContainText('12:00–24:00');
  const { rooms } = (await apiClient(app.url).get(`/api/businesses/${slug}`)).data;
  expect(rooms[0]).toMatchObject({ name: 'Зеркальный', location: 'Арбат, 10' });
});

test('[R1.3][UF-402] ещё пять залов по образцу существующего, один закрывается для бронирования', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url, { price: 1700, discounts: [{ minutes: 180, percent: 10 }] });
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Залы');
  await page.getByRole('button', { name: 'Добавить зал' }).click();
  await dialog(page).getByLabel('Название зала').fill('Малый');
  await dialog(page).getByLabel('Взять настройки из зала').selectOption('Зал 1');
  await expect(dialog(page).getByLabel('Цена за час, ₽')).toHaveValue('1700');
  await expect(dialog(page).getByLabel('Название зала')).toHaveValue('Малый');
  await dialog(page).getByLabel('Сколько одинаковых залов создать').fill('5');
  await dialog(page).getByRole('button', { name: 'Создать', exact: true }).click();
  await expectToast(page, 'Залы созданы: 5');
  await expect(box(page, 'Залы и тарифы: Студия').locator('.row')).toHaveCount(6);
  await page.getByRole('button', { name: 'Изменить: Малый 5' }).click();
  await dialog(page).getByLabel('Открыт для бронирования').uncheck();
  await dialog(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(box(page, 'Залы и тарифы: Студия')).toContainText('Малый 5 (закрыт для бронирования)');
  const { rooms } = (await apiClient(app.url).get(`/api/businesses/${c.slug}`)).data;
  expect(rooms.map((r) => r.name)).toEqual(['Зал 1', 'Малый 1', 'Малый 2', 'Малый 3', 'Малый 4']);
});

test('[R3.1][R3.2][R3.3][UF-406] тарифы: вечер, выходные и скидка за длительность настраиваются на экране', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Залы');
  await page.getByRole('button', { name: 'Изменить: Зал 1' }).click();
  const form = dialog(page);
  await form.getByRole('button', { name: 'Добавить тариф' }).click();
  await form.getByLabel('₽ за час').fill('1800'); // выходные выбраны заранее
  await form.getByRole('button', { name: 'Добавить тариф' }).click();
  for (const d of ['Пт', 'Сб']) await chip(page, 'Дни тарифа 2', d).click();
  await form.getByRole('combobox', { name: 'С', exact: true }).nth(1).selectOption('18:00');
  await form.getByRole('button', { name: 'Добавить скидку' }).click();
  await form.getByLabel('Скидка, %').fill('15');
  await form.getByRole('button', { name: 'Сохранить' }).click();
  // второй тариф всё ещё включает воскресенье и пересекается с первым
  await expect(page.getByRole('alert')).toHaveText('Тарифы пересекаются по дням и времени. Разведите их');
  await chip(page, 'Дни тарифа 2', 'Вс').click();
  await form.getByRole('button', { name: 'Сохранить' }).click();
  await expectToast(page, 'Зал сохранён');
  expect((await c.state()).rooms[0]).toMatchObject({
    rules: [
      { days: [6, 7], from: 0, to: 1440, price: 1800 },
      { days: [5], from: 1080, to: 1440, price: 1000 },
    ],
    discounts: [{ minutes: 180, percent: 15 }],
  });
});

test('[R2.1][R2.2][R6.5][UF-501] единый календарь: все залы, занятое время, отбор по адресу', async ({ page, app }) => {
  const c = await makeStudio(app.url, { location: 'Арбат, 10' });
  await c.admin.post('/api/admin/rooms', { ...ROOM, name: 'Лофт', location: 'Тверская, 1', hours: hours(12, 18) });
  await c.adminBook(12, { ...person('Иван', 'Смирнов'), minutes: 90 });
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  const lines = page.locator('.line:not(.head)');
  await expect(lines).toHaveCount(2);
  await expect(block(page, 'Иван Смирнов')).toContainText('12:00–13:30');
  await expect(lines.filter({ hasText: 'Зал 1' }).locator('.free')).toHaveCount(24);
  await expect(lines.filter({ hasText: 'Лофт' }).locator('.free')).toHaveCount(12);
  await page.getByLabel('Адрес').selectOption('Тверская, 1');
  await expect(lines).toHaveCount(1);
  await expect(lines).toContainText('Лофт');
  await page.getByRole('button', { name: 'Следующий день' }).click();
  await expect(page.locator('.calendar').getByLabel('Дата')).not.toHaveValue(c.date);
});

test('[R2.4][R2.3][R3.4][UF-503] бронь из ячейки календаря: длительность, цена по частям, промокод', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url, { rules: [{ days: [1, 2, 3, 4, 5, 6, 7], from: 1080, to: 1320, price: 2000 }] });
  await c.admin.post('/api/admin/promos', { code: 'СТАРТ', percent: 10 });
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await page.getByRole('button', { name: 'Зал 1, 17:00, свободно' }).click();
  const form = dialog(page);
  await expect(form.getByLabel('Начало')).toHaveValue(String(c.at(17)));
  await form.getByLabel('Длительность').selectOption('2 ч');
  await expect(form.locator('.price-line').first()).toContainText('17:00–18:00');
  await expect(form.locator('.total')).toContainText(/3\s000/);
  await form.getByLabel('Промокод (необязательно)').fill('старт');
  await form.getByLabel('Имя', { exact: true }).click();
  await expect(form.locator('.total')).toContainText(/2\s700/);
  await fillPerson(form, person('Мария', 'Кузнецова'));
  await form.getByRole('button', { name: 'Забронировать' }).click();
  await expectToast(page, 'Забронировано. Мария Кузнецова');
  await expect(block(page, 'Мария Кузнецова')).toContainText('17:00–19:00');
});

test('[R2.5][R2.7][UF-505] перенос и отмена на экране', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await c.admin.post('/api/admin/rooms', { ...ROOM, name: 'Зал 2', price: 1500 });
  await c.adminBook(12, person('Иван', 'Смирнов'));
  await c.adminBook(15, person('Пётр', 'Новиков'));
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await block(page, 'Иван Смирнов').click();
  await dialog(page).getByRole('button', { name: 'Перенести' }).click();
  // Своё время переносимой брони свободно, а занятого другим клиентом в списке нет.
  await expect(dialog(page).getByLabel('Начало')).toHaveValue(String(c.at(12)));
  await expect(dialog(page).getByLabel('Начало').getByRole('option', { name: '15:00' })).toHaveCount(0);
  await dialog(page).getByLabel('Зал').selectOption('Зал 2');
  await dialog(page).getByLabel('Начало').selectOption('15:00');
  await expect(dialog(page).locator('.total').last()).toContainText(/1\s500/);
  await dialog(page).getByRole('button', { name: 'Перенести' }).click();
  await expectToast(page, 'Бронь перенесена');
  await expect(page.locator('.line').filter({ hasText: 'Зал 2' }).locator('.block')).toContainText('15:00–16:00');
  await block(page, 'Пётр Новиков').click();
  page.once('dialog', (d) => d.accept());
  await dialog(page).getByRole('button', { name: 'Отменить' }).click();
  await expectToast(page, 'Бронь отменена');
  await expect(block(page, 'Пётр Новиков')).toHaveCount(0);
  expect(await c.isFree(15)).toBe(true);
});

test('[R6.2][UF-804] еженедельная серия: создать и отменить целиком', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await dialog(page).getByLabel('Начало').selectOption('19:00');
  await fillPerson(dialog(page), person('Школа', 'Танго'));
  await dialog(page).getByLabel('Сколько недель подряд повторять').fill('3');
  await dialog(page).getByRole('button', { name: 'Забронировать' }).click();
  await expectToast(page, 'Создано броней: 3');
  await block(page, 'Школа Танго').click();
  page.once('dialog', (d) => d.accept());
  await dialog(page).getByRole('button', { name: 'Отменить серию' }).click();
  await expectToast(page, 'Серия отменена');
  const sql = "SELECT COUNT(*) n FROM bookings WHERE room_id = ? AND status <> 'cancelled'";
  expect(app.db.prepare(sql).get(c.roomId).n).toBe(0);
});

test('[R6.3][M6][UF-511] новая бронь клиента ждёт подтверждения, статус и оплата меняются в окне', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  await apiClient(app.url).book(c.slug, c.slot(12), person('Анна', 'Орлова'));
  await loginUi(page, c.owner.phone, '/admin');
  const queue = box(page, 'Ждут подтверждения');
  await expect(queue.locator('.row')).toContainText('Анна Орлова');
  await expect(page.locator('.badge')).toHaveText('1');
  await queue.getByRole('button', { name: 'Открыть' }).click();
  await expect(dialog(page)).toContainText('Статус: ждёт подтверждения. Создал: клиент сам');
  await dialog(page).getByRole('button', { name: 'Подтвердить' }).click();
  await expectToast(page, 'Бронь подтверждена');
  await expect(queue).toBeHidden();
  await openDay(page, c.date);
  await block(page, 'Анна Орлова').click();
  await dialog(page).getByLabel('Оплата').selectOption('оплачено');
  await expectToast(page, 'Оплата отмечена');
  expect((await c.bookings())[0]).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
});

test('[R6.1][UF-801] промокоды: добавить, увидеть использование, удалить', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Залы');
  const section = box(page, 'Промокоды');
  await section.getByLabel('Промокод', { exact: true }).fill('весна');
  await section.getByLabel('Скидка, %').fill('25');
  await section.getByLabel(/Сколько раз/).fill('3');
  await section.getByRole('button', { name: 'Добавить промокод' }).click();
  await expectToast(page, 'Промокод добавлен: ВЕСНА');
  await apiClient(app.url).book(c.slug, { ...c.slot(12), promo: 'весна' });
  await page.reload();
  await expect(section.locator('.row')).toContainText('ВЕСНА: −25%');
  await expect(section.locator('.row')).toContainText('Использован: 1 из 3');
  page.once('dialog', (d) => d.accept());
  await section.getByRole('button', { name: 'Удалить промокод ВЕСНА' }).click();
  await expect(section.locator('.row')).toHaveCount(0);
});

test('[R6.4][UF-807] отчёт: выручка, оплата и загрузка по залам', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const [id] = (await c.adminBook(12, { minutes: 180 })).data.bookingIds;
  await c.adminBook(18);
  await c.admin.post(`/api/admin/bookings/${id}/status`, { paymentStatus: 'paid' });
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Отчёт');
  await page.getByLabel('С', { exact: true }).fill(c.date);
  await page.getByLabel('По', { exact: true }).fill(c.date);
  await expect(page.locator('.tile')).toHaveText([/Выручка4\s000/, /Оплачено3\s000/, 'Броней2', 'Загрузка33%']);
  await expect(page.locator('.report-row')).toContainText('занято 4 ч из 12 ч');
});

test('[R5.6][R5.2][R5.5][UF-909] имитация внешней системы: подтвердить, повторить, увидеть журнал', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  const { bookingId } = (await apiClient(app.url).book(c.slug, c.slot(12), person('Анна', 'Орлова'))).data;
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Связь');
  await page.getByRole('button', { name: 'Отправить событие' }).click();
  await expect(page.getByText('HTTP 200: статус confirmed, оплата unpaid, версия 2')).toBeVisible();
  await page.getByRole('button', { name: 'Отправить это же событие ещё раз' }).click();
  await expect(page.getByText('Повтор: ничего не изменилось')).toBeVisible();
  const journal = box(page, 'Полученные события');
  await expect(journal).toContainText(`Бронь ${bookingId}: смена статуса`);
  await expect(journal).toContainText('принято, повторов: 1');
  await expect(journal).toContainText(`Бронь ${bookingId}: создание`);
  await page.getByRole('button', { name: 'Создать ключ API' }).click();
  await expect(page.getByText(/^booking_[\w-]{32}$/)).toBeVisible();
  expect((await c.bookings())[0].status).toBe('confirmed');
});

test('[R4.1][UF-1104] ссылка для клиентов: копирование и переход', async ({ page, app, browserName }) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  if (browserName === 'chromium') {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.locator('.share').getByRole('button', { name: 'Скопировать' }).click();
    await expectToast(page, 'Ссылка для клиентов скопирована');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${app.url}/c/${c.slug}`);
  }
  const popup = page.waitForEvent('popup');
  await clientLink(page).click();
  await expect((await popup).getByRole('heading', { level: 1 })).toHaveText('Студия');
});

test('[R4.1][N9][UF-1105] после создания первого зала ссылка сама попадает в буфер', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'чтение буфера в тестах разрешает только Chromium');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await registerUi(page, person());
  // неудачное создание буфер не трогает
  await page.evaluate(() => navigator.clipboard.writeText('прежнее'));
  await page.route('**/api/admin/rooms?*', (route) => route.abort(), { times: 1 });
  await create(page);
  await expect(page.getByRole('alert')).toContainText('Нет связи');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('прежнее');
  await create(page);
  await expectToast(page, 'Календарь готов. Ссылка для клиентов скопирована');
  const url = await clientLink(page).getAttribute('href');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
});

test('[N9][UF-1106] без доступа к буферу зал всё равно создаётся, уведомление подсказывает, где ссылка', async ({
  page,
}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await registerUi(page, person());
  await create(page);
  await expectToast(page, 'Ссылка для клиентов под календарём');
  await expect(clientLink(page)).toBeVisible();
});

test('[R1.2][UF-301] название и часовой пояс бизнеса можно изменить', async ({ page, app }) => {
  const c = await makeStudio(app.url, {}, 'Опечтка');
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Бизнес');
  await page.getByLabel('Название', { exact: true }).fill('Опечатка');
  await page.getByLabel('Часовой пояс').selectOption('Asia/Yekaterinburg');
  await page
    .locator('section')
    .filter({ has: page.getByLabel('Часовой пояс') })
    .getByRole('button', { name: 'Сохранить' })
    .click();
  await expectToast(page, 'Бизнес сохранён');
  await expect(title(page)).toHaveText('Опечатка');
  expect((await apiClient(app.url).get(`/api/businesses/${c.slug}`)).data).toMatchObject({
    name: 'Опечатка',
    timezone: 'Asia/Yekaterinburg',
  });
});
