import { h } from './dom.js';

let onHash;

/**
 * Переключатель разделов. Это обычные ссылки на #раздел: работают «Назад», обновление страницы и клавиатура.
 * Разделы только скрываются, поэтому введённое в формах не теряется.
 * @param {string} label название для программ экранного доступа
 * @param {{ id: string, title: string, badge?: HTMLElement, content: HTMLElement[] }[]} tabs
 */
export function tabbed(label, tabs) {
  const links = tabs.map(({ id, title, badge }) => h('a', { href: `#${id}` }, title, badge));
  const panels = tabs.map(({ id, content }) => h('div', { className: `panel ${id}` }, content));
  const switcher = h('nav', { className: 'tabs', ariaLabel: label }, links);
  switcher.style.setProperty('--count', String(tabs.length));

  const select = () => {
    const wanted = tabs.findIndex(({ id }) => `#${id}` === location.hash);
    const current = Math.max(wanted, 0);
    switcher.style.setProperty('--current', String(current));
    for (const [i, link] of links.entries()) {
      link.ariaCurrent = i === current ? 'page' : null;
      panels[i].hidden = i !== current;
    }
  };
  // При перерисовке экрана прежний обработчик заменяется, а не накапливается.
  removeEventListener('hashchange', onHash);
  onHash = () => {
    select();
    scrollTo(0, 0);
  };
  addEventListener('hashchange', onHash);
  select();
  return [switcher, panels];
}
