import JSZip from 'jszip';

export async function generateAndroidProjectZip(hostUrl: string): Promise<Buffer> {
  const safeHostUrl = (hostUrl || 'https://YOUR-MONDAY-HOST').replace(/\/+$/, '');
  const zip = new JSZip();
  const root = zip.folder('monday-android-companion');
  if (!root) {
    throw new Error('Failed to allocate archive directory.');
  }

  root.file(
    'settings.gradle.kts',
    `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "MondayCompanion"
include(":app")
`
  );

  root.file(
    'build.gradle.kts',
    `plugins {
    id("com.android.application") version "8.7.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.0.21" apply false
}
`
  );

  root.file(
    'README_BUILD_APK.md',
    `# MONDAY Android Companion (Native Kotlin + Jetpack Compose)

Native Android client for your authenticated MONDAY host (${safeHostUrl}).

## Requirements
- Android Studio Ladybug (2024.2+) or JDK 17 + Android SDK 35
- Android 8.0+ (API 26+) device

## Build an Installable APK
1. Unzip this archive and open \`monday-android-companion\` in Android Studio.
2. Let Gradle sync dependencies.
3. Run \`./gradlew assembleDebug\` (or click Build -> Build APK(s) in Android Studio).
4. Install \`app/build/outputs/apk/debug/app-debug.apk\` onto your Android phone.

## Secure Pairing & Encrypted Storage
1. Sign in as Owner on your MONDAY Windows host and open **ANDROID**.
2. Generate a single-use 6-digit pairing code (expires in 3 minutes, throttled after 5 failed guesses).
3. Launch the Android app, confirm the HTTPS host URL, and redeem the 6-digit code.
4. The issued session token is stored inside Android \`EncryptedSharedPreferences\` (AES-256-GCM backed by Android Keystore) — never in plaintext preferences.
5. WebSocket sync authenticates using an initial JSON \`auth\` frame after TLS connect so tokens never appear in URL query logs.
6. Revoking the device from the Windows host immediately invalidates both REST and WebSocket sessions.

## Safety Note
- Voice input never independently authorizes Level 2 actions.
- High-impact actions must be reviewed and confirmed by the authenticated owner session.
- \`usesCleartextTraffic\` is disabled by default; for local home Wi-Fi HTTP testing you should place a local HTTPS proxy or explicitly enable cleartext only for your LAN IP via \`network_security_config.xml\`.
`
  );

  const app = root.folder('app');
  if (!app) {
    throw new Error('Failed to create app directory.');
  }

  app.file(
    'build.gradle.kts',
    `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "app.monday.companion"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.monday.companion"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "1.1.0"
        buildConfigField("String", "DEFAULT_HOST_URL", "\\"${safeHostUrl}\\"")
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.10.01"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.security:security-crypto:1.1.0-alpha06")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
`
  );

  const main = app.folder('src/main');
  if (!main) {
    throw new Error('Failed to create src/main directory.');
  }

  main.file(
    'AndroidManifest.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

    <application
        android:allowBackup="false"
        android:label="MONDAY"
        android:theme="@android:style/Theme.Material.NoActionBar"
        android:usesCleartextTraffic="false">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`
  );

  const javaDir = main.folder('java/app/monday/companion');
  if (!javaDir) {
    throw new Error('Failed to create Kotlin package directory.');
  }

  javaDir.file(
    'SecureSessionStore.kt',
    `package app.monday.companion

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

class SecureSessionStore(context: Context) {
    private val masterKey = MasterKey.Builder(context)
        .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
        .build()

    private val prefs = EncryptedSharedPreferences.create(
        context,
        "monday_secure_session",
        masterKey,
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )

    var hostUrl: String
        get() = prefs.getString("host_url", BuildConfig.DEFAULT_HOST_URL) ?: BuildConfig.DEFAULT_HOST_URL
        set(value) = prefs.edit().putString("host_url", value.trimEnd('/')).apply()

    var sessionToken: String?
        get() = prefs.getString("session_token", null)
        set(value) {
            if (value.isNullOrBlank()) prefs.edit().remove("session_token").apply()
            else prefs.edit().putString("session_token", value).apply()
        }

    var deviceId: String?
        get() = prefs.getString("device_id", null)
        set(value) {
            if (value.isNullOrBlank()) prefs.edit().remove("device_id").apply()
            else prefs.edit().putString("device_id", value).apply()
        }

    fun clearSession() {
        prefs.edit().remove("session_token").remove("device_id").apply()
    }
}
`
  );

  javaDir.file(
    'MondayApiClient.kt',
    `package app.monday.companion

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class MondayApiClient(private val hostUrl: String, private val sessionToken: String?) {
    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private fun authHeaders(builder: Request.Builder): Request.Builder {
        if (!sessionToken.isNullOrBlank()) {
            builder.header("Authorization", "Bearer $sessionToken")
        }
        return builder
    }

    suspend fun redeemPairingCode(code: String, deviceName: String): JSONObject =
        withContext(Dispatchers.IO) {
            val body = JSONObject()
                .put("code", code.trim())
                .put("name", deviceName)
                .put("platform", "android")
                .toString()
                .toRequestBody(jsonType)
            val request = Request.Builder()
                .url("$hostUrl/api/devices/pair/redeem")
                .post(body)
                .build()
            client.newCall(request).execute().use { res ->
                JSONObject(res.body?.string() ?: "{}").put("_status", res.code)
            }
        }

    suspend fun fetchState(): JSONObject = withContext(Dispatchers.IO) {
        val request = authHeaders(Request.Builder().url("$hostUrl/api/state").get()).build()
        client.newCall(request).execute().use { res ->
            JSONObject(res.body?.string() ?: "{}").put("_status", res.code)
        }
    }

    suspend fun renewSession(): JSONObject = withContext(Dispatchers.IO) {
        val request = authHeaders(
            Request.Builder()
                .url("$hostUrl/api/auth/renew")
                .post("{}".toRequestBody(jsonType))
        ).build()
        client.newCall(request).execute().use { res ->
            JSONObject(res.body?.string() ?: "{}").put("_status", res.code)
        }
    }

    suspend fun sendMessage(message: String): JSONObject = withContext(Dispatchers.IO) {
        val body = JSONObject().put("message", message).toString().toRequestBody(jsonType)
        val request = authHeaders(
            Request.Builder().url("$hostUrl/api/chat").post(body)
        ).build()
        client.newCall(request).execute().use { res ->
            JSONObject(res.body?.string() ?: "{}").put("_status", res.code)
        }
    }

    suspend fun fetchTtsWav(text: String, languagePreference: String = "auto"): JSONObject = withContext(Dispatchers.IO) {
        val body = JSONObject()
            .put("text", text)
            .put("languagePreference", languagePreference)
            .toString()
            .toRequestBody(jsonType)
        val request = authHeaders(
            Request.Builder().url("$hostUrl/api/tts").post(body)
        ).build()
        client.newCall(request).execute().use { res ->
            JSONObject(res.body?.string() ?: "{}").put("_status", res.code)
        }
    }

    suspend fun triggerEmergencyStop(): Boolean = withContext(Dispatchers.IO) {
        val body = JSONObject()
            .put("reason", "Triggered from Android companion")
            .toString()
            .toRequestBody(jsonType)
        val request = authHeaders(
            Request.Builder().url("$hostUrl/api/emergency-stop").post(body)
        ).build()
        client.newCall(request).execute().use { it.isSuccessful }
    }

    fun connectWebSocket(
        onEvent: (JSONObject) -> Unit,
        onStatus: (String) -> Unit,
        onUnauthorized: () -> Unit
    ): WebSocket {
        val wsUrl = hostUrl
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://") + "/ws"
        val req = Request.Builder().url(wsUrl).build()
        return client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (!sessionToken.isNullOrBlank()) {
                    val authFrame = JSONObject()
                        .put("type", "auth")
                        .put("token", sessionToken)
                    webSocket.send(authFrame.toString())
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                runCatching { JSONObject(text) }.onSuccess { json ->
                    when (json.optString("type")) {
                        "auth:ok" -> onStatus("Live sync connected")
                        "auth:error", "auth:revoked" -> {
                            onStatus("Session revoked or expired")
                            onUnauthorized()
                        }
                        else -> onEvent(json)
                    }
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (code == 1008) onUnauthorized()
                onStatus("Disconnected ($code)")
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                onStatus("Offline — reconnecting...")
            }
        })
    }
}
`
  );

  javaDir.file(
    'MondayCoreView.kt',
    `package app.monday.companion

import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp

@Composable
fun MondayCoreOrb(
    modifier: Modifier = Modifier.size(160.dp),
    isSpeaking: Boolean = false,
    audioLevel: Float = 0f
) {
    val transition = rememberInfiniteTransition(label = "core")
    val angle by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(tween(9000, easing = LinearEasing)),
        label = "angle"
    )
    val clampedLevel = audioLevel.coerceIn(0f, 1f)
    val pulse by transition.animateFloat(
        initialValue = 0.94f,
        targetValue = if (isSpeaking) 1.03f + clampedLevel * 0.14f else 1.0f,
        animationSpec = infiniteRepeatable(tween(if (isSpeaking) 320 else 1400), RepeatMode.Reverse),
        label = "pulse"
    )

    Canvas(modifier = modifier) {
        val center = Offset(size.width / 2f, size.height / 2f)
        val baseRadius = (size.minDimension / 2f) * 0.78f * (pulse + clampedLevel * 0.06f)
        val crimson = Color(0xFFFF1F5A)

        drawCircle(color = crimson.copy(alpha = 0.14f + clampedLevel * 0.22f), radius = baseRadius * 1.15f, center = center)
        drawCircle(color = crimson, radius = baseRadius, center = center, style = Stroke(width = 3f + clampedLevel * 2f))
        drawArc(
            color = Color.White.copy(alpha = 0.85f),
            startAngle = angle,
            sweepAngle = 78f + clampedLevel * 32f,
            useCenter = false,
            style = Stroke(width = 2.5f, cap = StrokeCap.Round)
        )
        drawArc(
            color = crimson.copy(alpha = 0.7f),
            startAngle = -angle * 1.4f,
            sweepAngle = 110f + clampedLevel * 45f,
            useCenter = false,
            style = Stroke(width = 2f, cap = StrokeCap.Round)
        )
    }
}
`
  );

  javaDir.file(
    'MainActivity.kt',
    `package app.monday.companion

import android.app.Activity
import android.content.Intent
import android.media.MediaPlayer
import android.media.PlaybackParams
import android.media.audiofx.Visualizer
import android.os.Bundle
import android.speech.RecognizerIntent
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.WebSocket
import java.io.File

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                MondayMobileScreen()
            }
        }
    }
}

@Composable
private fun MondayMobileScreen() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val store = remember { SecureSessionStore(context) }

    var hostUrl by remember { mutableStateOf(store.hostUrl) }
    var pairingCode by remember { mutableStateOf("") }
    var token by remember { mutableStateOf(store.sessionToken) }
    var input by remember { mutableStateOf("") }
    var status by remember { mutableStateOf(if (token == null) "Ready to pair with host" else "Connecting...") }
    var messages by remember { mutableStateOf(listOf<String>()) }
    var isSpeaking by remember { mutableStateOf(false) }
    var audioLevel by remember { mutableStateOf(0f) }
    var languagePref by remember { mutableStateOf("auto") }
    var speechSpeed by remember { mutableStateOf(1.0f) }
    var activeSocket by remember { mutableStateOf<WebSocket?>(null) }
    var activePlayer by remember { mutableStateOf<MediaPlayer?>(null) }
    var activeVisualizer by remember { mutableStateOf<Visualizer?>(null) }

    val api = remember(hostUrl, token) { MondayApiClient(hostUrl, token) }

    fun stopAudio() {
        runCatching {
            activeVisualizer?.enabled = false
            activeVisualizer?.release()
        }
        activeVisualizer = null
        runCatching {
            activePlayer?.stop()
            activePlayer?.release()
        }
        activePlayer = null
        audioLevel = 0f
        isSpeaking = false
    }

    fun playReplyAudio(text: String) {
        scope.launch {
            val res = api.fetchTtsWav(text, languagePref)
            val b64 = res.optString("audioBase64")
            if (b64.isNotBlank()) {
                runCatching {
                    stopAudio()
                    val wavBytes = Base64.decode(b64, Base64.DEFAULT)
                    val tmp = File.createTempFile("monday_reply", ".wav", context.cacheDir)
                    tmp.writeBytes(wavBytes)
                    val player = MediaPlayer().apply {
                        setDataSource(tmp.absolutePath)
                        setOnCompletionListener {
                            tmp.delete()
                            stopAudio()
                        }
                        prepare()
                        runCatching {
                            playbackParams = PlaybackParams().setSpeed(speechSpeed.coerceIn(0.75f, 1.35f))
                        }
                        start()
                    }
                    // Drive MONDAY Core orb from real PCM waveform RMS when Visualizer is permitted
                    runCatching {
                        val viz = Visualizer(player.audioSessionId).apply {
                            captureSize = Visualizer.getCaptureSizeRange()[0]
                            setDataCaptureListener(object : Visualizer.OnDataCaptureListener {
                                override fun onWaveFormDataCapture(v: Visualizer?, waveform: ByteArray?, rate: Int) {
                                    if (waveform == null || waveform.isEmpty()) return
                                    var sum = 0.0
                                    for (b in waveform) {
                                        val norm = ((b.toInt() and 0xFF) - 128) / 128.0
                                        sum += norm * norm
                                    }
                                    audioLevel = kotlin.math.sqrt(sum / waveform.size).toFloat().times(2.6f).coerceIn(0f, 1f)
                                }
                                override fun onFftDataCapture(v: Visualizer?, fft: ByteArray?, rate: Int) {}
                            }, Visualizer.getMaxCaptureRate() / 2, true, false)
                            enabled = true
                        }
                        activeVisualizer = viz
                    }
                    activePlayer = player
                    isSpeaking = true
                }.onFailure {
                    status = "Audio playback failed: \${it.message}"
                }
            }
        }
    }

    val voiceLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val spoken = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
            if (!spoken.isNullOrBlank()) {
                messages = messages + "You: $spoken"
                scope.launch {
                    val res = api.sendMessage(spoken)
                    if (res.optInt("_status") == 401) {
                        store.clearSession()
                        token = null
                        status = "Session expired — please pair again"
                    } else {
                        val reply = res.optJSONObject("reply")?.optString("content")
                        if (!reply.isNullOrBlank()) {
                            messages = messages + "MONDAY: $reply"
                            playReplyAudio(reply)
                        }
                    }
                }
            }
        }
    }

    LaunchedEffect(hostUrl, token) {
        if (token.isNullOrBlank()) return@LaunchedEffect
        var backoffMs = 1500L
        while (!token.isNullOrBlank()) {
            var shouldRetry = true
            val ws = api.connectWebSocket(
                onEvent = { evt ->
                    if (evt.optString("type") == "message:added") {
                        val payload = evt.optJSONObject("payload")
                        val content = payload?.optString("content") ?: return@connectWebSocket
                        val role = payload.optString("role")
                        val line = (if (role == "user") "You: " else "MONDAY: ") + content
                        if (messages.lastOrNull() != line) {
                            messages = messages + line
                        }
                    } else if (evt.optString("type") == "emergency:state") {
                        val stopped = evt.optJSONObject("payload")?.optBoolean("emergencyStopped") == true
                        if (stopped) {
                            stopAudio()
                            status = "Emergency stop active on host"
                        }
                    }
                },
                onStatus = { status = it },
                onUnauthorized = {
                    shouldRetry = false
                    stopAudio()
                    store.clearSession()
                    token = null
                }
            )
            activeSocket = ws
            delay(backoffMs)
            backoffMs = (backoffMs * 2).coerceAtMost(15000L)
            if (!shouldRetry) break
            // Avoid tight reconnect loop while socket remains open
            break
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            stopAudio()
            activeSocket?.close(1000, "closed")
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF030306))
            .padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("MONDAY", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
            OutlinedButton(onClick = {
                stopAudio()
                scope.launch {
                    api.triggerEmergencyStop()
                    status = "Emergency stop sent to host"
                }
            }) {
                Text("STOP", color = Color(0xFFFF1F5A), fontFamily = FontFamily.Monospace)
            }
        }

        Spacer(Modifier.height(14.dp))
        MondayCoreOrb(isSpeaking = isSpeaking, audioLevel = audioLevel)
        Spacer(Modifier.height(8.dp))
        Text(status, color = Color(0xFF94A3B8), fontSize = 12.sp, fontFamily = FontFamily.Monospace)
        Spacer(Modifier.height(14.dp))

        if (token.isNullOrBlank()) {
            OutlinedTextField(
                value = hostUrl,
                onValueChange = { hostUrl = it },
                label = { Text("Host URL (HTTPS)") },
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                value = pairingCode,
                onValueChange = { pairingCode = it },
                label = { Text("6-Digit Pairing Code") },
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(Modifier.height(12.dp))
            Button(
                modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFF1F5A)),
                onClick = {
                    scope.launch {
                        store.hostUrl = hostUrl
                        val res = api.redeemPairingCode(pairingCode, android.os.Build.MODEL)
                        val session = res.optString("token")
                        if (session.isNotBlank()) {
                            store.sessionToken = session
                            store.deviceId = res.optJSONObject("device")?.optString("id")
                            token = session
                            pairingCode = ""
                            status = "Paired securely with MONDAY host"
                        } else {
                            status = res.optString("error", "Pairing failed")
                        }
                    }
                }
            ) {
                Text("Pair Device", color = Color.White)
            }
        } else {
            LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth()) {
                items(messages) { msg ->
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 4.dp)
                            .border(1.dp, Color(0x3394A3B8))
                            .padding(12.dp)
                    ) {
                        Text(msg, color = Color(0xFFE2E8F0), fontSize = 14.sp)
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    modifier = Modifier.weight(1f),
                    onClick = {
                        stopAudio()
                        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                            putExtra(
                                RecognizerIntent.EXTRA_LANGUAGE,
                                if (languagePref == "bn-BD") "bn-BD" else "en-US"
                            )
                            putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak to MONDAY")
                        }
                        runCatching { voiceLauncher.launch(intent) }
                            .onFailure { status = "Voice input unavailable on this device" }
                    }
                ) {
                    Text("Speak", color = Color.White)
                }
                OutlinedButton(onClick = {
                    languagePref = when (languagePref) {
                        "auto" -> "bn-BD"
                        "bn-BD" -> "en-US"
                        else -> "auto"
                    }
                }) {
                    Text(
                        when (languagePref) {
                            "bn-BD" -> "BN"
                            "en-US" -> "EN"
                            else -> "AUTO"
                        },
                        color = Color(0xFFE2E8F0)
                    )
                }
                OutlinedButton(onClick = {
                    speechSpeed = when {
                        speechSpeed < 0.98f -> 1.0f
                        speechSpeed < 1.12f -> 1.15f
                        else -> 0.9f
                    }
                }) {
                    Text(
                        when {
                            speechSpeed < 0.98f -> "0.9x"
                            speechSpeed < 1.12f -> "1.0x"
                            else -> "1.15x"
                        },
                        color = Color(0xFFE2E8F0)
                    )
                }
                if (isSpeaking) {
                    OutlinedButton(onClick = { stopAudio() }) {
                        Text("Halt", color = Color(0xFFFF1F5A))
                    }
                }
                OutlinedButton(onClick = {
                    stopAudio()
                    activeSocket?.close(1000, "disconnect")
                    store.clearSession()
                    token = null
                    status = "Disconnected"
                }) {
                    Text("Unpair", color = Color(0xFF94A3B8))
                }
            }
            Spacer(Modifier.height(8.dp))
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = input,
                    onValueChange = { input = it },
                    modifier = Modifier.weight(1f),
                    placeholder = { Text("Message MONDAY") }
                )
                Spacer(Modifier.width(8.dp))
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFF1F5A)),
                    onClick = {
                        val text = input.trim()
                        if (text.isNotEmpty()) {
                            input = ""
                            messages = messages + "You: $text"
                            scope.launch {
                                val res = api.sendMessage(text)
                                if (res.optInt("_status") == 401) {
                                    store.clearSession()
                                    token = null
                                    status = "Session expired — please pair again"
                                } else {
                                    val reply = res.optJSONObject("reply")?.optString("content")
                                    if (!reply.isNullOrBlank()) {
                                        messages = messages + "MONDAY: $reply"
                                        playReplyAudio(reply)
                                    }
                                }
                            }
                        }
                    }
                ) {
                    Text("Send", color = Color.White)
                }
            }
        }
    }
}
`
  );

  return zip.generateAsync({ type: 'nodebuffer' });
}
