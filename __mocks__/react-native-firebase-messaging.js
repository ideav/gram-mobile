// Мок @react-native-firebase/messaging для jest (нативный модуль).
// Подключён через moduleNameMapper в jest.config.js. getToken отдаёт null,
// чтобы тесты не ходили в сеть за регистрацией токена.
const state = {
  token: null,
  initial: null,
  permission: 1,
  openHandlers: [],
  tokenHandlers: [],
  messageHandlers: [],
  calls: [],
  tokenError: null,
  nextToken: null,
};

const log = (name) => state.calls.push(name);
const instance = { __mock: 'messaging' };
const check = (m) => { if (m !== instance) throw new TypeError('expected getMessaging() instance'); };

// Модульный API, как в @react-native-firebase/messaging v26: экспорта по умолчанию
// (namespaced messaging()) там нет — gm #38. Мок повторяет это, чтобы старый вызов
// messaging() падал и в тестах, а не только на телефоне.
module.exports = {
  __esModule: true,
  getMessaging: () => instance,
  requestPermission: async (m) => { check(m); log('requestPermission'); return state.permission; },
  getToken: async (m) => { check(m); log('getToken'); if (state.tokenError) throw state.tokenError; return state.token; },
  deleteToken: async (m) => { check(m); log('deleteToken'); state.token = state.nextToken || null; },
  onMessage: (m, cb) => {
    check(m);
    log('onMessage');
    state.messageHandlers.push(cb);
    return () => {};
  },
  onTokenRefresh: (m, cb) => {
    check(m);
    state.tokenHandlers.push(cb);
    return () => {};
  },
  getInitialNotification: async (m) => { check(m); log('getInitialNotification'); return state.initial; },
  onNotificationOpenedApp: (m, cb) => {
    check(m);
    log('onNotificationOpenedApp');
    state.openHandlers.push(cb);
    return () => {};
  },
  AuthorizationStatus: { NOT_DETERMINED: -1, DENIED: 0, AUTHORIZED: 1, PROVISIONAL: 2, EPHEMERAL: 3 },
  __state: state,
};
