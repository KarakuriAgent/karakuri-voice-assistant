package app.karakuri.voiceassistant.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.util.Log
import app.karakuri.voiceassistant.data.SettingsRepository
import app.karakuri.voiceassistant.hermes.HermesHttpClient
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.coroutines.resume

/**
 * 知らせの読み上げ。端末の読み上げ機能は使わず、サーバーの音声合成（POST /v1/voice/tts）で、
 * その Bot の声の WAV を文ごとに作って再生する。次の文は、今の文を再生している間に取りに行く。
 */
class ServerSpeechPlayer(
    context: Context,
    private val httpClient: HermesHttpClient,
    private val settingsRepository: SettingsRepository,
) {
    private val cacheDir = File(context.applicationContext.cacheDir, "speech").apply { mkdirs() }

    @Volatile
    private var player: MediaPlayer? = null

    /** すべて読めたら true。音声を作れなかったら false（呼び出し側は文字だけ出す） */
    suspend fun speakSentences(
        sentences: List<String>,
        agentId: String?,
        onSentenceStart: (sentence: String, index: Int) -> Unit = { _, _ -> },
    ): Boolean {
        if (sentences.isEmpty()) return true
        val baseUrl = settingsRepository.getSettings().normalizedServerUrl
        if (baseUrl.isBlank()) return false
        return coroutineScope {
            val fetch = { text: String -> async(Dispatchers.IO) { runCatching { httpClient.synthesizeSpeech(baseUrl, text, agentId) } } }
            var next: Deferred<Result<ByteArray>>? = fetch(sentences.first())
            for ((index, sentence) in sentences.withIndex()) {
                val wav = next!!.await().getOrElse { e ->
                    if (e is CancellationException) throw e
                    Log.w(TAG, "speech synthesis failed: ${e.message}")
                    return@coroutineScope false
                }
                next = sentences.getOrNull(index + 1)?.let(fetch)
                onSentenceStart(sentence, index)
                if (!play(wav)) {
                    next?.cancel()
                    return@coroutineScope false
                }
            }
            true
        }
    }

    fun stop() {
        val p = player
        player = null
        runCatching { p?.stop() }
        runCatching { p?.release() }
    }

    private suspend fun play(wav: ByteArray): Boolean {
        val file = withContext(Dispatchers.IO) {
            File.createTempFile("tts", ".wav", cacheDir).apply { writeBytes(wav) }
        }
        try {
            return withContext(Dispatchers.Main) {
                suspendCancellableCoroutine { cont ->
                    val mp = MediaPlayer()
                    player = mp
                    val finish = { ok: Boolean ->
                        if (player === mp) player = null
                        runCatching { mp.release() }
                        if (cont.isActive) cont.resume(ok)
                    }
                    cont.invokeOnCancellation {
                        if (player === mp) player = null
                        runCatching { mp.stop() }
                        runCatching { mp.release() }
                    }
                    try {
                        mp.setAudioAttributes(
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_ASSISTANT)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build(),
                        )
                        mp.setDataSource(file.absolutePath)
                        mp.setOnCompletionListener { finish(true) }
                        mp.setOnErrorListener { _, what, extra ->
                            Log.w(TAG, "playback error what=$what extra=$extra")
                            finish(false)
                            true
                        }
                        mp.prepare()
                        mp.start()
                    } catch (e: Exception) {
                        Log.w(TAG, "playback failed: ${e.message}")
                        finish(false)
                    }
                }
            }
        } finally {
            withContext(Dispatchers.IO) { file.delete() }
        }
    }

    companion object {
        private const val TAG = "ServerSpeechPlayer"
    }
}
