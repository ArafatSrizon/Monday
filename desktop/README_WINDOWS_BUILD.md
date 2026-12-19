# MONDAY Windows 11 Pro Desktop Host

This standalone desktop wrapper launches MONDAY as its own independent Windows window (not a browser tab) with:

- Single-instance lock
- Dedicated dark obsidian window (`#030306`)
- System tray icon (`Show MONDAY`, `Open on Startup (Windows)`, `Quit MONDAY`)
- Background operation (closing the window minimizes to the system tray)
- Automatic startup/shutdown of the local MONDAY Node host on `http://127.0.0.1:3000`
- No external paid services required

## Build / Run on Your Windows PC (`F:\MONDAY`)

1. Copy the `desktop/` folder into `F:\MONDAY\desktop\`.
2. Ensure Node.js 20+ is installed on Windows 11 Pro.
3. Build the web app at the repo root:
   ```powershell
   cd F:\MONDAY
   npm install
   npm run build
   ```
4. Install Electron host dependencies inside `desktop/` (keeps root `package.json` untouched):
   ```powershell
   cd F:\MONDAY\desktop
   npm install
   ```
5. Launch MONDAY as a standalone desktop window:
   ```powershell
   npm start
   ```
6. Optional: build a Windows installer (`.exe`) and portable executable:
   ```powershell
   npm run dist:win
   ```
   Output files will be written to `F:\MONDAY\desktop\dist\`.

## Swapping in Local Offline TTS (Zero-Cost)

The server exposes a swappable `TtsProvider` interface in `server/voiceEngine.ts`. Inside this cloud sandbox, MONDAY uses the configured Gemini TTS provider (`Kore` baseline feminine identity). On your Windows 11 Pro PC, you can implement an offline provider conforming to `TtsProvider` (for example Piper, Kokoro, or Windows SAPI) to run locally without cloud audio latency or quotas.

> **Honest Build Note:** Windows `.exe` compilation, local GPU/CPU TTS benchmarking, and Bangla-English pronunciation hardware tests cannot be executed from this Linux web sandbox and must be run on your Windows 11 Pro PC.
