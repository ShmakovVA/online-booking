import { formatPhone, h, post } from './dom.js';

const nav = document.querySelector('#nav');

async function logout() {
  await post('/auth/logout');
  location.assign('/');
}

/**
Меню профиля. Закрытие по щелчку мимо и по Escape даёт сам браузер (popover).
*/
function profile(me) {
  const name = me.user ? `${me.user.firstName} ${me.user.lastName}` : me.google.email;
  const menu = h(
    'div',
    { className: 'menu', id: 'profile', popover: 'auto' },
    me.user && h('div', {}, name),
    me.user && h('div', { className: 'muted' }, formatPhone(me.user.phone)),
    me.google.email && h('div', { className: 'muted' }, me.google.email),
    h('button', { type: 'button', className: 'plain exit', onclick: logout }, 'Выйти'),
  );
  const button = h(
    'button',
    { type: 'button', className: 'avatar', ariaLabel: 'Профиль', popoverTargetElement: menu },
    name[0].toUpperCase(),
  );
  return [button, menu];
}

export function drawNav(me) {
  nav.replaceChildren(
    h(
      'b',
      { className: 'brand' },
      h('span', { className: 'orbit' }),
      h('span', { className: 'brand-name' }, 'Онлайн-запись'),
    ),
    h('a', { href: me.user ? '/admin' : '/' }, me.isAdmin ? 'Календарь' : 'Для бизнеса'),
    h('a', { href: '/my' }, 'Мои записи'),
    ...(me.user || me.google.email ? profile(me) : []),
  );
}
