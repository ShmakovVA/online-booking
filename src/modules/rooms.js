import { STEP_MIN } from '../../public/time.js';
import { HttpError } from '../errors.js';

const MAX_ROOMS = 200;
const DAY_MIN = 1440;

const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const isTime = (value) => isInt(value, 0, DAY_MIN) && value % STEP_MIN === 0;
const isRange = (from, to) => isTime(from) && isTime(to) && from < to;
const ensure = (condition, message) => {
  if (!condition) throw new HttpError(400, message);
};
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

function checkHours(hours) {
  const days = Object.entries(hours && typeof hours === 'object' ? hours : {});
  ensure(days.length > 0, 'Выберите хотя бы один рабочий день');
  for (const [day, range] of days) {
    const isValid = isInt(Number(day), 1, 7) && Array.isArray(range) && isRange(range[0], range[1]);
    ensure(isValid, 'Время закрытия должно быть позже времени открытия');
  }
  return Object.fromEntries(days.map(([day, [from, to]]) => [day, [from, to]]));
}

function checkRules(rules) {
  ensure(Array.isArray(rules) && rules.length <= 20, 'Не больше 20 тарифов на зал');
  const clean = rules.map((r) => {
    const days = Array.isArray(r?.days) ? [...new Set(r.days)] : [];
    ensure(days.length > 0 && days.every((d) => isInt(d, 1, 7)), 'Выберите дни недели для тарифа');
    ensure(isRange(r.from, r.to), 'В тарифе конец должен быть позже начала');
    ensure(isInt(r.price, 0, 1_000_000), 'Укажите цену тарифа целым числом рублей');
    return { days: days.toSorted((a, b) => a - b), from: r.from, to: r.to, price: r.price };
  });
  // Пересечения запрещены, поэтому цена не зависит от порядка правил.
  for (const [i, a] of clean.entries()) {
    const other = clean
      .slice(i + 1)
      .some((b) => a.from < b.to && b.from < a.to && a.days.some((d) => b.days.includes(d)));
    ensure(!other, 'Тарифы пересекаются по дням и времени. Разведите их');
  }
  return clean;
}

function checkDiscounts(discounts) {
  ensure(Array.isArray(discounts) && discounts.length <= 5, 'Не больше 5 скидок за длительность');
  const clean = discounts.map((d) => {
    ensure(isInt(d?.minutes, 60, DAY_MIN) && d.minutes % STEP_MIN === 0, 'Укажите, от скольких часов действует скидка');
    ensure(isInt(d.percent, 1, 99), 'Скидка должна быть от 1 до 99 процентов');
    return { minutes: d.minutes, percent: d.percent };
  });
  ensure(new Set(clean.map((d) => d.minutes)).size === clean.length, 'Скидки начинаются с одинаковой длительности');
  return clean.toSorted((a, b) => a.minutes - b.minutes);
}

/** Настройки зала из запроса, уже проверенные. */
function settings(body) {
  const name = text(body.name, 60);
  ensure(name, 'Укажите название зала');
  ensure(isInt(body.price, 0, 1_000_000), 'Укажите цену часа целым числом рублей');
  ensure(
    isInt(body.minMinutes, STEP_MIN, 480) && body.minMinutes % STEP_MIN === 0,
    'Проверьте минимальную длительность',
  );
  return {
    name,
    location: text(body.location, 100),
    hours: JSON.stringify(checkHours(body.hours)),
    minMinutes: body.minMinutes,
    price: body.price,
    rules: JSON.stringify(checkRules(body.rules ?? [])),
    discounts: JSON.stringify(checkDiscounts(body.discounts ?? [])),
  };
}

const parse = (r) => ({
  id: r.id,
  name: r.name,
  location: r.location,
  hours: JSON.parse(r.hours),
  minMinutes: r.min_minutes,
  price: r.price,
  rules: JSON.parse(r.rules),
  discounts: JSON.parse(r.discounts),
  active: Boolean(r.active),
  version: r.version,
});

export const listRooms = (db, businessId) =>
  db
    .prepare('SELECT * FROM rooms WHERE business_id = ? ORDER BY active DESC, location, id')
    .all(businessId)
    .map((r) => parse(r));

export const activeRooms = (db, businessId) => listRooms(db, businessId).filter((r) => r.active);

/** Зал ищется только внутри своего бизнеса: чужой номер отвечает так же, как несуществующий. */
export function findRoom(db, businessId, roomId) {
  const row = db.prepare('SELECT * FROM rooms WHERE id = ? AND business_id = ?').get(Number(roomId) || 0, businessId);
  if (!row) throw new HttpError(404, 'Зал не найден');
  return parse(row);
}

/** Создаёт сразу count одинаковых залов: «Зал 1», «Зал 2»… */
export function createRooms(db, businessId, body) {
  const s = settings(body);
  const count = body.count ?? 1;
  ensure(isInt(count, 1, 50), 'За один раз можно создать от 1 до 50 залов');
  return db.transaction(() => {
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM rooms WHERE business_id = ?').get(businessId);
    if (n + count > MAX_ROOMS) throw new HttpError(409, `У бизнеса может быть не больше ${MAX_ROOMS} залов`);
    return Array.from({ length: count }, (_, i) => {
      const name = count === 1 ? s.name : `${s.name} ${i + 1}`;
      return db
        .prepare(
          `INSERT INTO rooms (business_id, name, location, hours, min_minutes, price, rules, discounts)
           VALUES (?,?,?,?,?,?,?,?) RETURNING id`,
        )
        .get(businessId, name, s.location, s.hours, s.minMinutes, s.price, s.rules, s.discounts).id;
    });
  });
}

/** Оптимистичная блокировка: сохранить можно только ту версию, которую администратор видел. */
export function updateRoom(db, businessId, roomId, body) {
  const room = findRoom(db, businessId, roomId);
  const s = settings(body);
  const { changes } = db
    .prepare(
      `UPDATE rooms SET name=?, location=?, hours=?, min_minutes=?, price=?, rules=?, discounts=?, active=?,
         version=version+1
       WHERE id=? AND business_id=? AND version=?`,
    )
    .run(
      s.name,
      s.location,
      s.hours,
      s.minMinutes,
      s.price,
      s.rules,
      s.discounts,
      body.active === false ? 0 : 1,
      room.id,
      businessId,
      Number(body.version ?? -1),
    );
  if (!changes) throw new HttpError(409, 'Зал уже изменил другой администратор. Обновите страницу');
}
