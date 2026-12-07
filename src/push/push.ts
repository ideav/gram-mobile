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
// Модульный API (RNFB v22+): в v26 экспорта по умолчанию нет, и прежний вызов
// messaging() падал «undefined is not a function» — токен не получался (gm #38).
import {
  AuthorizationStatus, deleteToken, getInitialNotification, getMessaging, getToken,
  onMessage, onNotificationOpenedApp, onTokenRefresh, requestPermission,
} from '@react-native-firebase/messaging';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert, NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { APP_DOMAINS } from '../config/Links';
import { isLoginUrl } from '../pin/gate';

const KEY_PERMISSION_ASKED = 'push.permissionAsked';
const KEY_PAIRS = 'push.pairs';
const MAX_PAIRS = 50;

export type Pair = { origin: string; db: string; token: string };

// Диагностика (gm #38): что случилось на каждом шаге — для листа настроек. Без неё
// «пуш не пришёл» с телефона не отличить: ошибки шагов глотаются, а до сервера при
// отсутствии токена не доходит ни один запрос.
const diag = { permission: 'не проверялось', token: 'не запрашивался', register: 'не было' };

function errText(e: unknown): string {
  const m = e && (e as any).message ? String((e as any).message) : String(e);
  return m.slice(0, 120);
}

export function pushDiag(): string {
  if (!pushEnabled()) return 'Пуши: сборка без пушей (GramNative.push = ' + String(NativeModules.GramNative && NativeModules.GramNative.push) + ')';
  return 'Пуши: разрешение — ' + diag.permission + '; токен — ' + diag.token + '; регистрация — ' + diag.register;
}

export function resetDiag(): void {
  diag.permission = 'не проверялось';
  diag.token = 'не запрашивался';
  diag.register = 'не было';
}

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
type FetchFn = (url: string, init?: any) => Promise<any>;

// POST /<db>/_push_token с xsrf сессии. Ответ сервера — только {"ok":true,…} со статусом 200,
// иначе null (чужой хост, не база, нет сети, редирект на вход).
async function postPushToken(
  origin: string, db: string, fields: Record<string, string>, fetchFn: FetchFn,
  note: (s: string) => void = () => {},
): Promise<any | null> {
  if (!dbPageOf(origin + '/' + db)) { note('не страница базы'); return null; }
  const base = origin + '/' + db + '/';
  try {
    const x = await fetchFn(base + 'xsrf?JSON', { credentials: 'include' });
    if (!x || x.status !== 200) { note('xsrf HTTP ' + (x && x.status)); return null; }
    const xj: any = await x.json();
    if (!xj || typeof xj._xsrf !== 'string' || !xj._xsrf) { note('xsrf без _xsrf (не выполнен вход?)'); return null; }
    const body = Object.keys(fields).reduce(
      (acc, k) => acc + '&' + k + '=' + encodeURIComponent(fields[k]),
      '_xsrf=' + encodeURIComponent(xj._xsrf));
    const r = await fetchFn(base + '_push_token?JSON', {
      method: 'POST', credentials: 'include', body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (!r || r.status !== 200) { note('_push_token HTTP ' + (r && r.status)); return null; }
    const j: any = await r.json();
    if (j && j.ok === true) { note('ok'); return j; }
    note('_push_token ответ без ok');
    return null;
  } catch (e) {
    note('ошибка: ' + errText(e));
    return null;
  }
}

export async function registerToken(
  origin: string, db: string, token: string, platform: string, revoke = false,
  fetchFn: FetchFn = fetch,
): Promise<boolean> {
  if (!token) return false;
  // Поле fcm_token, не token: POST token ядро берёт как токен сессии, и запрос получал
  // 401, не дойдя до регистрации (gm #38, crm#5969).
  const fields: Record<string, string> = revoke
    ? { fcm_token: token, revoke: '1' } : { fcm_token: token, platform };
  const note = revoke ? undefined : (r: string) => {
    diag.register = db + ': ' + r + ' (' + new Date().toTimeString().slice(0, 8) + ')';
  };
  return (await postPushToken(origin, db, fields, fetchFn, note)) !== null;
}

// «Не слать пуши» из базы (#13, сервер — crm#5797): настройка на пару (база, логин), токен
// не нужен. mode: '1' — отключить, '0' — включить, 'get' — узнать. Возвращает, отключены ли
// пуши, или null, если сервер не ответил.
export async function pushMute(
  origin: string, db: string, mode: '1' | '0' | 'get', fetchFn: FetchFn = fetch,
): Promise<boolean | null> {
  const j = await postPushToken(origin, db, { mute: mode }, fetchFn);
  return j && typeof j.mute === 'boolean' ? j.mute : null;
}

function validPair(v: any): v is Pair {
  return !!v && typeof v.origin === 'string' && typeof v.db === 'string' && typeof v.token === 'string';
}

// Зарегистрированные пары (база, токен).
export async function registeredPairs(): Promise<Pair[]> {
  try {
    const v = JSON.parse((await AsyncStorage.getItem(KEY_PAIRS)) || '[]');
    return Array.isArray(v) ? v.filter(validPair) : [];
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
  } catch { /* регистрация просто повторится */ }
}

export async function forgetPairs(): Promise<void> {
  try { await AsyncStorage.removeItem(KEY_PAIRS); } catch { /* регистрация просто повторится */ }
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
      const auth = await requestPermission(getMessaging());
      granted = auth === AuthorizationStatus.AUTHORIZED ||
        auth === AuthorizationStatus.PROVISIONAL;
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
  await step(() => onNotificationOpenedApp(getMessaging(), open));
  await step(async () => open(await getInitialNotification(getMessaging())));
  await step(() => onMessage(getMessaging(), async (n) => showForeground(n, onOpenUrl)));
  await step(() => onTokenRefresh(getMessaging(), (t) => { if (t) onToken(t); }));
  await step(async () => {
    const granted = await requestOnceIfNeverAsked();
    diag.permission = granted ? 'есть' : 'нет';
    if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
      diag.permission = (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) ? 'есть' : 'нет';
    }
  });
  diag.token = 'запрашивается';
  try {
    const t = await getToken(getMessaging());
    diag.token = t ? 'получен …' + t.slice(-6) : 'пустой';
    if (t) onToken(t);
  } catch (e) {
    diag.token = 'ошибка: ' + errText(e);
  }
  return () => unsubs.forEach((u) => { try { u(); } catch { /* отписка */ } });
}

// «Забыли код?» и исчерпание попыток PIN: токен устройства уничтожается в FCM
// (сервер удалит строки по UNREGISTERED), память о регистрациях — тоже. Без сети
// deleteToken не проходит, поэтому до сброса сессии регистрации отзываются (registerToken, revoke).
// Возвращает новый токен устройства (его регистрирует следующий вход) или null.
export async function dropToken(): Promise<string | null> {
  await forgetPairs();
  if (!pushEnabled()) return null;
  try { await deleteToken(getMessaging()); } catch { /* нет сети — остаётся отзыв страницей */ }
  try { return (await getToken(getMessaging())) || null; } catch { return null; }
}
