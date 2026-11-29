import { sha256Hex } from '../src/pin/sha256';
import {
  pinHash,
  checkPin,
  shouldLock,
  registerFailure,
  MAX_ATTEMPTS,
  randomSalt,
  isLoginUrl,
} from '../src/pin/gate';
import * as pinStorage from '../src/pin/pinStorage';

describe('sha256Hex — сверка с векторами', () => {
  test('abc', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });
  test('пустая строка', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
  });
});

describe('gate: хеш и проверка PIN', () => {
  test('одинаковый PIN — разные соли дают разные хеши', () => {
    expect(pinHash('a1', '1234')).not.toBe(pinHash('b2', '1234'));
  });
  test('checkPin верен/неверен', () => {
    const rec = { salt: 'a1', hash: pinHash('a1', '1234') };
    expect(checkPin(rec, '1234')).toBe(true);
    expect(checkPin(rec, '4321')).toBe(false);
  });
  test('randomSalt фиксированной длины', () => {
    expect(randomSalt(16)).toHaveLength(16);
    expect(randomSalt(16)).not.toBe(randomSalt(16));
  });
});

describe('gate: блокировка после фона', () => {
  const enabled = { enabled: true, now: 1000000, thresholdMs: 120000 };
  test('нет — PIN выключен', () => {
    expect(shouldLock({ ...enabled, enabled: false, backgroundedAt: 100 })).toBe(false);
  });
  test('нет — в фоне не был', () => {
    expect(shouldLock({ ...enabled, backgroundedAt: null })).toBe(false);
  });
  test('нет — отсутствовал меньше порога', () => {
    expect(shouldLock({ ...enabled, backgroundedAt: 1000000 - 60000 })).toBe(false);
  });
  test('да — отсутствовал дольше порога', () => {
    expect(shouldLock({ ...enabled, backgroundedAt: 1000000 - 121000 })).toBe(true);
  });
});

describe('gate: лимит попыток', () => {
  test('до лимита — attemptsLeft убывает', () => {
    expect(registerFailure(0)).toEqual({ cleared: false, attemptsLeft: MAX_ATTEMPTS - 1 });
    expect(registerFailure(3)).toEqual({ cleared: false, attemptsLeft: 1 });
  });
  test('на MAX_ATTEMPTS — полный сброс', () => {
    expect(registerFailure(MAX_ATTEMPTS - 1)).toEqual({ cleared: true });
  });
});

describe('pinStorage: цикл set → verify → clear', () => {
  const kc = require('react-native-keychain');

  beforeEach(() => {
    kc.__state.pin = null;
    kc.__state.bio = null;
    kc.__state.promptResult = true;
  });

  test('установка и проверка', async () => {
    await pinStorage.setPin('4321');
    expect(await pinStorage.verifyPin('4321')).toBe(true);
    expect(await pinStorage.verifyPin('0000')).toBe(false);
    expect(await pinStorage.pinEnabled()).toBe(true);
  });

  test('биометрия разблокирует по промпту', async () => {
    await pinStorage.setPin('1111');
    expect(await pinStorage.unlockByBiometry()).toBe(true);
  });

  test('отказ биометрии — не разблокирует', async () => {
    await pinStorage.setPin('1111');
    kc.__state.promptResult = false;
    expect(await pinStorage.unlockByBiometry()).toBe(false);
  });

  test('clearPin выключает всё', async () => {
    await pinStorage.setPin('9999');
    await pinStorage.clearPin();
    expect(await pinStorage.pinEnabled()).toBe(false);
    expect(await pinStorage.verifyPin('9999')).toBe(false);
    expect(await pinStorage.unlockByBiometry()).toBe(false);
  });
});

describe('страница входа снимает замок (#12)', () => {
  test('start.html и login — да, обычные страницы — нет', () => {
    expect(isLoginUrl('https://ideav.ru/start.html?db=contacts&r=InvalidToken&uri=/contacts')).toBe(true);
    expect(isLoginUrl('https://ideav.ru/start.html')).toBe(true);
    expect(isLoginUrl('https://ai.ideav.online/login')).toBe(true);
    expect(isLoginUrl('https://ideav.ru/contacts/organizer')).toBe(false);
    expect(isLoginUrl('https://ideav.ru/db/start.html.bak')).toBe(false);
    expect(isLoginUrl('')).toBe(false);
  });
});

describe('лимит попыток переживает перезапуск (#12)', () => {
  test('счётчик на диске, растёт до проверки, сброс по успеху и clearPin', async () => {
    await pinStorage.resetAttempts();
    for (let i = 0; i < 4; i++) expect(await pinStorage.noteAttempt()).toBe(i);
    // «перезапуск»: память процесса пропала, счётчик в хранилище остался
    const prev = await pinStorage.noteAttempt();
    expect(prev).toBe(4);
    expect(registerFailure(prev)).toEqual({ cleared: true });
    await pinStorage.resetAttempts();
    expect(await pinStorage.noteAttempt()).toBe(0);
    await pinStorage.clearPin();
    expect(await pinStorage.noteAttempt()).toBe(0);
  });
});
