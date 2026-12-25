import {
  apiClient,
  box,
  chip,
  clientLink,
  confirmCode,
  expect,
  expectToast,
  fillPerson,
  loginUi,
  logoutUi,
  makeCalendar,
  openTab,
  person,
  registerUi,
  test,
} from './helpers.js';

const save = (page) => page.getByRole('button', { name: /^Сохранить/ }).click();
const link = clientLink;

test('[R1.1][R1.3] регистрация: имя, фамилия, телефон, код 0000', async ({ page }) => {
  const p = person('Ольга', 'Петрова');
  await registerUi(page, p, 'Студия йоги');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Студия йоги');
});

test('[R1.2] название бизнеса необязательно: в заголовке имя владельца', async ({ page }) => {
  await registerUi(page, person('Ольга', 'Петрова'));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ольга Петрова');
});

for (const label of ['Имя', 'Фамилия', 'Телефон']) {
  test(`[R1.1] без поля «${label}» форма не отправляется`, async ({ page }) => {
    await page.goto('/');
    const form = box(page, 'Создать календарь');
    await fillPerson(form, person());
    await form.getByLabel(label, { exact: true }).fill('');
    await form.getByRole('button', { name: 'Продолжить' }).click();
    await expect(form.getByLabel(label, { exact: true })).toBeFocused();
    await expect(page.getByLabel('Код', { exact: true })).toHaveCount(0);
  });
}

test('[R1.1] неверный телефон: понятная ошибка, данные формы сохраняются', async ({ page }) => {
  await page.goto('/');
  const form = box(page, 'Создать календарь');
  await fillPerson(form, { ...person('Ольга'), phone: '123' });
  await form.getByRole('button', { name: 'Продолжить' }).click();
  await expect(form.getByRole('alert')).toHaveText('Проверьте номер телефона');
  await expect(form.getByLabel('Имя', { exact: true })).toHaveValue('Ольга');
});

test('[R1.3] неверный код отклоняется, затем верный принимается', async ({ page }) => {
  await page.goto('/');
  const form = box(page, 'Создать календарь');
  await fillPerson(form, person());
  await form.getByRole('button', { name: 'Продолжить' }).click();
  await confirmCode(page, '1234');
  await expect(page.getByRole('alert').filter({ hasText: 'Неверный код' })).toBeVisible();
  await confirmCode(page);
  await expect(page).toHaveURL(/\/admin$/);
});

test('[R1.3] «Изменить номер или имя» возвращает заполненную форму', async ({ page }) => {
  await page.goto('/');
  await fillPerson(box(page, 'Создать календарь'), person('Мария', 'Сидорова'));
  await page.getByRole('button', { name: 'Продолжить' }).click();
  await page.getByRole('button', { name: 'Изменить номер или имя' }).click();
  await expect(page.getByLabel('Фамилия')).toHaveValue('Сидорова');
});

test('[R1.3] выход и вход по телефону в другом написании', async ({ page }) => {
  const p = person();
  await registerUi(page, p, 'Мой бизнес');
  await logoutUi(page);
  await expect(box(page, 'Создать календарь')).toBeVisible();
  await loginUi(page, p.phone.replace('+7', '8 '), '/admin');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Мой бизнес');
});

test('[R1.3][R1.5] незнакомый номер при входе: показан крупно, его можно исправить', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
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
  test(`[R1.5] незнакомый номер можно сразу зарегистрировать: вход с ${path}`, async ({ page }) => {
    const p = person('Ольга', 'Петрова');
    await loginUi(page, p.phone, path);
    await page.getByRole('button', { name: 'Зарегистрировать этот номер' }).click();
    const form = box(page, 'Создать календарь');
    await expect(form.getByLabel('Телефон')).toHaveValue(p.phone);
    await form.getByLabel('Имя', { exact: true }).fill(p.firstName);
    await form.getByLabel('Фамилия').fill(p.lastName);
    await form.getByRole('button', { name: 'Продолжить' }).click();
    await confirmCode(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ольга Петрова');
  });
}

test('[R1.4] повторная регистрация того же номера открывает прежний календарь', async ({ page, app }) => {
  const c = await makeCalendar(app.url, {}, 'Исходное название');
  await registerUi(page, c.owner, 'Другое название');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Исходное название');
  await expect(link(page)).toHaveAttribute('href', `${app.url}/c/${c.slug}`);
});

test('[R2.1][R2.2][R2.6] дни, часы и ссылка: клиент видит ровно то, что выбрано', async ({ page, app }) => {
  await registerUi(page, person(), 'Салон');
  await expect(link(page)).toHaveCount(0); // до сохранения ссылки нет
  for (const d of ['Пн', 'Вт', 'Ср', 'Чт', 'Пт']) await chip(page, 'Рабочие дни', d).click();
  await chip(page, 'Рабочие дни', 'Сб').click();
  for (let h = 10; h <= 18; h++) await chip(page, 'Время начала', `${h}:00`).click();
  await chip(page, 'Время начала', '07:00').click();
  await chip(page, 'Время начала', '21:00').click();
  await page.getByLabel('Часовой пояс').selectOption('Europe/Moscow');
  await save(page);
  const url = await link(page).getAttribute('href');
  expect(url).toMatch(/\/c\/[\w-]{8}$/);

  const { slots } = (await apiClient(app.url).get(`/api/calendars/${url.split('/c/', 2)[1]}`)).data;
  const seen = new Set(
    slots.map((s) =>
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Moscow',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
        .format(s.startsAt)
        .replace(',', ''),
    ),
  );
  expect(seen).toEqual(new Set(['Sat 07:00', 'Sat 21:00']));

  await page.reload();
  await openTab(page, 'Расписание');
  await expect(chip(page, 'Рабочие дни', 'Сб')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'Рабочие дни', 'Пн')).toHaveAttribute('aria-pressed', 'false');
  await expect(chip(page, 'Время начала', '21:00')).toHaveAttribute('aria-pressed', 'true');
});

test('[R2.1][R2.2] пустые дни или часы не сохраняются', async ({ page }) => {
  await registerUi(page, person());
  for (const d of ['Пн', 'Вт', 'Ср', 'Чт', 'Пт']) await chip(page, 'Рабочие дни', d).click();
  await save(page);
  await expect(box(page, 'Расписание').getByRole('alert')).toHaveText('Выберите хотя бы один рабочий день');
  await chip(page, 'Рабочие дни', 'Вс').click();
  for (let h = 10; h <= 18; h++) await chip(page, 'Время начала', `${h}:00`).click();
  await save(page);
  await expect(box(page, 'Расписание').getByRole('alert')).toHaveText('Выберите хотя бы одно время');
});

test('[R2.3][R2.4] поле максимума есть только у группового формата', async ({ page }) => {
  await registerUi(page, person());
  const max = page.getByLabel('Максимум участников');
  await expect(max).toHaveCount(0);
  await chip(page, 'Формат', 'Групповой').click();
  await max.fill('1');
  await save(page);
  await expect(link(page)).toHaveCount(0); // меньше двух нельзя
  await max.fill('7');
  await save(page);
  await expect(link(page)).toBeVisible();
  await openTab(page, 'Расписание');
  await expect(max).toHaveValue('7');
  await chip(page, 'Формат', 'Индивидуальный').click();
  await save(page);
  await page.reload();
  await expect(chip(page, 'Формат', 'Индивидуальный')).toHaveAttribute('aria-pressed', 'true');
});

test('[R2.6] кнопка копирования и ссылка ведут на календарь', async ({ page, app, browserName }) => {
  const c = await makeCalendar(app.url);
  await loginUi(page, c.owner.phone, '/admin');
  if (browserName === 'chromium') {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'Скопировать' }).click();
    await expectToast(page, 'Ссылка для клиентов скопирована');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${app.url}/c/${c.slug}`);
  }
  const popup = page.waitForEvent('popup');
  await link(page).click();
  await expect((await popup).getByRole('heading', { level: 1 })).toHaveText('Студия');
});

test('[R5.1] администратор видит записи клиентов и статус webhook', async ({ page, app }) => {
  const c = await makeCalendar(app.url);
  const p = person('Иван', 'Смирнов');
  await apiClient(app.url).book(c.slug, c.startsAt, p);
  await expect.poll(() => app.receiver.forPhone(p.phone).length).toBe(1);
  await loginUi(page, c.owner.phone, '/admin');
  const row = page.locator('.row').filter({ hasText: p.phone });
  await expect(row).toContainText('Иван Смирнов');
  await expect(row).toContainText('12:00');
  await expect
    .poll(async () => {
      return row.textContent();
    })
    .toContain('доставлен (HTTP 200)');
});

test('[R2.6][N9] после создания календаря ссылка сама попадает в буфер', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'чтение буфера в тестах разрешает только Chromium');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await registerUi(page, person());
  // неудачное сохранение буфер не трогает
  await page.evaluate(() => navigator.clipboard.writeText('прежнее'));
  await page.route('**/api/admin/schedule?*', (route) => route.abort(), { times: 1 });
  await save(page);
  await expect(box(page, 'Расписание').getByRole('alert')).toContainText('Нет связи');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('прежнее');
  await save(page);
  await expectToast(page, 'Календарь готов. Ссылка для клиентов скопирована');
  const url = await link(page).getAttribute('href');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  // дальнейшие сохранения буфер не трогают
  await page.evaluate(() => navigator.clipboard.writeText('моё'));
  await openTab(page, 'Расписание');
  await save(page);
  await expectToast(page, 'Расписание сохранено');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('моё');
});

test('[N9] без доступа к буферу календарь всё равно создаётся, уведомление подсказывает, где ссылка', async ({
  page,
}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await registerUi(page, person());
  await save(page);
  await expectToast(page, 'Ссылка для клиентов в разделе «Записи»');
  await expect(link(page)).toBeVisible();
});
