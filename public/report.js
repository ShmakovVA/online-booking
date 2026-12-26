import { api, field, h, hoursText, latest, money } from './dom.js';
import { addDays } from './time.js';
import { toastError } from './toast.js';

/** Отчёт загружается, когда раздел открыт, поэтому не тормозит календарь. */
export function reportPanel(b, today) {
  const result = h('div', { ariaLive: 'polite' });
  const month = today.slice(0, 8);
  const nextMonth = addDays(`${month}01`, 31).slice(0, 8) + '01';
  const from = field('С', { type: 'date', required: true, value: `${month}01`, onchange: () => follow(from, to) });
  const to = field('По', {
    type: 'date',
    required: true,
    value: addDays(nextMonth, -1),
    onchange: () => follow(to, from),
  });
  /** Начало периода не позже конца: вторая дата подтягивается за изменённой. */
  function follow(changed, other) {
    const [first, last] = [from, to].map((x) => x.querySelector('input').value);
    if (first > last && last) other.querySelector('input').value = changed.querySelector('input').value;
    load();
  }
  const tile = (label, value) =>
    h('div', { className: 'tile' }, h('div', { className: 'muted' }, label), h('strong', {}, value));
  const row = (r) =>
    h(
      'div',
      { className: 'row report-row' },
      h(
        'div',
        {},
        r.name,
        h(
          'div',
          { className: 'muted' },
          `Броней: ${r.bookings}, занято ${hoursText(r.minutes)} из ${hoursText(r.openMinutes)}`,
        ),
      ),
      h('div', {}, money(r.revenue)),
      h(
        'label',
        { className: 'load' },
        `Загрузка ${r.load}%`,
        h('progress', { max: 100, value: Math.min(r.load, 100) }),
      ),
    );
  const last = latest();
  async function load() {
    try {
      const query = new URLSearchParams({
        business: b.slug,
        from: from.querySelector('input').value,
        to: to.querySelector('input').value,
      });
      const report = await last(api(`/admin/report?${query}`));
      if (!report) return; // период уже изменили
      const { rooms, locations, total } = report;
      result.replaceChildren(
        h(
          'div',
          { className: 'tiles' },
          tile('Выручка', money(total.revenue)),
          tile('Оплачено', money(total.paid)),
          tile('Броней', String(total.bookings)),
          tile('Загрузка', `${total.load}%`),
        ),
        ...(locations.length > 1
          ? [
              h('h3', {}, 'По адресам'),
              ...locations.map((l) => row({ ...l, name: l.name || 'Без адреса' })),
              h('h3', {}, 'По залам'),
            ]
          : []),
        ...rooms.map((r) => row(r)),
      );
    } catch (error) {
      result.replaceChildren();
      toastError(error);
    }
  }
  const section = h(
    'section',
    {},
    h('h2', {}, 'Выручка и загрузка'),
    h('div', { className: 'pair' }, from, to),
    h('p', { className: 'muted' }, 'Отменённые брони и неявки не учитываются.'),
    result,
  );
  return { content: [section], load };
}
