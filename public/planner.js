import {
  api,
  choice,
  field,
  fill,
  fmt,
  form,
  formatPhone,
  h,
  hoursText,
  latest,
  money,
  nameFields,
  nextDay,
  openDialog,
  phoneField,
  post,
  span,
  time,
  when,
} from './dom.js';
import { priceBox } from './price.js';
import { addDays, localTime, STEP_MIN, STEP_MS } from './time.js';
import { copyWhenReady, toast, toastError } from './toast.js';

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

const NO_TIME = [['', 'Нет']];

/**
 * Зал, дата, начало, длительность и живая цена. Общая часть создания и переноса.
 * В списках только то, что можно выбрать: без нерабочих часов, прошедшего и занятого времени.
 * @param {any} b бизнес
 * @param {any[]} rooms
 * @param {{ roomId?: number, date: string, minute?: number, minutes?: number, except?: number }} initial
 * @param {() => string} promo
 */
function timeFields(b, rooms, initial, promo = () => '') {
  const wanted = { minute: 0, minutes: 0, ...initial }; // что хотел человек; ближайшее возможное выбирается само
  const price = h('div', { ariaLive: 'polite' });
  let starts = [];
  let nextDate = null;
  let hasFailed = false;
  let quote = null;
  let request = 0;
  const minuteOf = (at) => localTime(at, b.timezone).minute;
  const room = choice(
    'Зал',
    { name: 'roomId', onchange: () => load() },
    rooms.map((r) => [String(r.id), r.name]),
    String(initial.roomId ?? rooms[0].id),
  );
  const date = field('Дата', {
    type: 'date',
    name: 'date',
    required: true,
    min: localTime(Date.now(), b.timezone).date,
    value: initial.date,
    onchange: () => load(),
  });
  const start = h('select', {
    name: 'startsAt',
    required: true,
    onchange: () => {
      wanted.minute = minuteOf(Number(start.value));
      showLengths();
    },
  });
  const length = h('select', {
    name: 'minutes',
    required: true,
    onchange: () => {
      wanted.minutes = Number(length.value);
      update();
    },
  });
  const lengthLabel = h('label', {}, 'Длительность', length);
  const empty = h('div', { className: 'nothing', ariaLive: 'polite' });
  const get = (label) => label.querySelector('input, select').value;
  const value = () => ({
    roomId: Number(get(room)),
    startsAt: Number(start.value),
    minutes: Number(length.value),
  });
  const query = (more) =>
    new URLSearchParams({ business: b.slug, room: get(room), except: initial.except ?? 0, ...more });

  /** Свободное время зала на выбранный день. */
  async function load() {
    const current = ++request;
    quote = null;
    starts = [];
    let next = { starts: [], nextDate: null };
    hasFailed = false;
    try {
      if (get(date)) next = await api(`/admin/slots?${query({ date: get(date) })}`);
    } catch (error) {
      if (current !== request) return;
      hasFailed = true;
      toastError(error);
    }
    if (current !== request) return; // пока загружали, выбрали другой зал или день
    ({ starts, nextDate } = next);
    const distance = ({ at }) => Math.abs(minuteOf(at) - wanted.minute);
    const [nearest] = starts.toSorted((x, y) => distance(x) - distance(y));
    const options = starts.map(({ at }) => [String(at), time(at, b.timezone)]);
    fill(start, starts.length > 0 ? options : NO_TIME, String(nearest?.at ?? ''));
    showLengths();
  }
  /** Длительность: от минимальной для зала до ближайшей брони или закрытия. */
  function showLengths() {
    const longest = starts.find(({ at }) => String(at) === start.value)?.minutes ?? 0;
    const least = rooms.find((r) => String(r.id) === get(room))?.minMinutes ?? STEP_MIN;
    const lengths = [];
    for (let m = least; m <= longest; m += STEP_MIN) lengths.push([String(m), hoursText(m)]);
    const best = Math.min(Math.max(wanted.minutes, least), longest);
    fill(length, lengths.length > 0 ? lengths : [['', '—']], lengths.length > 0 ? String(best) : '');
    update();
  }
  const nothingFree = () => {
    if (!get(date)) return [h('p', { className: 'muted' }, 'Выберите дату.')];
    if (hasFailed) {
      const again = { type: 'button', className: 'plain small next-day', onclick: () => load() };
      return [h('p', {}, 'Свободное время не загрузилось.'), h('button', again, 'Повторить')];
    }
    const open = (day) => {
      date.querySelector('input').value = day;
      load();
    };
    return [
      h('p', {}, 'В этот день в зале нет свободного времени.'),
      nextDate ? nextDay(nextDate, open) : h('p', { className: 'muted' }, 'Выберите другую дату или зал.'),
    ];
  };
  async function update() {
    const current = ++request;
    const { startsAt, minutes } = value();
    quote = null;
    const submit = start.form?.querySelector('button:not([type])');
    if (submit) submit.hidden = !startsAt; // бронировать нечего
    lengthLabel.hidden = !startsAt;
    empty.replaceChildren(...(startsAt ? [] : nothingFree()));
    if (!startsAt) return price.replaceChildren();
    try {
      const next = await api(`/admin/quote?${query({ startsAt, minutes, promo: promo() })}`);
      if (current !== request) return; // пока считали, поля изменились
      quote = next;
      price.replaceChildren(priceBox(next, b.timezone));
    } catch (error) {
      if (current !== request) return;
      price.replaceChildren();
      toastError(error);
    }
  }
  load();
  return {
    nodes: [room, h('div', { className: 'pair' }, date, h('label', {}, 'Начало', start)), empty, lengthLabel],
    price,
    value,
    load,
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
        h('div', { className: 'duo' }, ...nameFields()),
        h(
          'div',
          { className: 'duo' },
          phoneField(),
          field('Комментарий (необязательно)', { name: 'comment', maxLength: 500 }),
        ),
        h(
          'div',
          { className: 'duo' },
          promo,
          field('Сколько недель подряд повторять', { type: 'number', name: 'repeat', min: 1, max: 52, value: 1 }),
        ),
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
        } catch (error) {
          slot.load(); // время могли занять: в списках остаётся только возможное
          throw error;
        } finally {
          await refresh(); // и после отказа на экране свежее расписание
        }
      },
    ),
  );
}

/** Окно брони: сведения, статус, оплата, перенос и отмена. */
function openBooking(b, rooms, item, refresh) {
  const url = (action) => `/admin/bookings/${item.id}/${action}?business=${b.slug}`;
  const run = (action, body, done) => async () => {
    try {
      await post(url(action), body);
      dialog.close();
      toast(done);
    } catch (error) {
      toastError(error);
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
    details.replaceChildren(h('p', { className: 'muted' }, `Цена до переноса: ${money(item.price)}`));
    actions.replaceChildren(
      form([...slot.nodes, slot.price], 'Перенести', async () => {
        try {
          await post(url('move'), { ...slot.value(), version, expectedTotal: slot.quote()?.total });
        } catch (error) {
          slot.load();
          throw error;
        }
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
    isActive && !hasStarted && rooms.length > 0 && button('Перенести', showMove),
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
  const details = h('div', {}, priceBox({ ...item.quote, total: item.price }, b.timezone), payment);
  const dialog = openDialog(
    `${item.firstName} ${item.lastName}`,
    h('p', {}, `${item.roomName}, ${when(item.startsAt, b.timezone)}–${time(item.endsAt, b.timezone)}`),
    h('p', {}, h('a', { href: `tel:${item.phone}` }, formatPhone(item.phone))),
    item.comment && h('p', {}, item.comment),
    h('p', { className: 'muted' }, `Статус: ${STATUS[item.status]}. Создал: ${item.createdBy ?? SOURCE[item.source]}`),
    details,
    actions,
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
  if (!used.includes(true)) return '';
  let first = used.indexOf(true);
  first -= cells[first].minute % 60 ? 1 : 0; // шкала начинается с целого часа
  const shown = cells.slice(first, used.lastIndexOf(true) + 1);

  const place = (element, column, width = 1) => {
    element.style.gridColumn = `${column + 2} / span ${width}`;
    return element;
  };
  const row = (r) => {
    const own = day.bookings.filter((x) => x.roomId === r.id);
    // Окно между бронями бывает короче минимальной брони зала: начать в нём нельзя.
    const enough = new Set();
    let minutes = Infinity; // после полуночи зал может работать дальше, это проверит окно брони
    for (const c of cells.toReversed()) {
      const isTaken = own.some((x) => x.startsAt <= c.at && x.endsAt > c.at);
      minutes = isOpen(r, c) && !isTaken ? minutes + STEP_MIN : 0;
      if (minutes >= r.minMinutes) enough.add(c.at);
    }
    const free = shown.map((c, i) => {
      if (!isOpen(r, c)) return place(h('span', { className: 'closed' }), i);
      const isPast = c.at <= day.now;
      const canStart = !isPast && enough.has(c.at);
      const reason = isPast ? 'время прошло' : `меньше ${hoursText(r.minMinutes)} до брони или закрытия`;
      const cell = h('button', {
        type: 'button',
        className: 'free',
        tabIndex: -1, // с клавиатуры бронь создаёт кнопка «Забронировать»: сотни ячеек обходить незачем
        disabled: !canStart,
        title: canStart ? '' : reason,
        ariaLabel: `${r.name}, ${time(c.at, b.timezone)}, ${canStart ? 'свободно' : reason}`,
        onclick: () => open.create({ roomId: r.id, date: day.date, minute: c.minute }),
      });
      return place(cell, i);
    });
    const blocks = own.map((x) => {
      const start = Math.max(0, (x.startsAt - shown[0].at) / STEP_MS);
      const end = Math.min(shown.length, (x.endsAt - shown[0].at) / STEP_MS);
      const name = `${x.firstName} ${x.lastName}`;
      const from = time(x.startsAt, b.timezone);
      const till = span(x.startsAt, x.endsAt, b.timezone).slice(from.length);
      const block = h(
        'button',
        {
          type: 'button',
          className: `block ${x.status.replace('_', '-')}`,
          title: `${from}${till}, ${name}, ${STATUS[x.status]}${x.paymentStatus === 'paid' ? ', оплачено' : ''}`,
          onclick: () => open.booking(x),
        },
        h('span', {}, name),
        h(
          'small',
          {},
          from,
          h('span', { className: 'till' }, till),
          x.paymentStatus === 'paid' && h('span', { className: 'paid' }, ' ₽'),
        ),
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

/** «Сегодня, 26 декабря», «вс, 27 декабря», «пт, 1 января 2027 г.»: год только если он другой. */
function dayName({ date, today }) {
  const year = date.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric';
  const show = (options) => fmt(Date.parse(date), 'UTC', options);
  const day = show({ day: 'numeric', month: 'long', year });
  return `${date === today ? 'Сегодня' : show({ weekday: 'short' })}, ${day}`;
}

/** Единый календарь. Обновляется сам: рядом могут работать другие администраторы, клиенты и внешняя система. */
export function planner(b, rooms, initial, badge) {
  let day = initial;
  let wanted = initial.date; // выбранный день; day: загруженный
  let pending = 0;
  let isOwn = false; // следующий ответ покажет изменения, которые сделал сам администратор
  const last = latest();
  const section = h('section', { className: 'calendar' });
  let shown = '';
  let place = ALL;
  let refreshedAt = Date.now();
  const known = new Set();
  const remember = (d) => {
    for (const x of [...d.bookings, ...d.waiting]) known.add(x.id);
  };
  const holder = h('div', { className: 'planner', tabIndex: 0, ariaLabel: 'Календарь залов' });
  holder.setAttribute('role', 'region');
  const note = h('div', { className: 'day-note' });
  const queue = h('section');
  const title = h('h2', { className: 'day-title' });
  const usable = rooms.filter((r) => r.active);
  const open = {
    create: (slot) => openCreate(b, usable, slot, refresh),
    booking: (x) => openBooking(b, usable, x, refresh),
  };

  const atPlace = (r) => place === ALL || r.location === place;
  /** Ближайшие свободные дни открытых залов выбранного адреса. */
  const nearest = () => {
    const ids = new Set(usable.filter((r) => atPlace(r)).map((r) => r.id));
    return day.nearest.filter((x) => ids.has(x.roomId));
  };
  const freeRoom = () => nearest().find((x) => x.date === day.date)?.roomId;

  /** Почему в этот день забронировать нельзя и когда можно. */
  function explain(isClosed) {
    const dates = nearest()
      .map((x) => x.date)
      .filter(Boolean)
      .toSorted((x, y) => x.localeCompare(y));
    let reason = 'Свободного времени в этот день не осталось.';
    if (nearest().length === 0) reason = 'Все залы закрыты для бронирования. Открыть их можно в разделе «Залы».';
    else if (day.date < day.today) reason = 'Этот день уже прошёл.';
    else if (isClosed) reason = 'В этот день все залы закрыты.';
    note.hidden = freeRoom() !== undefined;
    // «Сегодня» стоит рядом с главной кнопкой: «Забронировать» или «Ближайший свободный».
    const actions = h('div', { className: 'day-actions' }, today, dates.length > 0 && nextDay(dates[0], go));
    note.replaceChildren(h('p', {}, reason), actions);
    if (note.hidden) book.before(today);
    book.hidden = freeRoom() === undefined;
  }

  function show(next) {
    day = next;
    showDate();
    const view = JSON.stringify([
      next.bookings,
      next.waiting,
      next.nearest,
      next.date,
      place,
      Math.floor(next.now / STEP_MS), // прошедшие получасы гаснут сами
    ]);
    if (view === shown) return;
    shown = view;
    badge.textContent = next.waiting.length > 0 ? String(next.waiting.length) : '';
    const visible = rooms.filter((r) => atPlace(r) && (r.active || next.bookings.some((x) => x.roomId === r.id)));
    const table = grid(b, visible, next, open);
    holder.replaceChildren(table);
    holder.hidden = !table;
    explain(!table);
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
  /** Загружает выбранный день. Ответ на прежний выбор отбрасывается. */
  async function load() {
    pending++;
    try {
      const next = await last(api(`/admin/day?business=${b.slug}&date=${wanted}`));
      if (!next) return;
      const isNewDay = next.date !== day.date;
      if (isOwn || isNewDay) remember(next);
      isOwn = false;
      // О бронях клиентов и коллег сообщаем, о своих администратор и так знает.
      for (const x of [...next.waiting, ...next.bookings]) {
        if (known.has(x.id)) continue;
        known.add(x.id);
        toast(`Новая бронь: ${x.roomName}, ${x.firstName} ${x.lastName}, ${when(x.startsAt, b.timezone)}`);
      }
      show(next);
      if (isNewDay) scrollToNow();
    } finally {
      pending--;
    }
  }
  const refresh = () => {
    isOwn = true;
    return load();
  };
  /** Дата меняется сразу, расписание догоняет: следующее нажатие считает от выбранного дня. */
  const go = async (date) => {
    wanted = date;
    showDate();
    try {
      await load();
    } catch (error) {
      wanted = day.date; // не загрузился: остаёмся на прежнем дне
      showDate();
      toastError(error);
    }
  };
  /** Сегодня открывается на текущем часе, другие дни с начала. Прокрутку, которую сделал человек, не трогаем. */
  let scrolled = 0;
  const scrollToNow = () => {
    if (Math.abs(holder.scrollLeft - scrolled) > 1) return;
    const now = day.date === day.today && holder.querySelector('.free:enabled');
    holder.scrollLeft = now ? now.offsetLeft - 160 : 0;
    scrolled = holder.scrollLeft;
  };
  const showDate = () => {
    date.value = wanted;
    title.textContent = dayName({ date: wanted, today: day.today });
    today.hidden = wanted === day.today;
    section.ariaBusy = wanted === day.date ? null : 'true';
  };
  // Дата видна один раз, словами. Поле лежит поверх прозрачным: нажатие открывает календарь устройства.
  const date = h('input', {
    type: 'date',
    ariaLabel: 'Дата',
    onchange: (e) => e.target.value && go(e.target.value),
    onclick: (e) => matchMedia('(pointer: fine)').matches && e.target.showPicker?.(),
  });
  const step = (text, label, days) =>
    h(
      'button',
      { type: 'button', className: 'plain small tool', ariaLabel: label, onclick: () => go(addDays(wanted, days)) },
      text,
    );
  const places = [...new Set(rooms.map((r) => r.location))].toSorted((x, y) => x.localeCompare(y));
  const filter =
    places.length > 1 &&
    choice(
      '',
      {
        ariaLabel: 'Адрес', // «Все адреса» понятно и без подписи
        onchange: (e) => {
          place = e.target.value;
          show(day);
        },
      },
      [[ALL, 'Все адреса'], ...places.map((l) => [l, l || 'Без адреса'])],
      ALL,
    );
  const today = h('button', { type: 'button', className: 'plain small tool', onclick: () => go(day.today) }, 'Сегодня');
  const book = h(
    'button',
    {
      type: 'button',
      className: 'small tool main-tool',
      onclick: () => open.create({ roomId: freeRoom(), date: wanted }),
    },
    'Забронировать',
  );
  const bar = h(
    'div',
    { className: 'planner-bar' },
    h(
      'div',
      { className: 'day-nav' },
      step('←', 'Предыдущий день', -1),
      h('div', { className: 'day' }, title, date),
      step('→', 'Следующий день', 1),
    ),
    filter,
    today,
    book,
  );

  remember(initial);
  show(initial);
  requestAnimationFrame(scrollToNow);
  clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    const isIdle = Date.now() - lastActive > IDLE_AFTER_MS;
    if (document.hidden || (isIdle && Date.now() - refreshedAt < IDLE_REFRESH_MS)) return;
    if (pending > 0) return; // ответ уже в пути
    refreshedAt = Date.now();
    load().catch(() => {});
  }, REFRESH_MS);

  section.append(bar, note, holder);
  return {
    content: [section, queue, shareSection(b)],
    refresh,
    /** Брони, о которых экран знает сейчас: открытый день и ожидающие подтверждения. */
    known: () => [...new Map([...day.waiting, ...day.bookings].map((x) => [x.id, x])).values()],
  };
}
