import { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, session, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { resolvePaths } from './paths.js'
import { ensureProfile, readBrandSettings, writeBrandSettings } from './profile.js'
import { startDshHost, stopDshHost, stopDshHostAsync } from './host.js'
import { createDesktopUpdater } from './updater.js'
import { createMainWindow, APP_TITLE } from './window.js'

app.setName(APP_TITLE)

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  let paths
  let mainWindow = null
  let tray = null
  let host = null
  let hostUrl = null
  let desktopUpdater = null
  let restarting = false
  let restartingPromise = null
  let quitting = false

  function log(message) {
    const line = `[main] ${message}`
    console.log(line)
    try {
      if (!paths) return
      fs.mkdirSync(paths.logDir, { recursive: true })
      fs.appendFileSync(path.join(paths.logDir, 'main.log'), `[${new Date().toISOString()}] ${line}\n`)
    } catch {}
  }

  function showMainWindow() {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
      return
    }
    if (hostUrl) {
      mainWindow = createMainWindow(paths, {
        shouldHideOnClose: () => !quitting,
      })
      mainWindow.on('closed', () => { mainWindow = null })
      mainWindow.loadURL(hostUrl)
    }
  }

  function buildEditSubmenu() {
    return [
      { role: 'undo', label: '撤销' },
      { role: 'redo', label: '重做' },
      { type: 'separator' },
      { role: 'cut', label: '剪切' },
      { role: 'copy', label: '复制' },
      { role: 'paste', label: '粘贴' },
      { role: 'selectAll', label: '全选' },
    ]
  }

  function buildAppSubmenu() {
    return [
      { role: 'reload', label: '刷新界面' },
      { role: 'toggleDevTools', label: '开发者工具' },
      { type: 'separator' },
      { role: 'resetZoom', label: '实际大小' },
      { role: 'zoomIn', label: '放大' },
      { role: 'zoomOut', label: '缩小' },
      { type: 'separator' },
      { role: 'togglefullscreen', label: '切换全屏' },
      { type: 'separator' },
      { role: 'minimize', label: '最小化' },
      {
        label: '隐藏到托盘',
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide()
        },
      },
      { type: 'separator' },
      {
        label: `退出 ${APP_TITLE}`,
        click: () => {
          quitting = true
          app.quit()
        },
      },
    ]
  }

  function setupMenu() {
    const isMac = process.platform === 'darwin'
    if (!isMac) {
      // On Windows/Linux, hide the native menu bar so the custom top caption row owns 应用 / 编辑.
      Menu.setApplicationMenu(null)
      return
    }
    const template = [
      {
        label: app.name,
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      {
        label: '编辑',
        submenu: buildEditSubmenu(),
      },
      {
        label: '视图',
        submenu: [
          { role: 'reload', label: '刷新界面' },
          { role: 'toggleDevTools', label: '开发者工具' },
          { type: 'separator' },
          { role: 'resetZoom', label: '实际大小' },
          { role: 'zoomIn', label: '放大' },
          { role: 'zoomOut', label: '缩小' },
          { type: 'separator' },
          { role: 'togglefullscreen', label: '切换全屏' },
        ],
      },
      {
        label: '窗口',
        submenu: [
          { role: 'minimize', label: '最小化' },
          { role: 'zoom', label: '缩放' },
          { role: 'close', label: '关闭' },
        ],
      },
    ]
    Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  }

  function setupTray() {
    if (tray) return
    if (!paths?.logoPath || !fs.existsSync(paths.logoPath)) {
      log(`tray skipped: logo not found at ${paths?.logoPath}`)
      return
    }
    const isMac = process.platform === 'darwin'
    const iconSize = isMac ? 18 : 16
    const trayIcon = nativeImage.createFromPath(paths.logoPath).resize({
      width: iconSize,
      height: iconSize,
      quality: 'best',
    })
    tray = new Tray(trayIcon)
    tray.setToolTip(APP_TITLE)
    const contextMenu = Menu.buildFromTemplate([
      {
        label: `打开 ${APP_TITLE}`,
        click: () => showMainWindow(),
      },
      { type: 'separator' },
      {
        label: `退出 ${APP_TITLE}`,
        click: () => {
          quitting = true
          app.quit()
        },
      },
    ])
    tray.setContextMenu(contextMenu)
    if (!isMac) {
      tray.on('click', () => showMainWindow())
    }
  }

  function registerIpc() {
    ipcMain.handle('shell:app-info', () => ({
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      packaged: app.isPackaged,
    }))
    ipcMain.handle('shell:update-get-status', () => desktopUpdater ? desktopUpdater.getStatus() : null)
    ipcMain.handle('shell:update-check', () => desktopUpdater ? desktopUpdater.checkForUpdates({ silent: false }) : null)
    ipcMain.handle('shell:update-download', () => desktopUpdater ? desktopUpdater.downloadUpdate() : null)
    ipcMain.handle('shell:update-install', () => desktopUpdater ? desktopUpdater.quitAndInstall() : { ok: false, reason: 'unavailable' })
    ipcMain.handle('shell:update-reveal', () => desktopUpdater ? desktopUpdater.revealDownload() : { ok: false, reason: 'unavailable' })
    ipcMain.handle('shell:brand-settings-get', () => paths ? readBrandSettings(paths.dshHome) : null)
    ipcMain.handle('shell:brand-settings-set', (_event, patch) => {
      if (!paths) return null
      return writeBrandSettings(paths.dshHome, patch)
    })
    ipcMain.handle('shell:restart-host', () => restartHost())
    ipcMain.handle('shell:popup-menu', (_event, menuKey, coords) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      let submenu = null
      if (menuKey === 'app') submenu = buildAppSubmenu()
      else if (menuKey === 'edit') submenu = buildEditSubmenu()
      if (!submenu) return
      const menu = Menu.buildFromTemplate(submenu)
      const options = { window: mainWindow }
      if (coords && Number.isFinite(coords.x) && Number.isFinite(coords.y)) {
        options.x = Math.round(coords.x)
        options.y = Math.round(coords.y)
      }
      menu.popup(options)
    })
    ipcMain.handle('shell:titlebar-overlay-set', (_event, overlay) => {
      if (process.platform !== 'win32') return
      if (!mainWindow || mainWindow.isDestroyed() || typeof mainWindow.setTitleBarOverlay !== 'function') return
      const color = typeof overlay?.color === 'string' && overlay.color.trim() ? overlay.color.trim() : null
      const symbolColor = typeof overlay?.symbolColor === 'string' && overlay.symbolColor.trim() ? overlay.symbolColor.trim() : null
      if (!color && !symbolColor) return
      try {
        mainWindow.setTitleBarOverlay({
          ...(color ? { color } : {}),
          ...(symbolColor ? { symbolColor } : {}),
        })
      } catch {}
    })
  }

  async function startHost() {
    const profile = ensureProfile({
      dshHome: paths.dshHome,
      profileName: paths.profileName,
      pluginDir: paths.pluginDir,
      brandPluginDir: paths.brandPluginDir,
      log,
    })
    log(`profile ready at ${profile.profileDir}`)

    const started = await startDshHost({
      nodeBin: paths.nodeBin,
      dshBin: paths.dshBin,
      dshHome: paths.dshHome,
      profile: paths.profileName,
      patchFiles: profile.patchFiles,
      useElectronAsNode: paths.useElectronAsNode,
      cwd: paths.projectRoot,
      logDir: paths.logDir,
      log,
    })
    started.child.once('exit', (code, signal) => {
      if (quitting || restarting) return
      if (host && host.child !== started.child) return
      log(`DSH Host exited unexpectedly (code=${code}, signal=${signal})`)
      host = null
      if (mainWindow && !mainWindow.isDestroyed()) {
        dialog.showErrorBox('工作台已停止', `DSH Host 已退出（code=${code}, signal=${signal}）。请查看日志：${paths.logDir}`)
      }
    })
    host = started
    hostUrl = started.url
    return started
  }

  function restartHost() {
    if (restartingPromise) return restartingPromise
    restartingPromise = (async () => {
      restarting = true
      const splashPath = path.join(paths.rendererDir, 'splash.html')
      try {
        if (mainWindow && !mainWindow.isDestroyed() && fs.existsSync(splashPath)) {
          await mainWindow.loadFile(splashPath).catch(() => {})
        }
        if (host) {
          const oldChild = host.child
          host = null
          await stopDshHostAsync(oldChild, log)
        }
        const started = await startHost()
        if (mainWindow && !mainWindow.isDestroyed()) {
          await mainWindow.loadURL(started.url)
        }
        return { ok: true }
      } catch (error) {
        log(`restartHost failed: ${error && error.stack ? error.stack : error}`)
        return { ok: false, error: error?.message || String(error) }
      } finally {
        restarting = false
        restartingPromise = null
      }
    })()
    return restartingPromise
  }


  async function boot() {
    paths = resolvePaths()
    fs.mkdirSync(paths.logDir, { recursive: true })
    fs.mkdirSync(paths.dshHome, { recursive: true })
    log(`boot dev=${!app.isPackaged} projectRoot=${paths.projectRoot}`)
    log(`dshHome=${paths.dshHome} profile=${paths.profileName} node=${paths.nodeBin}`)

    if (process.platform === 'darwin' && paths.logoPath && fs.existsSync(paths.logoPath)) {
      try { app.dock.setIcon(paths.logoPath) } catch {}
    }

    setupMenu()
    setupTray()
    registerIpc()
    desktopUpdater = createDesktopUpdater({
      app,
      shell,
      getMainWindow: () => mainWindow,
      log,
    })
    desktopUpdater.startAutoCheck()
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(new Set(['clipboard-read', 'clipboard-write', 'notifications']).has(permission))
    })

    mainWindow = createMainWindow(paths, {
      shouldHideOnClose: () => !quitting,
    })
    const splashPath = path.join(paths.rendererDir, 'splash.html')
    if (fs.existsSync(splashPath)) await mainWindow.loadFile(splashPath)
    mainWindow.show()
    mainWindow.on('closed', () => { mainWindow = null })

    try {
      await startHost()
      await mainWindow.loadURL(hostUrl)
      log('loaded DSH Web UI')
      if (process.env.DSH_DESKTOP_SMOKE === '1') await runSmokeTest()
    } catch (error) {
      log(`boot failed: ${error && error.stack ? error.stack : error}`)
      dialog.showErrorBox('无法启动工作台', `${error && error.message ? error.message : String(error)}\n\n日志目录：${paths.logDir}`)
      quitting = true
      app.quit()
    }
  }

  async function runSmokeTest() {
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
    try {
      await delay(2500)
      const initial = await mainWindow.webContents.executeJavaScript(`(() => {
        const navButton = document.querySelector('nav button[aria-label="打开浏览器"]')
        const newSession = Array.from(document.querySelectorAll('button')).find(el => (el.textContent || '').includes('新会话'))
        const rect = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left) } }
        return {
          buttonFound: Boolean(navButton),
          buttonText: navButton ? (navButton.textContent || '').trim() : '',
          buttonRect: rect(navButton),
          newSessionRect: rect(newSession),
          inSidebarNav: Boolean(navButton && navButton.closest('nav')),
        }
      })()`)
      console.log('SMOKE_SIDEBAR_BUTTON=' + JSON.stringify(initial))
      const clicked = await mainWindow.webContents.executeJavaScript(`(() => {
        const btn = document.querySelector('nav button[aria-label="打开浏览器"]')
        if (!btn) return false
        btn.click()
        return true
      })()`)
      await delay(2600)
      const panel = await mainWindow.webContents.executeJavaScript(`(() => {
        const root = document.querySelector('[data-open-browser-panel]')
        const view = document.querySelector('[data-open-browser-view]')
        const address = document.querySelector('[data-open-browser-address]')
        return {
          panelMounted: Boolean(root),
          hasView: Boolean(view),
          viewTag: view ? view.tagName.toLowerCase() : null,
          viewSrc: view ? (view.src || view.getAttribute('src') || '') : '',
          address: address ? address.value : '',
        }
      })()`)
      console.log('SMOKE_INTERNAL_PANEL=' + JSON.stringify(panel))
      const windowCount = BrowserWindow.getAllWindows().length
      console.log('SMOKE_WINDOW_COUNT=' + windowCount)
      const belowNewSession = Boolean(initial.buttonRect && initial.newSessionRect && initial.buttonRect.top > initial.newSessionRect.top)
      const pass = Boolean(clicked && initial.buttonFound && initial.inSidebarNav && belowNewSession && panel.panelMounted && panel.hasView && windowCount === 1)
      console.log('SMOKE_RESULT=' + (pass ? 'PASS' : 'FAIL'))
    } catch (error) {
      console.log('SMOKE_ERROR=' + (error && error.stack ? error.stack : error))
      console.log('SMOKE_RESULT=FAIL')
    } finally {
      quitting = true
      if (host) stopDshHost(host.child, log)
      setTimeout(() => app.quit(), 300)
    }
  }

  app.on('second-instance', () => {
    showMainWindow()
  })

  app.whenReady().then(boot).catch(error => {
    console.error(error)
    app.quit()
  })

  app.on('activate', () => {
    showMainWindow()
  })

  app.on('window-all-closed', () => {
    if (quitting || (process.platform !== 'darwin' && !tray)) {
      app.quit()
    }
  })

  app.on('before-quit', () => {
    quitting = true
    if (tray) {
      tray.destroy()
      tray = null
    }
    if (desktopUpdater) {
      desktopUpdater.dispose()
      desktopUpdater = null
    }
    if (host) {
      stopDshHost(host.child, log)
      host = null
    }
  })
}
