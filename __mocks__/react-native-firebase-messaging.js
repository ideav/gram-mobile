// Мок @react-native-firebase/messaging для jest (нативный модуль).
// Подключён через moduleNameMapper в jest.config.js. getToken отдаёт null,
// чтобы тесты не ходили в сеть за регистрацией токена.
const state = {
  token: null,
  initial: null,
  permission: 1,
  openHandlers: [],
  tokenHandlers: [],
};

const messaging = () => ({
  requestPermission: async () => state.permission,
  getToken: async () => state.token,
  onTokenRefresh: (cb) => {
    state.tokenHandlers.push(cb);
    return () => {};
  },
  getInitialNotification: async () => state.initial,
  onNotificationOpenedApp: (cb) => {
    state.openHandlers.push(cb);
    return () => {};
  },
});

messaging.AuthorizationStatus = { DENIED: 0, AUTHORIZED: 1, PROVISIONAL: 2 };
messaging.__state = state;

module.exports = { __esModule: true, default: messaging };
