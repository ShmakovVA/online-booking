import AxeBuilder from '@axe-core/playwright';

import {
  apiClient,
  box,
  confirmCode,
  expect,
  fillPerson,
  loginUi,
  makeCalendar,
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
  await page.getByRole('button', { name: 'Выйти' }).click();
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
