// Очередь черновиков → операции _m_batch (#5798). Контракт сервера —
// ideav/crm PR #5818 и docs/kb/crud.md: пакет ≤1000 операций (BATCH_OPS_LIMIT),
// каждая операция выполняется обработчиком одиночной команды, ответ — исход
// каждой операции поимённо; транзакции нет, пакет не атомарен.
import type { Draft } from './drafts';

export const BATCH_OPS_LIMIT = 1000;

export type BatchOp = {
  op: 'new' | 'save';
  id: number;
  up?: number;
  fields: Record<string, string>;
};

export type Batch = { ops: BatchOp[]; qids: string[] };

// Черновик → операция пакета. Главное значение пишется в t<tableId>
// (docs/kb/crud.md): new — создание записи (up=1, корневая; создание
// подчинённых offline в v1 нет), save — правка главного значения: set главное
// значение не принимает (грабли crud.md #5681). Битый черновик в пакет не идёт.
export function opOf(d: Draft): BatchOp | null {
  if (!d || (d.kind !== 'new' && d.kind !== 'edit')) return null;
  const tableId = Number(d.tableId);
  if (!Number.isFinite(tableId) || typeof d.value !== 'string' || !d.value) return null;
  if (d.kind === 'new') {
    return { op: 'new', id: tableId, up: 1, fields: { [`t${tableId}`]: d.value } };
  }
  const objId = Number(d.objId);
  if (!Number.isFinite(objId)) return null;
  return { op: 'save', id: objId, fields: { [`t${tableId}`]: d.value } };
}

// Порядок очереди сохраняется — при конфликте правок одной записи последняя в
// очереди применяется последней (LWW). Черновики с пометкой error в повтор не
// идут: сервер уже отказал им явно, слепой повтор только множит отказы.
export function buildBatches(drafts: Draft[], limit = BATCH_OPS_LIMIT): Batch[] {
  const pairs: Array<[string, BatchOp]> = [];
  for (const d of drafts || []) {
    const op = opOf(d);
    if (op && d.status !== 'error') pairs.push([d.qid, op]);
  }
  const batches: Batch[] = [];
  for (let i = 0; i < pairs.length; i += limit) {
    const chunk = pairs.slice(i, i + limit);
    batches.push({ qids: chunk.map(([qid]) => qid), ops: chunk.map(([, op]) => op) });
  }
  return batches;
}

export type OpResult = {
  qid: string;
  ok: boolean;
  id?: number;      // созданная (или найденная — см. ниже) запись
  error?: string;
  warnings?: string; // new в уникальную таблицу с занятым значением: сервер
                     // отвечает ok:true + warnings, id — существующей записи
                     // (грабли crud.md #5735); клиент считает применённым,
                     // warning показывает в отчёте повтора
};

// Разбор ответа _m_batch на один пакет: results[].n — индекс операции в пакете,
// qid берём из параллельного списка batch.qids. Ответа нет целиком (сеть, 401)
// — все операции пакета считаются не отправленными: очередь не трогаем, повтор
// придёт со следующей загрузкой страницы.
export function parseBatchResults(batch: Batch, payload: unknown): OpResult[] {
  const results = payload && Array.isArray((payload as any).results)
    ? (payload as any).results
    : null;
  if (!results) {
    return batch.qids.map((qid) => ({ qid, ok: false, error: 'ответ сервера не получен' }));
  }
  return batch.qids.map((qid, n) => {
    const r = results.find((x: any) => x && x.n === n);
    if (!r) return { qid, ok: false, error: 'нет результата операции' };
    if (r.ok === true) {
      return {
        qid,
        ok: true,
        id: Number.isFinite(Number(r.id)) ? Number(r.id) : undefined,
        warnings: r.warnings ? String(r.warnings) : undefined,
      };
    }
    return { qid, ok: false, error: r.error ? String(r.error) : 'отказано' };
  });
}
