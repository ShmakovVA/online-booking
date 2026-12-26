import { addDays, DAY_MS, dayStart, parseDate } from '../../public/time.js';
import { HttpError } from '../errors.js';
import { listRooms } from './rooms.js';

const MAX_DAYS = 366;

const percent = (minutes, openMinutes) => (openMinutes ? Math.round((minutes / openMinutes) * 100) : 0);

/** Итог по нескольким залам: загрузка считается от общего рабочего времени, а не как среднее процентов. */
function summary(rooms) {
  const sum = (key) => rooms.reduce((total, r) => total + r[key], 0);
  const [minutes, openMinutes] = [sum('minutes'), sum('openMinutes')];
  return {
    bookings: sum('bookings'),
    minutes,
    openMinutes,
    load: percent(minutes, openMinutes),
    revenue: sum('revenue'),
    paid: sum('paid'),
  };
}

/** Модуль «Отчёт»: выручка и загрузка залов за период. Только читает данные аренды. @type {import('../app.js').Module} */
export const report = ({ db, access }) => ({
  routes: [
    [
      'GET',
      /^\/api\/admin\/report$/,
      (context) => {
        const { business } = access(context);
        const [from, to] = ['from', 'to'].map((name) => context.query.get(name));
        const days = (parseDate(to) - parseDate(from)) / DAY_MS + 1;
        if (parseDate(from) === null || parseDate(to) === null || days < 1 || days > MAX_DAYS) {
          throw new HttpError(400, 'Проверьте период: не больше года, начало не позже конца');
        }
        const rows = new Map(
          db
            .prepare(
              `SELECT room_id AS roomId, COUNT(*) AS bookings, SUM(ends_at - starts_at) / 60000 AS minutes,
                 SUM(price) AS revenue, SUM(CASE WHEN payment_status = 'paid' THEN price ELSE 0 END) AS paid
               FROM bookings
               WHERE business_id = ? AND starts_at >= ? AND starts_at < ? AND status NOT IN ('cancelled', 'no_show')
               GROUP BY room_id`,
            )
            .all(business.id, dayStart(from, business.timezone), dayStart(addDays(to, 1), business.timezone))
            .map((r) => [r.roomId, r]),
        );
        const weekdays = Array.from(
          { length: days },
          (_, i) => new Date(parseDate(from) + i * DAY_MS).getUTCDay() || 7,
        );
        const rooms = listRooms(db, business.id)
          .filter((room) => room.active || rows.has(room.id))
          .map((room) => {
            const { bookings = 0, minutes = 0, revenue = 0, paid = 0 } = rows.get(room.id) ?? {};
            const openMinutes = weekdays
              .map((day) => room.hours[day] ?? [0, 0])
              .reduce((total, [open, close]) => total + close - open, 0);
            return {
              id: room.id,
              name: room.name,
              location: room.location,
              bookings,
              minutes,
              openMinutes,
              load: percent(minutes, openMinutes),
              revenue,
              paid,
            };
          });
        const byLocation = Map.groupBy(rooms, (r) => r.location);
        return {
          rooms,
          locations: [...byLocation].map(([name, own]) => ({ name, rooms: own.length, ...summary(own) })),
          total: summary(rooms),
        };
      },
    ],
  ],
});
