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

const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const HOURS = Array.from({ length: 24 }, (_, index) => index);
const hh = (hour) => `${String(hour).padStart(2, '0')}:00`;
const WEBHOOK = { delivered: 'доставлен', pending: 'в очереди', failed: 'не доставлен' };
const REFRESH_MS = 3000;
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
          await api(`/admin/schedule?calendar=${c.slug}`, 'PUT', {
            ...state,
            days: [...state.days],
            hours: [...state.hours],
            version: c.version,
          });
          await reload();
          scrollTo(0, 0);
        },
      ),
    );
  }
  draw();
  return section;
}

function shareSection(c) {
  const link = `${location.origin}/c/${c.slug}`;
  const input = h('input', { readOnly: true, value: link });
  const copy = h(
    'button',
    {
      type: 'button',
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(link);
          copy.textContent = 'Скопировано';
        } catch {
          input.select();
        }
      },
    },
    'Скопировать',
  );
  return h(
    'section',
    { className: 'share' },
    h('h2', {}, 'Ссылка для клиентов'),
    h('label', {}, 'Отправьте её клиентам', input),
    copy,
    ' ',
    h('a', { href: link, target: '_blank' }, 'Открыть'),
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

/**
Записи и свободные места обновляются сами: рядом могут работать другие администраторы и клиенты.
*/
function liveSections(c, initial) {
  const list = h('div');
  const select = h('select', { name: 'startsAt', required: true });
  const notice = h('p', { className: 'muted' });
  notice.setAttribute('role', 'status');
  let shown = '';
  const show = ({ bookings, slots }) => {
    const next = JSON.stringify([bookings, slots]);
    if (next === shown) return;
    shown = next;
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
  clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    if (!document.hidden) refresh().catch(() => {});
  }, REFRESH_MS);

  const bookingForm = form(
    [h('label', {}, 'Дата и время', select), ...nameFields(), phoneField()],
    'Записать клиента',
    async (d) => {
      notice.textContent = '';
      const element = select.form;
      try {
        await post(`/admin/bookings?calendar=${c.slug}`, { ...d, startsAt: Number(d.startsAt) });
      } finally {
        await refresh();
      } // и после отказа показываем свежие места
      element.reset();
      notice.textContent = `Готово: ${d.firstName} ${d.lastName}, ${when(Number(d.startsAt), c.timezone)}`;
    },
  );
  return [
    h('section', {}, h('h2', {}, 'Предстоящие записи'), list),
    h('section', {}, h('h2', {}, 'Записать клиента'), bookingForm, notice),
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
          }),
        ]
      : h('p', { className: 'muted' }, 'Состав администраторов меняет владелец.'),
  );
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
  const data = await api(`/admin?calendar=${slug}`);
  const { calendar: c, calendars, admins } = data;
  const reload = () => admin(me, c.slug);
  main.replaceChildren(
    h('h1', {}, c.title),
    calendars.length > 1
      ? h(
          'label',
          {},
          'Календарь',
          h(
            'select',
            { ariaLabel: 'Выбор календаря', onchange: (e) => admin(me, e.target.value) },
            calendars.map((x) => h('option', { value: x.slug, selected: x.slug === c.slug }, x.title)),
          ),
        )
      : '',
    ...(c.configured
      ? [shareSection(c), ...liveSections(c, data)]
      : [h('p', { className: 'muted' }, 'Проверьте расписание. После сохранения появится ссылка для клиентов.')]),
    scheduleSection(c, reload),
    adminsSection(c, admins, reload),
  );
}
