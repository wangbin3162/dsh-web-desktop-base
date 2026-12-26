const { contextBridge, ipcRenderer } = require('electron')

const plugins = {
  getStatus: () => ipcRenderer.invoke('plugins:get-status'),
  check: () => ipcRenderer.invoke('plugins:check'),
  install: (id) => ipcRenderer.invoke('plugins:install', id),
  installAll: () => ipcRenderer.invoke('plugins:install-all'),
  syncEnabledState: (id, enabled) => ipcRenderer.invoke('plugins:set-enabled-state', id, enabled),
  restartHost: () => ipcRenderer.invoke('plugins:restart-host'),
  onStatusChange: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, status) => callback(status)
    ipcRenderer.on('plugins:status-changed', listener)
    return () => ipcRenderer.removeListener('plugins:status-changed', listener)
  },
}

if (typeof __extendDesktopShell === 'function') {
  __extendDesktopShell({ plugins })
} else {
  contextBridge.exposeInMainWorld('desktopShell', { plugins })
}
