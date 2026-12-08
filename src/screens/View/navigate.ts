// Куда вести WebView по команде приложения (диплинк, тап по пушу, выход).
//
// source WebView меняется ТОЛЬКО здесь. Адрес из onNavigationStateChange в source
// не пишется: у одностраничного фронта (ai.ideav.online) смена маршрута через
// history.pushState тоже даёт это событие, и новый source перезагружал страницу
// целиком — фронт снова уводил /my → /login → /my…, тысячи запросов в минуту.
//
// Если source уже равен цели, а страница ушла с него, смена source ничего не даст
// (тот же uri) — тогда переход скриптом в страницу.
export type Source = { uri: string };
export type Step =
  | { kind: 'source'; source: Source }
  | { kind: 'jump'; script: string }
  | { kind: 'none' };

export function navigateStep(source: Source | null, pageUrl: string | null, url: string): Step {
  if (!source || source.uri !== url) return { kind: 'source', source: { uri: url } };
  if (pageUrl === url) return { kind: 'none' };
  return { kind: 'jump', script: `location.href=${JSON.stringify(url)};true;` };
}
