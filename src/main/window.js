import { BrowserWindow, shell } from 'electron'
import fs from 'node:fs'

export const APP_TITLE = 'dsh-web-desktop-base'
export const WINDOWS_TITLEBAR_HEIGHT = 36

export function createMainWindow(paths, { onOpenExternal, shouldHideOnClose, browserBridge, windowHooks = [] } = {}) {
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
              color: '#f5f6f8',
              symbolColor: '#1f2937',
              height: WINDOWS_TITLEBAR_HEIGHT,
            },
            autoHideMenuBar: true,
          }
        : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: true,
      preload: paths.preloadMain,
    },
  })

  if (isWin) {
    win.setMenuBarVisibility(false)
  }

  // Keep the window title branded even after DSH Web updates document.title.
  win.on('page-title-updated', event => {
    event.preventDefault()
    win.setTitle(APP_TITLE)
  })

  // Sync fullscreen state to the renderer so frameless titlebar offsets collapse properly.
  win.on('enter-full-screen', () => {
    if (!win.isDestroyed()) win.webContents.send('shell:fullscreen-change', true)
  })
  win.on('leave-full-screen', () => {
    if (!win.isDestroyed()) win.webContents.send('shell:fullscreen-change', false)
  })

  // Close button hides to the system tray / menu bar instead of terminating the process.
  win.on('close', event => {
    if (shouldHideOnClose && shouldHideOnClose()) {
      event.preventDefault()
      if (isMac && win.isFullScreen()) {
        win.once('leave-full-screen', () => {
          if (!win.isDestroyed()) win.hide()
        })
        win.setFullScreen(false)
      } else {
        win.hide()
      }
    }
  })

  win.once('ready-to-show', () => win.show())

  // Hardening for plugin/sidebar <webview> guests: managed by core windowHooks / browserBridge when provided.
  const hooks = Array.isArray(windowHooks) ? windowHooks.filter((fn) => typeof fn === 'function') : []
  if (hooks.length > 0) {
    for (const hook of hooks) hook(win)
  } else if (browserBridge) {
    browserBridge.attachOwner(win.webContents)
  } else {
    win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
      delete webPreferences.preload
      webPreferences.nodeIntegration = false
      webPreferences.contextIsolation = true
      webPreferences.sandbox = true
      webPreferences.webSecurity = true
      const src = String(params.src || '')
      if (src && !/^https?:\/\//i.test(src) && src !== 'about:blank') {
        event.preventDefault()
      }
    })
  }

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
