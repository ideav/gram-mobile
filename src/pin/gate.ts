// Логика гейта быстрого входа (#12): чистые функции, покрыты тестами
// (__tests__/pin.test.js). Хранение и UI — в pinStorage.ts / PinScreen.tsx.
import { sha256Hex } from './sha256';

export const MAX_ATTEMPTS = 5;
export const DEFAULT_THRESHOLD_MIN = 2;
export const THRESHOLD_CHOICES = [1, 2, 5];

export type PinRecord = { salt: string; hash: string };
export type AttemptResult =
  | { cleared: false; attemptsLeft: number }
  | { cleared: true };

export function pinHash(salt: string, pin: string): string {
  return sha256Hex(salt + ':' + pin);
}

export function checkPin(record: PinRecord, pin: string): boolean {
  return pinHash(record.salt, pin) === record.hash;
}

// Блокировать при возврате из фона, если отсутствовали дольше порога.
export function shouldLock(params: {
  enabled: boolean;
  backgroundedAt: number | null;
  now: number;
  thresholdMs: number;
}): boolean {
  if (!params.enabled || params.backgroundedAt == null) return false;
  return params.now - params.backgroundedAt >= params.thresholdMs;
}

// Страница входа сайта (сессия сервера истекла): ideav.ru уводит на
// /start.html?db=…&r=InvalidToken. Там PIN-экран снимается — защищать нечего,
// нужен полный вход (#12).
export function isLoginUrl(url: string): boolean {
  return /^https?:\/\/[^/]+\/(?:start\.html|login(?:\.html)?)(?:[?#/]|$)/i.test(url || '');
}

// Одна неудачная попытка: на MAX_ATTEMPTS — сигнал полного сброса сессии.
export function registerFailure(attempts: number): AttemptResult {
  const n = attempts + 1;
  if (n >= MAX_ATTEMPTS) return { cleared: true };
  return { cleared: false, attemptsLeft: MAX_ATTEMPTS - n };
}

// Соль для хеша PIN: обычного Math.random достаточно (соль не секрет,
// нужен только чтоб одинаковые PIN давали разные хеши).
export function randomSalt(len = 16): string {
  let s = '';
  while (s.length < len) s += Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0');
  return s.slice(0, len);
}
