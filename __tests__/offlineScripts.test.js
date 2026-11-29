// Инжектируемые скрипты offline-режима (#5798): снапшот и слив очереди делает
// страница базы своей сессией (same-origin fetch + _xsrf/token из xsrf?JSON),
// скрипт выполняется только на своей странице, 302 на вход — не успех.
import * as scripts from '../src/offline/scripts';

// Скрипт выполняется как в странице: свои fetch, location и ReactNativeWebView.
async function runScript(script, responses, opts = {}) {
  const requests = [];
  const posted = [];
  const fetch = jest.fn(async (url, o) => {
    requests.push({ url, opts: o });
    const r = responses.shift();
    return { status: r.status, json: async () => r.body };
  });
  const window = {
    location: opts.location || { origin: 'https://ideav.ru', pathname: '/db1/record/5' },
    ReactNativeWebView: { postMessage: (m) => posted.push(JSON.parse(m)) },
  };
  new Function('window', 'fetch', 'URLSearchParams', script)(window, fetch, URLSearchParams);
  for (let i = 0; i < 50 && !posted.length; i++) await new Promise((r) => setTimeout(r, 0));
  return { requests, posted };
}

const XSRF = { status: 200, body: { _xsrf: 'X1', token: 's.1.abc', user: 'u' } };

describe('snapshotScript — GET /{db}/snapshot сессией страницы', () => {
  test('успех: 200 с meta и rows → ok:true со снапшотом', async () => {
    const snapshot = { db: 'db1', generated: 'g', meta: { '1075': {} }, rows: { '1075': { rows: [] } } };
    const { requests, posted } = await runScript(
      scripts.snapshotScript('https://ideav.ru', 'db1'),
      [{ status: 200, body: snapshot }],
    );
    expect(requests[0].url).toBe('/db1/snapshot?JSON');
    expect(requests[0].opts.credentials).toBe('same-origin');
    expect(requests[0].opts.redirect).toBe('manual');
    expect(posted[0]).toEqual({ type: 'offline.snapshot', origin: 'https://ideav.ru', db: 'db1', ok: true, snapshot });
  });

  test.each([
    ['401 без сессии', [{ status: 401, body: { error: 'нет токена' } }]],
    ['302 на вход (manual → status 0)', [{ status: 0, body: null }]],
    ['ответ без meta', [{ status: 200, body: { db: 'db1' } }]],
    ['ответ без rows', [{ status: 200, body: { meta: {} } }]],
  ])('%s — ok:false, снапшота нет', async (_name, responses) => {
    const { posted } = await runScript(scripts.snapshotScript('https://ideav.ru', 'db1'), responses);
    expect(posted[0].ok).toBe(false);
    expect(posted[0].snapshot).toBeNull();
  });

  test.each([
    [{ origin: 'https://x.ideav.ru', pathname: '/db1/' }],
    [{ origin: 'https://ideav.ru', pathname: '/other/db1/' }],
    [{ origin: 'https://ideav.ru', pathname: '/db10/x' }],
  ])('чужая страница (%o) — запросов нет, неуспех', async (location) => {
    const { requests, posted } = await runScript(
      scripts.snapshotScript('https://ideav.ru', 'db1'),
      [], { location },
    );
    expect(requests).toEqual([]);
    expect(posted[0].ok).toBe(false);
  });

  test('путь ровно /db1 — своя база', async () => {
    const { requests } = await runScript(
      scripts.snapshotScript('https://ideav.ru', 'db1'),
      [{ status: 0, body: null }],
      { location: { origin: 'https://ideav.ru', pathname: '/db1' } },
    );
    expect(requests.length).toBe(1);
  });
});

describe('flushScript — слив очереди через _m_batch', () => {
  const batches = [
    { qids: ['qa', 'qb'], ops: [{ op: 'new', id: 1075, up: 1, fields: { t1075: 'A' } }, { op: 'save', id: 11, fields: { t1075: 'B' } }] },
    { qids: ['qc'], ops: [{ op: 'new', id: 18, up: 1, fields: { t18: 'C' } }] },
  ];

  test('xsrf → батчи по очереди (_xsrf + token + ops), raw по батчам, ok:true', async () => {
    const { requests, posted } = await runScript(
      scripts.flushScript('https://ideav.ru', 'db1', batches),
      [XSRF, { status: 200, body: { results: [{ n: 0, ok: true, id: 1 }] } },
       { status: 200, body: { results: [{ n: 0, ok: false, error: 'нет доступа' }] } }],
    );
    expect(requests[0].url).toBe('/db1/xsrf?JSON');
    expect(requests[1].url).toBe('/db1/_m_batch');
    expect(requests[1].opts.method).toBe('POST');
    expect(requests.every((r) => r.opts.credentials === 'same-origin' && r.opts.redirect === 'manual')).toBe(true);
    const form1 = requests[1].opts.body;
    expect([form1.get('_xsrf'), form1.get('token')]).toEqual(['X1', 's.1.abc']);
    expect(JSON.parse(form1.get('ops'))).toEqual(batches[0].ops);
    const form2 = requests[2].opts.body;
    expect(JSON.parse(form2.get('ops'))).toEqual(batches[1].ops);
    expect(posted[0]).toEqual({
      type: 'offline.flush', origin: 'https://ideav.ru', db: 'db1',
      ok: true, error: null,
      raw: [[{ n: 0, ok: true, id: 1 }], [{ n: 0, ok: false, error: 'нет доступа' }]],
    });
  });

  test('батч без ответа сервера (сеть умерла) — null на его месте, очередь решает клиент', async () => {
    const { posted } = await runScript(
      scripts.flushScript('https://ideav.ru', 'db1', batches),
      [XSRF, { status: 200, body: { results: [{ n: 0, ok: true, id: 1 }] } }, { status: 0, body: null }],
    );
    // первый батч дошёл, второй ответил не-200 → raw [results0, null]; ok:true —
    // потому что результаты полученных батчей дошли до клиента
    expect(posted[0].ok).toBe(true);
    expect(posted[0].raw[0]).toEqual([{ n: 0, ok: true, id: 1 }]);
    expect(posted[0].raw[1]).toBeNull();
  });

  test('сеть умерла на xsrf — ok:false с ошибкой, запросов к _m_batch нет', async () => {
    const { requests, posted } = await runScript(
      scripts.flushScript('https://ideav.ru', 'db1', batches),
      [{ status: 0, body: null }],
    );
    expect(requests).toHaveLength(1);
    expect(posted[0].ok).toBe(false);
    expect(posted[0].raw).toEqual([]);
  });

  test('xsrf без token — неуспех', async () => {
    const { posted } = await runScript(
      scripts.flushScript('https://ideav.ru', 'db1', batches),
      [{ status: 200, body: { _xsrf: 'X1' } }],
    );
    expect(posted[0].ok).toBe(false);
    expect(posted[0].error).toContain('_xsrf');
  });

  test('пустая очередь — неуспех без запросов', async () => {
    const { requests, posted } = await runScript(
      scripts.flushScript('https://ideav.ru', 'db1', []),
      [XSRF],
    );
    expect(requests).toEqual([]);
    expect(posted[0].ok).toBe(false);
  });

  test('чужая страница — неуспех без запросов', async () => {
    const { requests, posted } = await runScript(
      scripts.flushScript('https://ideav.ru', 'db1', batches),
      [XSRF],
      { location: { origin: 'https://ideav.ru', pathname: '/db2/x' } },
    );
    expect(requests).toEqual([]);
    expect(posted[0].ok).toBe(false);
  });
});

describe('parseSnapshotMessage / parseFlushMessage — разбор сообщений страницы', () => {
  test('снапшот: своё сообщение разбирается, чужое — null', () => {
    const good = JSON.stringify({ type: 'offline.snapshot', origin: 'https://ideav.ru', db: 'db1', ok: true, snapshot: { db: 'db1', generated: 'g', meta: {}, rows: {} } });
    expect(scripts.parseSnapshotMessage(good)).toMatchObject({ origin: 'https://ideav.ru', db: 'db1', ok: true });
    expect(scripts.parseSnapshotMessage('{"type":"offline.snapshot","origin":"o","db":"d","ok":false}'))
      .toEqual({ origin: 'o', db: 'd', ok: false });
    expect(scripts.parseSnapshotMessage('не json')).toBeNull();
    expect(scripts.parseSnapshotMessage('{"type":"push.registered"}')).toBeNull();
    expect(scripts.parseSnapshotMessage('__pullToRefresh')).toBeNull();
  });

  test('снапшот ok:true без meta/rows — неуспех (мусор не кэшируется)', () => {
    const bad = JSON.stringify({ type: 'offline.snapshot', origin: 'o', db: 'd', ok: true, snapshot: { meta: {} } });
    expect(scripts.parseSnapshotMessage(bad).ok).toBe(false);
  });

  test('слив: своё сообщение разбирается, raw не массив — пустой', () => {
    const good = JSON.stringify({ type: 'offline.flush', origin: 'o', db: 'd', ok: true, error: null, raw: [[{ n: 0, ok: true }]] });
    expect(scripts.parseFlushMessage(good)).toEqual({ origin: 'o', db: 'd', ok: true, error: null, raw: [[{ n: 0, ok: true }]] });
    const noRaw = JSON.stringify({ type: 'offline.flush', origin: 'o', db: 'd', ok: false, error: 'сеть недоступна' });
    expect(scripts.parseFlushMessage(noRaw)).toEqual({ origin: 'o', db: 'd', ok: false, error: 'сеть недоступна', raw: [] });
    expect(scripts.parseFlushMessage('{"type":"offline.snapshot"}')).toBeNull();
  });
});
