const SHOW_MS = 5000;
const ERROR_MS = 7000;
const MAX = 3;

// Место для уведомлений есть на странице заранее: так программы экранного доступа читают новые сообщения.
const stack = document.createElement('div');
stack.className = 'toasts';
stack.popover = 'manual'; // верхний слой браузера: уведомление видно и поверх открытого окна
stack.setAttribute('role', 'status');
document.body.append(stack);

/** Всё, что вне открытого окна, браузер отключает, поэтому на время окна уведомления переезжают в него. */
function raise(parent = document.querySelector('dialog[open]') ?? document.body) {
  if (stack.matches(':popover-open')) stack.hidePopover();
  if (stack.parentElement !== parent) parent.append(stack);
  if (stack.children.length > 0) stack.showPopover();
}
document.addEventListener('close', (e) => e.target.contains(stack) && raise(document.body), { capture: true });

// Когда на телефоне открыта клавиатура, видимая часть страницы сдвигается. Уведомление остаётся в ней.
const follow = () => stack.style.setProperty('--shift', `${visualViewport.offsetTop}px`);
globalThis.visualViewport?.addEventListener('scroll', follow);
globalThis.visualViewport?.addEventListener('resize', follow);

function show(text, isError) {
  for (const old of stack.children) if (old.textContent === text) old.remove();
  const item = document.createElement('div');
  item.className = isError ? 'toast failed' : 'toast';
  if (isError) item.setAttribute('role', 'alert');
  item.textContent = text;
  stack.append(item);
  while (stack.children.length > MAX) stack.firstElementChild.remove();
  raise();
  setTimeout(
    () => {
      item.remove();
      if (stack.children.length === 0 && stack.matches(':popover-open')) stack.hidePopover();
    },
    isError ? ERROR_MS : SHOW_MS,
  );
}

/** Короткое уведомление вверху экрана. Нажатиям не мешает и исчезает само. */
export const toast = (text) => show(text, false);

/** Ошибка: то же место, другой цвет, держится дольше. */
export const toastError = (error) => show(error.message, true);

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
