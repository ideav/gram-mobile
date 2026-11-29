// Пуш-уведомления, клиент (#13). Серверная часть — ideav/crm#5797: endpoint
// регистрации токена ещё не существует, токен кэшируется локально до успеха
// и повторяется при следующем старте. Всё в try/catch: без конфига Firebase
// (локальная сборка без google-services.json) приложение не должно падать.
import messaging from '@react-native-firebase/messaging';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { PermissionsAndroid, Platform } from 'react-native';
import { isAppUrl } from '../config/Links';

const REGISTER_URL = 'https://ideav.ru/api/mobile/push-token';
const KEY_PERMISSION_ASKED = 'push.permissionAsked';
const KEY_PENDING_TOKEN = 'push.pendingToken';

// URL базы/записи из payload пуша (кладёт сервер, см. crm#5797). Тап по пушу
// открывает эту страницу в WebView, чужие домены игнорируются.
export function extractUrlFromNotification(n: unknown): string | null {
  const obj = n as
    | { notification?: { data?: Record<string, unknown> }; data?: Record<string, unknown> }
    | null;
  const data = (obj && (obj.notification?.data || obj.data)) || {};
  const url = data.url || data.link;
  if (typeof url === 'string' && isAppUrl(url)) return url;
  return null;
}

// Разрешение спрашиваем один раз за жизнь установки (иначе iOS/Android 13+
// достают запросом при каждом старте).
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

export async function registerToken(token: string): Promise<boolean> {
  try {
    const res = await fetch(REGISTER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, platform: Platform.OS }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// Инициализация: разрешение → токен → регистрация (с ретраем отложенного),
// обработка тапа по пушу (холодный старт и живое приложение) → URL в WebView.
// Возвращает функцию отписки.
export async function initializePush(
  onOpenUrl: (url: string) => void,
): Promise<() => void> {
  try {
    await requestOnceIfNeverAsked();

    const tryRegister = async (token: string) => {
      if (await registerToken(token)) {
        await AsyncStorage.removeItem(KEY_PENDING_TOKEN);
      } else {
        await AsyncStorage.setItem(KEY_PENDING_TOKEN, token);
      }
    };
    const pending = await AsyncStorage.getItem(KEY_PENDING_TOKEN);
    if (pending) await tryRegister(pending);
    const token = await messaging().getToken();
    if (token) await tryRegister(token);

    const unsubToken = messaging().onTokenRefresh((t) => {
      tryRegister(t);
    });
    const unsubOpen = messaging().onNotificationOpenedApp((n) => {
      const url = extractUrlFromNotification(n);
      if (url) onOpenUrl(url);
    });
    const initial = await messaging().getInitialNotification();
    const initialUrl = extractUrlFromNotification(initial);
    if (initialUrl) onOpenUrl(initialUrl);

    return () => {
      unsubToken();
      unsubOpen();
    };
  } catch {
    // Firebase не сконфигурирован (нет google-services.json) — живём без пушей.
    return () => {};
  }
}
