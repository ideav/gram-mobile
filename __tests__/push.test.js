import { extractUrlFromNotification, registerToken, initializePush } from '../src/push/push';
import AsyncStorage from '@react-native-async-storage/async-storage';
import messaging from '@react-native-firebase/messaging';

const openFromPayload = { notification: { data: { url: 'https://ideav.ru/db1/record/42' } } };
const openForeign = { notification: { data: { url: 'https://evil.com/x' } } };

describe('extractUrlFromNotification — тап по пушу', () => {
  test('NotificationOpen с url базы — отдаётся', () => {
    expect(extractUrlFromNotification(openFromPayload)).toBe('https://ideav.ru/db1/record/42');
  });
  test('чужой домен — null', () => {
    expect(extractUrlFromNotification(openForeign)).toBeNull();
  });
  test('без url — null', () => {
    expect(extractUrlFromNotification({ notification: { data: {} } })).toBeNull();
    expect(extractUrlFromNotification(null)).toBeNull();
  });
  test('alt-ключ link и прямой Notification', () => {
    expect(extractUrlFromNotification({ data: { link: 'https://ai.ideav.online/db2' } })).toBe(
      'https://ai.ideav.online/db2'
    );
  });
});

describe('registerToken — регистрация и отложенный ретрай', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = undefined;
  });

  test('успешный ответ — true', async () => {
    global.fetch = jest.fn(async () => ({ ok: true }));
    expect(await registerToken('tok')).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith(
      'https://ideav.ru/api/mobile/push-token',
      expect.objectContaining({ method: 'POST' })
    );
  });

  test('ошибка сети — false, без броска', async () => {
    global.fetch = jest.fn(async () => { throw new Error('offline'); });
    expect(await registerToken('tok')).toBe(false);
  });
});

describe('initializePush — отложенный токен уходит при следующем старте', () => {
  test('pendingToken регистрируется и снимается после успеха', async () => {
    const kc = require('@react-native-firebase/messaging');
    kc.default.__state.token = null;
    await AsyncStorage.setItem('push.pendingToken', 'old-tok');
    const calls = [];
    global.fetch = jest.fn(async (url, opts) => {
      calls.push(JSON.parse(opts.body).token);
      return { ok: true };
    });
    const unsub = await initializePush(() => {});
    expect(calls).toContain('old-tok');
    expect(await AsyncStorage.getItem('push.pendingToken')).toBeNull();
    await AsyncStorage.removeItem('push.pendingToken');
    global.fetch = undefined;
  });
});
