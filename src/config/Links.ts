import { NativeModules } from 'react-native';

// Домены приложения (#11, универсальное приложение для ideav.ru и ai.ideav.online).
// WebView грузит только их; остальные ссылки открываются в системном браузере.
// Хосты должны совпадать с:
//  - prefixes в App.tsx (deep links),
//  - <data android:host="…"> в android/app/src/integram/AndroidManifest.xml (App Links основного приложения),
//  - assetlinks.json, выложенным на каждом домене (серверная выкладка;
//    файл один на все домены: пакет и отпечатки подписи общие).
const APP_DOMAINS = ['ideav.ru', 'ai.ideav.online'];

// Хосты OAuth Яндекса (гм #31) тоже грузим в WebView: кнопка «Войти через
// Яндекс» на ideav.ru уводит на oauth.yandex.ru, и если тот открыть системным
// браузером, сессионная кука ляжет в jar браузера, а не WebView — вход
// завершится в браузере, приложение останется разлогиненным. Пускаем весь
// *.yandex.ru: цепочка входа гуляет между oauth.yandex.ru, passport.yandex.ru
// и id.yandex.ru, а кука сессии одна на домен — дыра на любом промежуточном
// хопе снова уводила бы вход наружу. Google в WebView пускать нельзя — тот
// режет OAuth из embedded-браузеров, Яндекс работает (капча/embedded-формы —
// проверка на устройстве). redirect_uri в настройках приложения Яндекса не
// трогаем — обратный редирект на ideav.ru и так остаётся в WebView.
const OAUTH_DOMAINS = ['yandex.ru'];

const LINKS = APP_DOMAINS.map((host) => ({ title: host, url: `https://${host}` }));
// Стартовый адрес — свой у каждого приложения из одного кода (productFlavors в
// android/app/build.gradle, issue #23): «Интеграм» — https://ideav.ru/start.html,
// «Знакомства» — органайзер базы contacts. Если не задан (пустой/модуля нет —
// iOS, тесты) — главная https://ideav.ru/start.html (белый экран вместо неё —
// баг запуска, гм #29 в чате 29.11: после установки — белый экран).
const APP_LINK = (NativeModules.GramNative && NativeModules.GramNative.startUrl) || 'https://ideav.ru/start.html';

// Хост URL относится к доменам приложения (включая их поддомены) или к OAuth
// Яндекса (включая их поддомены).
const isHostInDomains = (url, domains) => {
  const m = url.match(/^https?:\/\/([^/:?#]+)/i);
  if (!m) return false;
  const host = m[1].toLowerCase();
  return domains.some((d) => host === d || host.endsWith('.' + d));
};

const isAppUrl = (url) => isHostInDomains(url, APP_DOMAINS);
const isOauthUrl = (url) => isHostInDomains(url, OAUTH_DOMAINS);

// Ссылка, которую надо открыть вне приложения (системный браузер), или null,
// если WebView должен загрузить её сам. Внутрь идут домены приложения, хосты
// OAuth Яндекса (#31), about:blank/data:/blob:; наружу — чужие http(s)
// и осмысленные схемы.
const EXTERNAL_SCHEMES = /^(mailto|tel|sms|intent|geo|market):/i;
const externalUrlToOpen = (url) => {
  if (/^https?:\/\//i.test(url)) return isAppUrl(url) || isOauthUrl(url) ? null : url;
  if (EXTERNAL_SCHEMES.test(url)) return url;
  return null;
};

// Адрес, который можно отдать WebView как source и запомнить в lastUrl: только
// http(s). Пустой source и about:blank — источник белого экрана (гм #34): на
// первом запуске WebView уходит на about:blank, событие этой навигации
// приходит после стартового адреса и через onNavigationStateChange перебивает
// его; после перезапуска lastUrl = about:blank отбрасывался — «чинится перезапуском».
const isWebUrl = (url) => typeof url === 'string' && /^https?:\/\/[^/]/i.test(url);

export { LINKS, APP_DOMAINS, isAppUrl, isOauthUrl, externalUrlToOpen, isWebUrl };
export default APP_LINK;
