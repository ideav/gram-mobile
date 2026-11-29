# gram-mobile — мобильное приложение Интеграм (ideav.ru, ai.ideav.online)

React Native-обёртка (WebView) над веб-версией Интеграма. Универсальное
приложение для двух доменов: `https://ideav.ru` и `https://ai.ideav.online`
(issue #11, список в `src/config/Links.ts` → `APP_DOMAINS`).
Зачем: в мобильном браузере шапку браузера не скрыть (см.
[ideav/crm#4921](https://github.com/ideav/crm/issues/4921)) — в приложении её нет,
веб-интерфейс занимает весь экран.

## Как работает

- `App.tsx` — один экран `ViewScreen`: WebView, стартующий с `https://ideav.ru`
  (`src/config/Links.ts` → `APP_LINK`), последнюю открытую страницу запоминает в
  AsyncStorage (`lastUrl`).
- Ссылки грузятся в WebView только если хост — из `APP_DOMAINS` (с поддоменами);
  чужие `http(s)` и осмысленные схемы (`mailto:`, `tel:`, `intent:`, …)
  открываются в системном браузере (`externalUrlToOpen` в `Links.ts`).
- Аппаратная «назад» ведёт себя как в браузере: шаг назад по истории WebView, а на
  корне — выход из приложения.
- Свайп сверху вниз перезагружает страницу, как в браузере. На iOS это делает сам
  WebView (`pullToRefreshEnabled`). На Android `pullToRefreshEnabled` не работает, а
  `RefreshControl` вокруг WebView не получает жест — его перехватывает сам WebView
  (issue #6, см. также react-native-webview#103). Поэтому на Android жест ловит
  инжектированный в страницу детектор overscroll: он шлёт `postMessage` в RN, RN
  перезагружает страницу и показывает свой индикатор поверх WebView. Детектор
  переинъектируется после каждой загрузки (`onLoadEnd`), включая страницы с ошибкой
  сети — там свайп-обновление нужнее всего.
- В правом нижнем углу «почти прозрачными цифрами» показан штамп сборки —
  `versionName` APK (номер + дата сборки, issue #6). На CI он прошивается из
  `github.run_number` и времени запуска (см. `android/app/build.gradle`, переменные
  `BUILD_NUMBER`/`BUILD_DATE`), локальная сборка получает `dev`.
- Перед загрузкой страницы в неё инжектится `document.isMobileApp = true` — флаг,
  по которому веб-интерфейс может адаптироваться под приложение.
- **Быстрый вход** (issue #12): код из 4 цифр + биометрия. Включается долгим
  нажатием на штамп сборки (правый нижний угол): установка кода, порог
  блокировки (1/2/5 мин), выключение. Приложение блокируется при старте и при
  возврате из фона дольше порога; вместо PIN можно войти биометрией
  (Face ID / отпечаток), если она есть на устройстве. PIN хранится хешем
  (SHA-256 с солью) в защищённом хранилище (Keystore/Keychain), не в AsyncStorage.
  5 неверных вводов или «Забыли код» — полный сброс сессии (cookies, `lastUrl`,
  код выключается) и обычный вход. Логика гейта — чистые функции в `src/pin/gate.ts`
  (тесты `__tests__/pin.test.js`), хранилище — `src/pin/pinStorage.ts`.
- Диплинки: открыть `https://ideav.ru/…` или `https://ai.ideav.online/…` из другого
  приложения — откроется в этом приложении на той же странице (Android App Links,
  `autoVerify`; полный URL ссылки восстанавливается в `App.tsx` из
  `getInitialURL`/`subscribe`, т.к. `getStateFromPath` получает путь без хоста).

## Сборка

```sh
npm install
npm start          # Metro
npm run android    # Android (эмулятор/устройство)
npm run ios        # iOS (macOS, сперва: bundle install && bundle exec pod install)
```

## Android App Links

Чтобы диплинки `https://ideav.ru/…` и `https://ai.ideav.online/…` открывались
приложением без выбора, `src/config/assetlinks.json` (package
`com.integram.mobile` + отпечаток подписи) должен отдаваться как
`.well-known/assetlinks.json` на **каждом** домене из `APP_DOMAINS`:

- `https://ideav.ru/.well-known/assetlinks.json` — выложено (issue #1);
- `https://ai.ideav.online/.well-known/assetlinks.json` — выложить (issue #11);
  заодно на этом домене стоит отдавать нормальные заголовки кэширования
  (HTML — `must-revalidate`, хешированная статика — `immutable`; сейчас
  Cache-Control там нет вовсе).


## Сборка

```sh
npm install
npm start          # Metro
npm run android    # Android (эмулятор/устройство)
npm run ios        # iOS (macOS, сперва: bundle install && bundle exec pod install)
```

## Android App Links

Чтобы диплинки `https://ideav.ru/…` открывались приложением без выбора,
`src/config/assetlinks.json` (package `com.integram.mobile` + отпечаток подписи)
должен отдаваться по `https://ideav.ru/.well-known/assetlinks.json` — см. issue #1.
