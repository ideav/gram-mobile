import { isAppUrl, externalUrlToOpen } from '../src/config/Links';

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
