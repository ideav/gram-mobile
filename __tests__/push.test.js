// Пуш-уведомления, клиент (#13) по контракту ideav/crm#5797: регистрация токена нативным
// кодом сессией WebView (в страницу токен не попадает), пары (база, токен) на каждую базу,
// строгий хост URL из пуша, порядок подписок, сборка без Firebase.
import { NativeModules, Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { __state } from '@react-native-firebase/messaging';
import * as push from '../src/push/push';

const state = __state;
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
  push.resetDiag();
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

// Ответы сервера по очереди; запросы — для проверки адресов и тела формы.
async function register(responses, opts = {}) {
  const requests = [];
  const fetchFn = jest.fn(async (url, init) => {
    requests.push({ url, init });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return { status: r.status, json: async () => { if (r.html) throw new SyntaxError('HTML'); return r.body; } };
  });
  const ok = await push.registerToken(opts.origin || 'https://ideav.ru', opts.db || 'db1', 'tok-123', 'android', !!opts.revoke, fetchFn);
  const form = requests[1] ? new URLSearchParams(requests[1].init.body) : null;
  return { ok, requests, form };
}

describe('registerToken — регистрация из нативного кода сессией WebView', () => {
  test('xsrf → POST _push_token на хосте и в базе; {"ok":true} — успех', async () => {
    const { ok, requests, form } = await register([
      { status: 200, body: { _xsrf: 'X1' } },
      { status: 200, body: { ok: true } },
    ]);
    expect(ok).toBe(true);
    expect(requests.map((r) => r.url)).toEqual(['https://ideav.ru/db1/xsrf?JSON', 'https://ideav.ru/db1/_push_token?JSON']);
    expect(requests[1].init.method).toBe('POST');
    expect(requests.every((r) => r.init.credentials === 'include')).toBe(true);
    expect([form.get('_xsrf'), form.get('fcm_token'), form.get('platform'), form.get('revoke')]).toEqual(['X1', 'tok-123', 'android', null]);
    // POST token ядро принимает за токен сессии — поле с таким именем слать нельзя (gm #38)
    expect(form.has('token')).toBe(false);
  });

  test('revoke: форма с revoke=1 без platform', async () => {
    const { ok, form } = await register([
      { status: 200, body: { _xsrf: 'X1' } },
      { status: 200, body: { ok: true } },
    ], { revoke: true });
    expect(ok).toBe(true);
    expect([form.get('revoke'), form.get('platform'), form.get('fcm_token'), form.has('token')]).toEqual(['1', null, 'tok-123', false]);
  });

  test.each([
    ['https://evil.com', 'db1'],
    ['https://x.ideav.ru', 'db1'],
    ['https://ideav.ru', 'start.html'],
    ['https://ideav.ru', '../x'],
  ])('чужой хост или не база (%s, %s) — запросов нет, неуспех', async (origin, db) => {
    const { ok, requests } = await register([], { origin, db });
    expect(ok).toBe(false);
    expect(requests).toEqual([]);
  });

  test('редирект на вход (HTML вместо JSON) — неуспех, POST не уходит', async () => {
    const { ok, requests } = await register([{ status: 200, html: true }]);
    expect(ok).toBe(false);
    expect(requests.length).toBe(1);
  });

  test('ответ без ok:true (403 JSON, ok:1), сеть упала — неуспех', async () => {
    expect((await register([{ status: 200, body: { _xsrf: 'X1' } }, { status: 403, body: { error: 'x' } }])).ok).toBe(false);
    expect((await register([{ status: 200, body: { _xsrf: 'X1' } }, { status: 200, body: { ok: 1 } }])).ok).toBe(false);
    expect((await register([new Error('network')])).ok).toBe(false);
  });

  test('в страницу токен не передаётся: скрипта регистрации для injectJavaScript нет', () => {
    expect(push.registrationScript).toBeUndefined();
    expect(push.parseRegistered).toBeUndefined();
  });
});

// «Не слать пуши» (#13): mute=1|0|get тем же путём, токен не нужен.
async function mute(mode, responses, opts = {}) {
  const requests = [];
  const fetchFn = jest.fn(async (url, init) => {
    requests.push({ url, init });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return { status: r.status, json: async () => { if (r.html) throw new SyntaxError('HTML'); return r.body; } };
  });
  const res = await push.pushMute(opts.origin || 'https://ideav.ru', opts.db || 'db1', mode, fetchFn);
  const form = requests[1] ? new URLSearchParams(requests[1].init.body) : null;
  return { res, requests, form };
}

describe('pushMute — «не слать пуши» из базы', () => {
  test.each([['1', true], ['0', false], ['get', true]])('mute=%s → POST _push_token, ответ mute=%s', async (mode, muted) => {
    const { res, requests, form } = await mute(mode, [
      { status: 200, body: { _xsrf: 'X1' } },
      { status: 200, body: { ok: true, mute: muted } },
    ]);
    expect(res).toBe(muted);
    expect(requests[1].url).toBe('https://ideav.ru/db1/_push_token?JSON');
    expect(requests[1].init.method).toBe('POST');
    expect([form.get('_xsrf'), form.get('mute'), form.get('fcm_token')]).toEqual(['X1', mode, null]);
  });

  test('нет ответа сервера, вход, ошибка, ответ без mute — null', async () => {
    expect((await mute('1', [new Error('network')])).res).toBeNull();
    expect((await mute('1', [{ status: 200, html: true }])).res).toBeNull();
    expect((await mute('1', [{ status: 200, body: { _xsrf: 'X1' } }, { status: 400, body: { error: 'x' } }])).res).toBeNull();
    expect((await mute('get', [{ status: 200, body: { _xsrf: 'X1' } }, { status: 200, body: { ok: true } }])).res).toBeNull();
  });

  test('чужой хост — запросов нет', async () => {
    const { res, requests } = await mute('1', [], { origin: 'https://evil.com' });
    expect(res).toBeNull();
    expect(requests).toEqual([]);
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

describe('пары (база, токен) и сброс', () => {
  const a = { origin: 'https://ideav.ru', db: 'shop', token: 'tok' };
  const b = { origin: 'https://ideav.ru', db: 'crm2', token: 'tok' };
  test('помнятся все базы: возврат в прежнюю базу — без повторной регистрации', async () => {
    await push.rememberPair(a);
    await push.rememberPair(b);
    expect(await push.isRegistered(a)).toBe(true);
    expect(await push.isRegistered(b)).toBe(true);
    expect(await push.registeredPairs()).toEqual([a, b]);
  });
  test('новый токен той же базы заменяет прежний', async () => {
    await push.rememberPair(a);
    await push.rememberPair({ ...a, token: 'tok2' });
    expect(await push.registeredPairs()).toEqual([{ ...a, token: 'tok2' }]);
    expect(await push.isRegistered(a)).toBe(false);
  });
  test('forgetPairs очищает; мусор в хранилище — пусто', async () => {
    await push.rememberPair(a);
    await push.forgetPairs();
    expect(await push.registeredPairs()).toEqual([]);
    await AsyncStorage.setItem('push.pairs', '{"db":1}');
    expect(await push.registeredPairs()).toEqual([]);
    await AsyncStorage.setItem('push.pairs', '[{"db":1},' + JSON.stringify(a) + ']');
    expect(await push.registeredPairs()).toEqual([a]);
  });
  test('dropToken: deleteToken, новый токен, память о регистрациях пуста', async () => {
    state.token = 'old';
    state.nextToken = 'new';
    await push.rememberPair({ origin: 'https://ideav.ru', db: 'db1', token: 'old' });
    await push.rememberPair({ origin: 'https://ideav.ru', db: 'db2', token: 'old' });
    expect(await push.dropToken()).toBe('new');
    expect(state.calls).toContain('deleteToken');
    expect(await push.registeredPairs()).toEqual([]);
  });
});

describe('createRegistrar — когда регистрировать', () => {
  const page = 'https://ideav.ru/shop/record/1';
  function make() {
    const calls = [];
    const remembered = [];
    let t = 1000;
    const results = [];
    const r = push.createRegistrar({
      register: async (origin, db, token) => { calls.push([origin, db, token]); return results.length ? results.shift() : true; },
      remember: async (p) => { remembered.push(p); },
      isLogin: (u) => /\/start\.html/.test(u),
      now: () => t,
    });
    return { r, calls, remembered, results, tick: (ms) => { t += ms; } };
  }
  const cur = (tok) => () => tok;

  test('первая загрузка базы — регистрация и запоминание; повтор в сеансе — без запроса', async () => {
    const { r, calls, remembered } = make();
    expect(await r.onPage(page, 'tok', cur('tok'))).toBe(true);
    expect(await r.onPage('https://ideav.ru/shop/other', 'tok', cur('tok'))).toBe(false);
    expect(calls).toEqual([['https://ideav.ru', 'shop', 'tok']]);
    expect(remembered).toEqual([{ origin: 'https://ideav.ru', db: 'shop', token: 'tok' }]);
  });

  test('выход и вход другого пользователя в ту же базу — регистрация заново', async () => {
    const { r, calls } = make();
    await r.onPage(page, 'tok', cur('tok'));      // вошёл A
    await r.onPage('https://ideav.ru/start.html', 'tok', cur('tok'));   // вышел
    await r.onPage(page, 'tok', cur('tok'));      // вошёл B
    expect(calls.length).toBe(2);
  });

  test('reset (смена пользователя, «Забыли код?») — регистрация заново', async () => {
    const { r, calls } = make();
    await r.onPage(page, 'tok', cur('tok'));
    r.reset();
    await r.onPage(page, 'tok', cur('tok'));
    expect(calls.length).toBe(2);
  });

  test('неудача — повтор не раньше чем через RETRY_MS', async () => {
    const { r, calls, results, tick } = make();
    results.push(false);
    expect(await r.onPage(page, 'tok', cur('tok'))).toBe(false);
    await r.onPage(page, 'tok', cur('tok'));
    expect(calls.length).toBe(1);
    tick(push.RETRY_MS);
    expect(await r.onPage(page, 'tok', cur('tok'))).toBe(true);
    expect(calls.length).toBe(2);
  });

  test('токен сменился, пока шёл запрос, — пара не запоминается', async () => {
    const { r, remembered } = make();
    expect(await r.onPage(page, 'old', cur('new'))).toBe(false);
    expect(remembered).toEqual([]);
  });

  test('другая база — своя регистрация; нет токена или не страница базы — ничего', async () => {
    const { r, calls } = make();
    await r.onPage(page, 'tok', cur('tok'));
    await r.onPage('https://ideav.ru/crm2', 'tok', cur('tok'));
    await r.onPage('https://ideav.ru/crm2', null, cur(null));
    await r.onPage('https://evil.com/shop', 'tok', cur('tok'));
    expect(calls.map((c) => c[1])).toEqual(['shop', 'crm2']);
  });
});

describe('pushDiag — диагностика для листа настроек (gm #38)', () => {
  test('сборка без пушей — так и пишет', () => {
    NativeModules.GramNative = { push: false };
    expect(push.pushDiag()).toMatch(/сборка без пушей/);
    delete NativeModules.GramNative;
    expect(push.pushDiag()).toMatch(/сборка без пушей \(GramNative.push = undefined\)/);
  });

  test('getToken упал — текст ошибки в диагностике', async () => {
    state.tokenError = new Error('SERVICE_NOT_AVAILABLE');
    await push.initializePush(() => {}, () => {});
    expect(push.pushDiag()).toMatch(/токен — ошибка: SERVICE_NOT_AVAILABLE/);
  });

  test('токен получен — хвост токена', async () => {
    state.token = 'abcdef-123456';
    await push.initializePush(() => {}, () => {});
    expect(push.pushDiag()).toMatch(/токен — получен …123456/);
  });

  test('регистрация: причина неуспеха и успех', async () => {
    await register([{ status: 401, body: {} }]);
    expect(push.pushDiag()).toMatch(/регистрация — db1: xsrf HTTP 401/);
    await register([new Error('Network request failed')]);
    expect(push.pushDiag()).toMatch(/db1: ошибка: Network request failed/);
    await register([{ status: 200, body: { _xsrf: 'X1' } }, { status: 200, body: { ok: true } }]);
    expect(push.pushDiag()).toMatch(/регистрация — db1: ok/);
  });

  test('отзыв не перетирает диагностику регистрации', async () => {
    await register([{ status: 200, body: { _xsrf: 'X1' } }, { status: 200, body: { ok: true } }]);
    await register([{ status: 500, body: {} }], { revoke: true });
    expect(push.pushDiag()).toMatch(/db1: ok/);
  });
});
