import { isAppUrl, isOauthUrl, externalUrlToOpen, isWebUrl } from '../src/config/Links';

describe('isAppUrl — домены приложения (#11)', () => {
  test('оба домена и пути', () => {
    expect(isAppUrl('https://ideav.ru/')).toBe(true);
    expect(isAppUrl('https://ideav.ru/db1/table')).toBe(true);
    expect(isAppUrl('https://ai.ideav.online/db1')).toBe(true);
    expect(isAppUrl('https://ai.ideav.online/login')).toBe(true);
  });

  test('поддомены — да, похожие чужие — нет', () => {
    expect(isAppUrl('https://www.ideav.ru/')).toBe(true);
    expect(isAppUrl('https://fakeideav.ru/')).toBe(false);
    expect(isAppUrl('https://evil.com/?x=ideav.ru')).toBe(false);
    expect(isAppUrl('https://evil.com/ideav.ru')).toBe(false);
  });

  test('не-http(s) — нет', () => {
    expect(isAppUrl('mailto:a@b.c')).toBe(false);
    expect(isAppUrl('about:blank')).toBe(false);
  });
});

describe('externalUrlToOpen — что открыть системным браузером', () => {
  test('чужие http(s) — наружу', () => {
    expect(externalUrlToOpen('https://example.com/page')).toBe('https://example.com/page');
    expect(externalUrlToOpen('http://example.com/')).toBe('http://example.com/');
  });

  test('домены приложения — внутри WebView', () => {
    expect(externalUrlToOpen('https://ideav.ru/db')).toBeNull();
    expect(externalUrlToOpen('https://ai.ideav.online/login')).toBeNull();
  });

  test('осмысленные схемы — наружу', () => {
    expect(externalUrlToOpen('mailto:a@b.c')).toBe('mailto:a@b.c');
    expect(externalUrlToOpen('tel:+70000000000')).toBe('tel:+70000000000');
    expect(externalUrlToOpen('sms:+7?body=hi')).toBe('sms:+7?body=hi');
    expect(externalUrlToOpen('intent://x#Intent;scheme=https;end')).toBe(
      'intent://x#Intent;scheme=https;end'
    );
    expect(externalUrlToOpen('geo:55.75,37.61')).toBe('geo:55.75,37.61');
  });

  test('служебные — внутри WebView', () => {
    expect(externalUrlToOpen('about:blank')).toBeNull();
    expect(externalUrlToOpen('data:text/html,<b>hi</b>')).toBeNull();
    expect(externalUrlToOpen('blob:https://ideav.ru/1234')).toBeNull();
    expect(externalUrlToOpen('file:///sdcard/x.html')).toBeNull();
  });
});

describe('OAuth Яндекса — внутри WebView (#31)', () => {
  test('isOauthUrl: цепочка входа и весь *.yandex.ru', () => {
    expect(isOauthUrl('https://oauth.yandex.ru/authorize?client_id=x')).toBe(true);
    expect(isOauthUrl('https://passport.yandex.ru/auth?retpath=1')).toBe(true);
    expect(isOauthUrl('https://passport.yandex.ru/registration')).toBe(true);
    expect(isOauthUrl('https://id.yandex.ru/')).toBe(true);
    expect(isOauthUrl('https://yandex.ru/')).toBe(true);
    expect(isOauthUrl('https://www.yandex.ru/')).toBe(true);
  });

  test('isOauthUrl: похожие чужие — нет', () => {
    expect(isOauthUrl('https://fakeyandex.ru/')).toBe(false);
    expect(isOauthUrl('https://evil.com/?host=yandex.ru')).toBe(false);
    expect(isOauthUrl('https://evil.com/yandex.ru')).toBe(false);
    expect(isOauthUrl('mailto:a@b.c')).toBe(false);
  });

  test('externalUrlToOpen: хосты Яндекса не уходят в браузер', () => {
    expect(externalUrlToOpen('https://oauth.yandex.ru/authorize?client_id=x')).toBeNull();
    expect(externalUrlToOpen('https://passport.yandex.ru/auth')).toBeNull();
    expect(externalUrlToOpen('https://id.yandex.ru/')).toBeNull();
  });

  test('остальные внешние ссылки по-прежнему наружу (#11)', () => {
    expect(externalUrlToOpen('https://id.vk.com/')).toBe('https://id.vk.com/');
    expect(externalUrlToOpen('https://yandex.com/')).toBe('https://yandex.com/');
    expect(externalUrlToOpen('https://example.com/page')).toBe('https://example.com/page');
  });
});

describe('isWebUrl — что можно сделать source WebView и lastUrl (гм #34)', () => {
  test('http(s) — да', () => {
    expect(isWebUrl('https://ideav.ru/start.html')).toBe(true);
    expect(isWebUrl('http://ideav.ru/db1')).toBe(true);
  });

  test('пусто, about:blank и прочие схемы — нет', () => {
    for (const u of [null, undefined, '', 'about:blank', 'data:text/html,x', 'blob:https://ideav.ru/1', 'https://', 'file:///a']) {
      expect(isWebUrl(u)).toBe(false);
    }
  });
});
