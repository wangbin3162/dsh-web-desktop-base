const { contextBridge, ipcRenderer } = require('electron')

const brandApi = {
  getBrandSettings: () => ipcRenderer.invoke('shell:brand-settings-get'),
  setBrandSettings: (patch) => ipcRenderer.invoke('shell:brand-settings-set', patch),
}

if (typeof __extendDesktopShell === 'function') {
  __extendDesktopShell(brandApi)
} else {
  contextBridge.exposeInMainWorld('desktopShell', brandApi)
}
