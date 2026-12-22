const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mondayDesktop', {
  isDesktopHost: true,
  platform: process.platform,
  electronVersion: process.versions.electron || '',
  openExternalUrl: (url) => ipcRenderer.invoke('monday:open-external', String(url || '')),
  openAllowedApp: (appName) => ipcRenderer.invoke('monday:open-app', String(appName || '')),
  getAllowedApps: () => ipcRenderer.invoke('monday:allowed-apps'),
});
