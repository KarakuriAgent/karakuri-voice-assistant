package app.karakuri.voiceassistant.companion

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import app.karakuri.voiceassistant.HermesVoiceApplication
import app.karakuri.voiceassistant.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class CompanionNotificationActionReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as? HermesVoiceApplication ?: return
        when (intent.action) {
            ACTION_REPLAY_NOTIFICATION -> {
                val eventId = intent.getLongExtra(EXTRA_EVENT_ID, 0L)
                if (eventId > 0L) {
                    app.hermesNotificationDispatcher.replayNotificationById(eventId)
                } else {
                    app.hermesNotificationDispatcher.replayLatestHistory()
                }
            }

            ACTION_DIRECT_REPLY -> {
                val replyText = RemoteInput.getResultsFromIntent(intent)
                    ?.getCharSequence(KEY_TEXT_REPLY)
                    ?.toString()
                    ?.trim()
                    .orEmpty()
                if (replyText.isEmpty()) return

                val eventId = intent.getLongExtra(EXTRA_EVENT_ID, 0L)
                val notifId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, 0)
                val profile = intent.getStringExtra(EXTRA_PROFILE).orEmpty()
                val sessionId = intent.getStringExtra(EXTRA_SESSION_ID).orEmpty()
                val label = intent.getStringExtra(EXTRA_PROFILE_LABEL).orEmpty().ifBlank { "Karakuri" }

                // 返信は Bot に自分として送る（POST /v1/bots/:id/chat/messages）
                val pending = goAsync()
                replyScope.launch {
                    try {
                        val baseUrl = app.settingsRepository.getSettings().normalizedServerUrl
                        val sent = baseUrl.isNotBlank() && app.hermesHttpClient.sendBotMessage(baseUrl, profile, replyText)
                        if (notifId > 0) {
                            val nm = context.getSystemService(NotificationManager::class.java)
                            val feedback = if (sent) "送信しました: $replyText" else "送信できませんでした。サーバーにつながっているか確かめてください"
                            val updated = NotificationCompat.Builder(context, "hermes_companion_notifications")
                                .setSmallIcon(R.drawable.ic_mic_notification)
                                .setContentTitle(label)
                                .setContentText(feedback)
                                .setAutoCancel(true)
                                .build()
                            nm?.notify(notifId, updated)
                        }
                    } finally {
                        pending.finish()
                    }
                }
            }
        }
    }

    companion object {
        private val replyScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        const val ACTION_REPLAY_NOTIFICATION = "app.karakuri.voiceassistant.ACTION_REPLAY_NOTIFICATION"
        const val ACTION_DIRECT_REPLY = "app.karakuri.voiceassistant.ACTION_DIRECT_REPLY"
        const val KEY_TEXT_REPLY = "key_hermes_text_reply"
        const val EXTRA_EVENT_ID = "extra_event_id"
        const val EXTRA_NOTIFICATION_ID = "extra_notification_id"
        const val EXTRA_PROFILE = "extra_profile"
        const val EXTRA_SESSION_ID = "extra_session_id"
        const val EXTRA_PROFILE_LABEL = "extra_profile_label"
    }
}
