import { h, post } from './dom.js';

const nav = document.querySelector('#nav');

const logout = () =>
  h(
    'button',
    {
      type: 'button',
      className: 'link',
      onclick: async () => {
        await post('/auth/logout');
        location.assign('/');
      },
    },
    'Выйти',
  );

export function drawNav(me) {
  nav.replaceChildren(
    h(
      'b',
      { className: 'brand' },
      h('span', { className: 'orbit' }),
      h('span', { className: 'brand-name' }, 'Онлайн-запись'),
    ),
    ...(me.user
      ? [
          h('a', { href: '/admin' }, me.isAdmin ? 'Календарь' : 'Создать календарь'),
          h('a', { href: '/my' }, 'Мои записи'),
          logout(),
        ]
      : [
          h('a', { href: '/' }, 'Для бизнеса'),
          h('a', { href: '/my' }, 'Мои записи'),
          ...(me.google.email ? [h('span', { className: 'muted' }, me.google.email), logout()] : []),
        ]),
  );
}
