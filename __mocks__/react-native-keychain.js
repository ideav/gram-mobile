// Ручной мок react-native-keychain для jest: нативный модуль в тестах
// не поднимается. Подключён через moduleNameMapper в jest.config.js —
// реальный пакет может не стоять локально (см. CI: там он есть и
// собирается компилятором).
const state = { pin: null, bio: null, promptResult: true };

const keychain = {
  setGenericPassword: jest.fn(async (username, password, options) => {
    if (options && options.service === 'integram.biopin') {
      state.bio = { username, password };
    } else {
      state.pin = { username, password };
    }
    return true;
  }),
  getGenericPassword: jest.fn(async (options) => {
    if (options && options.service === 'integram.biopin') {
      if (options.showBiometricPrompt && !state.promptResult) return false;
      return state.bio;
    }
    return state.pin;
  }),
  resetGenericPassword: jest.fn(async (options) => {
    if (options && options.service === 'integram.biopin') state.bio = null;
    else state.pin = null;
    return true;
  }),
  canImplyAuthentication: jest.fn(async () => true),
  getSupportedBiometryType: jest.fn(async () => keychain.BIOMETRY_TYPE.FINGERPRINT),
  BIOMETRY_TYPE: {
    FACE_ID: 'FACE_ID',
    TOUCH_ID: 'TOUCH_ID',
    FINGERPRINT: 'FINGERPRINT',
    IRIS: 'IRIS',
    NONE: 'NONE',
  },
  ACCESS_CONTROL: { BIOMETRY_CURRENT_SET: 'BiometryCurrentSet' },
  ACCESSIBLE: { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WhenUnlockedThisDeviceOnly' },
  __state: state,
};

module.exports = keychain;
