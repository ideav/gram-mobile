// Пуш-уведомления, клиент (#13) по контракту ideav/crm#5797: регистрация токена страницей
// базы своей сессией, строгий хост URL из пуша, порядок подписок, сборка без Firebase.
import { NativeModules, Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import messaging from '@react-native-firebase/messaging';
import * as push from '../src/push/push';

const state = messaging.__state;
const resetMessaging = () => {
  state.token = null;
  state.initial = null;
  state.calls = [];
  state.openHandlers = [];
  state.tokenHandlers = [];
  state.messageHandlers = [];
  state.tokenError = null;
  state.nextToken = null;
};

beforeEach(async () => {
  resetMessaging();
  NativeModules.GramNative = { push: true };
  await AsyncStorage.clear();
});
afterAll(() => {
  delete NativeModules.GramNative;
});

describe('URL из пуша — только https и ровно хост приложения', () => {
  test.each([
    ['https://ideav.ru/db1/record/42', true],
    ['https://ai.ideav.online/db2', true],
    ['https://IDEAV.RU/db1', true],
    ['http://ideav.ru/db1', false],
    ['https://x.ideav.ru/db1', false],
    ['https://ideav.ru.evil.com/db1', false],
    ['https://ideav.ru:8443/db1', false],
    ['https://ideav.ru@evil.com/db1', false],
    ['javascript:alert(1)', false],
    [42, false],
  ])('%s → %s', (url, ok) => {
    expect(push.isPushUrl(url)).toBe(ok);
  });

  test('url из data пуша; чужой и пустой — null', () => {
    expect(push.extractUrlFromNotification({ data: { url: 'https://ideav.ru/db1/record/42' } }))
      .toBe('https://ideav.ru/db1/record/42');
    expect(push.extractUrlFromNotification({ data: { url: 'https://evil.com/x' } })).toBeNull();
    expect(push.extractUrlFromNotification({ data: {} })).toBeNull();
    expect(push.extractUrlFromNotification(null)).toBeNull();
  });
});

describe('dbPageOf — страница базы, на которой регистрируется токен', () => {
  test('база из первого сегмента пути', () => {
    expect(push.dbPageOf('https://ideav.ru/contacts/organizer?x=1')).toEqual({ origin: 'https://ideav.ru', db: 'contacts' });
    expect(push.dbPageOf('https://ai.ideav.online/db2')).toEqual({ origin: 'https://ai.ideav.online', db: 'db2' });
  });
  test('страница входа, корень, чужой хост, файл — null', () => {
    expect(push.dbPageOf('https://ideav.ru/start.html')).toBeNull();
    expect(push.dbPageOf('https://ideav.ru/login')).toBeNull();
    expect(push.dbPageOf('https://ideav.ru/')).toBeNull();
    expect(push.dbPageOf('https://ideav.ru')).toBeNull();
    expect(push.dbPageOf('https://evil.com/db1')).toBeNull();
    expect(push.dbPageOf('https://ideav.ru/favicon.ico')).toBeNull();
  });
});

// Скрипт выполняется как в странице: свои fetch и window.ReactNativeWebView.
async function runScript(responses, opts = {}) {
  const requests = [];
  const posted = [];
  const fetch = jest.fn(async (url, opts) => {
    requests.push({ url, opts });
    const r = responses.shift();
    return { status: r.status, json: async () => r.body };
  });
  const window = {
    location: opts.location || { origin: 'https://ideav.ru', pathname: '/db1/record/5' },
    ReactNativeWebView: { postMessage: (m) => posted.push(JSON.parse(m)) },
  };
  const script = push.registrationScript('https://ideav.ru', 'db1', 'tok-123', 'android', !!opts.revoke);
  new Function('window', 'fetch', 'URLSearchParams', script)(
    window, fetch, URLSearchParams,
  );
  for (let i = 0; i < 20 && !posted.length; i++) await new Promise((r) => setTimeout(r, 0));
  return { requests, posted };
}

describe('registrationScript — регистрация сессией страницы', () => {
  test('xsrf → POST _push_token; {"ok":true} — успех', async () => {
    const { requests, posted } = await runScript([
      { status: 200, body: { _xsrf: 'X1' } },
      { status: 200, body: { ok: true } },
    ]);
    expect(requests[0].url).toBe('/db1/xsrf?JSON');
    expect(requests[1].url).toBe('/db1/_push_token?JSON');
    expect(requests[1].opts.method).toBe('POST');
    expect(requests.every((r) => r.opts.redirect === 'manual')).toBe(true);
    const form = requests[1].opts.body;
    expect([form.get('_xsrf'), form.get('token'), form.get('platform')]).toEqual(['X1', 'tok-123', 'android']);
    expect(posted).toEqual([{ type: 'push.registered', origin: 'https://ideav.ru', db: 'db1', token: 'tok-123', revoke: false, ok: true }]);
  });

  test('revoke: форма с revoke=1 без platform', async () => {
    const { requests, posted } = await runScript([
      { status: 200, body: { _xsrf: 'X1' } },
      { status: 200, body: { ok: true } },
    ], { revoke: true });
    const form = requests[1].opts.body;
    expect([form.get('revoke'), form.get('platform')]).toEqual(['1', null]);
    expect(posted[0]).toMatchObject({ revoke: true, ok: true });
  });

  test.each([
    [{ origin: 'https://x.ideav.ru', pathname: '/db1/' }],
    [{ origin: 'https://ai.ideav.online', pathname: '/db1/' }],
    [{ origin: 'https://ideav.ru', pathname: '/db10/x' }],
    [{ origin: 'https://ideav.ru', pathname: '/other/db1/' }],
  ])('открыта другая страница (%o) — запросов нет, неуспех', async (location) => {
    const { requests, posted } = await runScript([], { location });
    expect(requests).toEqual([]);
    expect(posted[0].ok).toBe(false);
  });

  test('путь ровно /db1 — своя база', async () => {
    const { requests } = await runScript([{ status: 0, body: null }], { location: { origin: 'https://ideav.ru', pathname: '/db1' } });
    expect(requests.length).toBe(1);
  });

  test('редирект на вход (manual → status 0) — неуспех', async () => {
    const { posted } = await runScript([{ status: 0, body: null }]);
    expect(posted[0].ok).toBe(false);
  });

  test('ответ без ok:true (403 JSON, ok:false) — неуспех', async () => {
    let r = await runScript([{ status: 200, body: { _xsrf: 'X1' } }, { status: 403, body: { error: 'x' } }]);
    expect(r.posted[0].ok).toBe(false);
    r = await runScript([{ status: 200, body: { _xsrf: 'X1' } }, { status: 200, body: { ok: 1 } }]);
    expect(r.posted[0].ok).toBe(false);
  });

  test('сообщение страницы разбирается, чужое — null', () => {
    expect(push.parseRegistered('{"type":"push.registered","origin":"https://ideav.ru","db":"db1","token":"t","ok":true}'))
      .toEqual({ origin: 'https://ideav.ru', db: 'db1', token: 't', revoke: false, ok: true });
    expect(push.parseRegistered('{"type":"speech.start"}')).toBeNull();
    expect(push.parseRegistered('__pullToRefresh')).toBeNull();
  });
});

describe('initializePush', () => {
  test('сборка без Firebase — ни разрешения, ни вызовов Firebase', async () => {
    NativeModules.GramNative = { push: false };
    const onToken = jest.fn();
    await push.initializePush(() => {}, onToken);
    expect(state.calls).toEqual([]);
    expect(onToken).not.toHaveBeenCalled();
    delete NativeModules.GramNative;
    await push.initializePush(() => {}, onToken);
    expect(state.calls).toEqual([]);
  });

  test('подписки на тап — до getToken; токен отдаётся в onToken', async () => {
    state.token = 'tok-1';
    const onToken = jest.fn();
    await push.initializePush(() => {}, onToken);
    const at = (n) => state.calls.indexOf(n);
    expect(at('onNotificationOpenedApp')).toBeGreaterThanOrEqual(0);
    expect(at('onNotificationOpenedApp')).toBeLessThan(at('getToken'));
    expect(at('getInitialNotification')).toBeLessThan(at('getToken'));
    expect(onToken).toHaveBeenCalledWith('tok-1');
  });

  test('getToken упал — тап по пушу при холодном старте всё равно открывает страницу', async () => {
    state.tokenError = new Error('SERVICE_NOT_AVAILABLE');
    state.initial = { data: { url: 'https://ideav.ru/db1/record/7' } };
    const opened = [];
    await push.initializePush((u) => opened.push(u), () => {});
    expect(opened).toEqual(['https://ideav.ru/db1/record/7']);
    state.openHandlers[0]({ data: { url: 'https://ideav.ru/db1/record/8' } });
    expect(opened).toEqual(['https://ideav.ru/db1/record/7', 'https://ideav.ru/db1/record/8']);
  });

  test('пуш при открытом приложении показывается; «Открыть» ведёт на url', async () => {
    const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const opened = [];
    await push.initializePush((u) => opened.push(u), () => {});
    await state.messageHandlers[0]({ notification: { title: 'Задача', body: 'Срок сегодня' }, data: { url: 'https://ideav.ru/db1/record/9' } });
    expect(spy).toHaveBeenCalledTimes(1);
    const [title, body, buttons] = spy.mock.calls[0];
    expect([title, body]).toEqual(['Задача', 'Срок сегодня']);
    buttons.find((b) => b.text === 'Открыть').onPress();
    expect(opened).toEqual(['https://ideav.ru/db1/record/9']);
    spy.mockRestore();
  });
});

describe('последняя пара (база, токен) и сброс', () => {
  const a = { origin: 'https://ideav.ru', db: 'shop', token: 'tok' };
  const b = { origin: 'https://ideav.ru', db: 'crm2', token: 'tok' };
  test('помнится только последняя пара: возврат в прежнюю базу — снова регистрация', async () => {
    await push.rememberPair(a);
    expect(push.samePair(await push.lastPair(), a)).toBe(true);
    await push.rememberPair(b);
    expect(push.samePair(await push.lastPair(), b)).toBe(true);
    expect(push.samePair(await push.lastPair(), a)).toBe(false);
  });
  test('forgetPairs очищает; мусор в хранилище — null', async () => {
    await push.rememberPair(a);
    await push.forgetPairs();
    expect(await push.lastPair()).toBeNull();
    await AsyncStorage.setItem('push.lastPair', '{"db":1}');
    expect(await push.lastPair()).toBeNull();
  });
  test('dropToken: deleteToken, новый токен, память о регистрации пуста', async () => {
    state.token = 'old';
    state.nextToken = 'new';
    await push.rememberPair({ origin: 'https://ideav.ru', db: 'db1', token: 'old' });
    expect(await push.dropToken()).toBe('new');
    expect(state.calls).toContain('deleteToken');
    expect(await push.lastPair()).toBeNull();
  });
});
