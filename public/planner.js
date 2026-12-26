import {
  api,
  choice,
  field,
  form,
  h,
  hoursText,
  money,
  nameFields,
  openDialog,
  phoneField,
  post,
  span,
  time,
  when,
} from './dom.js';
import { priceBox } from './price.js';
import { addDays, localTime, momentOf, STEP_MIN, STEP_MS } from './time.js';
import { copyWhenReady, toast } from './toast.js';

/** Пока человек работает, экран обновляется часто, а забытая вкладка почти не тратит ресурсы. */
const REFRESH_MS = 3000;
const IDLE_REFRESH_MS = 20_000;
const IDLE_AFTER_MS = 60_000;
const DAY_MIN = 1440;
let lastActive = Date.now();
for (const event of ['pointerdown', 'keydown', 'visibilitychange']) {
  document.addEventListener(event, () => {
    lastActive = Date.now();
  });
}
let refreshTimer;

/** Отбор по адресу выключен. Пустая строка занята: это залы без адреса. */
const ALL = '*';
const STATUS = {
  new: 'ждёт подтверждения',
  confirmed: 'подтверждена',
  completed: 'завершена',
  no_show: 'неявка',
  cancelled: 'отменена',
};
const PAYMENT = [
  ['unpaid', 'не оплачено'],
  ['paid', 'оплачено'],
  ['refunded', 'возврат'],
];
const SOURCE = { client: 'клиент сам', admin: 'администратор', api: 'внешняя система' };

const times = (from, to) =>
  Array.from({ length: (to - from) / STEP_MIN + 1 }, (_, i) => from + i * STEP_MIN).map((minute) => [
    String(minute),
    `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`,
  ]);

/**
 * Зал, дата, начало, длительность и живая цена. Общая часть создания и переноса.
 * @param {any} b бизнес
 * @param {any[]} rooms
 * @param {{ roomId?: number, date: string, minute?: number, minutes?: number, except?: number }} initial
 * @param {() => string} promo
 */
function timeFields(b, rooms, initial, promo = () => '') {
  const chosen = { roomId: rooms[0].id, minute: DAY_MIN / 2, ...initial };
  const price = h('div', { ariaLive: 'polite' });
  let quote = null;
  let request = 0;
  const onchange = () => update();
  const room = choice(
    'Зал',
    { name: 'roomId', onchange },
    rooms.map((r) => [String(r.id), r.name]),
    String(chosen.roomId),
  );
  const date = field('Дата', { type: 'date', name: 'date', required: true, value: chosen.date, onchange });
  const start = choice('Начало', { name: 'minute', onchange }, times(0, DAY_MIN - STEP_MIN), String(chosen.minute));
  const lengths = Array.from({ length: DAY_MIN / STEP_MIN }, (_, i) => (i + 1) * STEP_MIN);
  const least = rooms.find((r) => r.id === chosen.roomId)?.minMinutes ?? 60;
  const length = choice(
    'Длительность',
    { name: 'minutes', onchange },
    lengths.map((m) => [String(m), hoursText(m)]),
    String(chosen.minutes ?? least),
  );
  const get = (label) => label.querySelector('input, select').value;
  const value = () => ({
    roomId: Number(get(room)),
    startsAt: get(date) ? momentOf(get(date), Number(get(start)), b.timezone) : null,
    minutes: Number(get(length)),
  });
  async function update() {
    const current = ++request;
    const v = value();
    quote = null;
    if (!v.startsAt) return price.replaceChildren(h('p', { className: 'error' }, 'Такого времени в этот день нет'));
    const query = new URLSearchParams({
      business: b.slug,
      room: String(v.roomId),
      startsAt: String(v.startsAt),
      minutes: String(v.minutes),
      except: String(chosen.except ?? 0),
      promo: promo(),
    });
    try {
      const next = await api(`/admin/quote?${query}`);
      if (current !== request) return; // пока считали, поля изменились
      quote = next;
      price.replaceChildren(priceBox(next, b.timezone));
    } catch (error) {
      if (current === request) price.replaceChildren(h('p', { className: 'error' }, error.message));
    }
  }
  update();
  return {
    nodes: [room, h('div', { className: 'pair' }, date, start), length],
    price,
    value,
    update,
    quote: () => quote,
  };
}

/** Окно новой брони. */
function openCreate(b, rooms, initial, refresh) {
  const promo = field('Промокод (необязательно)', { name: 'promo', maxLength: 30, autocomplete: 'off' });
  const slot = timeFields(b, rooms, initial, () => promo.querySelector('input').value);
  promo.addEventListener('change', slot.update);
  const dialog = openDialog(
    'Новая бронь',
    form(
      [
        ...slot.nodes,
        ...nameFields(),
        phoneField(),
        promo,
        field('Сколько недель подряд повторять', { type: 'number', name: 'repeat', min: 1, max: 52, value: 1 }),
        field('Комментарий (необязательно)', { name: 'comment', maxLength: 500 }),
        slot.price,
      ],
      'Забронировать',
      async (d) => {
        const repeat = Number(d.repeat);
        const expectedTotal = repeat === 1 ? slot.quote()?.total : undefined;
        try {
          const { bookingIds, total } = await post(`/admin/bookings?business=${b.slug}`, {
            ...d,
            ...slot.value(),
            repeat,
            expectedTotal,
          });
          dialog.close();
          const count = bookingIds.length > 1 ? `Создано броней: ${bookingIds.length}` : 'Забронировано';
          toast(`${count}. ${d.firstName} ${d.lastName}, ${money(total)}`);
        } finally {
          await refresh(); // и после отказа на экране свежее расписание
        }
      },
    ),
  );
}

/** Окно брони: сведения, статус, оплата, перенос и отмена. */
function openBooking(b, rooms, item, refresh) {
  const error = h('p', { className: 'error' });
  error.setAttribute('role', 'alert');
  const url = (action) => `/admin/bookings/${item.id}/${action}?business=${b.slug}`;
  const run = (action, body, done) => async () => {
    error.textContent = '';
    try {
      await post(url(action), body);
      dialog.close();
      toast(done);
    } catch (error_) {
      error.textContent = error_.message;
    }
    await refresh();
  };
  const { version } = item;
  const button = (text, onclick) => h('button', { type: 'button', className: 'plain small', onclick }, text);
  const status = (text, value, done) => button(text, run('status', { status: value, version }, done));
  const hasStarted = item.startsAt <= Date.now();
  const isActive = ['new', 'confirmed'].includes(item.status);
  const askCancel = (text, body, done) => () => confirm(text) && run('cancel', body, done)();

  const showMove = () => {
    const local = localTime(item.startsAt, b.timezone);
    const slot = timeFields(b, rooms, {
      roomId: item.roomId,
      date: local.date,
      minute: local.minute,
      minutes: (item.endsAt - item.startsAt) / 60_000,
      except: item.id,
    });
    actions.replaceChildren(
      form([...slot.nodes, slot.price], 'Перенести', async () => {
        await post(url('move'), { ...slot.value(), version, expectedTotal: slot.quote()?.total });
        dialog.close();
        toast('Бронь перенесена');
        await refresh();
      }),
    );
  };
  const actions = h(
    'div',
    { className: 'actions compact' },
    item.status === 'new' && status('Подтвердить', 'confirmed', 'Бронь подтверждена'),
    hasStarted && item.status !== 'completed' && status('Завершена', 'completed', 'Бронь завершена'),
    hasStarted && item.status !== 'no_show' && status('Неявка', 'no_show', 'Отмечена неявка'),
    isActive && button('Перенести', showMove),
    !hasStarted && button('Отменить', askCancel('Отменить бронь?', {}, 'Бронь отменена, время свободно')),
    !hasStarted &&
      item.seriesId &&
      button('Отменить серию', askCancel('Отменить эту и следующие брони серии?', { series: true }, 'Серия отменена')),
  );
  const payment = choice(
    'Оплата',
    {
      onchange: (e) => run('status', { paymentStatus: e.target.value, version }, 'Оплата отмечена')(),
    },
    PAYMENT,
    item.paymentStatus,
  );
  const dialog = openDialog(
    `${item.firstName} ${item.lastName}`,
    h('p', {}, `${item.roomName}, ${when(item.startsAt, b.timezone)}–${time(item.endsAt, b.timezone)}`),
    h('p', {}, h('a', { href: `tel:${item.phone}` }, item.phone)),
    item.comment && h('p', {}, item.comment),
    h('p', { className: 'muted' }, `Статус: ${STATUS[item.status]}. Создал: ${item.createdBy ?? SOURCE[item.source]}`),
    priceBox({ ...item.quote, total: item.price }, b.timezone),
    payment,
    actions,
    error,
  );
}

/** Сетка дня: залы строками, получасы столбцами. */
function grid(b, rooms, day, open) {
  const cells = [];
  for (let at = day.from; at < day.to; at += STEP_MS) cells.push({ at, ...localTime(at, b.timezone) });
  const isOpen = (r, c) => {
    const range = r.hours[c.weekday];
    return r.active && range && c.minute >= range[0] && c.minute < range[1];
  };
  const isBusy = (c) => day.bookings.some((x) => x.startsAt < c.at + STEP_MS && x.endsAt > c.at);
  const used = cells.map((c) => isBusy(c) || rooms.some((r) => isOpen(r, c)));
  let first = Math.max(used.indexOf(true), 0);
  first -= cells[first].minute % 60 ? 1 : 0; // шкала начинается с целого часа
  const shown = cells.slice(first, used.lastIndexOf(true) + 1);
  if (!used.includes(true)) return h('p', { className: 'muted' }, 'В этот день все залы закрыты.');

  const place = (element, column, width = 1) => {
    element.style.gridColumn = `${column + 2} / span ${width}`;
    return element;
  };
  const row = (r) => {
    const own = day.bookings.filter((x) => x.roomId === r.id);
    const free = shown.map((c, i) => {
      if (!isOpen(r, c)) return place(h('span', { className: 'closed' }), i);
      const isPast = c.at + STEP_MS <= day.now;
      const cell = h('button', {
        type: 'button',
        className: 'free',
        tabIndex: -1, // с клавиатуры бронь создаёт кнопка «Забронировать»: сотни ячеек обходить незачем
        disabled: isPast || c.at <= day.now,
        ariaLabel: `${r.name}, ${time(c.at, b.timezone)}, свободно`,
        onclick: () => open.create({ roomId: r.id, date: day.date, minute: c.minute }),
      });
      return place(cell, i);
    });
    const blocks = own.map((x) => {
      const start = Math.max(0, (x.startsAt - shown[0].at) / STEP_MS);
      const end = Math.min(shown.length, (x.endsAt - shown[0].at) / STEP_MS);
      const name = `${x.firstName} ${x.lastName}`;
      const block = h(
        'button',
        {
          type: 'button',
          className: `block ${x.status.replace('_', '-')}`,
          title: `${span(x.startsAt, x.endsAt, b.timezone)}, ${name}`,
          onclick: () => open.booking(x),
        },
        h('span', {}, name),
        h('small', {}, `${span(x.startsAt, x.endsAt, b.timezone)}${x.paymentStatus === 'paid' ? ' ₽' : ''}`),
      );
      return place(block, start, end - start);
    });
    const label = h('div', { className: 'room-label' }, r.name, r.location && h('small', {}, r.location));
    return h('div', { className: 'line' }, label, free, blocks);
  };
  const hours = shown
    .map((c, i) => (c.minute % 60 === 0 ? place(h('span', {}, time(c.at, b.timezone)), i, 2) : null))
    .filter(Boolean);
  const table = h(
    'div',
    { className: 'grid' },
    h('div', { className: 'line head' }, h('div', { className: 'room-label' }, 'Зал'), hours),
    rooms.map((r) => row(r)),
  );
  table.style.setProperty('--cells', String(shown.length));
  return table;
}

function shareSection(b) {
  const link = `${location.origin}/c/${b.slug}`;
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

/** Единый календарь. Обновляется сам: рядом могут работать другие администраторы, клиенты и внешняя система. */
export function planner(b, rooms, initial, badge) {
  let day = initial;
  let shown = '';
  let place = ALL;
  let refreshedAt = Date.now();
  const known = new Set();
  const remember = (d) => {
    for (const x of [...d.bookings, ...d.waiting]) known.add(x.id);
  };
  const holder = h('div', { className: 'planner', tabIndex: 0, ariaLabel: 'Календарь залов' });
  holder.setAttribute('role', 'region');
  const queue = h('section');
  const title = h('h2', { className: 'day-title' });
  const usable = rooms.filter((r) => r.active);
  const open = {
    create: (slot) => openCreate(b, usable, slot, refresh),
    booking: (x) => openBooking(b, usable, x, refresh),
  };

  function show(next) {
    day = next;
    const view = JSON.stringify([next.bookings, next.waiting, next.date, place]);
    if (view === shown) return;
    shown = view;
    badge.textContent = next.waiting.length > 0 ? String(next.waiting.length) : '';
    const visible = rooms.filter(
      (r) => (place === ALL || r.location === place) && (r.active || next.bookings.some((x) => x.roomId === r.id)),
    );
    date.querySelector('input').value = next.date;
    title.textContent = when(next.from + DAY_MIN * 30_000, b.timezone)
      .split(', ')
      .slice(0, 2)
      .join(', ');
    holder.replaceChildren(grid(b, visible, next, open));
    queue.hidden = next.waiting.length === 0;
    queue.replaceChildren(
      h('h2', {}, 'Ждут подтверждения'),
      ...next.waiting.map((x) =>
        h(
          'div',
          { className: 'row' },
          h(
            'div',
            {},
            h('div', {}, `${when(x.startsAt, b.timezone)}–${time(x.endsAt, b.timezone)}`),
            h('div', { className: 'muted' }, `${x.roomName}, ${x.firstName} ${x.lastName}, ${money(x.price)}`),
          ),
          h('button', { type: 'button', className: 'plain small', onclick: () => open.booking(x) }, 'Открыть'),
        ),
      ),
    );
  }
  async function load(wanted) {
    const next = await api(`/admin/day?business=${b.slug}&date=${wanted}`);
    if (wanted !== day.date) remember(next);
    // О бронях клиентов и коллег сообщаем, о своих администратор и так знает.
    for (const x of [...next.waiting, ...next.bookings]) {
      if (known.has(x.id)) continue;
      known.add(x.id);
      toast(`Новая бронь: ${x.roomName}, ${x.firstName} ${x.lastName}, ${when(x.startsAt, b.timezone)}`);
    }
    show(next);
  }
  const refresh = async () => {
    const next = await api(`/admin/day?business=${b.slug}&date=${day.date}`);
    remember(next);
    show(next);
  };
  const go = (wanted) => load(wanted).catch((error) => toast(error.message));
  const date = field('Дата', { type: 'date', onchange: (e) => e.target.value && go(e.target.value) });
  const step = (text, label, days) =>
    h(
      'button',
      { type: 'button', className: 'plain small tool', ariaLabel: label, onclick: () => go(addDays(day.date, days)) },
      text,
    );
  const places = [...new Set(rooms.map((r) => r.location))].toSorted((x, y) => x.localeCompare(y));
  const filter =
    places.length > 1 &&
    choice(
      'Адрес',
      {
        onchange: (e) => {
          place = e.target.value;
          show(day);
        },
      },
      [[ALL, 'Все адреса'], ...places.map((l) => [l, l || 'Без адреса'])],
      ALL,
    );
  const bar = h(
    'div',
    { className: 'planner-bar' },
    step('←', 'Предыдущий день', -1),
    date,
    step('→', 'Следующий день', 1),
    h('button', { type: 'button', className: 'plain small tool', onclick: () => go(day.today) }, 'Сегодня'),
    filter,
    h(
      'button',
      {
        type: 'button',
        className: 'small tool main-tool',
        disabled: usable.length === 0, // все залы закрыты для бронирования
        onclick: () => open.create({ date: day.date }),
      },
      'Забронировать',
    ),
  );

  remember(initial);
  show(initial);
  // Сегодняшний день открывается на текущем часе, прошедшее остаётся слева.
  requestAnimationFrame(() => {
    holder.scrollLeft = holder.querySelector('.free:enabled')?.offsetLeft - 160 || 0;
  });
  clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    const isIdle = Date.now() - lastActive > IDLE_AFTER_MS;
    if (document.hidden || (isIdle && Date.now() - refreshedAt < IDLE_REFRESH_MS)) return;
    refreshedAt = Date.now();
    load(day.date).catch(() => {});
  }, REFRESH_MS);

  return {
    content: [h('section', { className: 'calendar' }, title, bar, holder), queue, shareSection(b)],
    refresh,
    /** Брони, о которых экран знает сейчас: открытый день и ожидающие подтверждения. */
    known: () => [...new Map([...day.waiting, ...day.bookings].map((x) => [x.id, x])).values()],
  };
}
