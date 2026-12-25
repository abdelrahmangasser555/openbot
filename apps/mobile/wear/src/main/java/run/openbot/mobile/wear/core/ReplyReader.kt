package run.openbot.mobile.wear.core

import android.content.Context
import android.media.AudioAttributes
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class ReplyReader(context: Context) {
  private val mutableSpeaking = MutableStateFlow(false)
  private val mutableFinished = MutableStateFlow(false)
  private val mutableFailed = MutableStateFlow(false)
  private var ready: Boolean? = null
  private var pending: Pair<String, String>? = null
  private var utterance: String? = null
  private val speech: TextToSpeech

  val speaking: StateFlow<Boolean> = mutableSpeaking.asStateFlow()
  val finished: StateFlow<Boolean> = mutableFinished.asStateFlow()
  val failed: StateFlow<Boolean> = mutableFailed.asStateFlow()

  init {
    speech =
      TextToSpeech(context.applicationContext) { status ->
        val started = status == TextToSpeech.SUCCESS
        ready = started
        val waiting = pending
        pending = null
        if (waiting != null) {
          if (started) speak(waiting.first, waiting.second) else fail()
        }
      }
    speech.setAudioAttributes(
      AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANT)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build(),
    )
    speech.setOnUtteranceProgressListener(
      object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) = Unit

        override fun onDone(utteranceId: String?) {
          if (utteranceId != utterance) return
          mutableSpeaking.value = false
          mutableFinished.value = true
        }

        override fun onStop(utteranceId: String?, interrupted: Boolean) {
          if (utteranceId == utterance) mutableSpeaking.value = false
        }

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) {
          if (utteranceId == utterance) fail()
        }
      },
    )
  }

  fun read(reply: String, language: String) {
    if (reply.isEmpty() || mutableSpeaking.value) return
    mutableSpeaking.value = true
    mutableFinished.value = false
    mutableFailed.value = false
    when (ready) {
      null -> pending = reply to language
      true -> speak(reply, language)
      false -> fail()
    }
  }

  private fun fail() {
    mutableSpeaking.value = false
    mutableFailed.value = true
  }

  private fun speak(reply: String, language: String) {
    val locale = Locale.forLanguageTag(language.replace('_', '-'))
    if (speech.isLanguageAvailable(locale) >= TextToSpeech.LANG_AVAILABLE) speech.setLanguage(locale)
    val id = UUID.randomUUID().toString()
    utterance = id
    if (speech.speak(reply, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.ERROR) fail()
  }

  fun stop() {
    pending = null
    if (speech.isSpeaking) speech.stop()
    mutableSpeaking.value = false
  }

  fun shutdown() {
    stop()
    speech.shutdown()
  }
}
