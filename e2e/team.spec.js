import {
  apiClient,
  box,
  clientLink,
  expect,
  expectToast,
  HOUR,
  loginUi,
  logoutUi,
  makeCalendar,
  openTab,
  person,
  test,
} from './helpers.js';

const count = (results, status) => results.filter((r) => r.status === status).length;

/** Календарь и n приглашённых администраторов, каждый со своей сессией. */
async function team(url, n, schedule) {
  const c = await makeCalendar(url, schedule, void 0);
  const admins = [c.admin];
  const people = [];
  for (let index = 0; index < n; index++) {
    const p = person(`Админ${index + 1}`, 'Коллега');
    expect((await c.admin.post('/api/admin/admins', p)).status).toBe(200);
    const session = apiClient(url);
    expect((await session.post('/api/auth/login', { phone: p.phone, code: '0000' })).status).toBe(200);
    admins.push(session);
    people.push(p);
  }
  return { ...c, admins, people };
}
const adminBook = (session, startsAt, p = person(), slug = '') =>
  session.post(`/api/admin/bookings?calendar=${slug}`, { ...p, startsAt });

test.describe('API', () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'desktop', 'не зависит от браузера'));

  test('[M1] администратор записывает клиента, клиент видит запись после входа', async ({ app }) => {
    const c = await team(app.url, 1);
    const p = person('Иван', 'Смирнов');
    expect((await adminBook(c.admins[1], c.startsAt, p)).status).toBe(200);
    const row = (await c.admin.get('/api/admin')).data.bookings[0];
    expect(row).toMatchObject({ firstName: 'Иван', phone: p.phone, createdBy: 'Админ1 Коллега' });
    const client = apiClient(app.url);
    await client.post('/api/auth/login', { phone: p.phone, code: '0000' });
    expect((await client.get('/api/my/bookings')).data.bookings).toHaveLength(1);
    await expect.poll(() => app.receiver.forPhone(p.phone)[0]?.event.data.source).toBe('admin');
  });

  test('[M2][R3.5] 5 администраторов одновременно пишут 40 клиентов на одно место: одна запись', async ({ app }) => {
    const c = await team(app.url, 4);
    const res = await Promise.all(Array.from({ length: 40 }, (_, index) => adminBook(c.admins[index % 5], c.startsAt)));
    expect([count(res, 200), count(res, 409)]).toEqual([1, 39]);
  });

  test('[M2][R3.5] администраторы и клиенты вместе не превышают лимит группы', async ({ app }) => {
    const c = await team(app.url, 2, { format: 'group', capacity: 6 });
    const res = await Promise.all(
      Array.from({ length: 45 }, (_, index) =>
        index % 2 ? adminBook(c.admins[index % 3], c.startsAt) : apiClient(app.url).book(c.slug, c.startsAt),
      ),
    );
    expect([count(res, 200), count(res, 409)]).toEqual([6, 39]);
    expect(await c.free()).toBe(0);
  });

  test('[M2] два администратора записывают одного клиента: вторая попытка отклонена', async ({ app }) => {
    const c = await team(app.url, 1, { format: 'group', capacity: 6 });
    const p = person();
    const res = await Promise.all(c.admins.map((a) => adminBook(a, c.startsAt, p)));
    expect([count(res, 200), count(res, 409)]).toEqual([1, 1]);
    expect(res.find((r) => r.status === 409).data.error).toBe('Этот клиент уже записан на это время');
  });

  test('[M3] разные бизнесы не мешают друг другу в одно и то же время', async ({ app }) => {
    const calendars = await Promise.all(Array.from({ length: 6 }, () => makeCalendar(app.url)));
    const p = person(); // один и тот же клиент у всех шести
    const res = await Promise.all(calendars.map((c) => adminBook(c.admin, c.startsAt, p)));
    expect(new Set(calendars.map((c) => c.startsAt)).size).toBe(1);
    expect(count(res, 200)).toBe(6);
    for (const c of calendars) expect((await c.admin.get('/api/admin')).data.bookings).toHaveLength(1);
  });

  test('[M4] одновременное сохранение расписания: правки не теряются молча', async ({ app }) => {
    const c = await team(app.url, 3);
    const { calendar } = (await c.admin.get('/api/admin')).data;
    const res = await Promise.all(
      c.admins.map((a, index) => a.put('/api/admin/schedule', { ...calendar, hours: [index] })),
    );
    expect([count(res, 200), count(res, 409)]).toEqual([1, 3]);
    const winner = res.findIndex((r) => r.status === 200);
    expect((await c.admin.get('/api/admin')).data.calendar).toMatchObject({
      hours: [winner],
      version: calendar.version + 1,
    });
    expect((await c.admin.put('/api/admin/schedule', { ...calendar, version: undefined })).status).toBe(400);
  });

  test('[M5] права: владелец, администратор, посторонний', async ({ app }) => {
    const c = await team(app.url, 1);
    const [owner, helper] = c.admins;
    const other = await makeCalendar(app.url);
    const { bookingId } = (await adminBook(owner, c.startsAt)).data;
    const { admins } = (await owner.get('/api/admin')).data;
    expect(admins.map((a) => a.isOwner)).toEqual([true, false]);

    expect((await helper.post('/api/admin/admins', person())).status).toBe(403);
    expect((await helper.post(`/api/admin/admins/${admins[1].id}/remove`)).status).toBe(403);
    expect((await owner.post(`/api/admin/admins/${admins[0].id}/remove`)).status).toBe(409);

    // чужой администратор: ни чтения, ни записи, ни отмены
    const q = `?calendar=${c.slug}`;
    expect((await other.admin.get(`/api/admin${q}`)).status).toBe(403);
    expect((await adminBook(other.admin, c.startsAt - HOUR, person(), c.slug)).status).toBe(403);
    expect((await other.admin.post(`/api/admin/bookings/${bookingId}/cancel${q}`)).status).toBe(403);
    expect((await other.admin.post(`/api/admin/bookings/${bookingId}/cancel`)).status).toBe(404);
    expect(
      (await apiClient(app.url).post(`/api/admin/bookings${q}`, { ...person(), startsAt: c.startsAt })).status,
    ).toBe(401);

    // доступ пропадает сразу, без повторного входа
    expect((await owner.post(`/api/admin/admins/${admins[1].id}/remove`)).status).toBe(200);
    expect((await helper.get('/api/admin')).status).toBe(403);
    expect((await adminBook(helper, c.startsAt - HOUR)).status).toBe(403);
  });

  test('[M5] телефон, внесённый администратором, не раскрывает и не подменяет имя владельца', async ({ app }) => {
    const c = await makeCalendar(app.url);
    const real = person('Настоящее', 'Имя');
    await apiClient(app.url).post('/api/auth/register', { ...real, code: '0000' });
    await c.admin.post('/api/admin/admins', { ...real, firstName: 'Другое' });
    expect((await c.admin.get('/api/admin')).data.admins[1].firstName).toBe('Другое');
    const login = apiClient(app.url);
    await login.post('/api/auth/login', { phone: real.phone, code: '0000' });
    expect((await login.get('/api/me')).data.user.firstName).toBe('Настоящее');

    const invited = person('Опечатка', 'Админа');
    await adminBook(c.admin, c.startsAt, invited);
    const self = apiClient(app.url);
    await self.post('/api/auth/register', { ...invited, firstName: 'Верное', code: '0000' });
    expect((await self.get('/api/me')).data.user.firstName).toBe('Верное');
  });

  test('[M1] запись администратором проверяет данные и расписание', async ({ app }) => {
    const c = await makeCalendar(app.url);
    expect((await adminBook(c.admin, c.startsAt, { ...person(), phone: '1' })).status).toBe(400);
    expect((await adminBook(c.admin, c.startsAt, { ...person(), lastName: '' })).status).toBe(400);
    expect((await adminBook(c.admin, c.startsAt + 1)).status).toBe(409);
  });
});

test('[M1][M5] владелец добавляет администратора, тот входит и записывает клиента', async ({ page, app }) => {
  const c = await makeCalendar(app.url, {}, 'Общий салон');
  const helper = person('Елена', 'Орлова');
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Команда');
  const admins = box(page, 'Администраторы');
  await admins.getByLabel('Имя', { exact: true }).fill(helper.firstName);
  await admins.getByLabel('Фамилия').fill(helper.lastName);
  await admins.getByLabel('Телефон').fill(helper.phone);
  await admins.getByRole('button', { name: 'Добавить администратора' }).click();
  await expect(admins.locator('.row')).toHaveCount(2);
  await logoutUi(page);
  await expect(box(page, 'Создать календарь')).toBeVisible();

  await loginUi(page, helper.phone, '/admin');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Общий салон');
  await expect(page.getByRole('button', { name: 'Добавить администратора' })).toHaveCount(0);
  const form = box(page, 'Записать клиента');
  await form.getByLabel('Имя', { exact: true }).fill('Иван');
  await form.getByLabel('Фамилия').fill('Смирнов');
  await form.getByLabel('Телефон').fill(person().phone);
  await form.getByRole('button', { name: 'Записать клиента' }).click();
  await expectToast(page, 'Клиент записан: Иван Смирнов');
  const row = box(page, 'Предстоящие записи').locator('.row');
  await expect(row).toContainText('Записал администратор: Елена Орлова');
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'Отменить' }).click();
  await expect(page.getByText('Пока никто не записался.')).toBeVisible();
});

test('[M2] два администратора с открытыми экранами: второй получает отказ и свежие места', async ({ page, app }) => {
  const c = await team(app.url, 1);
  await loginUi(page, c.owner.phone, '/admin');
  const form = box(page, 'Записать клиента');
  await form.getByLabel('Дата и время').selectOption(String(c.startsAt));
  await form.getByLabel('Имя', { exact: true }).fill('Пётр');
  await form.getByLabel('Фамилия').fill('Поздний');
  await form.getByLabel('Телефон').fill(person().phone);
  // коллега занимает место прямо перед отправкой формы
  await page.route('**/api/admin/bookings?*', async (route) => {
    expect((await adminBook(c.admins[1], c.startsAt, person('Быстрый', 'Клиент'))).status).toBe(200);
    await route.continue();
  });
  await form.getByRole('button', { name: 'Записать клиента' }).click();
  await expect(form.getByRole('alert')).toHaveText('Свободных мест на это время не осталось');
  await expect(form.getByLabel('Фамилия')).toHaveValue('Поздний'); // вводить заново не нужно
  await expect(form.locator(`option[value="${c.startsAt}"]`)).toHaveCount(0);
  await expect(box(page, 'Предстоящие записи')).toContainText('Быстрый Клиент');
});

test('[M6][N9] запись коллеги появляется на экране без перезагрузки', async ({ page, app }) => {
  const c = await team(app.url, 1);
  await loginUi(page, c.owner.phone, '/admin');
  await expect(page.getByText('Пока никто не записался.')).toBeVisible();
  await adminBook(c.admins[1], c.startsAt, person('Новый', 'Клиент'));
  await expect(box(page, 'Предстоящие записи')).toContainText('Новый Клиент', { timeout: 8000 });
  await expectToast(page, 'Новая запись: Новый Клиент');
});

test('[M4] устаревшее расписание не затирает правку коллеги', async ({ page, app }) => {
  const c = await team(app.url, 1);
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Расписание');
  await expect(box(page, 'Расписание')).toBeVisible();
  expect((await c.save({ hours: [15] })).status).toBe(200);
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'уже изменил другой администратор' })).toBeVisible();
  expect((await c.admin.get('/api/admin')).data.calendar.hours).toEqual([15]);
});

test('[M5] администратор двух календарей переключается между ними', async ({ page, app }) => {
  const own = await makeCalendar(app.url, {}, 'Мой салон');
  const shared = await makeCalendar(app.url, {}, 'Салон коллеги');
  await shared.admin.post('/api/admin/admins', own.owner);
  await loginUi(page, own.owner.phone, '/admin');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Мой салон');
  await page.getByLabel('Выбор календаря').selectOption({ label: 'Салон коллеги' });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Салон коллеги');
});

test('[M7] второй бизнес того же владельца: создать, настроить, переключиться, обновить страницу', async ({
  page,
  app,
}) => {
  const c = await makeCalendar(app.url, {}, 'Первый салон');
  await apiClient(app.url).book(c.slug, c.startsAt);
  await loginUi(page, c.owner.phone, '/admin');
  const picker = page.getByLabel('Выбор календаря');
  const name = page.getByLabel('Название нового бизнеса');
  await expect(picker.locator('option')).toHaveText(['Первый салон', '＋ Новый бизнес']);
  await picker.selectOption({ label: '＋ Новый бизнес' });
  await expect(name).toBeFocused();
  await expect(picker).toHaveValue(c.slug); // список не остаётся на пункте создания
  await page.getByRole('button', { name: 'Отмена' }).click();
  await expect(name).toBeHidden();
  await picker.selectOption({ label: '＋ Новый бизнес' });
  await page.getByLabel('Название нового бизнеса').fill('Второй салон');
  await page.getByRole('button', { name: 'Создать календарь' }).click();
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toHaveText('Второй салон');
  await page.getByRole('button', { name: 'Сохранить и получить ссылку' }).click();
  await expect(page.getByText('Пока никто не записался.')).toBeVisible();
  const second = await clientLink(page).getAttribute('href');
  expect(second).not.toContain(c.slug);
  await page.reload();
  await expect(title).toHaveText('Второй салон'); // выбор пережил обновление
  await page.getByLabel('Выбор календаря').selectOption({ label: 'Первый салон' });
  await expect(title).toHaveText('Первый салон');
  await expect(box(page, 'Предстоящие записи').locator('.row')).toHaveCount(1);
  await page.goto('/admin?calendar=chuzhoy');
  await expect(title).toHaveText('Первый салон'); // чужой календарь в адресе не ломает экран
});

test('[M7] новый бизнес: права, название и предел', async ({ app }) => {
  const c = await makeCalendar(app.url);
  const create = (session, businessName) => session.post('/api/admin/calendars', { businessName });
  expect((await create(apiClient(app.url), 'Х')).status).toBe(401);
  const client = apiClient(app.url);
  await client.book(c.slug, c.startsAt);
  expect((await create(client, 'Х')).status).toBe(403);
  for (const bad of ['', '  ', 'x'.repeat(61), 5]) expect((await create(c.admin, bad)).status).toBe(400);
  const results = await Promise.all(Array.from({ length: 25 }, (_, i) => create(c.admin, `Бизнес ${i}`)));
  expect(count(results, 200)).toBe(19); // вместе с первым ровно 20
  expect(count(results, 409)).toBe(6);
  expect((await c.admin.get('/api/admin')).data.calendars).toHaveLength(20);
});
