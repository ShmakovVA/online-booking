import { localTime, STEP_MIN, STEP_MS } from '../../public/time.js';
import { HttpError } from '../errors.js';

/** Цена часа: правило, подходящее по дню и времени, иначе основная цена зала. */
export function rateAt(room, { weekday, minute }) {
  const rule = room.rules.find((r) => r.days.includes(weekday) && minute >= r.from && minute < r.to);
  return rule ? rule.price : room.price;
}

/** Открыт ли зал в получас, который начинается в этот момент. */
export function isOpen(room, { weekday, minute }) {
  const range = room.hours[weekday];
  return Boolean(range) && minute >= range[0] && minute + STEP_MIN <= range[1];
}

/**
 * Единственное место, где считается цена. Бронь делится на получасы: каждый берёт свой тариф, соседние
 * с одной ценой складываются в отрезок. Поэтому граница тарифов, полночь и перевод часов учитываются сами.
 */
export function calculate(room, { startsAt, minutes, timezone, promoPercent = 0, ignoreHours = false }) {
  const segments = [];
  for (let at = startsAt; at < startsAt + minutes * 60_000; at += STEP_MS) {
    const local = localTime(at, timezone);
    if (!ignoreHours && !isOpen(room, local)) throw new HttpError(409, 'Зал в это время закрыт');
    const rate = rateAt(room, local);
    const last = segments.at(-1);
    if (last?.rate === rate) last.endsAt = at + STEP_MS;
    else segments.push({ startsAt: at, endsAt: at + STEP_MS, rate });
  }
  const parts = segments.map((s) => ({ ...s, amount: (s.rate * (s.endsAt - s.startsAt)) / 3_600_000 }));
  const subtotal = parts.reduce((sum, s) => sum + s.amount, 0);
  const discountPercent = Math.max(0, ...room.discounts.filter((d) => minutes >= d.minutes).map((d) => d.percent));
  const total = Math.round((subtotal * (100 - discountPercent) * (100 - promoPercent)) / 10_000);
  return { segments: parts, subtotal, discountPercent, promoPercent, total };
}
