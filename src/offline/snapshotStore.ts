// Кэш offline-снапшота роли (#5798, кусок 3 — «черновики с очередью»).
// Снапшот снимает сама страница базы (same-origin fetch, scripts.ts) — здесь
// только хранение: AsyncStorage, ключ origin+db, последняя версия + generated.
import AsyncStorage from '@react-native-async-storage/async-storage';

// Снапшот — точка синхронизации, не realtime: обновляем не чаще этого интервала,
// чтобы каждая загрузка страницы базы не порождала запрос.
export const REFRESH_MIN_MS = 10 * 60 * 1000;
// Потолок хранения: снапшот offline-таблиц (≤5000 строк/таблицу на сервере)
// обычно заметно меньше; сверх — кэш не сохраняем, offline-экран просто не
// покажется (честнее, чем молча потерять половину).
export const MAX_SNAPSHOT_CHARS = 1500000;

export type Snapshot = {
  db: string;
  generated: string;
  meta: Record<string, any>;
  rows: Record<string, any>;
  refs?: Record<string, string[]>;
  menu?: any[];
};

const keyOf = (origin: string, db: string) => `offline.snapshot.${origin}/${db}`;

// Форма ответа GET /{db}/snapshot (ideav/crm#5818): meta и rows обязательны.
export function validSnapshot(v: unknown): v is Snapshot {
  if (!v || typeof v !== 'object') return false;
  const s: any = v;
  return (
    typeof s.generated === 'string' &&
    !!s.meta && typeof s.meta === 'object' &&
    !!s.rows && typeof s.rows === 'object'
  );
}

// Сохранить последнюю версию. Мусор и слишком большой ответ — не кэш: false.
export async function saveSnapshot(origin: string, db: string, snapshot: unknown): Promise<boolean> {
  if (!validSnapshot(snapshot)) return false;
  const body = JSON.stringify(snapshot);
  if (body.length > MAX_SNAPSHOT_CHARS) return false;
  try {
    await AsyncStorage.setItem(keyOf(origin, db), JSON.stringify({ savedAt: Date.now(), snapshot }));
    return true;
  } catch {
    return false; // нет места — offline-режим просто остаётся без кэша
  }
}

export async function loadSnapshot(
  origin: string,
  db: string,
): Promise<{ snapshot: Snapshot; savedAt: number } | null> {
  try {
    const raw = await AsyncStorage.getItem(keyOf(origin, db));
    if (!raw) return null;
    const rec = JSON.parse(raw);
    return validSnapshot(rec && rec.snapshot)
      ? { snapshot: rec.snapshot, savedAt: Number(rec.savedAt) || 0 }
      : null;
  } catch {
    return null;
  }
}

// Обновлять ли снапшот сейчас: кэша нет или он старше REFRESH_MIN_MS.
export async function shouldRefresh(origin: string, db: string, now = Date.now()): Promise<boolean> {
  const cached = await loadSnapshot(origin, db);
  return !cached || now - cached.savedAt >= REFRESH_MIN_MS;
}

export async function forgetSnapshot(origin: string, db: string): Promise<void> {
  try { await AsyncStorage.removeItem(keyOf(origin, db)); } catch { /* ниже всё равно */ }
}

const PREFIX = 'offline.snapshot.';
// Полный выход из сессии («Забыли код», лимит попыток PIN): кэш роли прежнего
// пользователя не должен переживать вход — стираем все снапшоты.
export async function forgetAllSnapshots(): Promise<void> {
  try {
    const keys = (await AsyncStorage.getAllKeys()) || [];
    const ours = keys.filter((k) => typeof k === 'string' && k.indexOf(PREFIX) === 0);
    if (ours.length) await AsyncStorage.multiRemove(ours);
  } catch { /* чистка не должна ломать выход */ }
}
