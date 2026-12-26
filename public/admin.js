import {
  api,
  browserTz,
  choice,
  confirmPhone,
  field,
  form,
  formatPhone,
  googleGate,
  h,
  loginBox,
  main,
  nameFields,
  phoneField,
  post,
} from './dom.js';
import { integrationPanel } from './integration.js';
import { showBusiness } from './nav.js';
import { planner } from './planner.js';
import { reportPanel } from './report.js';
import { firstRoom, roomsPanel } from './rooms.js';
import { tabbed } from './tabs.js';
import { toast, toastError } from './toast.js';

let onHistory;
let shownSlug = '';

export function home(me, phone) {
  const gate = googleGate(me);
  const box = h('section');
  const start = (data) =>
    box.replaceChildren(
      h('h2', {}, 'Создать бизнес'),
      form(
        [
          ...nameFields(data),
          phoneField(data),
          field('Название бизнеса', {
            name: 'businessName',
            required: true,
            maxLength: 60,
            value: data?.businessName ?? '',
          }),
        ],
        'Продолжить',
        (d) =>
          confirmPhone(
            box,
            d,
            async (x) => {
              await post('/auth/register', { ...x, timezone: browserTz() });
              location.assign('/admin');
            },
            () => start(d),
          ),
      ),
    );
  start({ ...me.user, ...(phone && { phone }) });
  const register = (number) => {
    start({ phone: number });
    box.querySelector('input').focus();
  };
  const login = loginBox(me, ({ isAdmin }) => location.assign(isAdmin ? '/admin' : '/my'), register);
  // Кто уже входил с этим аккаунтом Google, видит вход первым, с подставленным номером.
  const forms = me.google.phone && !phone ? [login, box] : [box, login];
  main.replaceChildren(
    h('h1', {}, 'Аренда залов без звонков'),
    h(
      'p',
      { className: 'muted' },
      'Добавьте залы и цены, отправьте клиентам ссылку. Цену и пересечения сервис считает сам.',
    ),
    gate || h('div', { className: 'columns' }, forms),
  );
}

function adminsSection(c, admins, reload) {
  return h(
    'section',
    {},
    h('h2', {}, 'Администраторы'),
    admins.map((a) =>
      h(
        'div',
        { className: 'row' },
        h(
          'div',
          {},
          `${a.firstName} ${a.lastName}`,
          h('div', { className: 'muted' }, `${formatPhone(a.phone)}${a.isOwner ? ', владелец' : ''}`),
        ),
        c.isOwner &&
          !a.isOwner &&
          h(
            'button',
            {
              type: 'button',
              className: 'plain small',
              onclick: async () => {
                if (!confirm(`Закрыть доступ: ${a.firstName} ${a.lastName}?`)) return;
                try {
                  await post(`/admin/admins/${a.id}/remove?business=${c.slug}`);
                  await reload();
                  toast(`Доступ закрыт: ${a.firstName} ${a.lastName}`);
                } catch (error) {
                  toastError(error);
                }
              },
            },
            'Удалить',
          ),
      ),
    ),
    c.isOwner
      ? [
          h('p', { className: 'muted' }, 'Коллега войдёт по своему телефону и сможет вести этот бизнес вместе с вами.'),
          form([...nameFields(), phoneField()], 'Добавить администратора', async (d) => {
            await post(`/admin/admins?business=${c.slug}`, d);
            await reload();
            toast(`Администратор добавлен: ${d.firstName} ${d.lastName}`);
          }),
        ]
      : h('p', { className: 'muted' }, 'Состав администраторов меняет владелец.'),
  );
}

function settingsSection(b, reload) {
  if (!b.isOwner) return '';
  const zones = [...new Set([b.timezone, ...Intl.supportedValuesOf('timeZone')])];
  return h(
    'section',
    {},
    h('h2', {}, 'Бизнес'),
    form(
      [
        field('Название', { name: 'name', required: true, maxLength: 60, value: b.name }),
        choice(
          'Часовой пояс',
          { name: 'timezone' },
          zones.map((z) => [z, z]),
          b.timezone,
        ),
      ],
      'Сохранить',
      async (d) => {
        await api(`/admin/business?business=${b.slug}`, 'PUT', d);
        await reload();
        toast('Бизнес сохранён');
      },
    ),
  );
}

/** Название бизнеса, выбор и создание нового: всё в одном списке, он лежит в шапке. */
function headingSection(me, list, current) {
  const nameField = field('Название нового бизнеса', { name: 'name', required: true, maxLength: 60 });
  const creation = h(
    'section',
    { hidden: true, className: 'narrow' },
    h('h2', {}, 'Новый бизнес'),
    form([nameField], 'Создать бизнес', async ({ name }) => {
      const { slug } = await post('/admin/businesses', { name, timezone: browserTz() });
      await openBusiness(me, slug);
      toast(`Бизнес «${name}» создан. Осталось добавить зал`);
    }),
  );
  const select = h(
    'select',
    { ariaLabel: 'Выбор бизнеса' },
    list.map((x) => h('option', { value: x.slug, selected: x.slug === current.slug }, x.name)),
    h('option', { value: '' }, '＋ Новый бизнес'),
  );
  select.addEventListener('change', () => {
    if (select.value) {
      return openBusiness(me, select.value).catch((error) => {
        select.value = current.slug; // не открылся: всё остаётся на прежнем бизнесе
        history.back();
        toastError(error);
      });
    }
    select.value = current.slug; // «Новый бизнес» не бизнес: в списке остаётся открытый
    creation.hidden = false;
    nameField.querySelector('input').focus();
  });
  const cancel = () => {
    creation.hidden = true;
    select.focus();
  };
  creation.append(h('button', { type: 'button', className: 'link', onclick: cancel }, 'Отмена'));
  showBusiness(current.name, select);
  // Название видно в шапке, поэтому заголовок остаётся только для программ экранного доступа.
  return [h('h1', { className: 'unseen' }, current.name), creation];
}

/** «Назад» и «Вперёд» возвращают прежний бизнес, а переходы между разделами экран не перерисовывают. */
function followHistory(me) {
  removeEventListener('popstate', onHistory);
  onHistory = () => {
    const wanted = new URLSearchParams(location.search).get('business') ?? '';
    if (wanted !== shownSlug) admin(me, wanted);
  };
  shownSlug = new URLSearchParams(location.search).get('business') ?? '';
  addEventListener('popstate', onHistory);
}

/** Выбранный бизнес хранится в адресе, чтобы пережить обновление страницы. */
function openBusiness(me, slug) {
  history.pushState(null, '', `/admin?business=${slug}${location.hash}`); // открытый раздел остаётся
  return admin(me, slug);
}

let request = 0;

export async function admin(me, slug = '') {
  if (!me.user) {
    return main.replaceChildren(
      loginBox(
        me,
        () => location.reload(),
        (number) => home(me, number),
      ),
    );
  }
  if (!me.isAdmin) return home(me);
  let data;
  const current = ++request;
  main.ariaBusy = 'true'; // данные прежнего бизнеса гаснут, пока грузится новый
  try {
    data = await api(`/admin?business=${slug}`);
  } catch (error) {
    if (current !== request) return;
    if (!slug || error.status !== 403) throw error;
    return openBusiness(me, ''); // ссылка на бизнес, к которому доступа больше нет
  } finally {
    if (current === request) main.ariaBusy = null;
  }
  if (current !== request) return; // уже выбрали другой бизнес
  followHistory(me);
  const { business: b, businesses, rooms, admins, day } = data;
  const reload = () => admin(me, b.slug);
  const heading = headingSection(me, businesses, b);
  if (rooms.length === 0) {
    const hint = h(
      'p',
      { className: 'muted' },
      'Проверьте часы и цену. После создания зала заработает ссылка для клиентов.',
    );
    const done = async (message) => {
      history.replaceState(null, '', location.pathname + location.search); // готов календарь, его и открываем
      await reload();
      scrollTo(0, 0);
      toast(message);
    };
    return main.replaceChildren(...heading, hint, firstRoom(b, done));
  }
  const badge = h('span', { className: 'badge' });
  const calendar = planner(b, rooms, day, badge);
  const report = reportPanel(b, day.today);
  const link = integrationPanel(b, calendar.known, calendar.refresh);
  const onOpen = { report: report.load, link: link.load };
  const [switcher, panels] = tabbed(
    'Разделы бизнеса',
    [
      { id: 'calendar', title: 'Календарь', badge, content: calendar.content },
      { id: 'rooms', title: 'Залы', content: roomsPanel(b, data, reload) },
      { id: 'report', title: 'Отчёт', content: report.content },
      { id: 'link', title: 'Связь', content: link.content },
      { id: 'team', title: 'Бизнес', content: [settingsSection(b, reload), adminsSection(b, admins, reload)] },
    ],
    (id) => onOpen[id]?.(),
  );
  main.replaceChildren(switcher, ...heading, ...panels);
}
