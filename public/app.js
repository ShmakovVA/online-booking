import { admin, home } from './admin.js';
import { booking, my } from './client.js';
import { api, h, main } from './dom.js';
import { drawNav } from './nav.js';

try {
  const me = await api('/me');
  drawNav(me);
  const path = location.pathname;
  if (path === '/admin') await admin(me, new URLSearchParams(location.search).get('business') ?? '');
  else if (path === '/my') await my(me);
  else if (path.startsWith('/c/')) await booking(me, path.slice(3));
  else if (me.isAdmin) location.replace('/admin');
  else home(me);
} catch (error) {
  main.replaceChildren(h('h1', {}, 'Не получилось открыть страницу'), h('p', { className: 'error' }, error.message));
}
