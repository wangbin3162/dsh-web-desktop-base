const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopShell', {
  isElectron: true,
  getAppInfo: () => ipcRenderer.invoke('shell:app-info'),
  getDesktopUpdateStatus: () => ipcRenderer.invoke('shell:update-get-status'),
  checkDesktopUpdate: () => ipcRenderer.invoke('shell:update-check'),
  downloadDesktopUpdate: () => ipcRenderer.invoke('shell:update-download'),
  installDesktopUpdate: () => ipcRenderer.invoke('shell:update-install'),
  revealDesktopUpdate: () => ipcRenderer.invoke('shell:update-reveal'),
  onDesktopUpdateStatus: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('shell:update-status', listener)
    return () => ipcRenderer.removeListener('shell:update-status', listener)
  },
})
