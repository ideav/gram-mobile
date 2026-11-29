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
const messaging = () => ({
  requestPermission: async () => { log('requestPermission'); return state.permission; },
  getToken: async () => { log('getToken'); if (state.tokenError) throw state.tokenError; return state.token; },
  deleteToken: async () => { log('deleteToken'); state.token = state.nextToken || null; },
  onMessage: (cb) => {
    log('onMessage');
    state.messageHandlers.push(cb);
    return () => {};
  },
  onTokenRefresh: (cb) => {
    state.tokenHandlers.push(cb);
    return () => {};
  },
  getInitialNotification: async () => { log('getInitialNotification'); return state.initial; },
  onNotificationOpenedApp: (cb) => {
    log('onNotificationOpenedApp');
    state.openHandlers.push(cb);
    return () => {};
  },
});

messaging.AuthorizationStatus = { DENIED: 0, AUTHORIZED: 1, PROVISIONAL: 2 };
messaging.__state = state;

module.exports = { __esModule: true, default: messaging };
