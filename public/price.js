import { h, hoursText, money, span } from './dom.js';

/** Из чего сложилась цена: отрезки тарифов, скидки и итог. */
export function priceBox(quote, tz) {
  const line = (label, amount) => h('div', { className: 'price-line' }, h('span', {}, label), h('span', {}, amount));
  const segments = quote.segments ?? [];
  const isSimple = segments.length === 1 && !quote.discountPercent && !quote.promoPercent;
  return h(
    'div',
    { className: 'price' },
    segments.map((s) =>
      line(
        `${span(s.startsAt, s.endsAt, tz)}, ${hoursText((s.endsAt - s.startsAt) / 60_000)} × ${money(s.rate)}`,
        isSimple ? '' : money(s.amount),
      ),
    ),
    Boolean(quote.discountPercent) && line('Скидка за длительность', `−${quote.discountPercent}%`),
    Boolean(quote.promoPercent) && line('Промокод', `−${quote.promoPercent}%`),
    h('div', { className: 'price-line total' }, h('span', {}, 'Итого'), h('span', {}, money(quote.total))),
  );
}
