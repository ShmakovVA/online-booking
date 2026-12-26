import { home } from './admin.js';
import {
  api,
  chips,
  choice,
  confirmPhone,
  field,
  fmt,
  form,
  googleGate,
  h,
  hoursText,
  keepFocus,
  loginBox,
  main,
  money,
  nameFields,
  phoneField,
  post,
  span,
  time,
  when,
} from './dom.js';
import { drawNav } from './nav.js';
import { priceBox } from './price.js';
import { addDays, momentOf, STEP_MIN, STEP_MS } from './time.js';
import { toast } from './toast.js';

const QUICK_DAYS = 7;
const ALL = '*'; // пустая строка занята: это залы без адреса
const NOON = 720;

/** Свободные отрезки зала: «10:00–14:00, 16:00–22:00». */
function freeText(slots, tz) {
  const ranges = [];
  for (const { at, free } of slots) {
    if (!free) continue;
    if (ranges.at(-1)?.[1] === at) ranges.at(-1)[1] = at + STEP_MS;
    else ranges.push([at, at + STEP_MS]);
  }
  return ranges.map(([from, to]) => span(from, to, tz)).join(', ');
}

/** Сколько минут подряд свободно, если начать в этот момент. */
function freeMinutes(slots, startsAt) {
  let end = startsAt;
  for (const { at, free } of slots) if (at === end && free) end += STEP_MS;
  return (end - startsAt) / 60_000;
}

const range = (from, to, step) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);

/** Страница бронирования: дата, зал, начало, длительность, цена, контакты. */
export async function booking(visitor, slug) {
  let me = visitor;
  const state = { date: '', location: ALL, roomId: 0, startsAt: 0, minutes: 0, promo: '' };
  let page;
  let quote;

  const load = async (notice = '') => {
    page = await api(`/businesses/${slug}?date=${state.date}`);
    state.date = page.date;
    draw(notice);
  };
  const room = () => page.rooms.find((r) => r.id === state.roomId);

  const dateSection = () => {
    const days = Array.from({ length: QUICK_DAYS }, (_, i) => addDays(page.today, i));
    const pick = (date) => {
      Object.assign(state, { date, startsAt: 0, minutes: 0 });
      load().catch((error) => toast(error.message));
    };
    const label = (date, options) => fmt(momentOf(date, NOON, page.timezone), page.timezone, options);
    return h(
      'section',
      {},
      h('h2', {}, 'Дата'),
      chips(
        'Дата',
        days.map((value) => ({
          value,
          label: label(value, { day: 'numeric', month: 'short' }),
          note: label(value, { weekday: 'short' }),
        })),
        (v) => v === state.date,
        pick,
      ),
      field('Другая дата', {
        type: 'date',
        min: page.today,
        max: page.lastDate,
        value: state.date,
        onchange: (e) => e.target.value && pick(e.target.value),
      }),
    );
  };

  const roomSection = () => {
    const locations = [...new Set(page.rooms.map((r) => r.location))].toSorted((a, b) => a.localeCompare(b));
    const shown = page.rooms.filter((r) => state.location === ALL || r.location === state.location);
    const card = (r) => {
      const free = freeText(r.slots, page.timezone);
      const prices = r.slots.map((s) => s.price);
      const lowest = Math.min(...prices);
      const from = lowest === Math.max(...prices) ? '' : 'от ';
      const button = h(
        'button',
        {
          type: 'button',
          className: 'room',
          disabled: !free,
          onclick: () => {
            Object.assign(state, { roomId: r.id, startsAt: 0, minutes: 0 });
            keepFocus(draw);
          },
        },
        h('span', { className: 'room-name' }, r.name),
        h('span', {}, prices.length > 0 ? `${from}${money(lowest)} в час` : 'закрыто'),
        r.location && h('span', { className: 'muted wide' }, r.location),
        h('span', { className: 'muted wide' }, free ? `Свободно: ${free}` : 'В этот день свободного времени нет'),
      );
      button.setAttribute('aria-pressed', String(r.id === state.roomId));
      return button;
    };
    const list = h(
      'div',
      { className: 'room-list' },
      shown.map((r) => card(r)),
    );
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'Зал');
    return h(
      'section',
      {},
      h('h2', {}, 'Зал'),
      locations.length > 1 &&
        choice(
          'Адрес',
          {
            onchange: (e) => {
              state.location = e.target.value;
              draw();
            },
          },
          [[ALL, 'Все адреса'], ...locations.map((l) => [l, l || 'Без адреса'])],
          state.location,
        ),
      shown.length > 0 ? list : h('p', { className: 'muted' }, 'Залов для бронирования пока нет.'),
    );
  };

  const timeSection = (r) => {
    const starts = r.slots.filter((s) => freeMinutes(r.slots, s.at) >= r.minMinutes);
    if (starts.length === 0) return h('section', {}, h('p', {}, 'Нет свободного времени нужной длительности.'));
    const longest = state.startsAt ? freeMinutes(r.slots, state.startsAt) : 0;
    return h(
      'section',
      {},
      h('h2', {}, 'Время'),
      chips(
        'Начало',
        starts.map((s) => ({ value: s.at, label: time(s.at, page.timezone), note: money(s.price) })),
        (v) => v === state.startsAt,
        (startsAt) => {
          const most = freeMinutes(r.slots, startsAt);
          Object.assign(state, { startsAt, minutes: Math.min(Math.max(state.minutes, r.minMinutes), most) });
          keepFocus(draw);
        },
      ),
      state.startsAt > 0 && h('div', { className: 'muted' }, 'Длительность'),
      state.startsAt > 0 &&
        chips(
          'Длительность',
          range(r.minMinutes, longest, STEP_MIN).map((value) => ({ value, label: hoursText(value) })),
          (v) => v === state.minutes,
          (minutes) => {
            state.minutes = minutes;
            keepFocus(draw);
          },
        ),
      h('p', { className: 'muted' }, `Время указано в поясе ${page.timezone}. Цена под временем: за час.`),
    );
  };

  const book = async (data) => {
    try {
      await post(`/businesses/${slug}/bookings`, {
        ...data,
        roomId: state.roomId,
        startsAt: state.startsAt,
        minutes: state.minutes,
        promo: state.promo,
        expectedTotal: quote.total,
      });
    } catch (error) {
      if (error.status !== 409) throw error;
      state.startsAt = 0;
      me = await api('/me');
      return load(error.message); // время успели занять или цена изменилась: показываем свежие данные
    }
    drawNav(await api('/me'));
    const ends = state.startsAt + state.minutes * 60_000;
    main.replaceChildren(
      h('div', { className: 'orbit big' }),
      h('h1', {}, 'Зал забронирован'),
      h(
        'section',
        {},
        h('h2', {}, `${page.name}, ${room().name}`),
        h('p', {}, `${when(state.startsAt, page.timezone)}–${time(ends, page.timezone)}, ${money(quote.total)}`),
        h('p', { className: 'muted' }, 'Администратор подтвердит бронь. Статус виден в кабинете.'),
        h('a', { href: '/my' }, 'Мои брони'),
      ),
    );
    scrollTo(0, 0);
  };

  const contacts = (box, data) => {
    const gate = googleGate(me);
    if (gate) return box.replaceChildren(...gate.childNodes);
    box.replaceChildren(
      h('h2', {}, 'Ваши данные'),
      form(
        [
          ...nameFields(data),
          phoneField(data),
          field('Комментарий (необязательно)', { name: 'comment', maxLength: 500 }),
        ],
        'Забронировать',
        async (d) => {
          const { phone } = await post('/auth/code', { phone: d.phone });
          return phone === me.user?.phone ? book(d) : confirmPhone(box, d, book, () => contacts(box, d));
        },
      ),
    );
  };

  /** Цену считает сервер: так она совпадёт с той, что попадёт в бронь. */
  const priceSection = () => {
    const result = h('div', { ariaLive: 'polite' });
    const box = h('section', { hidden: true });
    const promo = field('Промокод (необязательно)', { value: state.promo, maxLength: 30, autocomplete: 'off' });
    const update = async () => {
      const query = new URLSearchParams({
        room: String(state.roomId),
        startsAt: String(state.startsAt),
        minutes: String(state.minutes),
        promo: state.promo,
      });
      try {
        quote = await api(`/businesses/${slug}/quote?${query}`);
        result.replaceChildren(priceBox(quote, page.timezone));
        box.hidden = false;
      } catch (error) {
        result.replaceChildren(h('p', { className: 'error' }, error.message));
        box.hidden = true;
      }
    };
    promo.addEventListener('change', (e) => {
      state.promo = e.target.value.trim();
      update();
    });
    contacts(box, me.user);
    update();
    return [h('section', {}, h('h2', {}, 'Стоимость'), promo, result), box];
  };

  function draw(notice = '') {
    const r = room();
    const isReady = r && state.startsAt && state.minutes;
    main.replaceChildren(
      h('h1', {}, page.name),
      notice ? h('p', { className: 'error notice' }, notice) : '',
      dateSection(),
      roomSection(),
      ...(r ? [timeSection(r)] : []),
      ...(isReady ? priceSection() : []),
    );
  }
  await load();
}

const STATUS = {
  new: 'ждёт подтверждения',
  confirmed: 'подтверждена',
  completed: 'завершена',
  no_show: 'неявка',
  cancelled: 'отменена',
};

export async function my(me) {
  if (!me.user) {
    return main.replaceChildren(
      h('h1', {}, 'Мои брони'),
      loginBox(
        me,
        () => location.reload(),
        (number) => home(me, number),
      ),
    );
  }
  const { bookings } = await api('/my/bookings');
  const now = Date.now();
  const isUpcoming = (b) => b.status !== 'cancelled' && b.startsAt > now;
  const upcoming = bookings.filter((b) => isUpcoming(b));
  const past = bookings.filter((b) => !isUpcoming(b)).toReversed();
  const error = h('p', { className: 'error' });
  const row = (b, action) =>
    h(
      'div',
      { className: 'row' },
      h(
        'div',
        {},
        h('div', {}, `${when(b.startsAt, b.timezone)}–${time(b.endsAt, b.timezone)}`),
        h('div', { className: 'muted' }, h('a', { href: `/c/${b.slug}` }, b.title), `, ${b.roomName}`),
        b.location && h('div', { className: 'muted' }, b.location),
        h(
          'div',
          { className: 'muted' },
          `${money(b.price)}, ${b.paymentStatus === 'paid' ? 'оплачено' : 'не оплачено'}`,
        ),
        h('div', { className: 'muted' }, `${STATUS[b.status]} · ${b.timezone}`),
      ),
      action,
    );
  const cancel = (b) => async (e) => {
    if (!confirm('Отменить бронь?')) return;
    e.target.disabled = true;
    try {
      await post(`/my/bookings/${b.id}/cancel`);
      await my(me);
      toast('Бронь отменена, время освобождено');
    } catch (error_) {
      error.textContent = error_.message;
      e.target.disabled = false;
    }
  };
  main.replaceChildren(
    h('h1', {}, 'Мои брони'),
    h(
      'p',
      { className: 'muted' },
      'Здесь брони, которые сделали вы сами, во всех компаниях. ',
      me.isAdmin && h('a', { href: '/admin' }, 'Брони ваших клиентов в календаре'),
    ),
    h(
      'section',
      {},
      h('h2', {}, 'Предстоящие'),
      upcoming.length > 0
        ? upcoming.map((b) => row(b, h('button', { className: 'plain', onclick: cancel(b) }, 'Отменить')))
        : h('p', { className: 'muted' }, 'Предстоящих броней нет.'),
      error,
    ),
    past.length > 0
      ? h(
          'section',
          {},
          h('h2', {}, 'Прошедшие и отменённые'),
          past.map((b) => row(b)),
        )
      : '',
  );
}
