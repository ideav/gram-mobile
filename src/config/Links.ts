// Домены приложения (#11, универсальное приложение для ideav.ru и ai.ideav.online).
// WebView грузит только их; остальные ссылки открываются в системном браузере.
// Хосты должны совпадать с:
//  - prefixes в App.tsx (deep links),
//  - <data android:host="…"> в android/app/src/main/AndroidManifest.xml (App Links),
//  - assetlinks.json, выложенным на каждом домене (серверная выкладка;
//    файл один на все домены: пакет и отпечатки подписи общие).
const APP_DOMAINS = ['ideav.ru', 'ai.ideav.online'];

const LINKS = APP_DOMAINS.map((host) => ({ title: host, url: `https://${host}` }));
const APP_LINK = 'https://ideav.ru';

// Хост URL относится к доменам приложения (включая их поддомены).
const isAppUrl = (url) => {
  const m = url.match(/^https?:\/\/([^/:?#]+)/i);
  if (!m) return false;
  const host = m[1].toLowerCase();
  return APP_DOMAINS.some((d) => host === d || host.endsWith('.' + d));
};

// Ссылка, которую надо открыть вне приложения (системный браузер), или null,
// если WebView должен загрузить её сам. Внутрь идут домены приложения,
// about:blank/data:/blob:; наружу — чужие http(s) и осмысленные схемы.
const EXTERNAL_SCHEMES = /^(mailto|tel|sms|intent|geo|market):/i;
const externalUrlToOpen = (url) => {
  if (/^https?:\/\//i.test(url)) return isAppUrl(url) ? null : url;
  if (EXTERNAL_SCHEMES.test(url)) return url;
  return null;
};

export { LINKS, APP_DOMAINS, isAppUrl, externalUrlToOpen };
export default APP_LINK;
