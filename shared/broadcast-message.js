// Pure cross-runtime contract for the admin composer and server fan-out.
// A conservative UTF-8 JSON budget leaves room for Web Push encryption and
// FCM envelope overhead. Telegram's escaped HTML is separately bounded.
export const DEFAULT_BROADCAST_TITLE = '…и кофе 🌊';
export const BROADCAST_BYTES_MAX = 3000;
export const BROADCAST_TELEGRAM_HTML_MAX = 4096;
// Even previously installed service workers display these exact UTF-16 limits.
export const BROADCAST_TITLE_MAX = 120;
export const BROADCAST_BODY_MAX = 500;

export function broadcastMessage(title, body) {
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  const text = typeof body === 'string' ? body.replace(/\r\n?/g, '\n').trim() : '';
  const telegram = cleanTitle + '\n' + text;
  const bytes = new TextEncoder().encode(JSON.stringify({ title: cleanTitle, body: text })).length;
  const telegramHtmlLength = telegram.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').length;
  let error = '';
  if (!cleanTitle || !text) error = 'Введите заголовок и текст уведомления';
  else if (/[\r\n\t]/.test(cleanTitle) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(telegram) ||
      Array.from(telegram).some(char => char.length === 1 && char.charCodeAt(0) >= 0xd800 && char.charCodeAt(0) <= 0xdfff)) {
    error = 'Уведомление содержит недопустимые символы';
  } else if (cleanTitle.length > BROADCAST_TITLE_MAX || text.length > BROADCAST_BODY_MAX || bytes > BROADCAST_BYTES_MAX || telegramHtmlLength > BROADCAST_TELEGRAM_HTML_MAX) {
    error = 'Уведомление слишком длинное для всех каналов. Сократите текст.';
  }
  return { title: cleanTitle, text, telegram, bytes, telegramHtmlLength, error };
}
