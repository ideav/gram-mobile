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
import APP_LINK, { externalUrlToOpen, isWebUrl } from "../../config/Links";
import AsyncStorage from "@react-native-async-storage/async-storage";
import PinScreen from "../../pin/PinScreen";
import PinSetupSheet from "../../pin/PinSetupSheet";
import * as pinStorage from "../../pin/pinStorage";
import { registerFailure, shouldLock, isLoginUrl, DEFAULT_THRESHOLD_MIN } from "../../pin/gate";
import { initScript, parseRequest, eventScript } from "../../native/bridge";
import * as push from "../../push/push";
import * as snapStore from "../../offline/snapshotStore";
import * as drafts from "../../offline/drafts";
import * as offlineBatch from "../../offline/batch";
import * as offlineScripts from "../../offline/scripts";
import OfflineScreen from "../../offline/OfflineScreen";
import { navigateStep } from "./navigate";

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
  // null = стартовый адрес ещё не выбран (диплинк / lastUrl / APP_LINK): WebView
  // до этого не рендерится — с пустым source он уходит на about:blank (гм #34).
  const [currentUrl, setCurrentUrl] = React.useState<{ uri: string } | null>(null);
  // Адрес, на котором страница сейчас (onNavigationStateChange). В source не идёт —
  // см. navigate.ts: иначе одностраничный фронт перезагружается по кругу.
  const [pageUrl, setPageUrl] = React.useState<string | null>(null);
  const sourceRef = React.useRef<{ uri: string } | null>(null);
  const pageUrlRef = React.useRef<string | null>(null);
  const [canGoBack, setCanGoBack] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  const insets = useSafeAreaInsets();
  const webViewRef = React.useRef(null);

  // Переход по команде приложения: единственное место, где меняется source.
  // force: уже на этой странице — перезагрузить (выход: cookies стёрты).
  const goTo = React.useCallback((url: string, force = false) => {
    const step = navigateStep(sourceRef.current, pageUrlRef.current, url);
    if (step.kind === 'source') {
      sourceRef.current = step.source;
      setCurrentUrl(step.source);
    } else if (step.kind === 'jump') {
      webViewRef.current?.injectJavaScript(step.script);
    } else if (force) {
      webViewRef.current?.reload();
    }
  }, []);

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
  // регистрирует нативный код сессией WebView (контракт — ideav/crm#5797).
  const pushTokenRef = React.useRef(null);
  const loadedUrlRef = React.useRef('');
  // Токен регистрирует нативный код сессией WebView (push.registerToken), в страницу он
  // не передаётся: страница базы — код её владельца. Когда — решает push.createRegistrar.
  const pushRegistrarRef = React.useRef(push.createRegistrar({
    register: (origin, db, token) => push.registerToken(origin, db, token, Platform.OS),
    remember: push.rememberPair,
    isLogin: isLoginUrl,
  }));
  const registerPush = React.useCallback(async () => {
    await pushRegistrarRef.current.onPage(loadedUrlRef.current, pushTokenRef.current, () => pushTokenRef.current);
  }, []);

  // «Не слать пуши» из открытой базы (#13) — секция листа настроек. База берётся на момент
  // открытия листа; muted null — состояние неизвестно (грузится или сервер не ответил).
  const [pushPage, setPushPage] = React.useState<{ origin: string; db: string } | null>(null);
  const [pushMuted, setPushMuted] = React.useState<boolean | null>(null);
  const [pushBusy, setPushBusy] = React.useState(false);
  const [pushInfo, setPushInfo] = React.useState('');
  const pushMuteReq = React.useRef(0);
  const applyPushMute = React.useCallback(async (page, mode: '1' | '0' | 'get') => {
    const req = ++pushMuteReq.current;
    setPushBusy(true);
    const muted = await push.pushMute(page.origin, page.db, mode);
    if (req !== pushMuteReq.current) return;
    setPushMuted(muted);
    setPushBusy(false);
  }, []);
  useEffect(() => {
    if (!setupOpen) return;
    const page = push.pushEnabled() ? push.dbPageOf(loadedUrlRef.current) : null;
    setPushInfo(push.pushDiag());
    setPushPage(page);
    setPushMuted(null);
    if (page) applyPushMute(page, 'get');
    else { pushMuteReq.current++; setPushBusy(false); }
  }, [setupOpen, applyPushMute]);

  // Offline-режим (#5798): кэш снапшота роли снимает страница базы (same-origin,
  // offlineScripts), очередь черновиков хранится локально (drafts) и сливается
  // страницей через /{db}/_m_batch при появлении сети. Все обращения к серверу —
  // только из страницы, новых путей аутентификации нет.
  const [offline, setOffline] = React.useState<
    { origin: string; db: string; snapshot: snapStore.Snapshot } | null
  >(null);
  // гвард: ошибка загрузки и загрузка приходят пачкой — экран включаем один раз
  const offlineRef = React.useRef(false);
  const [queue, setQueue] = React.useState<drafts.Draft[]>([]);
  const [flushNote, setFlushNote] = React.useState<string | null>(null);
  // "<origin>/<db>" → батчи в полёте; страница могла уйти до ответа (мёртвую
  // запись через 60 с можно перезатереть — черновики остаются в очереди)
  const flushBatchesRef = React.useRef(new Map<string, { batches: offlineBatch.Batch[]; at: number }>());
  // "<origin>/<db>" → время последней попытки снять снапшот (не чаще раза в 15 с,
  // поверх потолка shouldRefresh — чтобы серия загрузок не спамила запросами)
  const snapAtRef = React.useRef(new Map<string, number>());

  const closeOffline = React.useCallback(() => {
    offlineRef.current = false;
    setOffline(null);
  }, []);

  // Загрузка страницы базы удалась: слить очередь черновиков и обновить снапшот.
  const syncPage = React.useCallback(async (url: string) => {
    const page = push.dbPageOf(url);
    if (!page) return;
    const key = page.origin + '/' + page.db;
    const inFlight = flushBatchesRef.current.get(key);
    if (!inFlight || Date.now() - inFlight.at > 60000) {
      const q = await drafts.listDrafts(page.origin, page.db);
      const batches = offlineBatch.buildBatches(q);
      if (batches.length && webViewRef.current) {
        flushBatchesRef.current.set(key, { batches, at: Date.now() });
        webViewRef.current.injectJavaScript(offlineScripts.flushScript(page.origin, page.db, batches));
      }
    }
    const last = snapAtRef.current.get(key) || 0;
    if (Date.now() - last < 15000) return;
    snapAtRef.current.set(key, Date.now());
    if (!(await snapStore.shouldRefresh(page.origin, page.db))) return;
    webViewRef.current?.injectJavaScript(offlineScripts.snapshotScript(page.origin, page.db));
  }, []);

  // Ответ _m_batch по каждому батчу (n → qid) применяем к очереди: ok — из
  // очереди, отказ — остаётся с пометкой. Батч без ответа сервера черновики
  // не трогает — они уйдут со следующей загрузкой страницы.
  const handleFlush = React.useCallback(async (msg: {
    origin: string; db: string; ok: boolean; error: string | null; raw: unknown[];
  }) => {
    const key = msg.origin + '/' + msg.db;
    const entry = flushBatchesRef.current.get(key);
    const batches = entry ? entry.batches : [];
    flushBatchesRef.current.delete(key);
    const results: Array<{ qid: string; ok: boolean; error?: string }> = [];
    batches.forEach((b, i) => {
      const rawi = msg.raw[i];
      if (!Array.isArray(rawi)) return;
      offlineBatch.parseBatchResults(b, { results: rawi }).forEach((r) => results.push(r));
    });
    const q = await drafts.settleResults(msg.origin, msg.db, results);
    setQueue(q);
    const applied = results.filter((r) => r.ok).length;
    const failed = results.length - applied;
    if (results.length) {
      setFlushNote(
        `Повтор: применено ${applied}` +
        (failed ? `, не применено ${failed}` : '') +
        (q.length ? `, в очереди ${q.length}` : ', очередь пуста'),
      );
    } else if (!msg.ok) {
      setFlushNote(`Повтор не удался: ${msg.error || 'сеть недоступна'}`);
    }
  }, []);

  // Страница базы не загрузилась: если у этой базы есть кэш снапшота — показать
  // offline-экран вместо ошибки WebView. Страницы входа и чужие адреса — мимо.
  const attemptOffline = React.useCallback((failedUrl?: string) => {
    setRefreshing(false);
    if (offlineRef.current) return;
    const target = failedUrl || pageUrl || currentUrl?.uri || '';
    if (!target || isLoginUrl(target)) return;
    const page = push.dbPageOf(target);
    if (!page) return;
    snapStore.loadSnapshot(page.origin, page.db).then((cached) => {
      if (!cached || offlineRef.current) return;
      offlineRef.current = true;
      setOffline({ origin: page.origin, db: page.db, snapshot: cached.snapshot });
      setFlushNote(null);
      drafts.listDrafts(page.origin, page.db).then(setQueue);
    });
  }, [pageUrl, currentUrl?.uri]);

  const retryOnline = React.useCallback(() => {
    closeOffline();
    setRefreshing(true);
    webViewRef.current?.reload();
  }, [closeOffline]);

  const backFromOffline = React.useCallback(() => {
    closeOffline();
    if (canGoBack) webViewRef.current?.goBack();
    else BackHandler.exitApp();
  }, [closeOffline, canGoBack]);

  const openOnline = React.useCallback((url: string) => {
    closeOffline();
    goTo(url);
  }, [closeOffline, goTo]);

  // Черновики на offline-экране: новая запись и правка главного значения — в
  // очередь ( draft порядок = порядок применения), удалить черновик — из очереди.
  const createDraft = React.useCallback((tableId: string, value: string) => {
    if (!offline) return;
    drafts.addDraft(offline.origin, offline.db, { kind: 'new', tableId, value }).then(setQueue);
  }, [offline]);

  const editDraft = React.useCallback((tableId: string, objId: number, value: string) => {
    if (!offline) return;
    drafts.addDraft(offline.origin, offline.db, { kind: 'edit', tableId, objId, value }).then(setQueue);
  }, [offline]);

  const dropDraft = React.useCallback((qid: string) => {
    if (!offline) return;
    drafts.dropDraft(offline.origin, offline.db, qid).then(setQueue);
  }, [offline]);

  React.useEffect(() => {
    let cleanup = () => {};
    let alive = true;
    (async () => {
      const c = await push.initializePush(
        (url) => goTo(url),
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
    // Пока сессия жива — отзыв токена во всех базах, где он зарегистрирован (не дольше
    // 2 с): без сети deleteToken не пройдёт, и пуши прежнего пользователя продолжали бы приходить.
    const pairs = await push.registeredPairs();
    pushTokenRef.current = null;
    pushRegistrarRef.current.reset();
    if (pairs.length) {
      await Promise.race([
        Promise.all(pairs.map((p) => push.registerToken(p.origin, p.db, p.token, Platform.OS, true))),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    }
    await AsyncStorage.removeItem('lastUrl');
    // offline-кэш роли и её черновики прежнего пользователя не переживают выход
    await snapStore.forgetAllSnapshots();
    await drafts.forgetAllDrafts();
    setQueue([]);
    if (GramNative && GramNative.clearCookies) {
      try { await GramNative.clearCookies(); } catch { /* ниже всё равно уходим на старт */ }
    }
    await pinStorage.clearPin();
    setPinOn(false);
    unlock();
    goTo(APP_LINK, true);
    // новый токен — в фоне: сеть не держит экран PIN; его зарегистрирует следующий вход
    push.dropToken().then((fresh) => { if (fresh) pushTokenRef.current = fresh; });
  }, [unlock, goTo]);

  useEffect(() => {
    if (initialUrl) {
      goTo(initialUrl);
    } else {
      AsyncStorage.getItem('lastUrl').then(lastUrl => {
        goTo(isWebUrl(lastUrl) ? lastUrl : source.uri);
      }, () => goTo(source.uri))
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
    }, [currentUrl?.uri])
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
    // offline-режим (#5798): снапшот снят страницей — в кэш; очередь слита —
    // применённое убрать из очереди, остальное пометить
    const snapMsg = offlineScripts.parseSnapshotMessage(data);
    if (snapMsg) {
      if (snapMsg.ok) snapStore.saveSnapshot(snapMsg.origin, snapMsg.db, snapMsg.snapshot);
      return;
    }
    const flushMsg = offlineScripts.parseFlushMessage(data);
    if (flushMsg) {
      handleFlush(flushMsg);
      return;
    }
    const req = parseRequest(data);
    if (!req) return;
    // под замком страница микрофон не получает
    if (req.type === 'speech.start') { if (!lockedRef.current) startSpeech(req.lang); }
    else if (req.type === 'speech.stop') GramNative?.stopSpeech();
  }, [reload, startSpeech, handleFlush]);

  const webView = currentUrl && (
    <WebView
      source={currentUrl}
      ref={webViewRef}
      style={{ flex: 1 }}
      onSourceChanged={(e) => {
        // console.log(e.nativeEvent.url);
      }}
      onNavigationStateChange={async (e) => {
        // about:blank / data: и пр. не становятся source и не запоминаются:
        // запоздалое событие такой навигации перебивало стартовую страницу (гм #34)
        if (!isWebUrl(e.url)) return;
        pageUrlRef.current = e.url;
        setPageUrl(e.url);
        // сессия сервера истекла — страница входа; замок снимаем, нужен полный вход (#12)
        if (lockedRef.current && isLoginUrl(e.url)) unlock();
        // страница входа — дальше может войти другой пользователь: регистрацию повторить;
        // список пар остаётся — по нему «Забыли код?» отзывает регистрации
        if (isLoginUrl(e.url)) pushRegistrarRef.current.reset();
        // Одностраничный фронт (ai.ideav.online) после входа уходит на страницу базы без
        // перезагрузки — onLoadEnd не будет; регистрацию пробуем и здесь (повторы отсекает
        // сам регистратор: пара уже зарегистрирована / пауза после неудачи).
        if (!e.loading && !isLoginUrl(e.url)) {
          loadedUrlRef.current = e.url;
          registerPush();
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
        // offline-режим (#5798): слив черновиков + обновление снапшота; скрипт
        // сам проверит, что открыт его хост и база — на странице с ошибкой
        // fetch просто не пройдёт и очередь не тронет.
        syncPage(e.nativeEvent.url || '');
        if (!HAS_NATIVE_PULL_TO_REFRESH) {
          // Детектор должен жить и на странице с ошибкой (нет сети) — там
          // свайп-обновление нужнее всего, а injectedJavaScript туда не доходит.
          webViewRef.current?.injectJavaScript(PULL_TO_REFRESH_JS);
        }
      }}
      // Не загрузилась страница базы (нет сети / ошибка HTTP / упал рендер):
      // если у базы есть offline-снапшот — показываем свой экран вместо ошибки.
      // onError/onHttpError в react-native-webview — только главная фрейм-загрузка.
      onRenderingError={() => attemptOffline()}
      onHttpError={(e) => attemptOffline(e.nativeEvent.url)}
      onError={(e) => attemptOffline(e.nativeEvent.url)}
      // Домены приложения и OAuth Яндекса — внутри WebView (#11, #31),
      // остальное — системный браузер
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
      {/* Offline-экран поверх WebView (PIN-замок выше — гейт не обходится) */}
      {offline && (
        <OfflineScreen
          origin={offline.origin}
          db={offline.db}
          snapshot={offline.snapshot}
          queue={queue}
          flushNote={flushNote}
          onRetry={retryOnline}
          onBack={backFromOffline}
          onMenuPress={openOnline}
          onCreate={createDraft}
          onEdit={editDraft}
          onDropDraft={dropDraft}
        />
      )}
      {refreshing && !HAS_NATIVE_PULL_TO_REFRESH && (
        <ActivityIndicator style={styles.spinner} size="small" />
      )}
      <View style={[styles.stampBox, { bottom: insets.bottom + 2 }]}>
        {/* долгое нажатие на штамп — вход в настройки быстрого входа (#12) */}
        <Text onLongPress={() => setSetupOpen(true)} style={styles.stamp} suppressHighlighting>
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
        pushDb={pushPage ? pushPage.db : null}
        pushMuted={pushMuted}
        pushBusy={pushBusy}
        pushInfo={pushInfo}
        onPushMute={(m) => { if (pushPage) applyPushMute(pushPage, m === null ? 'get' : m ? '1' : '0'); }}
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
  // bottom — над системной панелью (insets.bottom, ставится в разметке): при targetSdk 36
  // окно всегда edge-to-edge, и штамп у самого края уходил под жесты навигации (gm #38).
  stampBox: {
    position: 'absolute',
    right: 4,
  },
  // «Почти прозрачные цифры» — водяной знак, не мешает контенту страницы; padding —
  // зона долгого нажатия больше самих цифр.
  stamp: {
    padding: 6,
    fontSize: 10,
    color: 'rgba(127,127,127,0.28)',
  },
});

export default ViewScreen;
