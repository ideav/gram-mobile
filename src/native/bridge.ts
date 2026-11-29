// Мост страница ↔ приложение (issue #23).
//
// Страница узнаёт о возможностях приложения из window.GramNative.caps (ставится до
// загрузки страницы) и просит их сообщением в window.ReactNativeWebView.postMessage:
//   {"type":"speech.start","lang":"ru-RU"} | {"type":"speech.stop"}
// Ответы приложение отдаёт событием window 'gram-native' с detail
//   {type:'speech.partial'|'speech.result'|'speech.end'|'speech.error', text?, message?}.
// Пример страницы — органайзер базы contacts (ideav/crm, download/contacts/js/organizer.js).

export type BridgeRequest = { type: 'speech.start'; lang: string } | { type: 'speech.stop' };

// Скрипт до загрузки страницы: признак приложения и список возможностей.
export function initScript(caps: string[]): string {
  return 'document.isMobileApp = true; window.GramNative = ' + JSON.stringify({ caps }) + '; true;';
}

// Сообщение страницы -> запрос к мосту или null (чужое сообщение, мусор, свайп-обновление).
export function parseRequest(data: unknown): BridgeRequest | null {
  if (typeof data !== 'string' || data.charAt(0) !== '{') return null;
  let m: any;
  try { m = JSON.parse(data); } catch (e) { return null; }
  if (!m || typeof m !== 'object') return null;
  if (m.type === 'speech.start') {
    const lang = typeof m.lang === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(m.lang) ? m.lang : 'ru-RU';
    return { type: 'speech.start', lang };
  }
  if (m.type === 'speech.stop') return { type: 'speech.stop' };
  return null;
}

// Событие приложения -> скрипт для injectJavaScript. JSON.stringify экранирует кавычки;
// U+2028/U+2029 в строке JS-литерала до ES2019 ломали разбор — заменяем явно.
export function eventScript(detail: Record<string, unknown>): string {
  const json = JSON.stringify(detail).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return "window.dispatchEvent(new CustomEvent('gram-native', { detail: " + json + ' })); true;';
}
