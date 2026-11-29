// Модель offline-экрана из снапшота + черновиков (#5798). Чистые функции без
// React — покрыты тестами; OfflineScreen.tsx только рисует результат.
// Формы снапшота — ideav/crm PR #5818: числа числами, значения сырыми,
// форматирование — здесь.
import type { Snapshot } from './snapshotStore';
import type { Draft } from './drafts';

export type OfflineRecord = {
  key: string;
  i: number; // id записи; у черновика new своего id ещё нет
  u: number; // родитель
  value: string; // главное значение с учётом черновика правки
  draft: null | {
    qid: string;
    kind: 'new' | 'edit';
    status: 'pending' | 'error';
    error?: string;
    oldValue?: string; // у правки — значение из снапшота
  };
};

export type OfflineTable = {
  id: string;
  name: string;
  // Создание записи offline — только для корневых таблиц (все видимые записи
  // с u===1): подчинённой записи нужен родитель, выбор родителя в v1 не входит.
  canCreate: boolean;
  records: OfflineRecord[];
};

export type OfflineMenuItem = { id: number | string; name: string; url: string | null; icon: string };

export type OfflineModel = {
  db: string;
  generated: string;
  menu: OfflineMenuItem[];
  tables: OfflineTable[];
};

// Offline-таблицы — у которых в self-descriptor field_attrs.offline === true
// (разметка владельца базы, ideav/crm#5815).
export function offlineTables(snapshot: Snapshot, drafts: Draft[] = []): OfflineTable[] {
  const meta = (snapshot && snapshot.meta) || {};
  const out: OfflineTable[] = [];
  for (const id of Object.keys(meta)) {
    const t: any = meta[id];
    if (!t || !t.field_attrs || t.field_attrs.offline !== true) continue;
    const tableRows = rowsOf(snapshot, id);
    out.push({
      id,
      name: String(t.val || id),
      canCreate: tableRows.every((r) => r.u === 1),
      records: buildRecords(id, tableRows, (drafts || []).filter((d) => d && d.tableId === id)),
    });
  }
  return out;
}

function rowsOf(snapshot: Snapshot, tableId: string): Array<{ i: number; u: number; o?: number; r: any[] }> {
  const cell = (snapshot.rows || {})[tableId];
  const list = cell && Array.isArray(cell.rows) ? cell.rows : [];
  return list.filter((x: any) => x && Number.isFinite(Number(x.i)));
}

// Записи таблицы: главное значение r[0]; черновики правок перекрывают значение
// из снапшота (локальное состояние всегда свежее кэша), черновики новых записей
// добавляются в конец. Правка строки, которой нет в кэше (удалена на сервере
// или за потолком 5000), остаётся видимой — её несли не зря.
export function buildRecords(
  tableId: string,
  rows: Array<{ i: number; u: number; o?: number; r: any[] }>,
  drafts: Draft[],
): OfflineRecord[] {
  const records: OfflineRecord[] = [];
  const byObj = new Map<number, Draft[]>();
  const fresh: Draft[] = [];
  for (const d of drafts || []) {
    if (!d || typeof d.value !== 'string' || !d.value) continue;
    if (String(d.tableId) !== String(tableId)) continue; // чужой таблицы — не сюда
    if (d.kind === 'edit' && Number.isFinite(Number(d.objId))) {
      const objId = Number(d.objId);
      const list = byObj.get(objId) || [];
      list.push(d);
      byObj.set(objId, list);
    } else if (d.kind === 'new') {
      fresh.push(d);
    }
  }
  const mainValue = (r: any[]) => {
    const v = Array.isArray(r) && r.length ? r[0] : '';
    return v == null ? '' : String(v);
  };
  for (const row of rows) {
    const i = Number(row.i);
    const edits = byObj.get(i) || [];
    const last = edits.length ? edits[edits.length - 1] : null; // LWW: последний черновик
    records.push({
      key: `r${i}`,
      i,
      u: Number(row.u) || 0,
      value: last ? last.value : mainValue(row.r),
      draft: last
        ? { qid: last.qid, kind: 'edit', status: last.status, error: last.error, oldValue: mainValue(row.r) }
        : null,
    });
  }
  for (const d of fresh) {
    records.push({
      key: d.qid,
      i: 0,
      u: 1,
      value: d.value,
      draft: { qid: d.qid, kind: 'new', status: d.status, error: d.error },
    });
  }
  // Правки записей вне кэша — тоже видны, в конце списка.
  const cached = new Set(rows.map((row) => Number(row.i)));
  for (const [objId, edits] of byObj) {
    if (cached.has(objId)) continue;
    const last = edits[edits.length - 1];
    records.push({
      key: last.qid,
      i: objId,
      u: 0,
      value: last.value,
      draft: { qid: last.qid, kind: 'edit', status: last.status, error: last.error, oldValue: '' },
    });
  }
  return records;
}

// Пункт меню роли: url в 153 — имя рабочего места («order-entry»), а не полный
// адрес; полный адрес строим от базы. Пустой url — пункт без перехода.
export function menuTargetUrl(origin: string, db: string, url: unknown): string | null {
  const u = String(url || '').trim();
  if (!u) return null;
  if (/^https?:\/\//i.test(u)) return u;
  return `${origin}/${db}/${String(u).replace(/^\/+/, '')}`;
}

export function menuOf(snapshot: Snapshot): OfflineMenuItem[] {
  const menu = Array.isArray(snapshot && snapshot.menu) ? snapshot.menu : [];
  return menu
    .filter((m: any) => m && (typeof m.name === 'string' || typeof m.id !== 'undefined'))
    .map((m: any, n: number) => ({
      id: m.id != null ? m.id : `m${n}`,
      name: String(m.name || 'Без названия'),
      url: String(m.url || '').trim() ? String(m.url) : null,
      icon: String(m.icon || ''),
    }));
}

// Готовая модель экрана или null (кэша нет/битый — экран не показать).
export function buildModel(snapshot: Snapshot | null, drafts: Draft[]): OfflineModel | null {
  if (!snapshot) return null;
  const menu = menuOf(snapshot);
  return {
    db: String(snapshot.db || ''),
    generated: String(snapshot.generated || ''),
    menu,
    tables: offlineTables(snapshot, drafts),
  };
}

export function draftsOfTable(drafts: Draft[], tableId: string): Draft[] {
  return (drafts || []).filter((d) => d && d.tableId === tableId);
}
