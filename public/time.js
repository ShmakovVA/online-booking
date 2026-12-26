// Работа со временем. Модуль общий: его используют и сервер, и страницы, поэтому расчёт дат не расходится.
/** Шаг сетки: брони, часы работы и тарифы кратны получасу. */
export const STEP_MIN = 30;
export const STEP_MS = STEP_MIN * 60_000;
export const DAY_MS = 86_400_000;

const formatters = new Map();

function formatter(tz) {
  if (!formatters.has(tz)) {
    formatters.set(
      tz,
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      }),
    );
  }
  return formatters.get(tz);
}

export function isTimezone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

/** Местное время в поясе tz, представленное как «псевдо-UTC» в мс. */
function wallClock(ms, tz) {
  const p = Object.fromEntries(
    formatter(tz)
      .formatToParts(ms)
      .map((x) => [x.type, Number(x.value)]),
  );
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** Местное время -> UTC. null, если такого времени нет (перевод часов вперёд). */
function toUtc(wall, tz) {
  let utc = wall - (wallClock(wall, tz) - wall);
  utc -= wallClock(utc, tz) - wall;
  return wallClock(utc, tz) === wall ? utc : null;
}

/** Момент глазами бизнеса: дата, день недели (1 = понедельник) и минута от полуночи. */
export function localTime(ms, tz) {
  const wall = wallClock(ms, tz);
  const date = new Date(wall);
  return {
    date: date.toISOString().slice(0, 10),
    weekday: date.getUTCDay() || 7,
    minute: date.getUTCHours() * 60 + date.getUTCMinutes(),
    isExact: wall % 60_000 === 0,
  };
}

/** 'ГГГГ-ММ-ДД' -> мс, либо null, если такой даты нет. */
export function parseDate(text) {
  const ms = /^\d{4}-\d\d-\d\d$/.test(text ?? '') ? Date.parse(`${text}T00:00:00Z`) : NaN;
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(text) ? ms : null;
}

export const addDays = (date, days) => new Date(parseDate(date) + days * DAY_MS).toISOString().slice(0, 10);

/** Дата и минута от полуночи -> момент; null, если такого времени нет. */
export const momentOf = (date, minute, tz) => toUtc(parseDate(date) + minute * 60_000, tz);

/** Начало местных суток. Где в полночь переводят часы, сутки начинаются с первого существующего времени. */
export function dayStart(date, tz) {
  for (let wall = parseDate(date); ; wall += STEP_MS) {
    const utc = toUtc(wall, tz);
    if (utc !== null) return utc;
  }
}

/** То же местное время через weeks недель; null, если его нет из-за перевода часов. */
export const plusWeeks = (ms, weeks, tz) => toUtc(wallClock(ms, tz) + weeks * 7 * DAY_MS, tz);
