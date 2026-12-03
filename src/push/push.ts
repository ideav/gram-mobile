// Пуш-уведомления, клиент (#13). Контракт с сервером — комментарий в ideav/crm#5797 (29.11).
//
// Токен регистрирует приложение из нативного кода сессией WebView: после загрузки
// https://<хост>/<db>/… — GET /<db>/xsrf?JSON и POST /<db>/_push_token (registerToken).
// В страницу токен не передаётся: страница базы — код её владельца, токен из неё можно
// было бы зарегистрировать в чужой базе и слать на устройство пуши с любым текстом.
// Успех — только ответ {"ok":true}. На сервере строка на пару (токен, база): устройство
// получает пуши из каждой базы, где входили, поэтому клиент помнит все зарегистрированные
// пары (registeredPairs) и при выходе отзывает каждую.
//
// Пуши включены, только если сборка с Firebase (GramNative.push, flavor integram):
// без него ни разрешение не спрашивается, ни Firebase не трогается.
import messaging from '@react-native-firebase/messaging';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert, NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { APP_DOMAINS } from '../config/Links';
import { isLoginUrl } from '../pin/gate';

const KEY_PERMISSION_ASKED = 'push.permissionAsked';
const KEY_PAIRS = 'push.pairs';
const KEY_LEGACY_PAIR = 'push.lastPair';   // одна пара — формат до регистрации на (токен, база)
const MAX_PAIRS = 50;

export type Pair = { origin: string; db: string; token: string };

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

// Регистрация (revoke — отзыв) токена в базе. Cookie сессии — общие с WebView (на
// Android сеть React Native и WebView делят CookieManager). Только хост приложения и
// путь базы (dbPageOf). Успех — только {"ok":true}: редирект на вход отдаёт HTML, его
// JSON не разбирается — неуспех.
export async function registerToken(
  origin: string, db: string, token: string, platform: string, revoke = false,
  fetchFn: (url: string, init?: any) => Promise<any> = fetch,
): Promise<boolean> {
  if (!dbPageOf(origin + '/' + db) || !token) return false;
  const base = origin + '/' + db + '/';
  try {
    const x = await fetchFn(base + 'xsrf?JSON', { credentials: 'include' });
    if (!x || x.status !== 200) return false;
    const xj: any = await x.json();
    if (!xj || typeof xj._xsrf !== 'string' || !xj._xsrf) return false;
    const body = '_xsrf=' + encodeURIComponent(xj._xsrf) + '&token=' + encodeURIComponent(token)
      + (revoke ? '&revoke=1' : '&platform=' + encodeURIComponent(platform));
    const r = await fetchFn(base + '_push_token?JSON', {
      method: 'POST', credentials: 'include', body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (!r || r.status !== 200) return false;
    const j: any = await r.json();
    return !!(j && j.ok === true);
  } catch {
    return false;
  }
}

function validPair(v: any): v is Pair {
  return !!v && typeof v.origin === 'string' && typeof v.db === 'string' && typeof v.token === 'string';
}

// Зарегистрированные пары (база, токен); прежний формат — одна пара.
export async function registeredPairs(): Promise<Pair[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY_PAIRS);
    if (raw !== null) {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.filter(validPair) : [];
    }
    const legacy = JSON.parse((await AsyncStorage.getItem(KEY_LEGACY_PAIR)) || 'null');
    return validPair(legacy) ? [legacy] : [];
  } catch {
    return [];
  }
}

export function samePair(a: Pair | null, b: Pair): boolean {
  return !!a && a.origin === b.origin && a.db === b.db && a.token === b.token;
}

export async function isRegistered(pair: Pair): Promise<boolean> {
  return (await registeredPairs()).some((p) => samePair(p, pair));
}

// Пара запоминается; прежний токен той же базы заменяется (у базы одна запись).
export async function rememberPair(pair: Pair): Promise<void> {
  try {
    const list = (await registeredPairs()).filter((p) => !(p.origin === pair.origin && p.db === pair.db));
    list.push(pair);
    await AsyncStorage.setItem(KEY_PAIRS, JSON.stringify(list.slice(-MAX_PAIRS)));
    await AsyncStorage.removeItem(KEY_LEGACY_PAIR);
  } catch { /* регистрация просто повторится */ }
}

export async function forgetPairs(): Promise<void> {
  try { await AsyncStorage.multiRemove([KEY_PAIRS, KEY_LEGACY_PAIR]); } catch { /* регистрация просто повторится */ }
}

// Когда регистрировать: на каждой загрузке страницы базы — если пара ещё не
// зарегистрирована в этом сеансе входа. Сохранённый список пар (registeredPairs) —
// только для отзыва: в той же базе мог войти другой пользователь, а сервер держит строку
// за прежним. Страница входа (выход, смена пользователя) и reset() сеанс сбрасывают.
// Неудачная попытка повторяется не раньше чем через RETRY_MS.
export const RETRY_MS = 30000;
export function createRegistrar(deps: {
  register: (origin: string, db: string, token: string) => Promise<boolean>;
  remember: (pair: Pair) => Promise<void>;
  isLogin: (url: string) => boolean;
  now?: () => number;
}) {
  const now = deps.now || Date.now;
  const session = new Set<string>();
  const tried = new Map<string, number>();
  return {
    // page — загруженный URL, token — текущий токен устройства; currentToken — проверка,
    // что токен не сменился, пока шёл запрос. Возвращает, ушла ли успешная регистрация.
    async onPage(url: string, token: string | null, currentToken: () => string | null): Promise<boolean> {
      if (deps.isLogin(url)) {
        session.clear();
        return false;
      }
      const page = dbPageOf(url);
      if (!token || !page) return false;
      const key = page.origin + '/' + page.db + '|' + token;
      if (session.has(key)) return false;
      const at = tried.get(key);
      if (at !== undefined && now() - at < RETRY_MS) return false;
      tried.set(key, now());
      const ok = await deps.register(page.origin, page.db, token);
      if (!ok || token !== currentToken()) return false;
      tried.delete(key);
      session.add(key);
      await deps.remember({ origin: page.origin, db: page.db, token });
      return true;
    },
    reset(): void {
      session.clear();
      tried.clear();
    },
  };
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
// (сервер удалит строки по UNREGISTERED), память о регистрациях — тоже. Без сети
// deleteToken не проходит, поэтому до сброса сессии регистрации отзываются (registerToken, revoke).
// Возвращает новый токен устройства (его регистрирует следующий вход) или null.
export async function dropToken(): Promise<string | null> {
  await forgetPairs();
  if (!pushEnabled()) return null;
  try { await messaging().deleteToken(); } catch { /* нет сети — остаётся отзыв страницей */ }
  try { return (await messaging().getToken()) || null; } catch { return null; }
}
