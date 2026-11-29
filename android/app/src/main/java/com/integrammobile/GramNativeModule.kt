package com.integram.mobile

import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.webkit.CookieManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Нативные возможности для веб-страниц (issue #23).
 *
 * Константы: startUrl, flavor и push (есть ли FCM) — из сборки (productFlavors в android/app/build.gradle),
 * speech — есть ли на телефоне служба распознавания речи.
 *
 * Распознавание речи — системный SpeechRecognizer. WebView на Android не даёт странице
 * Web Speech API, поэтому страница просит распознавание через мост (ViewScreen.tsx), а
 * результаты получает событиями. EXTRA_PREFER_OFFLINE: если у телефона скачан офлайн-пакет
 * языка, распознавание работает без сети.
 *
 * События "GramSpeech": { type: "speech.partial" | "speech.result" | "speech.end" | "speech.error", text?, message? }.
 * Сеанс непрерывный: после каждой фразы (или паузы без речи) слушаем снова, пока не вызван stopSpeech.
 */
class GramNativeModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  private val main = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null
  private var active = false
  private var lang = "ru-RU"

  override fun getName() = "GramNative"

  override fun getConstants(): Map<String, Any> = mapOf(
      "startUrl" to BuildConfig.START_URL,
      "flavor" to BuildConfig.FLAVOR,
      "push" to BuildConfig.PUSH,
      "speech" to SpeechRecognizer.isRecognitionAvailable(ctx),
  )

  private fun emit(type: String, text: String? = null, message: String? = null) {
    val m = Arguments.createMap()
    m.putString("type", type)
    if (text != null) m.putString("text", text)
    if (message != null) m.putString("message", message)
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("GramSpeech", m)
  }

  private fun intent() = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
    putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
  }

  private val listener = object : RecognitionListener {
    override fun onReadyForSpeech(params: Bundle?) {}
    override fun onBeginningOfSpeech() {}
    override fun onRmsChanged(rmsdB: Float) {}
    override fun onBufferReceived(buffer: ByteArray?) {}
    override fun onEndOfSpeech() {}
    override fun onEvent(eventType: Int, params: Bundle?) {}

    override fun onPartialResults(partial: Bundle?) {
      val t = partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
      if (!t.isNullOrBlank()) emit("speech.partial", t)
    }

    override fun onResults(results: Bundle?) {
      val t = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
      if (!t.isNullOrBlank()) emit("speech.result", t)
      if (active) recognizer?.startListening(intent()) else finish()
    }

    override fun onError(error: Int) {
      // Пауза без речи — не ошибка непрерывного сеанса: слушаем дальше.
      val silence = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
      if (active && silence) { recognizer?.startListening(intent()); return }
      // ERROR_CLIENT после stopSpeech — штатное завершение, а не ошибка.
      val stopped = !active && error == SpeechRecognizer.ERROR_CLIENT
      if (!silence && !stopped) emit("speech.error", message = describe(error))
      active = false
      finish()
    }
  }

  private fun describe(error: Int) = when (error) {
    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
      "нет сети, а офлайн-пакет русского языка не скачан (Настройки → Распознавание речи)"
    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "нет доступа к микрофону"
    SpeechRecognizer.ERROR_AUDIO -> "микрофон занят или недоступен"
    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "распознавание уже идёт"
    else -> "ошибка распознавания ($error)"
  }

  private fun finish() {
    recognizer?.destroy()
    recognizer = null
    emit("speech.end")
  }

  @ReactMethod
  fun startSpeech(language: String?) {
    main.post {
      if (!SpeechRecognizer.isRecognitionAvailable(ctx)) {
        emit("speech.error", message = "на телефоне нет службы распознавания речи")
        emit("speech.end")
        return@post
      }
      recognizer?.destroy()
      lang = if (language.isNullOrBlank()) "ru-RU" else language
      active = true
      recognizer = SpeechRecognizer.createSpeechRecognizer(ctx).also {
        it.setRecognitionListener(listener)
        it.startListening(intent())
      }
    }
  }

  @ReactMethod
  fun stopSpeech() {
    main.post {
      active = false
      // stopListening дождётся onResults с последней фразой, затем finish().
      recognizer?.stopListening() ?: emit("speech.end")
    }
  }

  /**
   * Выход из сессии сайта (#12, «Забыли код?» и лимит попыток PIN): все cookies WebView
   * стираются и сбрасываются на диск. Промис — true, если cookies удалены.
   */
  @ReactMethod
  fun clearCookies(promise: Promise) {
    main.post {
      try {
        val cm = CookieManager.getInstance()
        cm.removeAllCookies { removed ->
          cm.flush()
          promise.resolve(removed || !cm.hasCookies())
        }
      } catch (e: Exception) {
        promise.reject("cookies", e)
      }
    }
  }

  // Для NativeEventEmitter на стороне JS.
  @ReactMethod fun addListener(eventName: String) {}
  @ReactMethod fun removeListeners(count: Int) {}

  override fun invalidate() {
    main.post { active = false; recognizer?.destroy(); recognizer = null }
    super.invalidate()
  }
}
