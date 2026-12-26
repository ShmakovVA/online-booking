import { addDays, localTime } from '../public/time.js';
import {
  apiClient,
  block,
  chip,
  dialogOf,
  expect,
  expectError,
  expectToast,
  fillPerson,
  hours,
  loginUi,
  makeStudio,
  openDay,
  openTab,
  person,
  pickDate,
  ROOM,
  test,
} from './helpers.js';

// Экран предлагает только то, что действительно можно сделать.

const TZ = 'Europe/Moscow';
const weekdayOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
const daysExcept = (...closed) => [1, 2, 3, 4, 5, 6, 7].filter((d) => !closed.includes(d));
const bookButton = (page) => page.getByRole('button', { name: 'Забронировать' });
const texts = (page, label) => dialogOf(page).getByLabel(label).getByRole('option').allTextContents();

test('[R2.1][R2.4][UF-523] день закрыт, прошёл или занят: кнопки брони нет, причина и ближайший день показаны', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  await c.saveRoom({ hours: hours(10, 12, daysExcept(weekdayOf(c.date))) });
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await expect(page.getByText('В этот день все залы закрыты.')).toBeVisible();
  await expect(bookButton(page)).toBeHidden();
  await page.getByRole('button', { name: 'Ближайший свободный' }).click();
  const next = addDays(c.date, 1);
  await expect(page.locator('.calendar').getByLabel('Дата')).toHaveValue(next);
  await expect(bookButton(page)).toBeVisible();
  await expect(page.locator('.day-note')).toBeHidden();

  await c.adminBook(10 + 24, { minutes: 120 });
  await openDay(page, c.date);
  await openDay(page, next);
  await expect(page.getByText('Свободного времени в этот день не осталось.')).toBeVisible();
  await expect(bookButton(page)).toBeHidden();

  await openDay(page, addDays(c.date, -14));
  await expect(page.getByText('Этот день уже прошёл.')).toBeVisible();
  await expect(bookButton(page)).toBeHidden();
});

test('[R2.4][R2.5][UF-524] в окне брони только возможное начало и длительность', async ({ page, app }) => {
  const c = await makeStudio(app.url, { hours: hours(10, 16) });
  await c.adminBook(12, person('Иван', 'Смирнов')); // 12–13
  await c.adminBook(13.5, { ...person(), minutes: 60 }); // 13:30–14:30, перед ней только полчаса
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await expect(page.getByRole('button', { name: 'Зал 1, 13:00, меньше 1 ч' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Зал 1, 15:30, меньше 1 ч' })).toBeDisabled();
  await bookButton(page).click();
  await expect(dialogOf(page).locator('.total')).toBeVisible();
  expect(await texts(page, 'Начало')).toEqual(['10:00', '10:30', '11:00', '14:30', '15:00']);
  expect(await texts(page, 'Длительность')).toEqual(['1 ч', '1,5 ч', '2 ч']);
  await dialogOf(page).getByLabel('Длительность').selectOption('2 ч');
  await dialogOf(page).getByLabel('Начало').selectOption('11:00');
  expect(await texts(page, 'Длительность')).toEqual(['1 ч']);
  await page.keyboard.press('Escape');

  // Переносимая бронь сама себе не мешает.
  await block(page, 'Иван Смирнов').click();
  await dialogOf(page).getByRole('button', { name: 'Перенести' }).click();
  await expect(dialogOf(page).getByLabel('Начало')).toHaveValue(String(c.at(12)));
  expect(await texts(page, 'Начало')).toEqual(['10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '14:30', '15:00']);
});

test('[R2.4][UF-525] прошедшее время сегодня не предлагается ни администратору, ни клиенту', async ({ app }) => {
  const c = await makeStudio(app.url, { hours: hours(0, 24) });
  const { date } = localTime(Date.now(), TZ);
  const query = `business=${c.slug}&room=${c.roomId}`;
  const { starts } = (await c.admin.get(`/api/admin/slots?${query}&date=${date}`)).data;
  for (const { at } of starts) expect(at).toBeGreaterThan(Date.now() - 5000);
  const yesterday = (await c.admin.get(`/api/admin/slots?${query}&date=${addDays(date, -1)}`)).data;
  expect(yesterday.starts).toEqual([]);
  const { rooms } = (await apiClient(app.url).get(`/api/businesses/${c.slug}?date=${date}`)).data;
  for (const slot of rooms[0].slots) expect(slot.minutes > 0).toBe(starts.some((s) => s.at === slot.at));
  expect((await c.admin.get(`/api/admin/slots?${query}&date=31.12.2026`)).status).toBe(400);
});

test('[R2.4][UF-526] в окне выбрали закрытый день: вместо кнопки ближайший свободный', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await c.saveRoom({ hours: hours(10, 22, daysExcept(weekdayOf(c.date))) });
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, addDays(c.date, 1));
  await bookButton(page).click();
  const form = dialogOf(page);
  await form.getByLabel('Дата').fill(c.date);
  await expect(form.getByText('В этот день в зале нет свободного времени.')).toBeVisible();
  await expect(form.getByRole('button', { name: 'Забронировать' })).toBeHidden();
  await expect(form.getByLabel('Длительность')).toBeHidden();
  await form.getByRole('button', { name: 'Ближайший свободный' }).click();
  await expect(form.getByLabel('Дата')).toHaveValue(addDays(c.date, 1));
  await expect(form.getByRole('button', { name: 'Забронировать' })).toBeVisible();
});

test('[R3.3][N9][UF-527] время заняли, пока окно открыто: ошибка поверх окна, список обновился', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await page.getByRole('button', { name: 'Зал 1, 12:00, свободно' }).click();
  const form = dialogOf(page);
  await expect(form.locator('.total')).toBeVisible();
  await c.adminBook(12);
  await fillPerson(form, person('Анна', 'Орлова'));
  await form.getByRole('button', { name: 'Забронировать' }).click();
  await expectError(page, 'Это время уже занято');
  await expect(form.getByLabel('Начало').getByRole('option', { name: '12:00' })).toHaveCount(0);
  await expect(form.getByLabel('Фамилия')).toHaveValue('Орлова'); // введённое не потерялось
  await form.getByLabel('Начало').selectOption('13:00');
  await form.getByRole('button', { name: 'Забронировать' }).click();
  await expectToast(page, 'Забронировано. Анна Орлова');
});

test('[R1.3][R3.1][UF-414] конец работы и тарифа всегда позже начала', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Залы');
  await page.getByRole('button', { name: 'Изменить: Зал 1' }).click();
  const form = dialogOf(page);
  const close = form.getByLabel('Понедельник, закрытие');
  await form.getByLabel('Понедельник, открытие').selectOption('22:30');
  await expect(close).toHaveValue(String(23.5 * 60));
  await expect(close.getByRole('option')).toHaveText(['23:00', '23:30', '24:00']);
  await form.getByRole('button', { name: 'Сохранить' }).click();
  await expectToast(page, 'Зал сохранён');
  expect((await c.state()).rooms[0].hours[1]).toEqual([1350, 1410]);
});

test('[R4.2][UF-627] клиент: выходные дни не нажимаются, ближайший свободный открывается одной кнопкой', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  const { date: today } = localTime(Date.now(), TZ);
  const [shut, after] = [addDays(today, 2), addDays(today, 3)];
  await c.admin.post('/api/admin/rooms', { ...ROOM, name: 'Зал 2', hours: hours(10, 22, daysExcept(weekdayOf(shut))) });
  await c.saveRoom({ hours: hours(10, 22, daysExcept(weekdayOf(shut), weekdayOf(after))) });
  await page.goto(`/c/${c.slug}`);
  const days = page.getByRole('group', { name: 'Дата' }).getByRole('button');
  await expect(days.nth(2)).toBeDisabled();
  await expect(days.nth(3)).toBeEnabled();
  await days.nth(1).click();
  await chip(page, 'Зал', 'Зал 1').click();
  await expect(page.getByRole('group', { name: 'Начало' })).toBeVisible();
  await pickDate(page, shut);
  await expect(page.getByRole('group', { name: 'Начало' })).toHaveCount(0); // выбранный зал в этот день закрыт
  await expect(chip(page, 'Зал', 'Зал 1')).toContainText('В этот день не работает');
  await page.getByRole('button', { name: 'Ближайший свободный' }).click();
  await expect(days.nth(3)).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'Зал', 'Зал 2')).toBeEnabled();
  await expect(chip(page, 'Зал', 'Зал 1')).toBeDisabled();

  // Сегодня все закрыты: страница сразу открывается на первом свободном дне.
  for (const room of (await c.state()).rooms) {
    const patch = { ...room, hours: hours(10, 22, daysExcept(weekdayOf(today))) };
    expect((await c.admin.put(`/api/admin/rooms/${room.id}`, patch)).status).toBe(200);
  }
  await page.reload();
  await expect(days.first()).toBeDisabled();
  await expect(days.nth(1)).toHaveAttribute('aria-pressed', 'true');
});

test('[R1.2][UF-215] смена бизнеса во вкладке «Залы»: вкладка та же, залы другие, побеждает последний выбор', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url, { name: 'Красный' });
  const { slug } = (await c.admin.post('/api/admin/businesses', { name: 'Вторая', timezone: TZ })).data;
  await c.admin.post(`/api/admin/rooms?business=${slug}`, { ...ROOM, name: 'Синий' });
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Залы');
  const picker = page.getByLabel('Выбор бизнеса');
  const edit = (name) => page.getByRole('button', { name: `Изменить: ${name}` });
  await picker.selectOption('Вторая');
  await expect(page.getByRole('heading', { name: 'Залы: Вторая' })).toBeVisible();
  // Название и выбор бизнеса живут в шапке, слева от профиля.
  await expect(page.locator('header .current')).toHaveText('Вторая');
  await expect(page.locator('header .business span')).toHaveText('ВТ');
  const circle = await page.locator('header .business').boundingBox();
  const avatar = await page.getByRole('button', { name: 'Профиль' }).boundingBox();
  expect(circle.x + circle.width).toBeLessThan(avatar.x);
  expect([circle.y, circle.height]).toEqual([avatar.y, avatar.height]);
  await expect(edit('Синий')).toBeVisible();
  await expect(edit('Красный')).toHaveCount(0);

  // Ответ о первом бизнесе приходит позже ответа о втором.
  const { promise: held, resolve: release } = Promise.withResolvers();
  await page.route(`**/api/admin?business=${c.slug}`, async (route) => {
    await held;
    await route.continue();
  });
  await picker.selectOption('Студия');
  await expect(page.locator('#main')).toHaveAttribute('aria-busy', 'true');
  await picker.selectOption('Вторая');
  await expect(page.locator('#main')).not.toHaveAttribute('aria-busy', 'true');
  const late = page.waitForResponse((r) => r.url().endsWith(`admin?business=${c.slug}`));
  release();
  await late;
  await expect(edit('Синий')).toBeVisible();
  await expect(edit('Красный')).toHaveCount(0);
  await expect(picker.locator('option:checked')).toHaveText('Вторая');

  // Без связи экран остаётся на прежнем бизнесе целиком.
  await page.unroute(`**/api/admin?business=${c.slug}`);
  await page.route(`**/api/admin?business=${c.slug}`, (route) => route.abort());
  await picker.selectOption('Студия');
  await expectError(page, 'Нет связи с сервером');
  await expect(picker.locator('option:checked')).toHaveText('Вторая');
  await expect(page).toHaveURL(new RegExp(`business=${slug}#rooms$`));
});

test('[N2][N8][UF-415] кнопки в списках стоят одним столбцом при любой длине описания', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const long = 'Большой зал с зеркалами, станком и отдельным входом со двора';
  await c.admin.post('/api/admin/rooms', { ...ROOM, name: long, location: 'Тверская, 1' });
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Залы');
  const buttons = page.getByRole('button', { name: /^(Изменить:|Добавить зал)/ });
  await expect(buttons).toHaveCount(3);
  const right = await buttons.evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().right)));
  expect(new Set(right).size).toBe(1);
  const row = page.locator('.row').filter({ hasText: long });
  const text = await row.locator(':scope > div').boundingBox();
  const button = await row.getByRole('button').boundingBox();
  expect(button.x).toBeGreaterThanOrEqual(text.x + text.width);
});

/** Ответ на первый подходящий запрос задерживается: он придёт последним. */
async function holdFirst(page, url) {
  const { promise, resolve } = Promise.withResolvers();
  await page.route(
    url,
    async (route) => {
      await promise;
      await route.continue();
    },
    { times: 1 },
  );
  return async () => {
    const late = page.waitForResponse(url);
    resolve();
    await (await late).finished();
    await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  };
}

test('[M6][N4][UF-528] быстрые нажатия стрелок: каждое считается, опоздавший ответ не возвращает прежний день', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  await c.adminBook(12, person('Иван', 'Смирнов'));
  await loginUi(page, c.owner.phone, '/admin');
  const date = page.locator('.calendar').getByLabel('Дата');
  const today = await date.inputValue();
  const release = await holdFirst(page, `**/api/admin/day?*date=${addDays(today, 1)}`);
  const next = page.getByRole('button', { name: 'Следующий день' });
  await next.click();
  await expect(date).toHaveValue(addDays(today, 1)); // дата меняется сразу, ответа ещё нет
  await expect(page.locator('section.calendar')).toHaveAttribute('aria-busy', 'true');
  for (let i = 0; i < 6; i++) await next.click();
  await expect(date).toHaveValue(c.date);
  await expect(block(page, 'Иван Смирнов')).toBeVisible();
  await release();
  await expect(date).toHaveValue(c.date);
  await expect(block(page, 'Иван Смирнов')).toBeVisible();
  await expect(page.locator('section.calendar')).not.toHaveAttribute('aria-busy', 'true');

  // Нет связи: дата возвращается к тому дню, который на экране.
  await page.route('**/api/admin/day?*', (route) => route.abort());
  await next.click();
  await expectError(page, 'Нет связи с сервером');
  await expect(date).toHaveValue(c.date);
});

test('[R4.2][N4][UF-628] клиент быстро меняет дату и длительность: показан последний выбор', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  const { date: today } = localTime(Date.now(), TZ);
  await page.goto(`/c/${c.slug}`);
  const days = page.getByRole('group', { name: 'Дата' }).getByRole('button');
  await expect(days.nth(1)).toBeEnabled();
  const releaseDay = await holdFirst(page, `**/api/businesses/*?date=${addDays(today, 1)}`);
  await days.nth(1).click();
  await expect(days.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await days.nth(3).click();
  await releaseDay();
  await expect(days.nth(3)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Другая дата')).toHaveValue(addDays(today, 3));

  await chip(page, 'Зал', 'Зал 1').click();
  const releasePrice = await holdFirst(page, '**/quote?*minutes=60*');
  await chip(page, 'Начало', '12:00').click();
  await chip(page, 'Длительность', '3 ч').click();
  await expect(page.locator('.total')).toContainText(/3\s000/);
  await releasePrice();
  await fillPerson(page, person('Анна', 'Орлова'));
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await page.getByLabel('Код', { exact: true }).fill('0000');
  await page.getByRole('button', { name: 'Подтвердить' }).click();
  await expect(page.getByRole('heading', { name: 'Зал забронирован' })).toBeVisible();
});

test('[U1][N1][UF-1123] на компьютере всё главное видно без прокрутки', async ({ page, app }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const c = await makeStudio(app.url);
  await c.adminBook(12, person('Иван', 'Смирнов'));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Продолжить' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Получить код' })).toBeInViewport({ ratio: 1 });
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await bookButton(page).click();
  await expect(dialogOf(page).locator('.total')).toBeVisible();
  await expect(dialogOf(page).getByRole('button', { name: 'Забронировать' })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await block(page, 'Иван Смирнов').click();
  await dialogOf(page).getByRole('button', { name: 'Перенести' }).click();
  await expect(dialogOf(page).getByText('Цена до переноса')).toBeVisible();
  await expect(dialogOf(page).locator('.total')).toHaveCount(1); // прежняя и новая цена не путаются
  await expect(dialogOf(page).getByRole('button', { name: 'Перенести' })).toBeInViewport({ ratio: 1 });
});
