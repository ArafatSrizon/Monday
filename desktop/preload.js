const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('mondayDesktop', {
  isDesktopHost: true,
  platform: process.platform,
  electronVersion: process.versions.electron || '',
});
