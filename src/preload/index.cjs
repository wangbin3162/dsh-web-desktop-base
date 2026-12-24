const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopShell', {
  isElectron: true,
  platform: process.platform,
  titleBarHeight: 36,
  getAppInfo: () => ipcRenderer.invoke('shell:app-info'),
  restartHost: () => ipcRenderer.invoke('shell:restart-host'),
  getDesktopUpdateStatus: () => ipcRenderer.invoke('shell:update-get-status'),
  checkDesktopUpdate: () => ipcRenderer.invoke('shell:update-check'),
  downloadDesktopUpdate: () => ipcRenderer.invoke('shell:update-download'),
  installDesktopUpdate: () => ipcRenderer.invoke('shell:update-install'),
  revealDesktopUpdate: () => ipcRenderer.invoke('shell:update-reveal'),
  getBrandSettings: () => ipcRenderer.invoke('shell:brand-settings-get'),
  setBrandSettings: (patch) => ipcRenderer.invoke('shell:brand-settings-set', patch),
  popupMenu: (menuKey, coords) => ipcRenderer.invoke('shell:popup-menu', menuKey, coords),
  setTitleBarOverlay: (overlay) => ipcRenderer.invoke('shell:titlebar-overlay-set', overlay),
  onFullscreenChange: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, isFullscreen) => callback(Boolean(isFullscreen))
    ipcRenderer.on('shell:fullscreen-change', listener)
    return () => ipcRenderer.removeListener('shell:fullscreen-change', listener)
  },
  onDesktopUpdateStatus: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('shell:update-status', listener)
    return () => ipcRenderer.removeListener('shell:update-status', listener)
  },
})
