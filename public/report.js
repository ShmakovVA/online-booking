import { api, field, h, hoursText, money } from './dom.js';
import { addDays } from './time.js';

/** Отчёт загружается, когда раздел открыт, поэтому не тормозит календарь. */
export function reportPanel(b, today) {
  const result = h('div', { ariaLive: 'polite' });
  const month = today.slice(0, 8);
  const nextMonth = addDays(`${month}01`, 31).slice(0, 8) + '01';
  const from = field('С', { type: 'date', required: true, value: `${month}01`, onchange: () => load() });
  const to = field('По', { type: 'date', required: true, value: addDays(nextMonth, -1), onchange: () => load() });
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
  async function load() {
    try {
      const query = new URLSearchParams({
        business: b.slug,
        from: from.querySelector('input').value,
        to: to.querySelector('input').value,
      });
      const { rooms, locations, total } = await api(`/admin/report?${query}`);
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
      result.replaceChildren(h('p', { className: 'error' }, error.message));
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
