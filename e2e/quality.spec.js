import AxeBuilder from '@axe-core/playwright';

import {
  apiClient,
  box,
  confirmCode,
  expect,
  expectToast,
  fillPerson,
  loginUi,
  logoutUi,
  makeCalendar,
  openFromProfile,
  openTab,
  person,
  pickSlot,
  registerUi,
  test,
} from './helpers.js';

test('[N1] администратор получает ссылку без настройки: 3 обязательных поля, код, одна кнопка', async ({ page }) => {
  await page.goto('/');
  await expect(box(page, 'Создать календарь').locator('input[required]')).toHaveCount(3);
  await registerUi(page, person());
  await page.getByRole('button', { name: 'Сохранить и получить ссылку' }).click();
  await expect(box(page, 'Ссылка для клиентов')).toBeVisible();
});

test('[N1] новый клиент заполняет только 3 поля и код', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  await pickSlot(page, c.slug);
  await expect(page.locator('main input')).toHaveCount(3);
});

test('[N2][N5] страницы без горизонтальной прокрутки и нарушений доступности', async ({ page, app }) => {
  const name = 'Оченьдлинноеназваниебезпробеловчтобыпроверитьпереносстрокнаузкомэкранетелефона';
  const c = await makeCalendar(app.url, { format: 'group', capacity: 2 }, name);
  const p = person('Константин', 'Константинопольский');
  await apiClient(app.url).book(c.slug, c.startsAt, p);
  const check = async (where) => {
    const { overflow, view } = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth,
      view: innerWidth,
    }));
    expect(overflow, `ширина: ${where}`).toBeLessThanOrEqual(view);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map((v) => `${where}: ${v.id} ${v.nodes[0].target}`)).toEqual([]);
  };
  await page.goto('/');
  await expect(box(page, 'Вход')).toBeVisible();
  await check('главная');
  await pickSlot(page, c.slug, '11:00');
  await check('календарь');
  await loginUi(page, p.phone);
  await expect(page.locator('.row')).toHaveCount(1);
  await check('мои записи');
  await logoutUi(page);
  await expect(box(page, 'Создать календарь')).toBeVisible();
  await loginUi(page, c.owner.phone, '/admin');
  await expect(box(page, 'Предстоящие записи').locator('.row')).toHaveCount(1);
  await check('администратор');
});

test('[N5] запись полностью с клавиатуры', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  await page.goto(`/c/${c.slug}`);
  const last = page.getByRole('group', { name: 'Дата' }).getByRole('button').last();
  await last.focus();
  await page.keyboard.press('Enter');
  const time = page.getByRole('group', { name: 'Время', exact: true }).getByRole('button').last();
  await time.focus();
  await page.keyboard.press('Space');
  await fillPerson(page, person());
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Код', { exact: true })).toBeFocused();
  await page.keyboard.type('0000');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();
});

test('[N5] после выбора кнопкой фокус клавиатуры не теряется', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  await page.goto(`/c/${c.slug}`);
  const time = page.getByRole('group', { name: 'Время', exact: true }).getByRole('button').last();
  await page.getByRole('group', { name: 'Дата' }).getByRole('button').last().press('Enter');
  await time.press('Enter');
  await expect(time).toBeFocused();
});

test('[N3] разметка в именах и названиях не исполняется', async ({ page, app }) => {
  const evil = '<img src=x onerror=window.hacked=1>';
  const c = await makeCalendar(app.url, {}, evil);
  await apiClient(app.url).book(c.slug, c.startsAt, person(evil, evil));
  await page.goto(`/c/${c.slug}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(evil);
  await loginUi(page, c.owner.phone, '/admin');
  await expect(box(page, 'Предстоящие записи')).toContainText(evil);
  expect(await page.evaluate(() => globalThis.hacked)).toBeUndefined();
  await expect(page.locator('main img')).toHaveCount(0);
});

test('[N3] закрытые страницы без входа предлагают войти', async ({ page }) => {
  for (const path of ['/admin', '/my']) {
    await page.goto(path);
    await expect(box(page, 'Вход')).toBeVisible();
  }
});

test('[N4] обрыв связи: ошибка видна, повтор срабатывает', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  await pickSlot(page, c.slug);
  await fillPerson(page, person());
  await page.getByRole('button', { name: 'Записаться' }).click();
  await page.route('**/bookings', (r) => r.abort());
  await confirmCode(page);
  await expect(page.getByRole('alert').filter({ hasText: 'Нет связи с сервером' })).toBeVisible();
  await page.unroute('**/bookings');
  await page.getByRole('button', { name: 'Подтвердить' }).click();
  await expect(page.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();
});

test('[N2] экран 320 точек: без прокрутки вбок, кнопки не ниже 44 точек', async ({ page, app }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const c = await makeCalendar(app.url, { format: 'group', capacity: 2 });
  const p = person('Константин', 'Константинопольский');
  await apiClient(app.url).book(c.slug, c.startsAt, p);
  const check = async (where) => {
    const { width, small } = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      small: [...document.querySelectorAll('button, header a, a.button, select, input')]
        .filter((el) => el.checkVisibility() && el.getBoundingClientRect().height < 44)
        .map((el) => el.outerHTML.slice(0, 80)),
    }));
    expect(width, where).toBeLessThanOrEqual(320);
    expect(small, where).toEqual([]);
  };
  await page.goto('/');
  await expect(box(page, 'Вход')).toBeVisible();
  await check('главная');
  await pickSlot(page, c.slug, '11:00');
  await check('календарь');
  await loginUi(page, c.owner.phone, '/admin');
  await expect(box(page, 'Предстоящие записи').locator('.row')).toHaveCount(1);
  await check('администратор');
});

test('[N6] анимация спокойная и отключается системной настройкой', async ({ page }) => {
  const running = () =>
    page.evaluate(() =>
      document.getAnimations().map((a) => ({
        properties: a.effect.getKeyframes().flatMap((k) => Object.keys(k)),
        duration: a.effect.getTiming().duration,
      })),
    );
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  await expect(box(page, 'Вход')).toBeVisible();
  const logo = page.locator('header .orbit');
  expect(await logo.evaluate((el) => [el.offsetWidth, el.offsetHeight])).toEqual([28, 28]);
  const animations = await running();
  expect(animations.length).toBeGreaterThan(0);
  const technical = new Set(['offset', 'computedOffset', 'easing', 'composite', 'transform', 'opacity']);
  for (const a of animations) {
    expect(a.duration).toBeGreaterThanOrEqual(7000);
    expect(a.properties.filter((name) => !technical.has(name))).toEqual([]);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await running()).toEqual([]);
});

test('[N7] шапка в одну строку при 320 точках, выход в меню профиля', async ({ page, app }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const c = await makeCalendar(app.url);
  const client = person('Константин', 'Константинопольский');
  await apiClient(app.url).book(c.slug, c.startsAt, client);
  for (const phone of [client.phone, c.owner.phone]) {
    await loginUi(page, phone);
    const profile = page.getByRole('button', { name: 'Профиль' });
    await expect(profile).toBeVisible();
    expect((await page.locator('header').boundingBox()).height).toBeLessThanOrEqual(64);
    const exit = page.getByRole('button', { name: 'Выйти' });
    await expect(exit).toBeHidden();
    await expect(page.locator('header').getByRole('link')).toHaveText(['Онлайн-запись']); // только знак
    await profile.click();
    await expect(page.locator('.menu').getByRole('link', { name: 'Мои записи' })).toBeVisible();
    await expect(exit).toBeInViewport({ ratio: 1 });
    const button = await exit.boundingBox();
    const text = await page.locator('.account span').boundingBox();
    expect(button.height).toBeLessThanOrEqual(36);
    expect(button.width).toBeLessThanOrEqual(90);
    expect(Math.abs(button.y + button.height / 2 - text.y - text.height / 2)).toBeLessThanOrEqual(2);
    await page.keyboard.press('Escape');
    await expect(exit).toBeHidden();
    await logoutUi(page);
  }
});

test('[N6] небо закрывает экран с запасом под нижний край телефона', async ({ page }) => {
  await page.goto('/');
  const extra = await page.locator('.sky').evaluate((el) => el.getBoundingClientRect().bottom - innerHeight);
  expect(extra).toBeGreaterThanOrEqual(100);
});

test('[N8] экран администратора разделён переключателем, раздел и ввод сохраняются', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  await apiClient(app.url).book(c.slug, c.startsAt);
  await loginUi(page, c.owner.phone, '/admin');
  const switcher = page.getByRole('navigation', { name: 'Разделы календаря' });
  await expect(switcher).toBeVisible();
  const header = await page.locator('header').boundingBox();
  const top = await switcher.boundingBox();
  expect(top.y - header.y - header.height).toBeLessThanOrEqual(24); // сразу под шапкой
  await expect(switcher.getByRole('link')).toHaveText(['Записи1', 'Расписание', 'Команда']);

  const visible = () => page.locator('main section:visible h2').allTextContents();
  expect(await visible()).toEqual(['Предстоящие записи', 'Ссылка для клиентов', 'Записать клиента']);
  await box(page, 'Записать клиента').getByLabel('Фамилия').fill('Черновик');
  await openTab(page, 'Расписание');
  expect(await visible()).toEqual(['Расписание']);
  await openTab(page, 'Команда');
  expect(await visible()).toEqual(['Администраторы']);
  await page.reload();
  await expect(box(page, 'Администраторы')).toBeVisible(); // раздел помнит адрес
  await openTab(page, 'Записи');
  await box(page, 'Записать клиента').getByLabel('Фамилия').fill('Черновик');
  await openTab(page, 'Команда');
  await page.goBack();
  await expect(box(page, 'Записать клиента').getByLabel('Фамилия')).toHaveValue('Черновик');

  await openTab(page, 'Расписание');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expectToast(page, 'Расписание сохранено');
  await page.evaluate(() => globalThis.scrollTo(0, 600));
  await expect(switcher).toBeInViewport({ ratio: 1 }); // переключатель не уезжает
});

test('[N8] ссылка для клиентов занимает одну строку, знак ведёт администратора в календарь', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  expect((await page.locator('.share').boundingBox()).height).toBeLessThanOrEqual(96);
  await openFromProfile(page, 'Мои записи');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Мои записи');
  await page.locator('header').getByRole('link', { name: 'Онлайн-запись' }).click();
  await expect(page).toHaveURL(/\/admin$/);
});

test('[U1] на компьютере записи и форма стоят рядом', async ({ page, app }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const c = await makeCalendar(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  const list = await box(page, 'Предстоящие записи').boundingBox();
  const form = await box(page, 'Записать клиента').boundingBox();
  expect(form.x).toBeGreaterThan(list.x + list.width);
  expect(Math.abs(form.y - list.y)).toBeLessThanOrEqual(1);
  expect(form.x + form.width).toBeLessThanOrEqual(1440);
});
