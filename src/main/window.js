import { BrowserWindow, shell } from 'electron'
import fs from 'node:fs'

export const APP_TITLE = 'dsh-web-desktop-base'

export function createMainWindow(paths, { onOpenExternal } = {}) {
  const hasIcon = paths.logoPath && fs.existsSync(paths.logoPath)
  const isMac = process.platform === 'darwin'
  const isWin = process.platform === 'win32'
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: APP_TITLE,
    ...(hasIcon ? { icon: paths.logoPath } : {}),
    backgroundColor: '#f6f8fb',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 14, y: 14 },
        }
      : isWin
        ? {
            titleBarStyle: 'hidden',
            titleBarOverlay: {
              color: '#00000000',
              symbolColor: '#20304a',
              height: 36,
            },
          }
        : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // The built-in open-browser plugin creates a <webview> guest for in-app browsing.
      webviewTag: true,
      preload: paths.preloadMain,
    },
  })

  // Keep the window title branded even after DSH Web updates document.title.
  win.on('page-title-updated', event => {
    event.preventDefault()
    win.setTitle(APP_TITLE)
  })

  win.once('ready-to-show', () => win.show())

  // Hardening for the plugin-created <webview>: no Node, no preload, sandboxed guest.
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    const src = String(params.src || '')
    if (src && !/^https?:\/\//i.test(src) && src !== 'about:blank') {
      event.preventDefault()
    }
  })

  // dsh UI may contain external links; keep them out of the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      if (onOpenExternal) onOpenExternal(url)
      else shell.openExternal(url).catch(() => {})
    }
    return { action: 'deny' }
  })

  return win
}
