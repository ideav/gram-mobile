// Пуш-уведомления, клиент (#13). Контракт с сервером — комментарий в ideav/crm#5797 (29.11).
//
// Токен регистрирует сама страница базы своей сессией: после загрузки
// https://<хост>/<db>/… приложение внедряет скрипт (registrationScript), он берёт
// _xsrf и шлёт POST /<db>/_push_token. Успех — только ответ {"ok":true}; результат
// страница возвращает сообщением {"type":"push.registered",…}. У токена на сервере одна
// строка (последняя регистрация переносит его), поэтому клиент помнит только последнюю
// зарегистрированную пару (база, токен) и регистрирует заново при смене базы.
//
// Пуши включены, только если сборка с Firebase (GramNative.push, flavor integram):
// без него ни разрешение не спрашивается, ни Firebase не трогается.
import messaging from '@react-native-firebase/messaging';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert, NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { APP_DOMAINS } from '../config/Links';
import { isLoginUrl } from '../pin/gate';

const KEY_PERMISSION_ASKED = 'push.permissionAsked';
const KEY_REGISTERED = 'push.lastPair';
export const REGISTERED_MESSAGE = 'push.registered';

export function pushEnabled(): boolean {
  const g = NativeModules.GramNative;
  return !!(g && g.push === true);
}

// URL, который можно открыть из пуша: только https и ровно хост приложения
// (поддомены и чужие хосты не проходят).
export function isPushUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const m = url.match(/^https:\/\/([^/:?#@\\]+)(?:[/?#]|$)/i);
  return !!m && APP_DOMAINS.includes(m[1].toLowerCase());
}

export function extractUrlFromNotification(n: unknown): string | null {
  const obj = n as { data?: Record<string, unknown> } | null;
  const url = obj && obj.data ? obj.data.url : null;
  return isPushUrl(url) ? url : null;
}

// База страницы: https://<хост приложения>/<db>/… Страница входа и адреса без базы — null.
export function dbPageOf(url: unknown): { origin: string; db: string } | null {
  if (!isPushUrl(url) || isLoginUrl(url)) return null;
  const m = url.match(/^(https:\/\/[^/?#]+)\/([A-Za-z][A-Za-z0-9_]*)(?:[/?#]|$)/);
  return m ? { origin: m[1].toLowerCase(), db: m[2] } : null;
}

// Скрипт для injectJavaScript: регистрация (revoke — отзыв) токена сессией страницы.
// Выполняется, только если открыт тот же хост и та же база, для которых он собран
// (между выбором страницы и внедрением WebView мог уйти на другую).
// redirect:'manual' — ответ 302 на страницу входа не считается успехом.
export function registrationScript(
  origin: string, db: string, token: string, platform: string, revoke = false,
): string {
  const p = JSON.stringify({ origin, db, token, platform, revoke });
  return `(function(p){
  var post = function(m){ window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(m)); };
  var done = function(ok){ post({ type: '${REGISTERED_MESSAGE}', origin: p.origin, db: p.db, token: p.token, revoke: p.revoke, ok: ok }); };
  var base = '/' + p.db + '/';
  var loc = window.location || {};
  var path = String(loc.pathname || '');
  if (String(loc.origin || '').toLowerCase() !== p.origin || (path + '/').indexOf(base) !== 0) return done(false);
  fetch(base + 'xsrf?JSON', { credentials: 'same-origin', redirect: 'manual' })
    .then(function(r){ return r.status === 200 ? r.json() : null; })
    .then(function(x){
      if (!x || !x._xsrf) return done(false);
      var f = new URLSearchParams();
      f.append('_xsrf', x._xsrf); f.append('token', p.token);
      if (p.revoke) f.append('revoke', '1'); else f.append('platform', p.platform);
      return fetch(base + '_push_token?JSON', { method: 'POST', body: f, credentials: 'same-origin', redirect: 'manual' })
        .then(function(r){ return r.status === 200 ? r.json() : null; })
        .then(function(j){ done(!!(j && j.ok === true)); });
    })
    .catch(function(){ done(false); });
})(${p}); true;`;
}

// Сообщение страницы об исходе регистрации или null (чужое сообщение).
export function parseRegistered(data: unknown):
  { origin: string; db: string; token: string; revoke: boolean; ok: boolean } | null {
  if (typeof data !== 'string' || data.indexOf(REGISTERED_MESSAGE) < 0) return null;
  let m: any;
  try { m = JSON.parse(data); } catch { return null; }
  if (!m || m.type !== REGISTERED_MESSAGE || typeof m.origin !== 'string' || typeof m.db !== 'string'
    || typeof m.token !== 'string') return null;
  return { origin: m.origin, db: m.db, token: m.token, revoke: m.revoke === true, ok: m.ok === true };
}

// Последняя зарегистрированная пара: { origin, db, token } или null.
export async function lastPair(): Promise<{ origin: string; db: string; token: string } | null> {
  try {
    const v = JSON.parse((await AsyncStorage.getItem(KEY_REGISTERED)) || 'null');
    return v && typeof v.origin === 'string' && typeof v.db === 'string' && typeof v.token === 'string' ? v : null;
  } catch {
    return null;
  }
}

export async function rememberPair(pair: { origin: string; db: string; token: string }): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY_REGISTERED, JSON.stringify(pair));
  } catch { /* регистрация просто повторится */ }
}

export function samePair(a: { origin: string; db: string; token: string } | null, b: { origin: string; db: string; token: string }): boolean {
  return !!a && a.origin === b.origin && a.db === b.db && a.token === b.token;
}

export async function forgetPairs(): Promise<void> {
  try { await AsyncStorage.removeItem(KEY_REGISTERED); } catch { /* регистрация просто повторится */ }
}

// Разрешение спрашиваем один раз за жизнь установки.
export async function requestOnceIfNeverAsked(): Promise<boolean> {
  try {
    if ((await AsyncStorage.getItem(KEY_PERMISSION_ASKED)) === '1') return true;
    let granted = false;
    if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
      const res = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
      );
      granted = res === PermissionsAndroid.RESULTS.GRANTED;
    } else {
      const auth = await messaging().requestPermission();
      granted = auth === messaging.AuthorizationStatus.AUTHORIZED ||
        auth === messaging.AuthorizationStatus.PROVISIONAL;
    }
    await AsyncStorage.setItem(KEY_PERMISSION_ASKED, '1');
    return granted;
  } catch {
    return false;
  }
}

// Пуш при открытом приложении: система его не показывает — показываем сами.
export function showForeground(n: unknown, onOpenUrl: (url: string) => void): void {
  const obj = n as { notification?: { title?: string; body?: string } } | null;
  const title = (obj && obj.notification && obj.notification.title) || 'Уведомление';
  const body = (obj && obj.notification && obj.notification.body) || '';
  const url = extractUrlFromNotification(n);
  const buttons: any[] = [{ text: 'Закрыть', style: 'cancel' }];
  if (url) buttons.push({ text: 'Открыть', onPress: () => onOpenUrl(url) });
  Alert.alert(title, body, buttons);
}

// Инициализация: подписки на тап (до getToken — тап по пушу при холодном старте
// не должен зависеть от сети), показ при открытом приложении, разрешение, токен.
// onToken получает токен (и обновлённый). Каждый шаг — в своём try.
// Возвращает функцию отписки.
export async function initializePush(
  onOpenUrl: (url: string) => void,
  onToken: (token: string) => void,
): Promise<() => void> {
  if (!pushEnabled()) return () => {};
  const unsubs: Array<() => void> = [];
  const step = async (fn: () => any) => {
    try {
      const r = await fn();
      if (typeof r === 'function') unsubs.push(r);
    } catch {
      // шаг не удался — остальные работают
    }
  };
  const open = (n: unknown) => {
    const url = extractUrlFromNotification(n);
    if (url) onOpenUrl(url);
  };
  await step(() => messaging().onNotificationOpenedApp(open));
  await step(async () => open(await messaging().getInitialNotification()));
  await step(() => messaging().onMessage(async (n) => showForeground(n, onOpenUrl)));
  await step(() => messaging().onTokenRefresh((t) => { if (t) onToken(t); }));
  await step(requestOnceIfNeverAsked);
  await step(async () => {
    const t = await messaging().getToken();
    if (t) onToken(t);
  });
  return () => unsubs.forEach((u) => { try { u(); } catch { /* отписка */ } });
}

// «Забыли код?» и исчерпание попыток PIN: токен устройства уничтожается в FCM
// (сервер удалит строку по UNREGISTERED), память о регистрациях — тоже. Без сети
// deleteToken не проходит, поэтому до сброса сессии регистрацию отзывает страница (revoke).
// Возвращает новый токен устройства (его регистрирует следующий вход) или null.
export async function dropToken(): Promise<string | null> {
  try { await AsyncStorage.removeItem(KEY_REGISTERED); } catch { /* ниже всё равно */ }
  if (!pushEnabled()) return null;
  try { await messaging().deleteToken(); } catch { /* нет сети — остаётся отзыв страницей */ }
  try { return (await messaging().getToken()) || null; } catch { return null; }
}
