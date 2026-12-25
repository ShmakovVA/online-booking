import { h } from './dom.js';

const SHOW_MS = 5000;
const MAX = 3;

// Место для уведомлений есть на странице заранее: так программы экранного доступа читают новые сообщения.
const stack = h('div', { className: 'toasts' });
stack.setAttribute('role', 'status');
document.body.append(stack);

/** Короткое уведомление внизу экрана. Нажатиям не мешает и исчезает само. */
export function toast(text) {
  const item = h('div', { className: 'toast' }, text);
  stack.append(item);
  while (stack.children.length > MAX) stack.firstElementChild.remove();
  setTimeout(() => item.remove(), SHOW_MS);
}

/**
 * Копирует текст, когда завершится ready. Вызывать нужно сразу в обработчике нажатия:
 * Safari разрешает запись в буфер только в этот момент, а сам текст может прийти позже.
 * @returns {Promise<boolean>} удалось ли скопировать
 */
export async function copyWhenReady(text, ready = Promise.resolve()) {
  try {
    const content = ready.then(() => new Blob([text], { type: 'text/plain' }));
    content.catch(() => {}); // ошибку сохранения покажет сама форма
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': content })]);
    return true;
  } catch {
    return false;
  }
}
