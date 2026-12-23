const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopShell', {
  isElectron: true,
  getAppInfo: () => ipcRenderer.invoke('shell:app-info'),
})
