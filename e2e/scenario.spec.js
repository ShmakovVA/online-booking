import { bookUi, box, chip, clientLink, expect, person, registerUi, test } from './helpers.js';

/** Сквозная история; при ARTIFACTS=1 сохраняет скриншоты в docs/artifacts. */
test('[R7.2] демонстрационный сценарий целиком', async ({ page, browser, app }, info) => {
  const shot = (p, name) =>
    process.env.ARTIFACTS && p.screenshot({ path: `docs/artifacts/${info.project.name}-${name}.png`, fullPage: true });
  const visitor = async () => (await browser.newContext({ ...info.project.use, baseURL: app.url })).newPage();

  await page.goto('/');
  await expect(box(page, 'Вход')).toBeVisible();
  await shot(page, '1-registration');
  await registerUi(page, person('Ольга', 'Петрова'), 'Студия «Пример»');
  for (const d of ['Сб', 'Вс']) await chip(page, 'Рабочие дни', d).click();
  await chip(page, 'Формат', 'Групповой').click();
  await page.getByLabel('Максимум участников').fill('2');
  await shot(page, '2-schedule');
  await page.getByRole('button', { name: 'Сохранить и получить ссылку' }).click();
  const slug = (await clientLink(page).getAttribute('href')).split('/c/', 2)[1];

  const first = await visitor();
  const second = await visitor();
  await bookUi(first, slug, person('Иван', 'Смирнов'), '12:00');
  await expect(first.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();
  await bookUi(second, slug, person('Мария', 'Кузнецова'), '12:00');
  await expect(second.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();

  const third = await visitor();
  await third.goto(`/c/${slug}`);
  await third.getByRole('group', { name: 'Дата' }).getByRole('button').last().click();
  await expect(chip(third, 'Время', '12:00')).toBeDisabled();
  await shot(third, '3-calendar');

  await expect
    .poll(async () => {
      return page.getByText('доставлен (HTTP 200)').count();
    })
    .toBe(2);
  await shot(page, '4-admin');
  if (process.env.ARTIFACTS && info.project.name === 'desktop') {
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 10_000 });
    await page.screenshot({ path: 'docs/artifacts/hero.png' }); // первая страница README
  }

  await first.getByRole('main').getByRole('link', { name: 'Мои записи' }).click();
  await expect(first.getByRole('button', { name: 'Отменить' })).toBeVisible();
  await shot(first, '5-my-bookings');
  first.once('dialog', (d) => d.accept());
  await first.getByRole('button', { name: 'Отменить' }).click();
  await expect(first.getByText('Предстоящих записей нет.')).toBeVisible();
  await bookUi(third, slug, person('Пётр', 'Новиков'), '12:00');
  await expect(third.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();
});
