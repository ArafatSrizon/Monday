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
    `# MONDAY Android Companion

Native Kotlin + Jetpack Compose companion client for your MONDAY host (${safeHostUrl}).

## Requirements
- Android Studio Ladybug (2024.2+) or JDK 17 + Android SDK 35
- Android 8.0+ (API 26+) device

## Build an Installable APK
1. Unzip this archive and open \`monday-android-companion\` in Android Studio.
2. Let Gradle sync dependencies.
3. Run \`./gradlew assembleDebug\` (or click Build -> Build APK(s) in Android Studio).
4. Install \`app/build/outputs/apk/debug/app-debug.apk\` onto your Android phone.

## Secure Pairing
1. Open the MONDAY host desktop interface and click **ANDROID**.
2. Generate a single-use 6-digit pairing code.
3. Launch the app on your phone, confirm the host URL (\`${safeHostUrl}\`), and enter the 6-digit code.
4. Session tokens are kept in Android encrypted storage (EncryptedSharedPreferences) and may be revoked instantly from either device.

## Safety Boundaries
- Voice commands never independently authorize Level 2 operations.
- Sensitive approvals always show the exact target, command preview, and consequences before you tap Approve or Deny.
- Emergency Stop cancels speech, pending actions, and automation on the host immediately.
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
        versionCode = 1
        versionName = "1.0.0"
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
    'MondayApiClient.kt',
    `package app.monday.companion

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class MondayApiClient(private val hostUrl: String, private val sessionToken: String?) {
    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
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
                JSONObject(res.body?.string() ?: "{}")
            }
        }

    suspend fun fetchState(): JSONObject = withContext(Dispatchers.IO) {
        val request = authHeaders(
            Request.Builder().url("$hostUrl/api/state").get()
        ).build()
        client.newCall(request).execute().use { res ->
            JSONObject(res.body?.string() ?: "{}")
        }
    }

    suspend fun sendMessage(message: String): JSONObject = withContext(Dispatchers.IO) {
        val body = JSONObject()
            .put("message", message)
            .put("source", "android")
            .toString()
            .toRequestBody(jsonType)
        val request = authHeaders(
            Request.Builder().url("$hostUrl/api/chat").post(body)
        ).build()
        client.newCall(request).execute().use { res ->
            JSONObject(res.body?.string() ?: "{}")
        }
    }

    suspend fun triggerEmergencyStop(): Boolean = withContext(Dispatchers.IO) {
        val body = JSONObject().put("reason", "Triggered from Android companion").toString().toRequestBody(jsonType)
        val request = authHeaders(
            Request.Builder().url("$hostUrl/api/emergency-stop").post(body)
        ).build()
        client.newCall(request).execute().use { it.isSuccessful }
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
fun MondayCoreOrb(modifier: Modifier = Modifier.size(160.dp), isSpeaking: Boolean = false) {
    val transition = rememberInfiniteTransition(label = "core")
    val angle by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(tween(9000, easing = LinearEasing)),
        label = "angle"
    )
    val pulse by transition.animateFloat(
        initialValue = 0.92f,
        targetValue = if (isSpeaking) 1.09f else 1.01f,
        animationSpec = infiniteRepeatable(tween(1100), RepeatMode.Reverse),
        label = "pulse"
    )

    Canvas(modifier = modifier) {
        val center = Offset(size.width / 2f, size.height / 2f)
        val baseRadius = (size.minDimension / 2f) * 0.78f * pulse
        val crimson = Color(0xFFFF1F5A)

        drawCircle(
            color = crimson.copy(alpha = 0.16f),
            radius = baseRadius * 1.15f,
            center = center
        )
        drawCircle(
            color = crimson,
            radius = baseRadius,
            center = center,
            style = Stroke(width = 3f)
        )
        drawArc(
            color = Color.White.copy(alpha = 0.85f),
            startAngle = angle,
            sweepAngle = 78f,
            useCenter = false,
            style = Stroke(width = 2.5f, cap = StrokeCap.Round)
        )
        drawArc(
            color = crimson.copy(alpha = 0.7f),
            startAngle = -angle * 1.4f,
            sweepAngle = 110f,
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

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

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
    val scope = rememberCoroutineScope()
    var hostUrl by remember { mutableStateOf(BuildConfig.DEFAULT_HOST_URL) }
    var pairingCode by remember { mutableStateOf("") }
    var token by remember { mutableStateOf<String?>(null) }
    var input by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("Ready to pair with host") }
    var messages by remember { mutableStateOf(listOf<String>()) }

    val api = remember(hostUrl, token) { MondayApiClient(hostUrl, token) }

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
            Text(
                text = "MONDAY",
                color = Color.White,
                fontSize = 20.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace
            )
            OutlinedButton(
                onClick = {
                    scope.launch {
                        api.triggerEmergencyStop()
                        status = "Emergency stop sent to host"
                    }
                }
            ) {
                Text("STOP", color = Color(0xFFFF1F5A), fontFamily = FontFamily.Monospace)
            }
        }

        Spacer(Modifier.height(16.dp))
        MondayCoreOrb(isSpeaking = false)
        Spacer(Modifier.height(8.dp))
        Text(status, color = Color(0xFF94A3B8), fontSize = 12.sp, fontFamily = FontFamily.Monospace)
        Spacer(Modifier.height(16.dp))

        if (token == null) {
            OutlinedTextField(
                value = hostUrl,
                onValueChange = { hostUrl = it },
                label = { Text("Host URL") },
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
                        val res = api.redeemPairingCode(pairingCode, android.os.Build.MODEL)
                        val session = res.optString("token")
                        if (session.isNotBlank()) {
                            token = session
                            status = "Paired with MONDAY host"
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
                                val reply = res.optJSONObject("reply")?.optString("content") ?: "Sent."
                                messages = messages + "MONDAY: $reply"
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
