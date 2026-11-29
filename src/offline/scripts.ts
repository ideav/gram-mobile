// Скрипты для injectJavaScript: все серверные вызовы offline-режима делает
// страница базы своей сессией (как registrationScript в push.ts) — новых путей
// аутентификации нет. Скрипт привязан к origin+db и выполняется только на своей
// странице (тот же хост, путь начинается с /<db>/), redirect:'manual' — ответ
// 302 на страницу входа не считается успехом.
import { validSnapshot } from './snapshotStore';

export const SNAPSHOT_MESSAGE = 'offline.snapshot';
export const FLUSH_MESSAGE = 'offline.flush';

export type SnapshotMessage = {
  origin: string;
  db: string;
  ok: boolean;
  snapshot?: unknown; // при ok — ответ GET /{db}/snapshot (meta, rows, refs, menu)
};

export type FlushMessage = {
  origin: string;
  db: string;
  ok: boolean;        // довёл ли скрипт очередь до конца (не исход операций!)
  error: string | null;
  raw: unknown[];     // ответы сервера на каждый батч (массив results) или null
};

// GET /{db}/snapshot same-origin → postMessage {"type":"offline.snapshot",…}.
export function snapshotScript(origin: string, db: string): string {
  const p = JSON.stringify({ origin, db });
  return `(function(p){
  var post = function(m){ window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(m)); };
  var done = function(ok, s){ post({ type: '${SNAPSHOT_MESSAGE}', origin: p.origin, db: p.db, ok: ok, snapshot: ok ? s : null }); };
  var base = '/' + p.db + '/';
  var loc = window.location || {};
  var path = String(loc.pathname || '');
  if (String(loc.origin || '').toLowerCase() !== p.origin || (path + '/').indexOf(base) !== 0) return done(false);
  fetch(base + 'snapshot?JSON', { credentials: 'same-origin', redirect: 'manual' })
    .then(function(r){ return r.status === 200 ? r.json() : null; })
    .then(function(j){
      if (!j || !j.meta || !j.rows) return done(false);
      done(true, j);
    })
    .catch(function(){ done(false); });
})(${p}); true;`;
}

// Слив очереди: для каждого батча POST /{db}/_m_batch (same-origin, _xsrf +
// token из /{db}/xsrf?JSON, ops ≤1000 — контракт docs/kb/crud.md). Батчи идут
// по очереди, ответ каждого разбирается до следующего — применённое сразу
// подтверждается клиенту, чтобы потеря ответа не повторила применённое.
// Сами результаты (n → qid) мапит клиент (batch.parseBatchResults) — скрипт
// только собирает сырые ответы.
export function flushScript(origin: string, db: string, batches: Array<{ ops: any[]; qids: string[] }>): string {
  const p = JSON.stringify({
    origin,
    db,
    batches: (batches || []).map((b) => ({ ops: b.ops, qids: b.qids })),
  });
  return `(function(p){
  var post = function(m){ window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(m)); };
  var raw = [];
  var done = function(ok, error){ post({ type: '${FLUSH_MESSAGE}', origin: p.origin, db: p.db, ok: ok, error: error || null, raw: raw }); };
  var base = '/' + p.db + '/';
  var loc = window.location || {};
  var path = String(loc.pathname || '');
  if (String(loc.origin || '').toLowerCase() !== p.origin || (path + '/').indexOf(base) !== 0) return done(false, 'страница сменилась');
  if (!p.batches.length) return done(false, 'очередь пуста');
  fetch(base + 'xsrf?JSON', { credentials: 'same-origin', redirect: 'manual' })
    .then(function(r){ return r.status === 200 ? r.json() : null; })
    .then(function(x){
      if (!x || !x._xsrf || !x.token) return done(false, 'нет _xsrf/token');
      var chain = Promise.resolve();
      p.batches.forEach(function(b){
        chain = chain.then(function(){
          var f = new URLSearchParams();
          f.append('_xsrf', x._xsrf);
          f.append('token', x.token);
          f.append('ops', JSON.stringify(b.ops));
          return fetch(base + '_m_batch', { method: 'POST', body: f, credentials: 'same-origin', redirect: 'manual' })
            .then(function(r){ return r.status === 200 ? r.json() : null; })
            .then(function(j){ raw.push(j && Array.isArray(j.results) ? j.results : null); });
        });
      });
      return chain.then(
        function(){ done(true, null); },
        function(){ done(false, 'сеть недоступна'); }
      );
    })
    .catch(function(){ done(false, 'сеть недоступна'); });
})(${p}); true;`;
}

// Сообщение страницы о снапшоте или null (чужое сообщение).
export function parseSnapshotMessage(data: unknown): SnapshotMessage | null {
  if (typeof data !== 'string' || data.indexOf(SNAPSHOT_MESSAGE) < 0) return null;
  let m: any;
  try { m = JSON.parse(data); } catch { return null; }
  if (!m || m.type !== SNAPSHOT_MESSAGE || typeof m.origin !== 'string' || typeof m.db !== 'string') return null;
  if (m.ok !== true) return { origin: m.origin, db: m.db, ok: false };
  if (!validSnapshot(m.snapshot)) return { origin: m.origin, db: m.db, ok: false };
  return { origin: m.origin, db: m.db, ok: true, snapshot: m.snapshot };
}

// Сообщение страницы о сливе очереди или null (чужое сообщение).
export function parseFlushMessage(data: unknown): FlushMessage | null {
  if (typeof data !== 'string' || data.indexOf(FLUSH_MESSAGE) < 0) return null;
  let m: any;
  try { m = JSON.parse(data); } catch { return null; }
  if (!m || m.type !== FLUSH_MESSAGE || typeof m.origin !== 'string' || typeof m.db !== 'string') return null;
  const raw = Array.isArray(m.raw) ? m.raw : [];
  return {
    origin: m.origin,
    db: m.db,
    ok: m.ok === true,
    error: typeof m.error === 'string' ? m.error : null,
    raw,
  };
}
