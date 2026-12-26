import { formatPhone, h, post } from './dom.js';

const nav = document.querySelector('#nav');

async function logout() {
  await post('/auth/logout');
  location.assign('/');
}

/** Фото лежит поверх первой буквы имени: если оно не загрузится, останется буква. */
function photo(url) {
  const img = h('img', { alt: '', width: 44, height: 44, referrerPolicy: 'no-referrer' });
  img.addEventListener('error', () => img.remove());
  img.src = url;
  return img;
}

/** Меню профиля. Закрытие по щелчку мимо и по Escape даёт сам браузер (popover). */
function profile(me) {
  const phone = me.user && formatPhone(me.user.phone);
  const name = me.user ? `${me.user.firstName} ${me.user.lastName}` : me.google.email;
  const menu = h(
    'div',
    { className: 'menu', id: 'profile', popover: 'auto' },
    me.user && h('div', {}, name),
    me.user && me.google.email && h('div', { className: 'muted' }, phone),
    h(
      'div',
      { className: 'links' },
      h('a', { href: '/my' }, 'Мои брони'),
      me.user && !me.isAdmin && h('a', { href: '/admin' }, 'Создать бизнес'),
    ),
    h(
      'div',
      { className: 'account' },
      h('span', { className: 'muted', title: me.google.email ?? '' }, me.google.email ?? phone),
      h('button', { type: 'button', className: 'plain exit', onclick: logout }, 'Выйти'),
    ),
  );
  const button = h(
    'button',
    { type: 'button', className: 'avatar', ariaLabel: 'Профиль', popoverTargetElement: menu },
    name[0].toUpperCase(),
    me.google.picture && photo(me.google.picture),
  );
  return [button, menu];
}

/** Две буквы для кружка: «Студия танца» — СТ, «Б1» — Б1. */
function initials(name) {
  const words = name.split(/\s+/).filter((w) => /[\p{L}\d]/u.test(w));
  const letters = (text) => text.replaceAll(/[^\p{L}\d]/gu, '');
  const short = words.length > 1 ? words.slice(0, 2).map((w) => letters(w)[0]) : [...letters(name)].slice(0, 2);
  return short.join('').toUpperCase();
}

/**
 * Открытый бизнес: название под именем сервиса, выбор в кружке слева от профиля.
 * Сам список прозрачный и лежит поверх букв, поэтому выбор открывается привычный, как везде в системе.
 */
export function showBusiness(name, select) {
  nav.querySelector('.business')?.remove();
  nav.querySelector('.current').textContent = name;
  const circle = h(
    'div',
    { className: 'business', title: name },
    h('span', { ariaHidden: 'true' }, initials(name)),
    select,
  );
  nav.querySelector('.avatar').before(circle);
}

/** В шапке знак, открытый бизнес и профиль. Знак ведёт на главный экран: администратора это его календарь. */
export function drawNav(me) {
  const signedIn = me.user || me.google.email;
  nav.replaceChildren(
    h(
      'a',
      { className: 'brand', href: me.isAdmin ? '/admin' : '/' },
      h('span', { className: 'orbit' }),
      h('span', {}, 'Аренда залов', h('small', { className: 'current' })),
    ),
    ...(signedIn ? profile(me) : [h('a', { href: '/my' }, 'Мои брони')]),
  );
}
