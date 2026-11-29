// Очередь черновиков offline-режима (#5798): AsyncStorage по схеме очереди
// toir-obhod (C:\Users\Al\crm\download\toir\js\toir-obhod.js) — статус, тип
// операции, цель, значение, время. Черновик живёт до подтверждённого ok сервера:
// из очереди уходит только применённое, ошибки остаются с пометкой.
import AsyncStorage from '@react-native-async-storage/async-storage';

export type DraftKind = 'new' | 'edit';

export type Draft = {
  qid: string;      // локальный id операции (в сервер не уходит — см. PR, ограничение)
  kind: DraftKind;  // new — создать запись, edit — правка главного значения
  tableId: string;  // ключ таблицы из meta снапшота (строка)
  objId?: number;   // edit: id записи из снапшота
  value: string;    // главное значение
  at: number;       // время создания, epoch ms
  status: 'pending' | 'error';
  error?: string;   // сообщение сервера для status === 'error'
};

const keyOf = (origin: string, db: string) => `offline.drafts.${origin}/${db}`;

// Локальный id черновика. Время — корень, хвост — от коллизий в одной мс.
export function newQid(now = Date.now()): string {
  return 'q' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

// Черновик из хранилища: битая запись не должна ронять всю очередь — отбрасывается.
export function normalizeDraft(v: unknown): Draft | null {
  if (!v || typeof v !== 'object') return null;
  const d: any = v;
  if ((d.kind !== 'new' && d.kind !== 'edit') || typeof d.qid !== 'string' || !d.qid) return null;
  if (typeof d.tableId !== 'string' || !d.tableId || typeof d.value !== 'string') return null;
  if (d.status !== 'pending' && d.status !== 'error') return null;
  if (d.kind === 'edit' && !Number.isFinite(Number(d.objId))) return null;
  return {
    qid: d.qid,
    kind: d.kind,
    tableId: d.tableId,
    objId: d.kind === 'edit' ? Number(d.objId) : undefined,
    value: d.value,
    at: Number(d.at) || 0,
    status: d.status,
    error: typeof d.error === 'string' ? d.error : undefined,
  };
}

export async function listDrafts(origin: string, db: string): Promise<Draft[]> {
  try {
    const raw = await AsyncStorage.getItem(keyOf(origin, db));
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map(normalizeDraft).filter(Boolean) as Draft[];
  } catch {
    return [];
  }
}

export async function listAllDrafts(): Promise<Draft[]> {
  try {
    const keys = (await AsyncStorage.getAllKeys()) || [];
    const ours = keys.filter((k) => typeof k === 'string' && k.indexOf('offline.drafts.') === 0);
    const out: Draft[] = [];
    for (const k of ours) {
      const raw = await AsyncStorage.getItem(k);
      try {
        const arr = JSON.parse(raw || '[]');
        if (Array.isArray(arr)) out.push(...(arr.map(normalizeDraft).filter(Boolean) as Draft[]));
      } catch { /* битая запись — пропустить */ }
    }
    return out;
  } catch {
    return [];
  }
}

// Добавить черновик в конец очереди (порядок очереди = порядок применения, LWW).
// Пустое значение черновиком не становится — сознательное решение, не ошибка.
export async function addDraft(
  origin: string,
  db: string,
  input: { kind: DraftKind; tableId: string; objId?: number; value: string },
): Promise<Draft[]> {
  const value = String(input.value || '').trim();
  if (!value) return listDrafts(origin, db);
  const queue = await listDrafts(origin, db);
  const draft: Draft = {
    qid: newQid(),
    kind: input.kind,
    tableId: String(input.tableId),
    objId: input.kind === 'edit' ? Number(input.objId) : undefined,
    value,
    at: Date.now(),
    status: 'pending',
  };
  const next = [...queue, draft];
  try { await AsyncStorage.setItem(keyOf(origin, db), JSON.stringify(next)); } catch { /* ниже */ }
  return next;
}

// Итог повтора: ok — из очереди; отказ — остаётся с пометкой и текстом ошибки.
// Итог по qid, которого в очереди нет (двойной ответ, смена очереди), игнорируется.
export async function settleResults(
  origin: string,
  db: string,
  results: Array<{ qid: string; ok: boolean; error?: string | null }>,
): Promise<Draft[]> {
  const queue = await listDrafts(origin, db);
  const byQid = new Map(queue.map((d) => [d.qid, d]));
  for (const r of results || []) {
    const d = r && typeof r.qid === 'string' ? byQid.get(r.qid) : null;
    if (!d) continue;
    if (r.ok) queue.splice(queue.indexOf(d), 1);
    else { d.status = 'error'; d.error = r.error ? String(r.error) : 'отказано'; }
  }
  try { await AsyncStorage.setItem(keyOf(origin, db), JSON.stringify(queue)); } catch { /* ниже */ }
  return queue;
}

export async function dropDraft(origin: string, db: string, qid: string): Promise<Draft[]> {
  const queue = await listDrafts(origin, db);
  const next = queue.filter((d) => d.qid !== qid);
  try { await AsyncStorage.setItem(keyOf(origin, db), JSON.stringify(next)); } catch { /* ниже */ }
  return next;
}

export async function clearDrafts(origin: string, db: string): Promise<Draft[]> {
  try { await AsyncStorage.removeItem(keyOf(origin, db)); } catch { /* ниже */ }
  return [];
}

const PREFIX = 'offline.drafts.';
// Полный выход из сессии: черновики прежнего пользователя (значения его роли!)
// не должны попасть в очередь нового входа — стираем все базы разом.
export async function forgetAllDrafts(): Promise<void> {
  try {
    const keys = (await AsyncStorage.getAllKeys()) || [];
    const ours = keys.filter((k) => typeof k === 'string' && k.indexOf(PREFIX) === 0);
    if (ours.length) await AsyncStorage.multiRemove(ours);
  } catch { /* чистка не должна ломать выход */ }
}
