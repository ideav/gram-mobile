/* eslint-disable no-new-func -- тест исполняет внедряемый в WebView скрипт так же, как WebView */
import { initScript, parseRequest, eventScript } from '../src/native/bridge';

describe('мост страница ↔ приложение (#23)', () => {
  test('скрипт до загрузки ставит признак приложения и возможности', () => {
    const w = {}; const document = {};
    new Function('window', 'document', initScript(['speech']))(w, document);
    expect(document.isMobileApp).toBe(true);
    expect(w.GramNative).toEqual({ caps: ['speech'] });
  });

  test('запросы страницы разбираются, чужое — null', () => {
    expect(parseRequest('{"type":"speech.start","lang":"ru-RU"}')).toEqual({ type: 'speech.start', lang: 'ru-RU' });
    expect(parseRequest('{"type":"speech.start"}')).toEqual({ type: 'speech.start', lang: 'ru-RU' });
    expect(parseRequest('{"type":"speech.start","lang":"x\\"); alert(1)"}')).toEqual({ type: 'speech.start', lang: 'ru-RU' });
    expect(parseRequest('{"type":"speech.stop"}')).toEqual({ type: 'speech.stop' });
    expect(parseRequest('__pullToRefresh')).toBeNull();
    expect(parseRequest('{oops')).toBeNull();
    expect(parseRequest('{"type":"rm -rf"}')).toBeNull();
    expect(parseRequest(undefined)).toBeNull();
  });

  test('событие приложения доходит до страницы без порчи текста', () => {
    const got = [];
    const w = { dispatchEvent: (e) => got.push(e.detail) };
    class CustomEvent { constructor(name, o) { this.name = name; this.detail = o.detail; } }
    const text = "Иван «Ромашка» it's \"ok\" </script>\u2028конец";
    new Function('window', 'CustomEvent', eventScript({ type: 'speech.result', text }))(w, CustomEvent);
    expect(got).toEqual([{ type: 'speech.result', text }]);
  });
});
