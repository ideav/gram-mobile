import { useFocusEffect } from "@react-navigation/native";
import React, { useEffect } from "react";
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Linking,
  NativeEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import WebView from "react-native-webview";
import APP_LINK, { externalUrlToOpen } from "../../config/Links";
import AsyncStorage from "@react-native-async-storage/async-storage";
import PinScreen from "../../pin/PinScreen";
import PinSetupSheet from "../../pin/PinSetupSheet";
import * as pinStorage from "../../pin/pinStorage";
import { registerFailure, shouldLock, isLoginUrl, DEFAULT_THRESHOLD_MIN } from "../../pin/gate";
import { initScript, parseRequest, eventScript } from "../../native/bridge";
import * as push from "../../push/push";

// Нативный мост (issue #23): распознавание речи для страниц — только Android, где
// WebView не даёт странице Web Speech API. Модуль — android/.../GramNativeModule.kt.
const GramNative = Platform.OS === 'android' ? NativeModules.GramNative : null;
const CAPS = GramNative && GramNative.speech ? ['speech'] : [];
const INIT_JS = initScript(CAPS);

// Свайп сверху вниз = перезагрузка страницы, как в браузере.
// На iOS это умеет сам WebView (проп pullToRefreshEnabled). На Android такого
// пропа нет, а RefreshControl вокруг WebView не срабатывает — WebView забирает
// жест себе, и до RefreshControl он не доходит (issue #6, см. также
// react-native-webview#103). Поэтому на Android жест ловит сама страница:
// инжектированный детектор overscroll (PULL_TO_REFRESH_JS) шлёт сообщение в RN,
// а RN перезагружает страницу и показывает свой индикатор поверх WebView.
const HAS_NATIVE_PULL_TO_REFRESH = Platform.OS === 'ios';

// Детектор «страница на самом верху + потянули вниз». Идемпотентен: повторная
// инъекция после каждой загрузки (onLoadEnd) не плодит дубликаты обработчиков.
//
// Обновляемся только если жест начался ровно из верхней точки (issue #8): свайп,
// которым страницу докручивают вверх, должен упереться в начало и ничего не
// перезагрузить. Поэтому «мы наверху» проверяется в момент touchstart и потом
// ещё раз на каждом touchmove — если контейнер за время жеста уехал вниз,
// жест уже не «из верхней точки».
const PULL_TO_REFRESH_JS = `
(function() {
  if (window.__integramPullToRefresh) return true;
  window.__integramPullToRefresh = true;
  // Величина овер-скролла для срабатывания — 10% высоты экрана (issue #8).
  // Считаем на каждый жест: поворот экрана меняет innerHeight.
  var threshold = function() {
    return (window.innerHeight || (window.screen && window.screen.height) || 600) * 0.1;
  };
  // Прокручиваемые предки точки касания. Страница может скроллиться не окном,
  // а внутренним контейнером — тогда window.scrollY всегда 0 и «мы на самом
  // верху» было бы вечно истинным. Собираем список один раз на touchstart:
  // getComputedStyle на каждом touchmove — слишком дорого.
  var scrollersOf = function(el) {
    var list = [];
    for (; el && el.nodeType === 1; el = el.parentElement) {
      var oy = window.getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + 1) {
        list.push(el);
      }
    }
    return list;
  };
  var atTop = function(list) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].scrollTop > 0) return false;
    }
    return (window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0) <= 0;
  };
  var startY = 0, startX = 0, scrollers = [], armed = false, fired = false;
  window.addEventListener('touchstart', function(e) {
    var touch = e.touches[0];
    startY = touch.clientY;
    startX = touch.clientX;
    scrollers = scrollersOf(touch.target);
    armed = e.touches.length === 1 && atTop(scrollers);
    fired = false;
  }, {passive: true, capture: true});
  window.addEventListener('touchmove', function(e) {
    if (!armed || fired) return;
    // Мультитач — это масштабирование, а не свайп-обновление.
    if (e.touches.length !== 1) { armed = false; return; }
    if (!atTop(scrollers)) { armed = false; return; }
    var dy = e.touches[0].clientY - startY;
    var dx = e.touches[0].clientX - startX;
    // Вертикальный свайп вниз заметно длиннее горизонтали — не мешаем
    // горизонтальным жестам внутри страницы.
    if (dy > threshold() && dy > Math.abs(dx) * 2) {
      fired = true;
      window.ReactNativeWebView && window.ReactNativeWebView.postMessage('__pullToRefresh');
    }
  }, {passive: true, capture: true});
  return true;
})();
`;

// «Номер и дата сборки» для штампа в правом нижнем углу (issue #6).
// versionName/versionCode прошиваются при сборке в CI (android/app/build.gradle).
function buildStamp() {
  const c = Platform.constants;
  if (c && c.appVersion) return String(c.appVersion);
  if (c && c.buildVersion) return `build ${c.buildVersion}`;
  return 'dev';
}

const ViewScreen = ({ route, navigation }) => {
  const { initialUrl } = route.params;
  const source = { uri: APP_LINK };
  const [currentUrl, setCurrentUrl] = React.useState({ uri: '' });
  const [canGoBack, setCanGoBack] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  const insets = useSafeAreaInsets();
  const webViewRef = React.useRef(null);

  // Быстрый вход (#12): PIN + биометрия, блокировка после порога в фоне.
  const [pinOn, setPinOn] = React.useState(false);
  const [locked, setLocked] = React.useState(false);
  const [bioLabel, setBioLabel] = React.useState(null);
  const [setupOpen, setSetupOpen] = React.useState(false);
  const [thresholdMin, setThresholdMin] = React.useState(DEFAULT_THRESHOLD_MIN);
  const backgroundedAt = React.useRef(null);
  // ready = флаг PIN прочитан. До этого страница под непрозрачной шторкой: иначе
  // при холодном старте lastUrl / диплинк / тап по пушу виден до замка.
  const [ready, setReady] = React.useState(false);
  // covered = приложение не на переднем плане: шторка прячет страницу в
  // переключателе приложений, пока PIN включён.
  const [covered, setCovered] = React.useState(false);
  const lockedRef = React.useRef(false);

  const lock = React.useCallback(() => {
    lockedRef.current = true;
    setLocked(true);
    // настройки (Modal) рисуются поверх замка — закрываем; микрофон под замком не нужен
    setSetupOpen(false);
    GramNative?.stopSpeech();
  }, []);
  const unlock = React.useCallback(() => {
    lockedRef.current = false;
    setLocked(false);
  }, []);

  React.useEffect(() => {
    (async () => {
      try {
        const on = await pinStorage.pinEnabled();
        setPinOn(on);
        // холодный старт при включённом коде — сразу под замком
        if (on) lock();
      } finally {
        setReady(true);
      }
      setThresholdMin(await pinStorage.getThresholdMin());
      setBioLabel(await pinStorage.biometryLabel());
    })();
  }, [lock]);

  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'background' || st === 'inactive') {
        if (st === 'background') backgroundedAt.current = Date.now();
        if (pinOn) setCovered(true);
      } else if (st === 'active') {
        if (
          shouldLock({
            enabled: pinOn,
            backgroundedAt: backgroundedAt.current,
            now: Date.now(),
            thresholdMs: thresholdMin * 60000,
          })
        ) {
          lock();
        }
        setCovered(false);
      }
    });
    return () => sub.remove();
  }, [pinOn, thresholdMin, lock]);

  // Пуш-уведомления (#13): тап по пушу открывает страницу из payload; токен
  // регистрирует страница базы своей сессией (контракт — ideav/crm#5797).
  const pushTokenRef = React.useRef(null);
  const loadedUrlRef = React.useRef('');
  // пары в полёте: "<хост>/<db>|<токен>" -> время внедрения; страница могла уйти до
  // ответа — через 30 с пара снова доступна для регистрации
  const pushPendingRef = React.useRef(new Map());
  // ожидание ответа на отзыв токена (forgotPin)
  const pushRevokeRef = React.useRef(null);
  const registerPush = React.useCallback(async () => {
    const token = pushTokenRef.current;
    const page = push.dbPageOf(loadedUrlRef.current);
    if (!token || !page || !webViewRef.current) return;
    const pair = { origin: page.origin, db: page.db, token };
    const inFlight = page.origin + '/' + page.db + '|' + token;
    const at = pushPendingRef.current.get(inFlight);
    if (at && Date.now() - at < 30000) return;
    if (push.samePair(await push.lastPair(), pair)) return;
    pushPendingRef.current.set(inFlight, Date.now());
    webViewRef.current?.injectJavaScript(push.registrationScript(page.origin, page.db, token, Platform.OS));
  }, []);
  React.useEffect(() => {
    let cleanup = () => {};
    let alive = true;
    (async () => {
      const c = await push.initializePush(
        (url) => setCurrentUrl({ uri: url }),
        (token) => { pushTokenRef.current = token; registerPush(); },
      );
      if (alive) cleanup = c; else c();
    })();
    return () => { alive = false; cleanup(); };
  }, [registerPush]);

  const verifyPin = React.useCallback(async (pin) => {
    // попытка засчитывается до проверки и хранится на диске (лимит переживает перезапуск)
    const prev = await pinStorage.noteAttempt();
    const ok = await pinStorage.verifyPin(pin);
    if (ok) {
      await pinStorage.resetAttempts();
      return { ok: true, cleared: false, attemptsLeft: 0 };
    }
    const r = registerFailure(prev);
    return { ok, cleared: r.cleared, attemptsLeft: r.cleared ? 0 : r.attemptsLeft };
  }, []);

  const forgotPin = React.useCallback(async () => {
    // «Забыли код» и лимит попыток = полный выход из сессии. Порядок: сначала
    // сессия (cookies, lastUrl), PIN — последним: убийство процесса посередине
    // не должно оставить «PIN снят, а сессия жива».
    // Пока сессия жива — отзыв токена страницей (не дольше 2 с): без сети deleteToken
    // не пройдёт, и пуши прежнего пользователя продолжали бы приходить.
    const last = await push.lastPair();
    pushTokenRef.current = null;
    pushPendingRef.current.clear();
    if (last && webViewRef.current) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000);
        pushRevokeRef.current = () => { clearTimeout(timer); resolve(null); };
        webViewRef.current.injectJavaScript(push.registrationScript(last.origin, last.db, last.token, Platform.OS, true));
      });
      pushRevokeRef.current = null;
    }
    await AsyncStorage.removeItem('lastUrl');
    if (GramNative && GramNative.clearCookies) {
      try { await GramNative.clearCookies(); } catch { /* ниже всё равно уходим на старт */ }
    }
    await pinStorage.clearPin();
    setPinOn(false);
    unlock();
    setCurrentUrl({ uri: APP_LINK });
    webViewRef.current?.reload();
    // новый токен — в фоне: сеть не держит экран PIN; его зарегистрирует следующий вход
    push.dropToken().then((fresh) => { if (fresh) pushTokenRef.current = fresh; });
  }, [unlock]);

  useEffect(() => {
    if (initialUrl) {
      setCurrentUrl({ uri: initialUrl });
    } else {
      AsyncStorage.getItem('lastUrl').then(lastUrl => {
        if (!lastUrl || lastUrl === 'about:blank') {
          setCurrentUrl(source);
        } else {
          setCurrentUrl({ uri: lastUrl });
        }
      })
    }
  }, [route]);

  useFocusEffect(
    React.useCallback(() => {
      const onBackPress = () => {
        if (webViewRef.current) {
          if (!canGoBack) {
            BackHandler.exitApp();
          } else {
            webViewRef.current.goBack();
          }
          return true;
        } else {
          return false;
        }

      };

      const subscription = BackHandler.addEventListener(
        'hardwareBackPress',
        onBackPress
      );

      return () => subscription.remove();
    }, [currentUrl.uri])
  );

  const reload = React.useCallback(() => {
    setRefreshing(true);
    webViewRef.current?.reload();
  }, []);

  const toPage = React.useCallback((detail) => {
    webViewRef.current?.injectJavaScript(eventScript(detail));
  }, []);

  useEffect(() => {
    if (!GramNative) return;
    const sub = new NativeEventEmitter(GramNative).addListener('GramSpeech', toPage);
    return () => { sub.remove(); GramNative.stopSpeech(); };
  }, [toPage]);

  const startSpeech = React.useCallback(async (lang) => {
    if (!GramNative || !GramNative.speech) {
      toPage({ type: 'speech.error', message: 'распознавание речи недоступно' });
      toPage({ type: 'speech.end' });
      return;
    }
    const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
    if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
      toPage({ type: 'speech.error', message: 'нет доступа к микрофону' });
      toPage({ type: 'speech.end' });
      return;
    }
    GramNative.startSpeech(lang);
  }, [toPage]);

  const onMessage = React.useCallback((e) => {
    const data = e.nativeEvent.data;
    if (data === '__pullToRefresh') {
      reload();
      return;
    }
    const reg = push.parseRegistered(data);
    if (reg) {
      if (reg.revoke) {
        pushRevokeRef.current?.();
        return;
      }
      const inFlight = reg.origin + '/' + reg.db + '|' + reg.token;
      const pending = pushPendingRef.current.has(inFlight);
      pushPendingRef.current.delete(inFlight);
      if (reg.ok && pending && reg.token === pushTokenRef.current) {
        push.rememberPair({ origin: reg.origin, db: reg.db, token: reg.token });
      }
      return;
    }
    const req = parseRequest(data);
    if (!req) return;
    // под замком страница микрофон не получает
    if (req.type === 'speech.start') { if (!lockedRef.current) startSpeech(req.lang); }
    else if (req.type === 'speech.stop') GramNative?.stopSpeech();
  }, [reload, startSpeech]);

  const webView = (
    <WebView
      source={currentUrl}
      ref={webViewRef}
      style={{ flex: 1 }}
      onSourceChanged={(e) => {
        // console.log(e.nativeEvent.url);
      }}
      onNavigationStateChange={async (e) => {
        // console.log('aaa', e.url);
        setCurrentUrl({ uri: e.url });
        // сессия сервера истекла — страница входа; замок снимаем, нужен полный вход (#12)
        if (lockedRef.current && isLoginUrl(e.url)) unlock();
        // страница входа — дальше может войти другой пользователь: регистрацию повторить
        if (isLoginUrl(e.url)) {
          pushPendingRef.current.clear();
          push.forgetPairs();
        }
        await AsyncStorage.setItem('lastUrl', e.url);
      }}
      injectedJavaScriptBeforeContentLoaded={INIT_JS}
      injectedJavaScript={HAS_NATIVE_PULL_TO_REFRESH ? undefined : PULL_TO_REFRESH_JS}
      onMessage={onMessage}
      onLoadStart={(e) => {
        // webViewRef.current?.injectJavaScript(blockingScript);
        setCanGoBack(e.nativeEvent.canGoBack);
      }}
      onLoadProgress={(e) => {
        // console.log('canGoBack', e.nativeEvent.canGoBack)
      }}
      onLoadEnd={(e) => {
        setRefreshing(false);
        loadedUrlRef.current = e.nativeEvent.url || '';
        registerPush();
        if (!HAS_NATIVE_PULL_TO_REFRESH) {
          // Детектор должен жить и на странице с ошибкой (нет сети) — там
          // свайп-обновление нужнее всего, а injectedJavaScript туда не доходит.
          webViewRef.current?.injectJavaScript(PULL_TO_REFRESH_JS);
        }
      }}
      onError={(e) => {
        setRefreshing(false);
      }}
      // Домены приложения — внутри WebView, остальное — системный браузер (#11)
      onShouldStartLoadWithRequest={(req) => {
        const external = externalUrlToOpen(req.url);
        if (external) {
          Linking.openURL(external).catch(() => {});
          return false;
        }
        return true;
      }}
      setSupportMultipleWindows={false}
      allowsFullscreenVideo
      allowsPictureInPictureMediaPlayback
      allowsInlineMediaPlayback
      javaScriptEnabled
      cacheEnabled
      pullToRefreshEnabled
    />
  );

  return (
    <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
      {webView}
      {refreshing && !HAS_NATIVE_PULL_TO_REFRESH && (
        <ActivityIndicator style={styles.spinner} size="small" />
      )}
      <View style={styles.stampBox}>
        {/* долгое нажатие на штамп — вход в настройки быстрого входа (#12) */}
        <Text onLongPress={() => setSetupOpen(true)} style={styles.stamp}>
          {buildStamp()}
        </Text>
      </View>
      {(!ready || (covered && pinOn)) && !locked && <View style={styles.cover} />}
      {locked && (
        <PinScreen
          biometryLabel={bioLabel}
          verify={verifyPin}
          onUnlock={unlock}
          onBiometry={pinStorage.unlockByBiometry}
          onForgot={forgotPin}
        />
      )}
      <PinSetupSheet
        visible={setupOpen}
        pinOn={pinOn}
        thresholdMin={thresholdMin}
        biometryLabel={bioLabel}
        onClose={() => setSetupOpen(false)}
        onSetPin={async (pin) => {
          await pinStorage.setPin(pin);
          setPinOn(true);
        }}
        onDisable={async () => {
          await pinStorage.clearPin();
          setPinOn(false);
        }}
        onSetThreshold={async (m) => {
          await pinStorage.setThresholdMin(m);
          setThresholdMin(m);
        }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  spinner: {
    position: 'absolute',
    top: 12,
    alignSelf: 'center',
  },
  // непрозрачная шторка: до чтения флага PIN и вне переднего плана
  cover: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 9,
    elevation: 9,
    backgroundColor: '#fff',
  },
  stampBox: {
    position: 'absolute',
    right: 10,
    bottom: 2,
  },
  // «Почти прозрачные цифры» — водяной знак, не мешает контенту страницы.
  stamp: {
    fontSize: 10,
    color: 'rgba(127,127,127,0.28)',
  },
});

export default ViewScreen;
