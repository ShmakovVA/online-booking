import { home } from './admin.js';
import {
  api,
  chips,
  confirmPhone,
  dayKey,
  fmt,
  form,
  googleGate,
  h,
  keepFocus,
  loginBox,
  main,
  nameFields,
  phoneField,
  post,
  time,
  when,
} from './dom.js';
import { drawNav } from './nav.js';
import { toast } from './toast.js';

export async function calendar(me, slug) {
  let chosen = null;
  let day = null;
  const draw = async (notice) => {
    const c = await api(`/calendars/${slug}`);
    const tz = c.timezone;
    const byDay = Map.groupBy(c.slots, (s) => dayKey(s.startsAt, tz));
    if (!byDay.has(day)) day = [...byDay].find(([, list]) => list.some((s) => s.free))?.[0] ?? [...byDay.keys()][0];
    const picker = h('section');
    const box = h('section');
    const render = () => {
      picker.replaceChildren(
        h('h2', {}, 'Выберите дату и время'),
        ...(byDay.size > 0
          ? [
              chips(
                'Дата',
                [...byDay].map(([value, list]) => ({
                  value,
                  label: fmt(list[0].startsAt, tz, { day: 'numeric', month: 'short' }),
                  note: list.some((s) => s.free) ? fmt(list[0].startsAt, tz, { weekday: 'short' }) : 'мест нет',
                })),
                (v) => v === day,
                (v) => {
                  day = v;
                  chosen = null;
                  keepFocus(render);
                },
              ),
              chips(
                'Время',
                byDay.get(day).map((s) => ({
                  value: s.startsAt,
                  label: time(s.startsAt, tz),
                  disabled: !s.free,
                  note: s.free ? c.format === 'group' && `мест: ${s.free}` : 'занято',
                })),
                (v) => v === chosen,
                (v) => {
                  chosen = v;
                  keepFocus(render);
                },
              ),
              h('p', { className: 'muted' }, `Длительность 60 минут. Время указано в поясе ${tz}.`),
            ]
          : [h('p', { className: 'muted' }, 'На ближайшие две недели свободного расписания нет.')]),
      );
      box.hidden = !chosen;
      if (chosen) details(me.user);
    };
    const book = async (d) => {
      try {
        await post(`/calendars/${slug}/bookings`, { ...d, startsAt: chosen });
      } catch (error) {
        if (error.status !== 409) throw error;
        chosen = null;
        me = await api('/me');
        return draw(error.message); // место успели занять: показываем свежее расписание
      }
      drawNav(await api('/me'));
      main.replaceChildren(
        h('div', { className: 'orbit big' }),
        h('h1', {}, 'Вы записаны'),
        h('section', {}, h('h2', {}, c.title), h('p', {}, when(chosen, tz)), h('a', { href: '/my' }, 'Мои записи')),
      );
    };
    const details = (data) =>
      googleGate(me)
        ? box.replaceChildren(...googleGate(me).childNodes)
        : box.replaceChildren(
            h('h2', {}, when(chosen, tz)),
            form([...nameFields(data), phoneField(data)], 'Записаться', async (d) => {
              const { phone } = await post('/auth/code', { phone: d.phone });
              return phone === me.user?.phone ? book(d) : confirmPhone(box, d, book, () => details(d));
            }),
          );
    render();
    main.replaceChildren(h('h1', {}, c.title), notice ? h('p', { className: 'error' }, notice) : '', picker, box);
  };
  await draw();
}

export async function my(me) {
  if (!me.user) {
    return main.replaceChildren(
      h('h1', {}, 'Мои записи'),
      loginBox(
        me,
        () => location.reload(),
        (number) => home(me, number),
      ),
    );
  }
  const { bookings } = await api('/my/bookings');
  const now = Date.now();
  const upcoming = bookings.filter((b) => !b.cancelledAt && b.startsAt > now);
  const past = bookings.filter((b) => b.cancelledAt || b.startsAt <= now).toReversed();
  const error = h('p', { className: 'error' });
  const row = (b, action) =>
    h(
      'div',
      { className: 'row' },
      h(
        'div',
        {},
        h('div', {}, when(b.startsAt, b.timezone)),
        h('div', { className: 'muted' }, h('a', { href: `/c/${b.slug}` }, b.title), ` · ${b.timezone}`),
      ),
      action,
    );
  const hint = h(
    'p',
    { className: 'muted' },
    'Здесь видно, куда записаны вы сами. ',
    me.isAdmin && h('a', { href: '/admin' }, 'Записи ваших клиентов в календаре'),
  );
  main.replaceChildren(
    h('h1', {}, 'Мои записи'),
    hint,
    h(
      'section',
      {},
      h('h2', {}, 'Предстоящие'),
      upcoming.length > 0
        ? upcoming.map((b) =>
            row(
              b,
              h(
                'button',
                {
                  className: 'plain',
                  onclick: async (e) => {
                    if (!confirm('Отменить запись?')) return;
                    e.target.disabled = true;
                    try {
                      await post(`/my/bookings/${b.id}/cancel`);
                      await my(me);
                      toast('Запись отменена, место освобождено');
                    } catch (error_) {
                      error.textContent = error_.message;
                      e.target.disabled = false;
                    }
                  },
                },
                'Отменить',
              ),
            ),
          )
        : h('p', { className: 'muted' }, 'Предстоящих записей нет.'),
      error,
    ),
    (past.length > 0 &&
      h(
        'section',
        {},
        h('h2', {}, 'Прошедшие и отменённые'),
        past.map((b) => row(b, h('span', { className: 'muted' }, b.cancelledAt ? 'отменена' : 'прошла'))),
      )) ||
      '',
  );
}
