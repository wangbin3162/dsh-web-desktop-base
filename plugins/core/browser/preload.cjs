const { contextBridge, ipcRenderer } = require('electron')

const browserApi = {
  browser: {
    acquire: (workspace) => ipcRenderer.invoke('browser:acquire', workspace),
    release: (lease) => ipcRenderer.invoke('browser:release', lease),
    onOpenRequested: (lease, listener) => {
      if (typeof lease !== 'string' || !lease || typeof listener !== 'function') {
        return () => {}
      }
      const handler = (_event, payload) => {
        if (payload && payload.lease === lease && typeof payload.url === 'string') {
          listener(payload.url)
        }
      }
      ipcRenderer.on('browser:open-requested', handler)
      return () => ipcRenderer.removeListener('browser:open-requested', handler)
    },
  },
}

if (typeof __extendDshDesktop === 'function') {
  __extendDshDesktop(browserApi)
} else {
  contextBridge.exposeInMainWorld('dshDesktop', {
    protocolVersion: 1,
    ...browserApi,
  })
}
