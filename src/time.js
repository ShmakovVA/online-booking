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

/**
Местное время в поясе tz, представленное как «псевдо-UTC» в мс.
*/
function wallClock(ms, tz) {
  const p = Object.fromEntries(
    formatter(tz)
      .formatToParts(ms)
      .map((x) => [x.type, Number(x.value)]),
  );
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/**
Местное время -> UTC. null, если такого времени нет (перевод часов вперёд).
*/
function toUtc(wall, tz) {
  let utc = wall - (wallClock(wall, tz) - wall);
  utc -= wallClock(utc, tz) - wall;
  return wallClock(utc, tz) === wall ? utc : null;
}

/**
Все слоты календаря, начиная с now, на days дней вперёд (сегодня включительно).
*/
export function generateSlots(calendar, now, days) {
  const local = new Date(wallClock(now, calendar.timezone));
  const slots = [];
  for (let index = 0; index < days; index++) {
    const day = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + index));
    if (!calendar.days.includes(day.getUTCDay() || 7)) continue;
    for (const hour of calendar.hours) {
      const startsAt = toUtc(day.getTime() + hour * 3_600_000, calendar.timezone);
      if (startsAt !== null && startsAt > now) slots.push(startsAt);
    }
  }
  return slots;
}
