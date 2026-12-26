import AxeBuilder from '@axe-core/playwright';

import {
  apiClient,
  box,
  chip,
  confirmCode,
  expect,
  fillPerson,
  hours,
  loginUi,
  logoutUi,
  makeStudio,
  openDay,
  openFromProfile,
  openTab,
  person,
  pickDate,
  pickSlot,
  registerUi,
  ROOM,
  test,
} from './helpers.js';

test('[N1][UF-1102] администратор получает ссылку сразу: 4 поля, код, одна кнопка', async ({ page }) => {
  await page.goto('/');
  await expect(box(page, 'Создать бизнес').locator('input[required]')).toHaveCount(4);
  await registerUi(page, person());
  await page.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(box(page, 'Ссылка для клиентов')).toBeVisible();
});

test('[N1][UF-1103] новый клиент заполняет только 3 обязательных поля и код', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await pickSlot(page, c);
  await expect(page.locator('main input[required]')).toHaveCount(3);
});

/** Обходит все разделы администратора и окна зала и брони. */
async function visitAdmin(page, c, check) {
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await expect(page.locator('.block')).toHaveCount(1);
  await check('календарь');
  await page.locator('.block').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await check('окно брони');
  await page.getByRole('dialog').getByRole('button', { name: 'Перенести' }).click();
  await expect(page.locator('dialog .total').last()).toBeVisible();
  await check('перенос');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await openTab(page, 'Залы');
  await check('залы');
  await page.getByRole('button', { name: /^Изменить:/ }).click();
  await page.getByRole('button', { name: 'Добавить тариф' }).click();
  await page.getByRole('button', { name: 'Добавить скидку' }).click();
  await check('окно зала');
  await page.keyboard.press('Escape');
  await openTab(page, 'Отчёт');
  await expect(page.locator('.tile')).toHaveCount(4);
  await check('отчёт');
  await openTab(page, 'Связь');
  await expect(box(page, 'Отправленные события').locator('.row')).toHaveCount(1);
  await check('связь');
  await openTab(page, 'Бизнес');
  await check('бизнес');
}

test('[N2][N5][UF-1109] страницы без горизонтальной прокрутки и нарушений доступности', async ({ page, app }) => {
  test.setTimeout(90_000); // обходит все экраны и окна, проверка axe в WebKit на CI занимает по 2–3 секунды
  const name = 'ОченьдлинноеназваниебезпробеловчтобыпроверитьпереносНаЭкране';
  const c = await makeStudio(app.url, { name, location: name }, name);
  const p = person('Константин', 'Константинопольский');
  await apiClient(app.url).book(c.slug, c.slot(12), p);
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
  await pickSlot(page, c, '14:00', /^(?:Зал|Очень)/);
  await expect(page.locator('.total')).toBeVisible();
  await check('страница клиента');
  await loginUi(page, p.phone);
  await expect(page.locator('.row')).toHaveCount(1);
  await check('мои записи');
  await logoutUi(page);
  await expect(box(page, 'Создать бизнес')).toBeVisible();
  await visitAdmin(page, c, check);
});

test('[N5][UF-1111] бронь полностью с клавиатуры', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await page.goto(`/c/${c.slug}`);
  const press = async (group, button, key) => {
    const target = chip(page, group, button);
    await target.focus();
    await page.keyboard.press(key);
    return target;
  };
  await pickDate(page, c.date);
  const room = await press('Зал', 'Зал 1', 'Enter');
  await expect(room).toBeFocused(); // перерисовка не теряет фокус
  const start = await press('Начало', '12:00', 'Space');
  await expect(start).toBeFocused();
  await fillPerson(page, person());
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Код', { exact: true })).toBeFocused();
  await page.keyboard.type('0000');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Зал забронирован' })).toBeVisible();
});

test('[N5][UF-1112] администратор бронирует с клавиатуры, окно возвращает фокус', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  const open = page.getByRole('button', { name: 'Забронировать' });
  await open.focus();
  await page.keyboard.press('Enter');
  const form = page.getByRole('dialog');
  await expect(form).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
  await expect(open).toBeFocused();
  await page.keyboard.press('Enter');
  await fillPerson(form, person('Клавиша', 'Ввод'));
  await page.keyboard.press('Enter');
  await expect(page.locator('.block')).toContainText('Клавиша Ввод');
});

test('[N3][UF-1015] разметка в именах и названиях не исполняется', async ({ page, app }) => {
  const evil = '<img src=x onerror=window.hacked=1>';
  const c = await makeStudio(app.url, { name: evil, location: evil }, evil);
  await apiClient(app.url).book(c.slug, c.slot(12), person(evil, evil));
  await page.goto(`/c/${c.slug}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(evil);
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await expect(page.locator('.block')).toContainText(evil);
  expect(await page.evaluate(() => globalThis.hacked)).toBeUndefined();
  await expect(page.locator('main img')).toHaveCount(0);
});

test('[N3][UF-114] закрытые страницы без входа предлагают войти', async ({ page }) => {
  for (const path of ['/admin', '/my']) {
    await page.goto(path);
    await expect(box(page, 'Вход')).toBeVisible();
  }
});

test('[N4][UF-1001] обрыв связи: ошибка видна, повтор срабатывает', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await pickSlot(page, c);
  await fillPerson(page, person());
  await page.getByRole('button', { name: 'Забронировать' }).click();
  await page.route('**/bookings', (r) => r.abort());
  await confirmCode(page);
  await expect(page.getByRole('alert').filter({ hasText: 'Нет связи с сервером' })).toBeVisible();
  await page.unroute('**/bookings');
  await page.getByRole('button', { name: 'Подтвердить' }).click();
  await expect(page.getByRole('heading', { name: 'Зал забронирован' })).toBeVisible();
});

test('[N2][UF-1110] экран 320 точек: без прокрутки вбок, кнопки не ниже 44 точек', async ({ page, app }) => {
  test.setTimeout(90_000); // обходит все экраны и окна, проверка axe в WebKit на CI занимает по 2–3 секунды
  await page.setViewportSize({ width: 320, height: 640 });
  const c = await makeStudio(app.url, { location: 'Тверская улица, 1' });
  const p = person('Константин', 'Константинопольский');
  await apiClient(app.url).book(c.slug, c.slot(12), p);
  const check = async (where) => {
    const { width, small } = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      small: [...document.querySelectorAll('button, header a, a.button, select, input')]
        .filter((el) => el.checkVisibility() && (el.closest('label.check') ?? el).getBoundingClientRect().height < 44)
        .map((el) => el.outerHTML.slice(0, 80)),
    }));
    expect(width, where).toBeLessThanOrEqual(320);
    expect(small, where).toEqual([]);
  };
  await page.goto('/');
  await expect(box(page, 'Вход')).toBeVisible();
  await check('главная');
  await pickSlot(page, c, '14:00', /^(?:Зал|Очень)/);
  await expect(page.locator('.total')).toBeVisible();
  await check('страница клиента');
  await visitAdmin(page, c, check);
});

test('[N6][UF-1119] анимация спокойная и отключается системной настройкой', async ({ page }) => {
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

test('[N7][UF-1114] шапка в одну строку при 320 точках, выход в меню профиля', async ({ page, app }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const c = await makeStudio(app.url, {}, 'Школа танца и пластики на Большой Академической');
  const client = person('Константин', 'Константинопольский');
  await apiClient(app.url).book(c.slug, c.slot(12), client);
  for (const phone of [client.phone, c.owner.phone]) {
    await loginUi(page, phone, phone === c.owner.phone ? '/admin' : '/my');
    const profile = page.getByRole('button', { name: 'Профиль' });
    await expect(profile).toBeVisible();
    if (phone === c.owner.phone) await expect(page.locator('header .business')).toBeVisible();
    expect((await page.locator('header').boundingBox()).height).toBeLessThanOrEqual(64);
    const exit = page.getByRole('button', { name: 'Выйти' });
    await expect(exit).toBeHidden();
    await expect(page.locator('header').getByRole('link')).toHaveText([/^Аренда залов/]); // только знак
    await profile.click();
    await expect(page.locator('.menu').getByRole('link', { name: 'Мои брони' })).toBeVisible();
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

test('[N6][UF-1120] небо закрывает экран с запасом под нижний край телефона', async ({ page }) => {
  await page.goto('/');
  const extra = await page.locator('.sky').evaluate((el) => el.getBoundingClientRect().bottom - innerHeight);
  expect(extra).toBeGreaterThanOrEqual(100);
});

test('[N8][UF-1113] экран администратора разделён переключателем, раздел и ввод сохраняются', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  await apiClient(app.url).book(c.slug, c.slot(12));
  await loginUi(page, c.owner.phone, '/admin');
  const switcher = page.getByRole('navigation', { name: 'Разделы бизнеса' });
  await expect(switcher).toBeVisible();
  const header = await page.locator('header').boundingBox();
  const top = await switcher.boundingBox();
  expect(top.y - header.y - header.height).toBeLessThanOrEqual(24); // сразу под шапкой
  await expect(switcher.getByRole('link')).toHaveText(['Календарь1', 'Залы', 'Отчёт', 'Связь', 'Бизнес']);

  const visible = () => page.locator('main section:visible h2').allTextContents();
  expect((await visible()).slice(1)).toEqual(['Ждут подтверждения', 'Ссылка для клиентов']);
  await openTab(page, 'Залы');
  expect(await visible()).toEqual(['Залы: Студия', 'Промокоды']);
  await page.getByLabel('Промокод', { exact: true }).fill('ЧЕРНОВИК');
  await openTab(page, 'Бизнес');
  expect(await visible()).toEqual(['Бизнес', 'Администраторы']);
  await page.goBack();
  await expect(page.getByLabel('Промокод', { exact: true })).toHaveValue('ЧЕРНОВИК');
  await openTab(page, 'Бизнес');
  await page.reload();
  await expect(box(page, 'Администраторы')).toBeVisible(); // раздел помнит адрес
  await page.evaluate(() => globalThis.scrollTo(0, 600));
  await expect(switcher).toBeInViewport({ ratio: 1 }); // переключатель не уезжает
});

test('[N8][UF-1115] ссылка для клиентов занимает одну строку, знак ведёт администратора в календарь', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  expect((await page.locator('.share').boundingBox()).height).toBeLessThanOrEqual(96);
  await openFromProfile(page, 'Мои брони');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Мои брони');
  await page.locator('header').getByRole('link', { name: 'Аренда залов' }).click();
  await expect(page).toHaveURL(/\/admin$/);
});

test('[U1][UF-1116] календарь: на компьютере весь день без прокрутки, на телефоне зал всегда виден', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url, { hours: hours(9, 22) });
  const planner = page.getByRole('region', { name: 'Календарь залов' });
  const size = () => planner.evaluate((el) => [el.scrollWidth, el.clientWidth]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  const [wide, view] = await size();
  expect(view).toBeGreaterThan(1000);
  expect(wide).toBeLessThanOrEqual(view);
  await page.setViewportSize({ width: 390, height: 844 });
  const [long, narrow] = await size();
  expect(long).toBeGreaterThan(narrow);
  await planner.evaluate((el) => {
    el.scrollLeft = 400;
  });
  const label = page.locator('.line:not(.head) .room-label');
  const place = await label.boundingBox();
  expect(place.x).toBeGreaterThanOrEqual((await planner.boundingBox()).x - 1);
  await expect(label).toBeInViewport({ ratio: 1 });
});

test('[P1][UF-1117] календарь с 30 залами и 300 бронями открывается быстро', async ({ page, app }) => {
  const c = await makeStudio(app.url, { hours: hours(9, 23) });
  await c.admin.post('/api/admin/rooms', { ...ROOM, name: 'Зал', hours: hours(9, 23), count: 29 });
  const { rooms } = await c.state();
  const p = person();
  await Promise.all(
    rooms.flatMap((r) => Array.from({ length: 10 }, (_, i) => c.adminBook(10 + i, { ...p, roomId: r.id }))),
  );
  await loginUi(page, c.owner.phone, '/admin');
  const started = Date.now();
  await openDay(page, c.date);
  await expect(page.locator('.block')).toHaveCount(300);
  expect(Date.now() - started).toBeLessThan(3000);
});

test('[N2][UF-1122] поля даты не вылезают из колонки и не налезают на соседей', async ({ page, app }) => {
  const c = await makeStudio(app.url);
  /** Пересечения видимых полей и кнопок внутри одного блока. */
  const overlaps = (selector) =>
    page.locator(selector).evaluate((root) => {
      const items = [...root.querySelectorAll('input, select, button')].filter((el) => el.checkVisibility());
      const boxes = items.map((el) => el.getBoundingClientRect());
      const isCrossed = (a, b) =>
        a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
      return boxes.filter((a, i) => boxes.some((b, j) => j > i && isCrossed(a, b))).length;
    });
  await page.setViewportSize({ width: 390, height: 844 });
  await loginUi(page, c.owner.phone, '/admin');
  await expect(page.locator('.planner-bar')).toBeVisible();
  expect(await overlaps('.planner-bar')).toBe(0);
  // Настоящего Safari для iPhone в тестах нет, поэтому отдельно следим за самой причиной: системным видом поля.
  const dates = page.locator('input[type=date]');
  for (const look of await dates.evaluateAll((all) => all.map((el) => globalThis.getComputedStyle(el).appearance))) {
    expect(look).toBe('none');
  }
  await openTab(page, 'Отчёт');
  await expect(page.locator('.tile')).toHaveCount(4);
  expect(await overlaps('.panel.report .pair')).toBe(0);
  await openTab(page, 'Календарь');
  await page.getByRole('button', { name: 'Забронировать' }).click();
  expect(await overlaps('dialog form')).toBe(0);
});
