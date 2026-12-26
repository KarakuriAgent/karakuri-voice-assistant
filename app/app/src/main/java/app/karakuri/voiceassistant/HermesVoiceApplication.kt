package app.karakuri.voiceassistant

import android.app.Application
import app.karakuri.voiceassistant.accessibility.UnlockSecretStore
import app.karakuri.voiceassistant.companion.CompanionNodeClient
import app.karakuri.voiceassistant.companion.HermesNotificationDispatcher
import app.karakuri.voiceassistant.data.SecureAuthStore
import app.karakuri.voiceassistant.data.SettingsRepository
import app.karakuri.voiceassistant.earfun.EarFunClip2SppManager
import app.karakuri.voiceassistant.eveng2.EvenG2BleManager
import app.karakuri.voiceassistant.hermes.HermesHttpClient
import app.karakuri.voiceassistant.tools.AndroidToolExecutor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class HermesVoiceApplication : Application() {

    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    lateinit var settingsRepository: SettingsRepository
        private set

    lateinit var authStore: SecureAuthStore
        private set

    lateinit var hermesHttpClient: HermesHttpClient
        private set

    lateinit var evenG2BleManager: EvenG2BleManager
        private set

    lateinit var earFunClip2SppManager: EarFunClip2SppManager
        private set

    lateinit var unlockSecretStore: UnlockSecretStore
        private set

    lateinit var androidToolExecutor: AndroidToolExecutor
        private set

    lateinit var hermesNotificationDispatcher: HermesNotificationDispatcher
        private set

    lateinit var companionNodeClient: CompanionNodeClient
        private set

    override fun onCreate() {
        super.onCreate()
        settingsRepository = SettingsRepository(this)
        authStore = SecureAuthStore(this)
        hermesHttpClient = HermesHttpClient(authStore)
        evenG2BleManager = EvenG2BleManager(this)
        earFunClip2SppManager = EarFunClip2SppManager(this)
        unlockSecretStore = UnlockSecretStore(this)
        androidToolExecutor = AndroidToolExecutor(context = this, secrets = unlockSecretStore)
        hermesNotificationDispatcher = HermesNotificationDispatcher(
            context = this,
            settingsRepository = settingsRepository,
            evenG2Manager = evenG2BleManager,
            httpClient = hermesHttpClient,
        )
        companionNodeClient = CompanionNodeClient(
            context = this,
            settingsRepository = settingsRepository,
            authStore = authStore,
            httpClient = hermesHttpClient,
            notificationDispatcher = hermesNotificationDispatcher,
            toolExecutor = androidToolExecutor,
        )

        appScope.launch {
            settingsRepository.settingsFlow.collect { settings ->
                evenG2BleManager.updateDisplayConfig(
                    layout = settings.evenG2DisplayLayout,
                    hardwareConfig = settings.evenG2HardwareDisplayConfig,
                )
            }
        }
    }
}
