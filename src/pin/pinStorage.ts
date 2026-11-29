// Хранилище гейта PIN (#12): хеш PIN — в защищённом хранилище
// (Android Keystore / iOS Keychain через react-native-keychain),
// флаги и порог — в AsyncStorage (не секреты). Биометрия — отдельная запись
// с accessControl: успех разблокировки = пройденный системный промпт.
import * as Keychain from 'react-native-keychain';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { checkPin, pinHash, randomSalt, DEFAULT_THRESHOLD_MIN } from './gate';
import type { PinRecord } from './gate';

const PIN_SERVICE = 'integram.pin';
const BIO_SERVICE = 'integram.biopin';
const KEY_ENABLED = 'pin.enabled';
const KEY_THRESHOLD = 'pin.thresholdMin';

export async function pinEnabled(): Promise<boolean> {
  return (await AsyncStorage.getItem(KEY_ENABLED)) === '1';
}

// Записывает PIN (соль+хеш) и заготовку для биометрии. Если биометрии нет —
// запись для неё просто не создаётся, PinScreen кнопку не покажет.
export async function setPin(pin: string): Promise<void> {
  const salt = randomSalt();
  const record: PinRecord = { salt, hash: pinHash(salt, pin) };
  await Keychain.setGenericPassword(
    record.salt,
    record.hash,
    { service: PIN_SERVICE, accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY },
  );
  await AsyncStorage.setItem(KEY_ENABLED, '1');
  try {
    await Keychain.setGenericPassword('bio', randomSalt(32), {
      service: BIO_SERVICE,
      accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      accessControl: Keychain.ACCESS_CONTROL.BIOMETRY_CURRENT_SET,
    });
  } catch {
    // без биометрии ок — вход по PIN остаётся
  }
}

// Неудачные попытки переживают перезапуск: иначе «убить приложение и ввести ещё
// 4 кода» обходит лимит. Счётчик растёт ДО проверки кода — убийство процесса
// посреди проверки попытку не возвращает. Возвращает число попыток до этой.
const KEY_FAILURES = 'pin.failures';
export async function noteAttempt(): Promise<number> {
  const prev = Number(await AsyncStorage.getItem(KEY_FAILURES)) || 0;
  await AsyncStorage.setItem(KEY_FAILURES, String(prev + 1));
  return prev;
}
export async function resetAttempts(): Promise<void> {
  await AsyncStorage.removeItem(KEY_FAILURES);
}

export async function clearPin(): Promise<void> {
  await AsyncStorage.removeItem(KEY_FAILURES);
  await AsyncStorage.removeItem(KEY_ENABLED);
  await Keychain.resetGenericPassword({ service: PIN_SERVICE });
  await Keychain.resetGenericPassword({ service: BIO_SERVICE });
}

export async function verifyPin(pin: string): Promise<boolean> {
  try {
    const rec = await Keychain.getGenericPassword({ service: PIN_SERVICE });
    if (!rec) return false;
    return checkPin({ salt: rec.username, hash: rec.password }, pin);
  } catch {
    return false;
  }
}

// Подпись кнопки биометрии: null — биометрия недоступна или не настроена.
export async function biometryLabel(): Promise<string | null> {
  try {
    if (!(await Keychain.canImplyAuthentication())) return null;
    const t = await Keychain.getSupportedBiometryType();
    if (t === Keychain.BIOMETRY_TYPE.FACE_ID) return 'Face ID';
    if (t === Keychain.BIOMETRY_TYPE.TOUCH_ID) return 'Touch ID';
    if (t === Keychain.BIOMETRY_TYPE.FINGERPRINT) return 'отпечаток пальца';
    if (t === Keychain.BIOMETRY_TYPE.IRIS) return 'радужка';
    return null;
  } catch {
    return null;
  }
}

// Успех = пользователь прошёл системный биометрический промпт.
export async function unlockByBiometry(): Promise<boolean> {
  try {
    const rec = await Keychain.getGenericPassword({
      service: BIO_SERVICE,
      showBiometricPrompt: true,
    });
    return !!rec;
  } catch {
    return false;
  }
}

export async function getThresholdMin(): Promise<number> {
  const v = await AsyncStorage.getItem(KEY_THRESHOLD);
  const n = v ? parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? n : DEFAULT_THRESHOLD_MIN;
}

export async function setThresholdMin(min: number): Promise<void> {
  await AsyncStorage.setItem(KEY_THRESHOLD, String(min));
}
