import {
  api,
  chips,
  choice,
  clock,
  field,
  fill,
  form,
  h,
  hoursText,
  keepFocus,
  money,
  openDialog,
  post,
} from './dom.js';
import { STEP_MIN } from './time.js';
import { copyWhenReady, toast, toastError } from './toast.js';

const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const FULL_DAYS = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
const DAY_MIN = 1440;
const TIMES = Array.from({ length: DAY_MIN / STEP_MIN + 1 }, (_, i) => i * STEP_MIN).map((m) => [String(m), clock(m)]);
const NEW_ROOM = {
  name: 'Зал 1',
  location: '',
  hours: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [d, [540, 1320]])),
  minMinutes: 60,
  price: 1000,
  rules: [],
  discounts: [],
  active: true,
};

const remove = (label, onclick) =>
  h('button', { type: 'button', className: 'link', ariaLabel: label, onclick }, 'Убрать');

/** Начало и конец отрезка. Конец всегда позже начала, поэтому лишних вариантов в списке нет. */
function period([fromLabel, toLabel], range, properties, save) {
  const [from, to] = range;
  const after = (start) => TIMES.filter(([m]) => Number(m) > start);
  const end = choice(
    toLabel,
    { ...properties, onchange: (e) => save(1, Number(e.target.value)) },
    after(from),
    String(to),
  );
  const select = end.querySelector('select');
  const onchange = (e) => {
    const start = Number(e.target.value);
    const last = Math.max(Number(select.value), Math.min(start + 60, DAY_MIN));
    save(0, start);
    save(1, last);
    fill(select, after(start), String(last));
  };
  return [choice(fromLabel, { ...properties, onchange }, TIMES.slice(0, -1), String(from)), end];
}

/** Часы работы: по строке на день недели. */
function hoursEditor(state, redraw) {
  const row = (name, i) => {
    const day = i + 1;
    const toggle = h('input', {
      type: 'checkbox',
      checked: Object.hasOwn(state.hours, day),
      onchange: (e) => {
        if (e.target.checked) state.hours[day] = [540, 1320];
        else delete state.hours[day];
        redraw();
      },
    });
    return h(
      'div',
      { className: 'hours-row' },
      h('label', { className: 'check' }, toggle, h('span', {}, DAYS[i])),
      period(
        [`${name}, открытие`, `${name}, закрытие`],
        state.hours[day] ?? [540, 1320],
        { disabled: !Object.hasOwn(state.hours, day) },
        (index, minute) => {
          state.hours[day][index] = minute;
        },
      ),
    );
  };
  const spread = () => {
    const first = Object.values(state.hours)[0];
    if (!first) return;
    for (const day of Object.keys(state.hours)) state.hours[day] = [...first];
    redraw();
  };
  return h(
    'fieldset',
    { className: 'hours' },
    h('legend', {}, 'Часы работы'),
    FULL_DAYS.map((name, i) => row(name, i)),
    h('button', { type: 'button', className: 'link', onclick: spread }, 'Одинаково для всех рабочих дней'),
  );
}

function rulesEditor(state, redraw) {
  const rule = (r, i) =>
    h(
      'div',
      { className: 'rule' },
      chips(
        `Дни тарифа ${i + 1}`,
        DAYS.map((label, d) => ({ value: d + 1, label })),
        (v) => r.days.includes(v),
        (v) => {
          r.days = r.days.includes(v) ? r.days.filter((d) => d !== v) : [...r.days, v];
          keepFocus(redraw);
        },
      ),
      h(
        'div',
        { className: 'triple' },
        period(['С', 'До'], [r.from, r.to], {}, (index, minute) => {
          r[index ? 'to' : 'from'] = minute;
        }),
        field('₽ за час', {
          type: 'number',
          min: 0,
          required: true,
          value: r.price,
          oninput: (e) => (r.price = Number(e.target.value)),
        }),
      ),
      remove(`Убрать тариф ${i + 1}`, () => {
        state.rules.splice(i, 1);
        redraw();
      }),
    );
  const add = () => {
    state.rules.push({ days: [6, 7], from: 0, to: DAY_MIN, price: state.price });
    redraw();
  };
  return h(
    'fieldset',
    {},
    h('legend', {}, 'Особые тарифы'),
    h('p', { className: 'muted' }, 'Например, вечер или выходные. В остальное время действует основная цена.'),
    state.rules.map((r, i) => rule(r, i)),
    h('button', { type: 'button', className: 'plain small', onclick: add }, 'Добавить тариф'),
  );
}

function discountsEditor(state, redraw) {
  const lengths = Array.from({ length: 23 }, (_, i) => (i + 2) * 60).map((m) => [String(m), hoursText(m)]);
  const item = (d, i) =>
    h(
      'div',
      { className: 'triple' },
      choice('От', { onchange: (e) => (d.minutes = Number(e.target.value)) }, lengths, String(d.minutes)),
      field('Скидка, %', {
        type: 'number',
        min: 1,
        max: 99,
        required: true,
        value: d.percent,
        oninput: (e) => (d.percent = Number(e.target.value)),
      }),
      remove(`Убрать скидку ${i + 1}`, () => {
        state.discounts.splice(i, 1);
        redraw();
      }),
    );
  const add = () => {
    state.discounts.push({ minutes: 180 + state.discounts.length * 60, percent: 10 });
    redraw();
  };
  return h(
    'fieldset',
    {},
    h('legend', {}, 'Скидки за длительность'),
    state.discounts.map((d, i) => item(d, i)),
    h('button', { type: 'button', className: 'plain small', onclick: add }, 'Добавить скидку'),
  );
}

/** Форма зала. Введённое живёт в state, поэтому перерисовка списков ничего не теряет. */
function roomForm(b, rooms, room, done) {
  const box = h('div');
  const state = structuredClone(
    room ?? { ...NEW_ROOM, name: rooms.length > 0 ? `Зал ${rooms.length + 1}` : NEW_ROOM.name },
  );
  let count = 1;
  const text = (key) => (e) => {
    state[key] = e.target.value;
  };
  const isFirst = rooms.length === 0;
  const submit = async () => {
    if (room) {
      await api(`/admin/rooms/${room.id}?business=${b.slug}`, 'PUT', state);
      return done(`Зал сохранён: ${state.name}`);
    }
    const creating = post(`/admin/rooms?business=${b.slug}`, { ...state, count });
    // Страница клиента оживает с первым залом, тогда же копируем ссылку на неё.
    const copying = isFirst && copyWhenReady(`${location.origin}/c/${b.slug}`, creating);
    await creating;
    if (!isFirst) return done(count > 1 ? `Залы созданы: ${count}` : `Зал создан: ${state.name}`);
    return done(`Календарь готов. Ссылка для клиентов ${(await copying) ? 'скопирована' : 'под календарём'}`);
  };
  const draw = () => {
    const copyFrom =
      !room &&
      !isFirst &&
      choice(
        'Взять настройки из зала',
        {
          onchange: (e) => {
            const source = rooms.find((r) => String(r.id) === e.target.value);
            if (source) Object.assign(state, structuredClone({ ...source, name: state.name }));
            draw();
          },
        },
        [['', 'Не копировать'], ...rooms.map((r) => [String(r.id), r.name])],
        '',
      );
    const amount =
      !room &&
      field('Сколько одинаковых залов создать', {
        type: 'number',
        min: 1,
        max: 50,
        required: true,
        value: count,
        oninput: (e) => {
          count = Number(e.target.value);
        },
      });
    const shut =
      room &&
      h(
        'label',
        { className: 'check' },
        h('input', { type: 'checkbox', checked: state.active, onchange: (e) => (state.active = e.target.checked) }),
        h('span', {}, 'Открыт для бронирования'),
      );
    // Готовые адреса подсказываются, новый можно просто ввести.
    const addressField = field('Адрес (необязательно)', {
      maxLength: 100,
      value: state.location,
      oninput: text('location'),
    });
    const known = [...new Set(rooms.map((r) => r.location).filter(Boolean))];
    addressField.append(
      h(
        'datalist',
        { id: 'addresses' },
        known.map((value) => h('option', { value })),
      ),
    );
    addressField.querySelector('input').setAttribute('list', 'addresses');
    box.replaceChildren(
      form(
        [
          copyFrom,
          field('Название зала', { required: true, maxLength: 60, value: state.name, oninput: text('name') }),
          addressField,
          h(
            'div',
            { className: 'pair' },
            field('Цена за час, ₽', {
              type: 'number',
              min: 0,
              max: 1_000_000,
              required: true,
              value: state.price,
              oninput: (e) => (state.price = Number(e.target.value)),
            }),
            choice(
              'Минимальная бронь',
              { onchange: (e) => (state.minMinutes = Number(e.target.value)) },
              [30, 60, 90, 120, 180, 240].map((m) => [String(m), hoursText(m)]),
              String(state.minMinutes),
            ),
          ),
          hoursEditor(state, draw),
          rulesEditor(state, draw),
          discountsEditor(state, draw),
          amount,
          shut,
        ].filter(Boolean),
        room ? 'Сохранить' : 'Создать',
        submit,
      ),
    );
  };
  draw();
  return box;
}

/** Первый зал создаётся прямо на экране, без лишних окон. */
export const firstRoom = (b, done) => h('section', {}, h('h2', {}, 'Первый зал'), roomForm(b, [], null, done));

const hoursSummary = (hours) => {
  const days = Object.entries(hours);
  const isSame = days.every(([, [from, to]]) => from === days[0][1][0] && to === days[0][1][1]);
  const range = isSame ? `${clock(days[0][1][0])}–${clock(days[0][1][1])}` : 'часы по дням';
  const names = days.length === 7 ? 'каждый день' : days.map(([d]) => DAYS[Number(d) - 1]).join(', ');
  return [`${names}, `, h('span', { className: 'whole' }, range)];
};

/** Адреса бизнеса: переименование сразу меняет их у всех залов, у клиентов и в отчёте. */
function addressSection(b, locations, reload) {
  const url = (l, action = '') => `/admin/locations/${l.id}${action}?business=${b.slug}`;
  const rename = (l) => {
    const dialog = openDialog(
      'Адрес',
      form(
        [field('Адрес', { name: 'name', required: true, maxLength: 100, value: l.name })],
        'Сохранить',
        async (d) => {
          await post(url(l), d);
          dialog.close();
          await reload();
          toast(`Адрес сохранён: ${d.name}`);
        },
      ),
    );
  };
  const erase = async (l) => {
    try {
      await post(url(l, '/remove'));
      await reload();
      toast(`Адрес удалён: ${l.name}`);
    } catch (error) {
      toastError(error);
    }
  };
  const button = (text, l, onclick) =>
    h('button', { type: 'button', className: 'plain small', ariaLabel: `${text}: ${l.name}`, onclick }, text);
  return h(
    'section',
    {},
    h('h2', {}, 'Адреса'),
    locations.map((l) =>
      h(
        'div',
        { className: 'row' },
        h('div', {}, l.name, h('div', { className: 'muted' }, `Залов: ${l.rooms}`)),
        h(
          'div',
          { className: 'row-actions' },
          l.rooms === 0 && button('Удалить', l, () => erase(l)),
          button('Переименовать', l, () => rename(l)),
        ),
      ),
    ),
    h('p', { className: 'muted' }, 'Новый адрес появляется здесь, когда вы указываете его в настройках зала.'),
  );
}

export function roomsPanel(b, { rooms, locations, promos }, reload) {
  const edit = (room) => {
    const dialog = openDialog(
      room ? room.name : 'Новый зал',
      roomForm(b, rooms, room, async (message) => {
        dialog.close();
        await reload();
        toast(message);
      }),
    );
  };
  const row = (r) =>
    h(
      'div',
      { className: 'row' },
      h(
        'div',
        {},
        h('div', {}, r.name, !r.active && h('span', { className: 'muted' }, ' (закрыт для бронирования)')),
        h('div', { className: 'muted' }, r.location && `${r.location} · `, hoursSummary(r.hours)),
        h(
          'div',
          { className: 'muted' },
          `${money(r.price)} в час, от ${hoursText(r.minMinutes)}`,
          r.rules.length > 0 && `, особых тарифов: ${r.rules.length}`,
          r.discounts.length > 0 && `, скидок: ${r.discounts.length}`,
        ),
      ),
      h(
        'button',
        { type: 'button', className: 'plain small', ariaLabel: `Изменить: ${r.name}`, onclick: () => edit(r) },
        'Изменить',
      ),
    );
  const promoRow = (p) =>
    h(
      'div',
      { className: 'row' },
      h(
        'div',
        {},
        `${p.code}: −${p.percent}%`,
        h('div', { className: 'muted' }, `Использован: ${p.used}`, p.maxUses && ` из ${p.maxUses}`),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'plain small',
          ariaLabel: `Удалить промокод ${p.code}`,
          onclick: async () => {
            if (!confirm(`Удалить промокод ${p.code}?`)) return;
            await post(`/admin/promos/remove?business=${b.slug}`, { code: p.code });
            await reload();
            toast(`Промокод удалён: ${p.code}`);
          },
        },
        'Удалить',
      ),
    );
  return [
    h(
      'section',
      {},
      h(
        'div',
        { className: 'section-head' },
        h('h2', {}, `Залы: ${b.name}`),
        h('button', { type: 'button', className: 'small', onclick: () => edit(null) }, 'Добавить зал'),
      ),
      rooms.map((r) => row(r)),
    ),
    locations.length > 0 ? addressSection(b, locations, reload) : '',
    h(
      'section',
      {},
      h('h2', {}, 'Промокоды'),
      promos.map((p) => promoRow(p)),
      form(
        [
          field('Промокод', { name: 'code', required: true, maxLength: 30, autocomplete: 'off' }),
          h(
            'div',
            { className: 'pair' },
            field('Скидка, %', { name: 'percent', type: 'number', min: 1, max: 100, required: true, value: 10 }),
            field('Сколько раз (пусто: без предела)', { name: 'maxUses', type: 'number', min: 1 }),
          ),
        ],
        'Добавить промокод',
        async (d) => {
          await post(`/admin/promos?business=${b.slug}`, {
            code: d.code,
            percent: Number(d.percent),
            maxUses: d.maxUses ? Number(d.maxUses) : null,
          });
          await reload();
          toast(`Промокод добавлен: ${d.code.toUpperCase()}`);
        },
      ),
    ),
  ];
}
