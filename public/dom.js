import { toastError } from './toast.js';

export const main = document.querySelector('#main');

// Текст вставляется только как текстовые узлы, поэтому данные пользователей не могут стать разметкой.
export function h(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children.flat().filter((c) => ![null, undefined, false].includes(c)));
  return element;
}

export async function api(path, method = 'GET', body) {
  let res;
  try {
    res = await fetch('/api' + path, {
      method,
      headers: body && { 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('Нет связи с сервером. Попробуйте ещё раз');
  }
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}

/**
 * Защита от гонок: ответы приходят в любом порядке, а нужен только ответ на последний выбор.
 * @returns {<T>(answer: Promise<T>) => Promise<T | undefined>} undefined, если выбор уже сменился
 */
export function latest() {
  let last;
  return async (answer) => {
    last = answer;
    try {
      const value = await answer;
      return last === answer ? value : undefined;
    } catch (error) {
      if (last === answer) throw error;
    }
  };
}

export const post = (path, body = {}) => api(path, 'POST', body);
export const browserTz = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;
export const fmt = (ms, timeZone, options) => new Intl.DateTimeFormat('ru-RU', { timeZone, ...options }).format(ms);
const dayKey = (ms, tz) => fmt(ms, tz, { year: 'numeric', month: '2-digit', day: '2-digit' });
export const time = (ms, tz) => fmt(ms, tz, { hour: '2-digit', minute: '2-digit' });
export const when = (ms, tz) => `${fmt(ms, tz, { weekday: 'short', day: 'numeric', month: 'long' })}, ${time(ms, tz)}`;

/** 1500 -> «1 500 ₽». */
export const money = (rubles) =>
  new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 0 }).format(rubles);
/** «18:00–20:30», для конца в другие сутки добавляется дата. */
export function span(from, to, tz) {
  const isSameDay = dayKey(from, tz) === dayKey(to - 1, tz);
  const date = isSameDay ? '' : `, ${fmt(to, tz, { day: 'numeric', month: 'short' })}`;
  return `${time(from, tz)}–${time(to, tz)}${date}`;
}
/** 90 -> «1,5 ч». */
export const hoursText = (minutes) => `${String(minutes / 60).replace('.', ',')} ч`;
/** 570 -> «09:30». */
export const clock = (minute) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

export const field = (label, properties) => h('label', {}, label, h('input', properties));
export const nameFields = (me) => [
  field('Имя', {
    name: 'firstName',
    required: true,
    maxLength: 60,
    autocomplete: 'given-name',
    value: me?.firstName ?? '',
  }),
  field('Фамилия', {
    name: 'lastName',
    required: true,
    maxLength: 60,
    autocomplete: 'family-name',
    value: me?.lastName ?? '',
  }),
];
export const phoneField = (me) =>
  field('Телефон', {
    name: 'phone',
    type: 'tel',
    required: true,
    autocomplete: 'tel',
    placeholder: '+7 900 123-45-67',
    value: me?.phone ?? '',
  });

/** Выпадающий список с подписью. options: [значение, текст][]. */
export function choice(label, properties, options, chosen) {
  const select = h(
    'select',
    properties,
    options.map(([value, text]) => h('option', { value, selected: value === chosen }, text)),
  );
  return h('label', {}, label, select);
}

/** Меняет варианты списка и выбирает нужный. */
export function fill(select, options, chosen) {
  select.replaceChildren(...options.map(([value, text]) => h('option', { value }, text)));
  select.value = chosen;
}

const NO_BREAK = String.fromCodePoint(160); // дата не разрывается на две строки

/** «Ближайший свободный: пн, 28 декабря»: сразу открывает его. */
export const nextDay = (date, open) =>
  h(
    'button',
    { type: 'button', className: 'plain small next-day', onclick: () => open(date) },
    `Ближайший свободный: ${fmt(Date.parse(date), 'UTC', { weekday: 'short', day: 'numeric', month: 'long' }).split(' ').join(NO_BREAK)}`,
  );

/** Окно поверх страницы. Клавиатура, Escape и возврат фокуса работают средствами браузера. */
export function openDialog(title, ...content) {
  const close = h('button', { type: 'button', className: 'plain small', onclick: () => dialog.close() }, 'Закрыть');
  const dialog = h(
    'dialog',
    { onclose: () => dialog.remove(), ariaLabel: title },
    h('div', { className: 'dialog-head' }, h('h2', {}, title), close),
    ...content,
  );
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function form(fields, buttonText, onSubmit) {
  const button = h('button', {}, buttonText);
  return h(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        button.disabled = true;
        try {
          await onSubmit(Object.fromEntries(new FormData(e.target)));
        } catch (error) {
          toastError(error);
        } finally {
          button.disabled = false;
        }
      },
    },
    fields,
    button,
  );
}

/** Группы цифр помогают заметить опечатку: +7 900 123-45-67. */
export const formatPhone = (phone) => phone.replace(/^(\+7)(\d{3})(\d{3})(\d{2})(\d{2})$/, '$1 $2 $3-$4-$5');

/** Шаг подтверждения телефона: заменяет содержимое box формой с кодом. */
export async function confirmPhone(box, data, onCode, back) {
  const { phone } = await post('/auth/code', { phone: data.phone });
  box.replaceChildren(
    h('h2', {}, 'Подтвердите телефон'),
    h('p', { className: 'phone' }, formatPhone(phone)),
    h('p', { className: 'muted' }, 'Проверьте номер: по нему вы будете входить. Тестовый код: 0000'),
    form(
      [
        field('Код', {
          name: 'code',
          required: true,
          inputMode: 'numeric',
          autocomplete: 'one-time-code',
          maxLength: 4,
        }),
      ],
      'Подтвердить',
      ({ code }) => onCode({ ...data, code }),
    ),
    h('button', { type: 'button', className: 'link', onclick: back }, 'Изменить номер или имя'),
  );
  box.querySelector('input').focus();
}

/** Перерисовка создаёт новые кнопки; возвращаем фокус на ту же позицию, чтобы работала клавиатура. */
export function keepFocus(render) {
  const group = document.activeElement?.closest('[role=group]');
  const index = group ? [...group.children].indexOf(document.activeElement) : -1;
  render();
  if (index >= 0) {
    document.querySelector(`[role=group][aria-label="${CSS.escape(group.ariaLabel)}"]`)?.children[index]?.focus();
  }
}

/** Если сервис требует Google, а входа ещё не было, вместо формы показываем кнопку входа. */
export function googleGate(me) {
  return !me.google.required || me.google.email
    ? null
    : h(
        'section',
        {},
        h('h2', {}, 'Вход через Google'),
        h('p', { className: 'muted' }, 'Он защищает ваш номер телефона и записи от посторонних.'),
        h(
          'a',
          { className: 'button', href: `/auth/google?next=${encodeURIComponent(location.pathname)}` },
          'Войти через Google',
        ),
      );
}

/** register(phone) открывает регистрацию, если номер при входе оказался незнакомым. */
export function loginBox(me, done, register) {
  const gate = googleGate(me);
  if (gate) return gate;
  const box = h('section');
  const unknown = (data) => {
    box.replaceChildren(
      h('h2', {}, 'Номер не найден'),
      h('p', { className: 'phone' }, formatPhone(data.phone)),
      h('p', { className: 'muted' }, 'С этим номером ещё не регистрировались. Проверьте, нет ли в нём опечатки.'),
      h(
        'div',
        { className: 'actions' },
        h('button', { type: 'button', onclick: () => start(data) }, 'Исправить номер'),
        h(
          'button',
          { type: 'button', className: 'plain', onclick: () => register(data.phone) },
          'Зарегистрировать этот номер',
        ),
      ),
    );
    box.querySelector('button').focus();
  };
  const login = async (data) => {
    try {
      done(await post('/auth/login', data));
    } catch (error) {
      if (error.status !== 404) throw error;
      const { phone } = await post('/auth/code', { phone: data.phone });
      unknown({ phone });
    }
  };
  const start = (data) =>
    box.replaceChildren(
      h('h2', {}, 'Вход'),
      form([phoneField(data)], 'Получить код', (d) => confirmPhone(box, d, login, () => start(d))),
    );
  start({ phone: me.google.phone });
  return box;
}

export function chips(groupLabel, items, isOn, onClick) {
  const group = h(
    'div',
    { className: 'chips' },
    items.map(({ value, label, note, disabled }) => {
      const b = h(
        'button',
        { type: 'button', disabled: Boolean(disabled), onclick: () => onClick(value) },
        label,
        note && h('small', {}, note),
      );
      b.setAttribute('aria-pressed', String(isOn(value)));
      return b;
    }),
  );
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', groupLabel);
  return group;
}
