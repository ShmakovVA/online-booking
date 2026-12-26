import { api, choice, field, fmt, form, h, post, when } from './dom.js';
import { copyWhenReady, toast } from './toast.js';

const TYPE = {
  'booking.created': 'создание',
  'booking.updated': 'изменение',
  'booking.cancelled': 'отмена',
  'booking.status_changed': 'смена статуса',
};
const DELIVERY = { delivered: 'доставлено', pending: 'в очереди', failed: 'не доставлено' };
const ACTIONS = [
  ['confirmed', 'Подтвердить бронь'],
  ['paid', 'Отметить оплату'],
  ['cancelled', 'Отменить бронь'],
];
const eventFor = (action) =>
  ({
    confirmed: { type: 'booking.status_changed', status: 'confirmed' },
    paid: { type: 'booking.status_changed', paymentStatus: 'paid' },
    cancelled: { type: 'booking.cancelled' },
  })[action];

/** Связь с внешней системой: ключи, имитация и журнал обмена. */
export function integrationPanel(b, bookings, refreshCalendar) {
  const keys = h('section');
  const mock = h('section');
  const journal = h('section');
  const at = (ms) =>
    fmt(ms, b.timezone, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const secretRow = (label, value) =>
    h(
      'div',
      { className: 'row' },
      h('div', {}, label, h('div', { className: 'muted code' }, value)),
      h(
        'button',
        {
          type: 'button',
          className: 'plain small',
          ariaLabel: `Скопировать: ${label}`,
          onclick: async () => toast((await copyWhenReady(value)) ? 'Скопировано' : 'Не получилось скопировать'),
        },
        'Скопировать',
      ),
    );

  function drawKeys(data) {
    const createKey = async () => {
      if (data.hasKey && !confirm('Прежний ключ перестанет работать. Создать новый?')) return;
      const { key } = await post(`/admin/integration/key?business=${b.slug}`);
      drawKeys({ ...data, hasKey: true });
      keys.append(secretRow('Новый ключ API, показывается один раз', key));
    };
    keys.replaceChildren(
      h('h2', {}, 'Подключение'),
      h(
        'p',
        { className: 'muted' },
        'Внешняя система получает события о бронях и сама меняет их статус. ',
        h(
          'a',
          { href: 'https://github.com/ShmakovVA/online-booking/blob/main/docs/API.md', target: '_blank' },
          'Описание API',
        ),
      ),
      secretRow('Адрес для входящих событий', `${location.origin}/api/v1/businesses/${b.slug}/events`),
    );
    if (!data.isOwner) return keys.append(h('p', { className: 'muted' }, 'Ключи видит только владелец.'));
    keys.append(
      secretRow('Секрет подписи', data.secret),
      h(
        'button',
        { type: 'button', className: 'plain small', onclick: createKey },
        data.hasKey ? 'Заменить ключ API' : 'Создать ключ API',
      ),
    );
    if (!data.canSetUrl) return;
    keys.append(
      form(
        [
          field('Куда отправлять события (пусто: во встроенную имитацию)', {
            name: 'url',
            type: 'url',
            placeholder: 'https://',
            value: data.url ?? '',
          }),
        ],
        'Сохранить адрес',
        async ({ url }) => {
          await api(`/admin/integration?business=${b.slug}`, 'PUT', { url });
          toast('Адрес сохранён');
        },
      ),
    );
  }

  function drawMock() {
    const list = bookings();
    const answer = h('div', { ariaLive: 'polite' });
    if (list.length === 0) {
      return mock.replaceChildren(
        h('h2', {}, 'Имитация внешней системы'),
        h('p', { className: 'muted' }, 'Создайте бронь, и здесь можно будет изменить её от имени внешней системы.'),
      );
    }
    const send = async (body) => {
      const { id, httpStatus, response } = await post(`/admin/integration/simulate?business=${b.slug}`, body);
      const text =
        response.error ?? `статус ${response.status}, оплата ${response.paymentStatus}, версия ${response.version}`;
      answer.replaceChildren(
        h('p', {}, `HTTP ${httpStatus}: ${text}${response.duplicate ? '. Повтор: ничего не изменилось' : ''}`),
        h(
          'button',
          { type: 'button', className: 'plain small', onclick: () => send({ ...body, id }) },
          'Отправить это же событие ещё раз',
        ),
      );
      await Promise.all([load(false), refreshCalendar()]);
    };
    mock.replaceChildren(
      h('h2', {}, 'Имитация внешней системы'),
      h('p', { className: 'muted' }, 'Событие подписывается и проходит тот же путь, что и настоящее.'),
      form(
        [
          choice(
            'Бронь',
            { name: 'bookingId' },
            list.map((x) => [String(x.id), `${when(x.startsAt, b.timezone)}, ${x.roomName}, ${x.lastName}`]),
            '',
          ),
          choice('Событие', { name: 'action' }, ACTIONS, 'confirmed'),
        ],
        'Отправить событие',
        ({ bookingId, action }) => send({ bookingId: Number(bookingId), ...eventFor(action) }),
      ),
      answer,
    );
  }

  function drawJournal({ outbound, inbound }) {
    const row = (e, ...details) =>
      h(
        'div',
        { className: 'row' },
        h(
          'div',
          {},
          `Бронь ${e.bookingId ?? 'не найдена'}: ${TYPE[e.type] ?? e.type}`,
          h('div', { className: 'muted' }, at(e.at)),
        ),
        h('div', { className: 'muted' }, details.filter(Boolean).join(', ')),
      );
    const list = (rows) => (rows.length > 0 ? rows : [h('p', { className: 'muted' }, 'Событий пока нет.')]);
    const sent = outbound.map((e) => row(e, DELIVERY[e.status], e.result, `попыток: ${e.attempts}`));
    const received = inbound.map((e) => {
      const answer = e.httpStatus === 200 ? 'принято' : `отклонено: ${e.response.error}`;
      return row(e, answer, e.repeats > 0 && `повторов: ${e.repeats}`);
    });
    journal.replaceChildren(
      h('h2', {}, 'Отправленные события'),
      ...list(sent),
      h('h2', { className: 'second' }, 'Полученные события'),
      ...list(received),
    );
  }

  async function load(isFull = true) {
    const data = await api(`/admin/integration?business=${b.slug}`);
    if (isFull) {
      drawKeys(data);
      drawMock();
    }
    drawJournal(data);
  }
  return { content: [mock, keys, journal], load: () => load().catch((error) => toast(error.message)) };
}
