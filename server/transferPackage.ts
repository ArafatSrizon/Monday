import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { generateAndroidProjectZip } from './androidTemplate.js';

const ROOT_FILES = [
  '.env.example',
  '.gitignore',
  'bun.lock',
  'index.html',
  'metadata.json',
  'package.json',
  'server.ts',
  'tsconfig.json',
  'vite.config.ts',
];

const INCLUDE_DIRS = [
  'desktop',
  'server',
  'shared',
  'src',
];

// Hard security denylist — never exported even if accidentally placed inside an included directory.
const FORBIDDEN_PATTERNS: RegExp[] = [
  /(^|\/)\.env($|\.(?!example$))/i,
  /(^|\/)firebase-applet-config\.json$/i,
  /(^|\/)data(\/|$)/i,
  /(^|\/)node_modules(\/|$)/i,
  /(^|\/)dist(-server)?(\/|$)/i,
  /(^|\/)\.git(\/|$)/i,
  /(^|\/)\.aistudio(\/|$)/i,
  /\.(log|pem|key|p12|pfx|keystore|sqlite|sqlite3|db)$/i,
  /credentials/i,
  /service[-_]?account/i,
];

function isForbidden(relPosix: string): boolean {
  return FORBIDDEN_PATTERNS.some((re) => re.test(relPosix));
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function walkDirSafe(baseDir: string, currentDir: string, out: string[]): void {
  if (!fs.existsSync(currentDir)) return;
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const abs = path.join(currentDir, entry.name);
    const relPosix = path.relative(baseDir, abs).split(path.sep).join('/');
    if (isForbidden(relPosix)) continue;
    if (entry.isDirectory()) {
      walkDirSafe(baseDir, abs, out);
    } else if (entry.isFile()) {
      out.push(relPosix);
    }
  }
}

export const TRANSFER_MANIFEST_MD = `# MONDAY Safe Transfer Manifest

Generated for incremental transfer into an existing \`F:\\MONDAY\` repository.
**Do NOT overwrite or delete existing \`data/\`, \`.env\`, credentials, or personal files.**

## Added Files
- \`server/voiceEngine.ts\` — Modular Voice Core (\`TtsProvider\` interface, \`Kore\` baseline original feminine voice identity, 9-context emotional delivery, English / Bangla / mixed-script detection & segmentation)
- \`server/auth.ts\` — Scrypt owner password hashing, memory-only session token helpers, role/device isolation
- \`server/safety.ts\` — Windows-safe \`realpathSync\` file confinement, Level 0–3 permission evaluator, cross-platform allowlist commands, SHA-256 tamper-evident audit hash chain
- \`server/androidTemplate.ts\` — Generator for native Kotlin + Jetpack Compose Android companion archive (updated with \`EncryptedSharedPreferences\`, first-frame WS auth, language/speed/interrupt controls, and PCM waveform orb reactivity)
- \`server/transferPackage.ts\` — Secret-free transfer packager with hard denylist and SHA-256 manifest generation
- \`src/lib/audioAnalyzer.ts\` — Real Web Audio API \`AnalyserNode\` extractor (RMS, peak, bass/mid/treble, spectral centroid, radial FFT bins)
- \`src/lib/localWakeWord.ts\` — Privacy-first local browser wake-word ("MONDAY") controller (cooldown debounce, mute/speaking pause, zero server/cloud streaming) and audio device enumerator
- \`src/lib/gmailAuth.ts\` — Client-side Firebase Google OAuth with all 14 Gmail scopes (in-memory token only)
- \`src/lib/gmailApi.ts\` — Live Gmail REST API v1 client (DOM-stripped safe rendering, CRLF header guards, typed 401 handling)
- \`src/components/AuthGate.tsx\` — First-run owner setup / sign-in gate with calm session-expiration notice banner
- \`src/components/GmailPanel.tsx\` — Live Gmail slide-over drawer with explicit confirmation modals before Send / Trash / Delete Permanently
- \`desktop/package.json\` — Standalone Electron Windows 11 Pro host manifest (root \`package.json\` remains free of Electron deps)
- \`desktop/main.js\` — Single-instance desktop window, system tray, minimize-to-tray background mode, Windows startup toggle, local host lifecycle
- \`desktop/preload.js\` — Minimal read-only \`contextBridge\`
- \`desktop/README_WINDOWS_BUILD.md\` — Windows 11 Pro build & offline \`TtsProvider\` notes
- \`android-export/monday-android-companion.zip\` — Pre-generated native Kotlin + Jetpack Compose Android companion source archive

## Modified Files
- \`shared/types.ts\` — Added \`LanguagePreference\`, \`ListeningMode\`, \`EmotionContext\`, \`VoiceSettings\`, \`AudioMetrics\`, epistemic memory fields, and auth/session types
- \`server/defaultData.ts\` — Added default \`voiceSettings\` while keeping existing schemas backward-compatible
- \`server.ts\` — Hardened auth/RBAC/first-frame WS, silent close (code 4000) on token rotation, \`Voice Core\` routing on \`POST /api/tts\` (with optional per-request \`languagePreference\`), automatic free-tier fallback (\`gemini-helium\` -> \`gemini-3.5-flash-lite\`) with cooldown tracking, and owner-only \`GET /api/project/export\`
- \`src/components/MondayCore.tsx\` — Exact approved visual identity preserved; rings, halo, glow, radial FFT tick ring, and particles now driven by live Web Audio API \`AudioMetrics\` with \`interrupted\` and \`error\` states
- \`src/components/DesktopPanels.tsx\` — Config drawer upgraded to single-identity Voice Core controls (language, speed, volume, mic/speaker selection, listening mode, local wake-word, interruption); Android tab includes safe transfer archive download
- \`src/App.tsx\` — Replaced synthetic speaking envelope with persistent \`HTMLAudioElement\` -> \`MediaElementAudioSourceNode\` -> \`AnalyserNode\`, wired Voice Core & local wake-word, added Gmail drawer, separated auth notices from \`[MONDAY Voice Error]\`, and guarded stale WebSocket handlers by socket identity
- \`package.json\` / \`bun.lock\` — Updated dependency manifest and lockfile (includes \`firebase\`, \`jszip\`, \`ws\`)
- \`.env.example\` — Added optional \`MONDAY_OWNER_PASSCODE=\` placeholder (no secrets)

## Deleted Files
- None (no existing files, data, or features were removed)

## Explicitly Excluded (Security & Data Preservation)
- \`.env\` and any \`.env.*\` files (except \`.env.example\`)
- \`firebase-applet-config.json\` (owner-specific Firebase/OAuth web config — keep your existing file in \`F:\\MONDAY\`)
- \`data/\` (all existing user state, owner hash, sessions, memories, conversations, reports, activity logs, backups)
- \`node_modules/\`, \`dist/\`, \`dist-server/\`, \`.git/\`, \`.aistudio/\`
- \`*.log\`, \`*.pem\`, \`*.key\`, \`*.sqlite*\`, credentials, and private/personal files

## Build Honesty Notice
- Windows \`.exe\` installers and Android \`.apk\` binaries were **NOT** compiled in this Linux web sandbox.
- Build and hardware-test both natively on your Windows 11 Pro PC / Android Studio using the included instructions.
`;

export const DEPLOYMENT_INSTRUCTIONS_MD = `# Safe Deployment Instructions for \`F:\\MONDAY\` (Windows 11 Pro)

> **CRITICAL:** Do NOT delete or overwrite \`F:\\MONDAY\\data\\\`, \`F:\\MONDAY\\.env\`, \`F:\\MONDAY\\firebase-applet-config.json\`, or any personal/user files.

## Step 1 — Back Up Existing \`F:\\MONDAY\` First (PowerShell)
\`\`\`powershell
$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
$backupDir = "F:\\MONDAY_BACKUP_$stamp"
Copy-Item -Path "F:\\MONDAY" -Destination $backupDir -Recurse -Force
Write-Host "Backup saved to $backupDir"
\`\`\`

## Step 2 — Verify Archive SHA-256 Checksum
Compare the output below against the SHA-256 shown when downloading the archive:
\`\`\`powershell
Get-FileHash -Path ".\\monday-safe-transfer.zip" -Algorithm SHA256
\`\`\`

## Step 3 — Extract to a Staging Folder & Merge Safely (Preserving User Data)
\`\`\`powershell
$stage = "F:\\MONDAY_STAGE"
Expand-Archive -Path ".\\monday-safe-transfer.zip" -DestinationPath $stage -Force

# Verify inner file checksums
Get-Content "$stage\\SHA256SUMS.txt" | ForEach-Object {
  $parts = $_ -split "  ", 2
  $expected = $parts[0]
  $rel = $parts[1] -replace "/", "\\"
  $actual = (Get-FileHash "$stage\\$rel" -Algorithm SHA256).Hash.ToLower()
  if ($actual -ne $expected) { throw "Checksum mismatch: $rel" }
}
Write-Host "All inner SHA-256 checksums verified."

# Copy code directories ONLY — never touch data\\, .env, or firebase-applet-config.json
robocopy "$stage\\server"  "F:\\MONDAY\\server"  /E /XO
robocopy "$stage\\shared"  "F:\\MONDAY\\shared"  /E /XO
robocopy "$stage\\src"     "F:\\MONDAY\\src"     /E /XO
robocopy "$stage\\desktop" "F:\\MONDAY\\desktop" /E /XO

# Copy updated root source/manifests (NOT .env, NOT firebase-applet-config.json, NOT data\\)
foreach ($f in @("server.ts","package.json","bun.lock","tsconfig.json","vite.config.ts","index.html","metadata.json",".gitignore",".env.example")) {
  if (Test-Path "$stage\\$f") { Copy-Item "$stage\\$f" "F:\\MONDAY\\$f" -Force }
}
\`\`\`

## Step 4 — Preserve Secrets & Local Config
1. Keep your existing \`F:\\MONDAY\\.env\` (ensure \`GEMINI_API_KEY\` is set locally; never commit it).
2. Keep or create your own \`F:\\MONDAY\\firebase-applet-config.json\` (required if you use the Gmail drawer; excluded from this transfer zip so no project config/keys are bundled).
3. Keep your existing \`F:\\MONDAY\\data\\\` directory intact. New fields (\`config.voiceSettings\`, memory epistemic fields) migrate backward-compatibly in \`server.ts\` on startup without resetting user data.

## Step 5 — Install Dependencies & Verify Build
\`\`\`powershell
cd F:\\MONDAY
npm install
npm run lint
npm run build
\`\`\`

## Step 6 — Run Standalone Windows Desktop Host (Optional)
Windows \`.exe\` installers are **NOT** pre-built in this archive. To run or build on Windows 11 Pro:
\`\`\`powershell
cd F:\\MONDAY\\desktop
npm install
npm start          # launches standalone window + tray icon
npm run dist:win   # optional NSIS installer & portable .exe in desktop\\dist\\
\`\`\`

## Step 7 — Build Android Companion APK (Optional)
Android \`.apk\` binaries are **NOT** pre-built in this archive.
1. Unzip \`$stage\\android-export\\monday-android-companion.zip\`.
2. Open the extracted folder in Android Studio.
3. Run \`./gradlew assembleDebug\` (or **Build -> Build APK(s)**) and install onto your phone.

## Step 8 — Local Offline TTS (Optional, Zero-Cost)
To run voice synthesis completely offline on Windows 11 Pro, implement a local provider conforming to \`TtsProvider\` in \`server/voiceEngine.ts\` (e.g., Piper, Kokoro, or Windows SAPI) and benchmark English/Bangla pronunciation on your hardware.
`;

export interface TransferPackageResult {
  buffer: Buffer;
  filename: string;
  sha256: string;
  fileCount: number;
  sizeBytes: number;
}

export async function generateSafeTransferPackage(
  repoRoot: string,
  hostUrl: string
): Promise<TransferPackageResult> {
  const zip = new JSZip();
  const relFiles = new Set<string>();

  for (const f of ROOT_FILES) {
    const abs = path.join(repoRoot, f);
    if (!isForbidden(f) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      relFiles.add(f);
    }
  }

  for (const dir of INCLUDE_DIRS) {
    const found: string[] = [];
    walkDirSafe(repoRoot, path.join(repoRoot, dir), found);
    for (const rel of found) {
      relFiles.add(rel);
    }
  }

  const checksumLines: string[] = [];
  const sortedFiles = Array.from(relFiles).sort();

  for (const rel of sortedFiles) {
    const buf = fs.readFileSync(path.join(repoRoot, rel));
    zip.file(rel, buf);
    checksumLines.push(`${sha256Hex(buf)}  ${rel}`);
  }

  // Include generated Android Kotlin + Jetpack Compose companion archive
  const androidZipBuf = await generateAndroidProjectZip(hostUrl);
  const androidRel = 'android-export/monday-android-companion.zip';
  zip.file(androidRel, androidZipBuf);
  checksumLines.push(`${sha256Hex(androidZipBuf)}  ${androidRel}`);

  // Include manifest and deployment guide
  const manifestBuf = Buffer.from(TRANSFER_MANIFEST_MD, 'utf-8');
  zip.file('TRANSFER_MANIFEST.md', manifestBuf);
  checksumLines.push(`${sha256Hex(manifestBuf)}  TRANSFER_MANIFEST.md`);

  const deployBuf = Buffer.from(DEPLOYMENT_INSTRUCTIONS_MD, 'utf-8');
  zip.file('DEPLOYMENT_WINDOWS_F_MONDAY.md', deployBuf);
  checksumLines.push(`${sha256Hex(deployBuf)}  DEPLOYMENT_WINDOWS_F_MONDAY.md`);

  checksumLines.sort((a, b) => a.slice(66).localeCompare(b.slice(66)));
  zip.file('SHA256SUMS.txt', checksumLines.join('\n') + '\n');

  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const sha256 = sha256Hex(buffer);
  const filename = 'monday-safe-transfer.zip';

  return {
    buffer,
    filename,
    sha256,
    fileCount: checksumLines.length + 1,
    sizeBytes: buffer.length,
  };
}
