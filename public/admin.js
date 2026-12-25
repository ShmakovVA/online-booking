import {
  api,
  browserTz,
  chips,
  confirmPhone,
  field,
  form,
  googleGate,
  h,
  keepFocus,
  loginBox,
  main,
  nameFields,
  phoneField,
  post,
  when,
} from './dom.js';
import { tabbed } from './tabs.js';
import { copyWhenReady, toast } from './toast.js';

const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const HOURS = Array.from({ length: 24 }, (_, index) => index);
const hh = (hour) => `${String(hour).padStart(2, '0')}:00`;
const WEBHOOK = { delivered: 'доставлен', pending: 'в очереди', failed: 'не доставлен' };
/** Пока человек работает, экран обновляется часто, а забытая вкладка почти не тратит ресурсы. */
const REFRESH_MS = 3000;
const IDLE_REFRESH_MS = 20_000;
const IDLE_AFTER_MS = 60_000;
let lastActive = Date.now();
for (const event of ['pointerdown', 'keydown', 'visibilitychange']) {
  document.addEventListener(event, () => {
    lastActive = Date.now();
  });
}
let refreshTimer;

export function home(me, phone) {
  const gate = googleGate(me);
  const box = h('section');
  const start = (data) =>
    box.replaceChildren(
      h('h2', {}, 'Создать календарь'),
      form(
        [
          ...nameFields(data),
          phoneField(data),
          field('Название бизнеса (необязательно)', {
            name: 'businessName',
            maxLength: 100,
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
    h('h1', {}, 'Онлайн-запись для вашего бизнеса'),
    h('p', { className: 'muted' }, 'Зарегистрируйтесь, отметьте рабочее время и отправьте клиентам ссылку.'),
    ...(gate ? [gate] : forms),
  );
}

function scheduleSection(c, reload) {
  const section = h('section');
  const state = c.configured
    ? {
        days: new Set(c.days),
        hours: new Set(c.hours),
        format: c.format,
        capacity: c.format === 'group' ? c.capacity : 10,
        timezone: c.timezone,
      }
    : {
        days: new Set([1, 2, 3, 4, 5]),
        hours: new Set([10, 11, 12, 13, 14, 15, 16, 17, 18]),
        format: 'individual',
        capacity: 10,
        timezone: c.timezone,
      };
  const redraw = () => keepFocus(draw);
  const toggle = (set) => (v) => {
    if (!set.delete(v)) set.add(v);
    redraw();
  };
  const zones = [...new Set([state.timezone, ...Intl.supportedValuesOf('timeZone')])];
  function draw() {
    section.replaceChildren(
      h('h2', {}, 'Расписание'),
      form(
        [
          h('div', { className: 'muted' }, 'Рабочие дни'),
          chips(
            'Рабочие дни',
            DAYS.map((label, index) => ({ value: index + 1, label })),
            (v) => state.days.has(v),
            toggle(state.days),
          ),
          h('div', { className: 'muted' }, 'Время начала записи (длительность 60 минут)'),
          chips(
            'Время начала',
            HOURS.map((v) => ({ value: v, label: hh(v) })),
            (v) => state.hours.has(v),
            toggle(state.hours),
          ),
          h('div', { className: 'muted' }, 'Формат'),
          chips(
            'Формат',
            [
              { value: 'individual', label: 'Индивидуальный' },
              { value: 'group', label: 'Групповой' },
            ],
            (v) => state.format === v,
            (v) => {
              state.format = v;
              redraw();
            },
          ),
          state.format === 'group' &&
            field('Максимум участников', {
              type: 'number',
              min: 2,
              max: 1000,
              required: true,
              value: state.capacity,
              oninput: (e) => {
                state.capacity = Number(e.target.value);
              },
            }),
          h(
            'label',
            {},
            'Часовой пояс',
            h(
              'select',
              {
                onchange: (e) => {
                  state.timezone = e.target.value;
                },
              },
              zones.map((z) => h('option', { value: z, selected: z === state.timezone }, z)),
            ),
          ),
        ].filter(Boolean),
        c.configured ? 'Сохранить' : 'Сохранить и получить ссылку',
        async () => {
          const saving = api(`/admin/schedule?calendar=${c.slug}`, 'PUT', {
            ...state,
            days: [...state.days],
            hours: [...state.hours],
            version: c.version,
          });
          // Ссылка начинает работать после первого сохранения, тогда же и копируем её.
          const copying = !c.configured && copyWhenReady(clientLink(c), saving);
          await saving;
          const isCopied = await copying;
          await reload();
          scrollTo(0, 0);
          if (c.configured) toast('Расписание сохранено');
          else toast(`Календарь готов. Ссылка для клиентов ${isCopied ? 'скопирована' : 'в разделе «Записи»'}`);
        },
      ),
    );
  }
  draw();
  return section;
}

const clientLink = (c) => `${location.origin}/c/${c.slug}`;

function shareSection(c) {
  const link = clientLink(c);
  const copy = async () => {
    const isCopied = await copyWhenReady(link);
    toast(isCopied ? 'Ссылка для клиентов скопирована' : 'Не получилось скопировать. Нажмите на ссылку и удерживайте');
  };
  return h(
    'section',
    { className: 'share' },
    h(
      'div',
      {},
      h('h2', {}, 'Ссылка для клиентов'),
      h('a', { href: link, target: '_blank' }, link.replace(/^https?:\/\//, '')),
    ),
    h('button', { type: 'button', className: 'plain small', onclick: copy }, 'Скопировать'),
  );
}

function bookingRow(b, c, refresh) {
  const result = b.webhookResult ? ` (${b.webhookResult})` : '';
  const status = h('div', { className: 'muted' }, `Webhook: ${WEBHOOK[b.webhookStatus]}${result}`);
  return h(
    'div',
    { className: 'row' },
    h(
      'div',
      {},
      h('div', {}, when(b.startsAt, c.timezone)),
      h('div', { className: 'muted' }, `${b.firstName} ${b.lastName}, ${b.phone}`),
      h('div', { className: 'muted' }, b.createdBy ? `Записал администратор: ${b.createdBy}` : 'Клиент записался сам'),
      status,
    ),
    b.startsAt > Date.now() &&
      h(
        'button',
        {
          type: 'button',
          className: 'plain',
          onclick: async (e) => {
            if (!confirm('Отменить запись клиента?')) return;
            e.target.disabled = true;
            try {
              await post(`/admin/bookings/${b.id}/cancel?calendar=${c.slug}`);
              await refresh();
              toast(`Запись отменена: ${b.firstName} ${b.lastName}`);
            } catch (error) {
              status.textContent = error.message;
              e.target.disabled = false;
            }
          },
        },
        'Отменить',
      ),
  );
}

/** Записи и свободные места обновляются сами: рядом могут работать другие администраторы и клиенты. */
function liveSections(c, initial, badge) {
  const list = h('div');
  const select = h('select', { name: 'startsAt', required: true });
  let shown = '';
  let known = new Set(initial.bookings.map((b) => b.id));
  const show = ({ bookings, slots }) => {
    const next = JSON.stringify([bookings, slots]);
    if (next === shown) return;
    shown = next;
    // О записях клиентов и коллег сообщаем, о своих администратор и так знает.
    for (const b of bookings.filter(({ id }) => !known.has(id))) {
      toast(`Новая запись: ${b.firstName} ${b.lastName}, ${when(b.startsAt, c.timezone)}`);
    }
    known = new Set(bookings.map((b) => b.id));
    badge.textContent = bookings.length > 0 ? String(bookings.length) : '';
    list.replaceChildren(
      ...(bookings.length > 0
        ? bookings.map((b) => bookingRow(b, c, refresh))
        : [h('p', { className: 'muted' }, 'Пока никто не записался.')]),
    );
    const chosen = select.value;
    select.replaceChildren(
      ...slots
        .filter((s) => s.free)
        .map((s) =>
          h(
            'option',
            { value: s.startsAt },
            when(s.startsAt, c.timezone) + (c.format === 'group' ? ` (мест: ${s.free})` : ''),
          ),
        ),
    );
    if ([...select.options].some((o) => o.value === chosen)) select.value = chosen;
  };
  async function refresh() {
    show(await api(`/admin?calendar=${c.slug}`));
  }
  show(initial);
  let refreshedAt = Date.now();
  clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    const isIdle = Date.now() - lastActive > IDLE_AFTER_MS;
    if (document.hidden || (isIdle && Date.now() - refreshedAt < IDLE_REFRESH_MS)) return;
    refreshedAt = Date.now();
    refresh().catch(() => {});
  }, REFRESH_MS);

  const bookingForm = form(
    [h('label', {}, 'Дата и время', select), ...nameFields(), phoneField()],
    'Записать клиента',
    async (d) => {
      const element = select.form;
      try {
        const { bookingId } = await post(`/admin/bookings?calendar=${c.slug}`, {
          ...d,
          startsAt: Number(d.startsAt),
        });
        known.add(bookingId);
      } finally {
        await refresh();
      } // и после отказа показываем свежие места
      element.reset();
      toast(`Клиент записан: ${d.firstName} ${d.lastName}, ${when(Number(d.startsAt), c.timezone)}`);
    },
  );
  return [
    h('section', {}, h('h2', {}, 'Предстоящие записи'), list),
    shareSection(c),
    h('section', {}, h('h2', {}, 'Записать клиента'), bookingForm),
  ];
}

function adminsSection(c, admins, reload) {
  const error = h('p', { className: 'error' });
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
          h('div', { className: 'muted' }, `${a.phone}${a.isOwner ? ', владелец' : ''}`),
        ),
        c.isOwner &&
          !a.isOwner &&
          h(
            'button',
            {
              type: 'button',
              className: 'plain',
              onclick: async () => {
                if (!confirm(`Закрыть доступ: ${a.firstName} ${a.lastName}?`)) return;
                try {
                  await post(`/admin/admins/${a.id}/remove?calendar=${c.slug}`);
                  await reload();
                  toast(`Доступ закрыт: ${a.firstName} ${a.lastName}`);
                } catch (error_) {
                  error.textContent = error_.message;
                }
              },
            },
            'Удалить',
          ),
      ),
    ),
    error,
    c.isOwner
      ? [
          h(
            'p',
            { className: 'muted' },
            'Коллега войдёт по своему телефону и сможет вести этот календарь вместе с вами.',
          ),
          form([...nameFields(), phoneField()], 'Добавить администратора', async (d) => {
            await post(`/admin/admins?calendar=${c.slug}`, d);
            await reload();
            toast(`Администратор добавлен: ${d.firstName} ${d.lastName}`);
          }),
        ]
      : h('p', { className: 'muted' }, 'Состав администраторов меняет владелец.'),
  );
}

/** Название бизнеса, выбор календаря и создание нового. */
function headingSection(me, calendars, current) {
  const nameField = field('Название нового бизнеса', { name: 'businessName', required: true, maxLength: 60 });
  const creation = h(
    'section',
    { hidden: true },
    h('h2', {}, 'Новый календарь'),
    form([nameField], 'Создать календарь', async ({ businessName }) => {
      const { slug } = await post('/admin/calendars', { businessName, timezone: browserTz() });
      await openCalendar(me, slug);
      toast(`Календарь «${businessName}» создан. Осталось сохранить расписание`);
    }),
  );
  const select = h(
    'select',
    { className: 'business', ariaLabel: 'Выбор календаря' },
    calendars.map((x) => h('option', { value: x.slug, selected: x.slug === current.slug }, x.title)),
    h('option', { value: '' }, '＋ Новый бизнес'),
  );
  select.addEventListener('change', () => {
    if (select.value) return openCalendar(me, select.value);
    select.value = current.slug; // «Новый бизнес» не календарь: в списке остаётся открытый
    creation.hidden = false;
    nameField.querySelector('input').focus();
  });
  const cancel = () => {
    creation.hidden = true;
    select.focus();
  };
  creation.append(h('button', { type: 'button', className: 'link', onclick: cancel }, 'Отмена'));
  // Название видно в самом списке, поэтому заголовок остаётся только для программ экранного доступа.
  return [h('h1', { className: 'unseen' }, current.title), select, creation];
}

/** Выбранный календарь хранится в адресе, чтобы пережить обновление страницы. */
function openCalendar(me, slug) {
  history.pushState(null, '', `/admin?calendar=${slug}`);
  return admin(me, slug);
}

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
  try {
    data = await api(`/admin?calendar=${slug}`);
  } catch (error) {
    if (!slug || error.status !== 403) throw error;
    return openCalendar(me, ''); // ссылка на календарь, к которому доступа больше нет
  }
  const { calendar: c, calendars, admins } = data;
  const reload = () => admin(me, c.slug);
  const heading = headingSection(me, calendars, c);
  const schedule = scheduleSection(c, reload);
  if (!c.configured) {
    const hint = h('p', { className: 'muted' }, 'Проверьте расписание. После сохранения появится ссылка для клиентов.');
    return main.replaceChildren(...heading, hint, schedule);
  }
  const badge = h('span', { className: 'badge' });
  const [switcher, panels] = tabbed('Разделы календаря', [
    { id: 'bookings', title: 'Записи', badge, content: liveSections(c, data, badge) },
    { id: 'schedule', title: 'Расписание', content: [schedule] },
    { id: 'team', title: 'Команда', content: [adminsSection(c, admins, reload)] },
  ]);
  main.replaceChildren(switcher, ...heading, ...panels);
}
