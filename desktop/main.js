const { app, BrowserWindow, Menu, Tray, nativeImage, shell } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);
const APP_URL = `http://${HOST}:${PORT}`;

let mainWindow = null;
let tray = null;
let serverProcess = null;
let isQuitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

function waitForServer(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const ping = () => {
      const req = http.get(`${APP_URL}/api/auth/status`, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() > deadline) {
          reject(new Error('MONDAY local host did not respond in time.'));
        } else {
          setTimeout(ping, 350);
        }
      });
      req.setTimeout(1500, () => req.destroy());
    };
    ping();
  });
}

function startLocalHost() {
  const repoRoot = path.resolve(__dirname, '..');
  const distEntry = path.join(repoRoot, 'dist', 'server.js');
  const tsEntry = path.join(repoRoot, 'server.ts');

  // Prefer compiled server when present, otherwise run tsx dev entry
  const fs = require('node:fs');
  const useCompiled = fs.existsSync(distEntry);
  const cmd = process.platform === 'win32' ? (useCompiled ? 'node.exe' : 'npx.cmd') : (useCompiled ? 'node' : 'npx');
  const args = useCompiled ? [distEntry] : ['tsx', tsEntry];

  serverProcess = spawn(cmd, args, {
    cwd: repoRoot,
    env: {
      ...process.env,
      HOST,
      PORT: String(PORT),
      NODE_ENV: useCompiled ? 'production' : 'development',
    },
    stdio: 'ignore',
    windowsHide: true,
  });

  serverProcess.on('exit', () => {
    serverProcess = null;
  });
}

function stopLocalHost() {
  if (!serverProcess) return;
  try {
    serverProcess.kill('SIGTERM');
  } catch {
    // ignore shutdown errors
  }
  serverProcess = null;
}

function createTrayIcon() {
  // Minimal 16x16 obsidian/crimson PNG data URL so no external binary icon is required
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">' +
    '<rect width="16" height="16" rx="8" fill="#030306"/>' +
    '<circle cx="8" cy="8" r="5" fill="none" stroke="#ff1f5a" stroke-width="2"/>' +
    '<circle cx="8" cy="8" r="2" fill="#ffffff"/>' +
    '</svg>';
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
}

function buildTrayMenu() {
  const loginSettings = app.getLoginItemSettings();
  return Menu.buildFromTemplate([
    {
      label: 'Show MONDAY',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Open on Startup (Windows)',
      type: 'checkbox',
      checked: Boolean(loginSettings.openAtLogin),
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked });
      },
    },
    { type: 'separator' },
    {
      label: 'Quit MONDAY',
      click: () => {
        isQuitting = true;
        stopLocalHost();
        app.quit();
      },
    },
  ]);
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    backgroundColor: '#030306',
    title: 'MONDAY',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  await mainWindow.loadURL(APP_URL);
}

app.whenReady().then(async () => {
  startLocalHost();
  try {
    await waitForServer();
  } catch {
    // Allow window creation so user sees connection state if host was already managed externally
  }

  tray = new Tray(createTrayIcon());
  tray.setToolTip('MONDAY — Personal AI Host');
  tray.setContextMenu(buildTrayMenu());
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  await createWindow();
});

app.on('before-quit', () => {
  isQuitting = true;
  stopLocalHost();
});

app.on('window-all-closed', () => {
  // Keep running in system tray on Windows until Quit MONDAY is clicked
});
