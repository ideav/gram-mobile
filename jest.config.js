module.exports = {
  preset: 'react-native',
  // Эти пакеты поставляются в ESM — без преобразования jest падает
  // «SyntaxError: Unexpected token 'export'» ещё на импорте App.tsx.
  transformIgnorePatterns: [
    'node_modules/(?!(react-native|@react-native|@react-native-community|@react-navigation|react-native-screens|react-native-safe-area-context|@react-native-async-storage|react-native-webview)/)',
  ],
  // react-native-keychain — нативный модуль, в jest подставляется мок
  // (__mocks__/react-native-keychain.js); real-пакет нужен только сборке.
  moduleNameMapper: {
    '^react-native-keychain$': '<rootDir>/__mocks__/react-native-keychain.js',
    '^@react-native-firebase/messaging$': '<rootDir>/__mocks__/react-native-firebase-messaging.js',
  },
};
