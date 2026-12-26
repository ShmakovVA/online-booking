import {
  apiClient,
  block,
  box,
  expect,
  expectToast,
  fillPerson,
  loginUi,
  logoutUi,
  makeStudio,
  openDay,
  openTab,
  person,
  test,
} from './helpers.js';

const count = (results, status) => results.filter((r) => r.status === status).length;

/** Бизнес и n приглашённых администраторов, каждый со своей сессией. */
async function team(url, n, room) {
  const c = await makeStudio(url, room);
  const admins = [c.admin];
  for (let i = 0; i < n; i++) {
    const p = person(`Админ${i + 1}`, 'Коллега');
    expect((await c.admin.post('/api/admin/admins', p)).status).toBe(200);
    const session = apiClient(url);
    expect((await session.post('/api/auth/login', { phone: p.phone, code: '0000' })).status).toBe(200);
    admins.push(session);
  }
  return { ...c, admins };
}

test.describe('API', () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'desktop', 'не зависит от браузера'));

  test('[M1][R2.4][UF-519] администратор бронирует для клиента, клиент видит бронь после входа', async ({ app }) => {
    const c = await team(app.url, 1);
    const p = person('Иван', 'Смирнов');
    expect((await c.adminBook(12, p, c.admins[1])).status).toBe(200);
    const [row] = await c.bookings();
    expect(row).toMatchObject({ firstName: 'Иван', phone: p.phone, createdBy: 'Админ1 Коллега', status: 'confirmed' });
    const client = apiClient(app.url);
    await client.post('/api/auth/login', { phone: p.phone, code: '0000' });
    expect((await client.get('/api/my/bookings')).data.bookings).toHaveLength(1);
    await expect.poll(() => app.receiver.forPhone(p.phone)[0]?.event.source).toBe('admin');
  });

  test('[M2][R2.6][UF-707] 5 администраторов одновременно вносят 40 броней на одно время: проходит одна', async ({
    app,
  }) => {
    const c = await team(app.url, 4);
    const res = await Promise.all(Array.from({ length: 40 }, (_, i) => c.adminBook(12, {}, c.admins[i % 5])));
    expect([count(res, 200), count(res, 409)]).toEqual([1, 39]);
  });

  test('[M2][R2.6][UF-708] администраторы и клиенты вместе: 60 броней на 6 часов, ровно 6', async ({ app }) => {
    const c = await team(app.url, 2);
    const res = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        i % 2
          ? c.adminBook(12 + (i % 6), {}, c.admins[i % 3])
          : apiClient(app.url).book(c.slug, c.slot(12 + ((i / 2) % 6))),
      ),
    );
    expect([count(res, 200), count(res, 409)]).toEqual([6, 54]);
    expect(await c.bookings()).toHaveLength(6);
  });

  test('[M3][A2][UF-710] разные бизнесы не мешают друг другу в одно и то же время', async ({ app }) => {
    const studios = await Promise.all(Array.from({ length: 6 }, () => makeStudio(app.url)));
    const p = person(); // один и тот же клиент у всех шести
    const res = await Promise.all(studios.map((c) => c.adminBook(12, p)));
    expect(count(res, 200)).toBe(6);
    for (const c of studios) expect(await c.bookings()).toHaveLength(1);
  });

  test('[M4][UF-410] одновременное сохранение зала: правки не теряются молча', async ({ app }) => {
    const c = await team(app.url, 3);
    const [room] = (await c.state()).rooms;
    const url = `/api/admin/rooms/${c.roomId}`;
    const res = await Promise.all(c.admins.map((a, i) => a.put(url, { ...room, price: i })));
    expect([count(res, 200), count(res, 409)]).toEqual([1, 3]);
    const winner = res.findIndex((r) => r.status === 200);
    expect((await c.state()).rooms[0]).toMatchObject({ price: winner, version: room.version + 1 });
    expect((await c.admin.put(url, { ...room, version: undefined })).status).toBe(409);
  });

  test('[M5][UF-308] права: владелец, администратор, доступ пропадает сразу', async ({ app }) => {
    const c = await team(app.url, 1);
    const [owner, helper] = c.admins;
    const { admins } = await c.state();
    expect(admins.map((a) => a.isOwner)).toEqual([true, false]);
    expect((await helper.post('/api/admin/admins', person())).status).toBe(403);
    expect((await helper.post(`/api/admin/admins/${admins[1].id}/remove`)).status).toBe(403);
    expect((await helper.put('/api/admin/business', { name: 'Х', timezone: 'UTC' })).status).toBe(403);
    expect((await owner.post(`/api/admin/admins/${admins[0].id}/remove`)).status).toBe(409);
    expect((await owner.post(`/api/admin/admins/${admins[1].id}/remove`)).status).toBe(200);
    expect((await helper.get('/api/admin')).status).toBe(403);
    expect((await c.adminBook(12, {}, helper)).status).toBe(403);
  });

  test('[M5][UF-309] телефон, внесённый администратором, не раскрывает и не подменяет имя владельца', async ({
    app,
  }) => {
    const c = await makeStudio(app.url);
    const register = async (p) => {
      const session = apiClient(app.url);
      await session.post('/api/auth/register', { ...p, businessName: 'Своё', code: '0000' });
      return session;
    };
    const real = person('Настоящее', 'Имя');
    await register(real);
    await c.admin.post('/api/admin/admins', { ...real, firstName: 'Другое' });
    expect((await c.state()).admins[1].firstName).toBe('Другое');
    const login = apiClient(app.url);
    await login.post('/api/auth/login', { phone: real.phone, code: '0000' });
    expect((await login.get('/api/me')).data.user.firstName).toBe('Настоящее');
    const invited = person('Опечатка', 'Админа');
    await c.adminBook(12, invited);
    const self = await register({ ...invited, firstName: 'Верное' });
    expect((await self.get('/api/me')).data.user.firstName).toBe('Верное');
  });

  test('[M1][UF-518] бронь администратором проверяет данные и расписание', async ({ app }) => {
    const c = await makeStudio(app.url);
    expect((await c.adminBook(12, { phone: '1' })).status).toBe(400);
    expect((await c.adminBook(12, { lastName: '' })).status).toBe(400);
    expect((await c.adminBook(12.1)).status).toBe(400);
    expect((await c.adminBook(8)).status).toBe(409);
  });
});

test('[M1][M5][UF-305] владелец добавляет администратора, тот входит и бронирует', async ({ page, app }) => {
  const c = await makeStudio(app.url, {}, 'Общая студия');
  const helper = person('Елена', 'Орлова');
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Бизнес');
  const admins = box(page, 'Администраторы');
  await fillPerson(admins, helper);
  await admins.getByRole('button', { name: 'Добавить администратора' }).click();
  await expect(admins.locator('.row')).toHaveCount(2);
  await logoutUi(page);
  await expect(box(page, 'Создать бизнес')).toBeVisible();

  await loginUi(page, helper.phone, '/admin');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Общая студия');
  await openDay(page, c.date);
  await page.getByRole('button', { name: 'Забронировать' }).click();
  const form = page.getByRole('dialog');
  await fillPerson(form, person('Иван', 'Смирнов'));
  await form.getByRole('button', { name: 'Забронировать' }).click();
  await expectToast(page, 'Забронировано. Иван Смирнов');
  await block(page, 'Иван Смирнов').click();
  await expect(form).toContainText('Создал: Елена Орлова');
  await form.getByRole('button', { name: 'Закрыть' }).click();
  await openTab(page, 'Бизнес');
  await expect(page.getByText('Состав администраторов меняет владелец.')).toBeVisible();
});

test('[M2][UF-522] два администратора с открытыми экранами: второй получает отказ и свежее расписание', async ({
  page,
  app,
}) => {
  const c = await team(app.url, 1);
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await page.getByRole('button', { name: 'Зал 1, 12:00, свободно' }).click();
  const form = page.getByRole('dialog');
  await fillPerson(form, person('Пётр', 'Поздний'));
  await expect(form.locator('.total')).toBeVisible();
  // коллега занимает время прямо перед отправкой формы
  await page.route('**/api/admin/bookings?*', async (route) => {
    expect((await c.adminBook(12, person('Быстрый', 'Клиент'), c.admins[1])).status).toBe(200);
    await route.continue();
  });
  await form.getByRole('button', { name: 'Забронировать' }).click();
  await expect(page.getByRole('alert')).toHaveText('Это время уже занято, выберите другое');
  await expect(form.getByLabel('Фамилия')).toHaveValue('Поздний'); // вводить заново не нужно
  await form.getByRole('button', { name: 'Закрыть' }).click();
  await expect(block(page, 'Быстрый Клиент')).toBeVisible();
});

test('[M6][N9][UF-520] бронь коллеги появляется на экране без перезагрузки', async ({ page, app }) => {
  const c = await team(app.url, 1);
  await loginUi(page, c.owner.phone, '/admin');
  await openDay(page, c.date);
  await c.adminBook(12, person('Новый', 'Клиент'), c.admins[1]);
  await expect(block(page, 'Новый Клиент')).toBeVisible({ timeout: 8000 });
  await expectToast(page, 'Новая бронь: Зал 1, Новый Клиент');
});

test('[M4][UF-411] устаревшая форма зала не затирает правку коллеги', async ({ page, app }) => {
  const c = await team(app.url, 1);
  await loginUi(page, c.owner.phone, '/admin');
  await openTab(page, 'Залы');
  expect((await c.saveRoom({ price: 5555 })).status).toBe(200);
  await page.getByRole('button', { name: 'Изменить: Зал 1' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'уже изменил другой администратор' })).toBeVisible();
  expect((await c.state()).rooms[0].price).toBe(5555);
});

test('[M5][UF-310] администратор двух бизнесов переключается между ними', async ({ page, app }) => {
  const own = await makeStudio(app.url, {}, 'Моя студия');
  const shared = await makeStudio(app.url, {}, 'Студия коллеги');
  await shared.admin.post('/api/admin/admins', own.owner);
  await loginUi(page, own.owner.phone, '/admin');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Моя студия');
  await page.getByLabel('Выбор бизнеса').selectOption({ label: 'Студия коллеги' });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Студия коллеги');
});

test('[M7][UF-302] второй бизнес того же владельца: создать, настроить, переключиться, обновить страницу', async ({
  page,
  app,
}) => {
  const c = await makeStudio(app.url, {}, 'Первая студия');
  await loginUi(page, c.owner.phone, '/admin');
  const picker = page.getByLabel('Выбор бизнеса');
  const name = page.getByLabel('Название нового бизнеса');
  await expect(picker.locator('option')).toHaveText(['Первая студия', '＋ Новый бизнес']);
  await picker.selectOption({ label: '＋ Новый бизнес' });
  await expect(name).toBeFocused();
  await expect(picker).toHaveValue(c.slug); // список не остаётся на пункте создания
  await page.getByRole('button', { name: 'Отмена' }).click();
  await expect(name).toBeHidden();
  await picker.selectOption({ label: '＋ Новый бизнес' });
  await name.fill('Вторая студия');
  await page.getByRole('button', { name: 'Создать бизнес' }).click();
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toHaveText('Вторая студия');
  await page.getByRole('button', { name: 'Создать', exact: true }).click();
  const link = page.locator('.share a');
  await expect(link).toBeVisible();
  await expect(link).not.toHaveAttribute('href', new RegExp(c.slug));
  await page.reload();
  await expect(title).toHaveText('Вторая студия'); // выбор пережил обновление
  await page.getByLabel('Выбор бизнеса').selectOption({ label: 'Первая студия' });
  await expect(link).toHaveAttribute('href', new RegExp(c.slug));
  await page.goto('/admin?business=chuzhoy');
  await expect(title).toHaveText('Первая студия'); // чужой бизнес в адресе не ломает экран
});

test('[M7][UF-304] новый бизнес: права, название и предел', async ({ app }) => {
  const c = await makeStudio(app.url);
  const create = (session, name) => session.post('/api/admin/businesses', { name });
  expect((await create(apiClient(app.url), 'Х')).status).toBe(401);
  const client = apiClient(app.url);
  await client.book(c.slug, c.slot(12));
  expect((await create(client, 'Х')).status).toBe(403);
  for (const bad of ['', '  ', 'x'.repeat(61), 5]) expect((await create(c.admin, bad)).status).toBe(400);
  const results = await Promise.all(Array.from({ length: 25 }, (_, i) => create(c.admin, `Бизнес ${i}`)));
  expect(count(results, 200)).toBe(19); // вместе с первым ровно 20
  expect(count(results, 409)).toBe(6);
  expect((await c.admin.get('/api/admin')).data.businesses).toHaveLength(20);
});
