import { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, session, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { resolvePaths } from './paths.js'
import { ensureProfile } from './profile.js'
import { startDshHost, stopDshHost, stopDshHostAsync } from './host.js'
import {
  cleanupAllStalePluginDirs,
  computeRollbackTargets,
  discoverBuiltinPlugins,
  loadLastGood,
  markVersionFailed,
  resolveAllActivePlugins,
  saveLastGood,
} from './plugin-manager.js'
import { createDesktopUpdater } from './updater.js'
import { loadCorePlugins } from './core-loader.js'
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
  let builtinPlugins = []
  let activePluginMap = {}
  let desktopUpdater = null
  let coreLoader = null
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
        windowHooks: coreLoader ? coreLoader.collectCoreWindowHooks() : [],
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

  function buildHostEnv() {
    return {
      DSH_DESKTOP_SHELL: '1',
      DSH_DESKTOP_PLUGINS_DIR: paths.pluginsRuntimeDir,
      DSH_DESKTOP_PLUGIN_INDEX_URL: paths.pluginIndexUrl,
      ...(coreLoader ? coreLoader.collectCoreHostEnv() : {}),
    }
  }

  function summarizeActivePlugins(activeMap) {
    return Object.values(activeMap || {}).map((item) => ({
      id: item.id,
      packageName: item.packageName,
      version: item.version,
      builtinVersion: item.builtinVersion,
      source: item.source,
      kind: item.kind,
      required: Boolean(item.required),
    }))
  }

  function formatActivePluginsLog(activeMap) {
    const items = Object.values(activeMap || {})
    if (items.length === 0) return 'none'
    return items.map((item) => `${item.id}@${item.version}[${item.source}]`).join(', ')
  }

  function collectKeepVersions(activeMap) {
    const keepVersions = {}
    for (const [id, item] of Object.entries(activeMap || {})) {
      if (item?.source === 'hot-update' && item.version) {
        keepVersions[id] = item.version
      }
    }
    return keepVersions
  }

  async function startHostWithFallback() {
    let rolledBack = false
    let lastError = null
    builtinPlugins = discoverBuiltinPlugins({
      extensionsDir: paths.pluginsBuiltinRoot.extensions,
      businessDir: paths.pluginsBuiltinRoot.business,
    })
    const lastGood = loadLastGood(paths.pluginsRuntimeDir)
    const maxAttempts = Math.max(5, builtinPlugins.length + 2)

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const activeMap = resolveAllActivePlugins({
        builtins: builtinPlugins,
        pluginsRoot: paths.pluginsRuntimeDir,
        log,
      })
      activePluginMap = activeMap
      const profile = ensureProfile({
        dshHome: paths.dshHome,
        profileName: paths.profileName,
        activePlugins: Object.values(activeMap),
        pluginsRoot: paths.pluginsRuntimeDir,
        brandPluginDir: paths.brandPluginDir,
        corePluginsDir: paths.pluginsBuiltinRoot?.core,
        log,
      })
      log(`profile ready at ${profile.profileDir} (${formatActivePluginsLog(activeMap)})`)

      try {
        const started = await startDshHost({
          nodeBin: paths.nodeBin,
          dshBin: paths.dshBin,
          dshHome: paths.dshHome,
          profile: paths.profileName,
          patchFiles: profile.patchFiles,
          extraEnv: buildHostEnv(),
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
        saveLastGood(paths.pluginsRuntimeDir, activeMap)
        cleanupAllStalePluginDirs({
          builtins: builtinPlugins,
          pluginsRoot: paths.pluginsRuntimeDir,
          keepVersions: collectKeepVersions(activeMap),
          log,
        })
        return { started, activePlugins: activeMap, rolledBack }
      } catch (error) {
        lastError = error
        log(`DSH Host failed to start (${formatActivePluginsLog(activeMap)}): ${error?.message || error}`)
        const targets = computeRollbackTargets({ activeMap, lastGood })
        if (targets.length > 0) {
          for (const target of targets) {
            markVersionFailed(
              paths.pluginsRuntimeDir,
              target.id,
              target.version,
              error?.message || target.reason,
            )
            log(`marked hot-update ${target.id}@${target.version} as failed (${target.reason})`)
          }
          rolledBack = true
          continue
        }
        throw error
      }
    }
    throw lastError || new Error('DSH Host failed to start')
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
        const { activePlugins, rolledBack } = await startHostWithFallback()
        if (mainWindow && !mainWindow.isDestroyed()) {
          await mainWindow.loadURL(hostUrl)
        }
        log(`restarted DSH Host (${formatActivePluginsLog(activePlugins)}) rolledBack=${rolledBack}`)
        return {
          ok: true,
          activePlugins: summarizeActivePlugins(activePlugins),
          rolledBack,
        }
      } catch (error) {
        log(`restartHost failed: ${error && error.stack ? error.stack : error}`)
        return {
          ok: false,
          error: error && error.message ? error.message : String(error),
        }
      } finally {
        restarting = false
        restartingPromise = null
      }
    })()
    return restartingPromise
  }

  function isAuthorizedMainFrame(event) {
    if (!event || !event.sender || !mainWindow || mainWindow.isDestroyed()) return false
    if (event.sender.id !== mainWindow.webContents.id) return false
    if (event.senderFrame && event.sender.mainFrame && event.senderFrame !== event.sender.mainFrame) {
      return false
    }
    return true
  }

  function registerIpc() {
    ipcMain.handle('shell:app-info', () => {
      const summary = summarizeActivePlugins(activePluginMap)
      const primary = summary.find((p) => p.kind === 'business') || summary[0] || null
      return {
        name: app.getName(),
        version: app.getVersion(),
        platform: process.platform,
        packaged: app.isPackaged,
        activePlugins: summary,
        builtinPluginVersion: primary?.builtinVersion || null,
        activePluginVersion: primary?.version || null,
        activePluginSource: primary?.source || null,
      }
    })
    ipcMain.handle('shell:restart-host', () => restartHost())
    ipcMain.handle('shell:update-get-status', () => desktopUpdater ? desktopUpdater.getStatus() : null)
    ipcMain.handle('shell:update-check', () => desktopUpdater ? desktopUpdater.checkForUpdates({ silent: false }) : null)
    ipcMain.handle('shell:update-download', () => desktopUpdater ? desktopUpdater.downloadUpdate() : null)
    ipcMain.handle('shell:update-install', () => desktopUpdater ? desktopUpdater.quitAndInstall() : { ok: false, reason: 'unavailable' })
    ipcMain.handle('shell:update-reveal', () => desktopUpdater ? desktopUpdater.revealDownload() : { ok: false, reason: 'unavailable' })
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
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(new Set(['clipboard-read', 'clipboard-write', 'notifications']).has(permission))
    })

    fs.mkdirSync(paths.pluginsRuntimeDir, { recursive: true })
    builtinPlugins = discoverBuiltinPlugins({
      extensionsDir: paths.pluginsBuiltinRoot.extensions,
      businessDir: paths.pluginsBuiltinRoot.business,
    })
    cleanupAllStalePluginDirs({
      builtins: builtinPlugins,
      pluginsRoot: paths.pluginsRuntimeDir,
      log,
    })

    coreLoader = await loadCorePlugins({
      coreDir: paths.pluginsBuiltinRoot.core,
      required: ['brand', 'browser'],
      log: Object.assign((msg) => log(msg), {
        info: (msg) => log(msg),
        warn: (msg) => log(msg),
        error: (msg) => log(msg),
      }),
      context: {
        ipcMain,
        app,
        paths,
        desktopVersion: app.getVersion(),
        getMainWindow: () => mainWindow,
        restartHost,
        dshHome: paths.dshHome,
        getDshHome: () => paths?.dshHome || null,
        isAuthorizedMainFrame,
        getHostOrigin: () => {
          if (!hostUrl) return null
          try { return new URL(hostUrl).origin } catch { return null }
        },
        getSessionFromPartition: partition => session.fromPartition(partition),
        isAllowedOwner: sender => Boolean(
          sender && mainWindow && !mainWindow.isDestroyed() && sender.id === mainWindow.webContents.id,
        ),
        sendOpenRequested: (ownerWebContents, payload) => {
          if (ownerWebContents && !ownerWebContents.isDestroyed()) {
            ownerWebContents.send('browser:open-requested', payload)
          }
        },
      },
    })
    log(`core plugins loaded: ${coreLoader.loaded.join(', ')}`)

    mainWindow = createMainWindow(paths, {
      shouldHideOnClose: () => !quitting,
      windowHooks: coreLoader.collectCoreWindowHooks(),
    })
    const splashPath = path.join(paths.rendererDir, 'splash.html')
    if (fs.existsSync(splashPath)) await mainWindow.loadFile(splashPath)
    mainWindow.show()
    mainWindow.on('closed', () => { mainWindow = null })

    desktopUpdater = createDesktopUpdater({
      app,
      shell,
      getMainWindow: () => mainWindow,
      log,
    })

    try {
      await startHostWithFallback()
      await mainWindow.loadURL(hostUrl)
      log('loaded DSH Web UI')
      desktopUpdater.startAutoCheck()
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
      const consoleErrors = []
      const onConsole = (_e, level, message) => {
        if (level >= 2) consoleErrors.push({ level, message: String(message).slice(0, 300) })
      }
      mainWindow.webContents.on('console-message', onConsole)
      await delay(3500)
      mainWindow.webContents.removeListener('console-message', onConsole)
      const state = await mainWindow.webContents.executeJavaScript(`(() => {
        const brandName = document.querySelector('.local-brand-name')
        const allButtons = Array.from(document.querySelectorAll('button, a, [role="button"]'))
          .map(el => ({
            tag: el.tagName.toLowerCase(),
            text: (el.textContent || '').trim().slice(0, 40),
            aria: el.getAttribute('aria-label') || '',
            visible: el.offsetParent !== null,
          }))
          .filter(b => b.visible && (b.text || b.aria))
        const labelMatches = (b, words) => words.some(w => b.text.includes(w) || b.aria.includes(w))
        const hasNewSession = allButtons.some(b => b.text === '新会话' || b.aria === '新会话')
        const hasPluginsEntry = allButtons.some(b => b.text === '插件' || b.aria === '插件' || b.text === 'Plugins' || b.aria === 'Plugins')
        const hasSchedulesEntry = allButtons.some(b => b.text === '定时任务' || b.aria === '定时任务' || b.text === 'Schedules' || b.aria === 'Schedules')
        const hasPresetsEntry = allButtons.some(b => b.text === '预设' || b.text === 'Agent 预设' || b.text === 'Agent Presets')
        return {
          title: document.title,
          brandText: brandName ? (brandName.textContent || '').trim() : '',
          hasNewSession,
          hasPluginsEntry,
          hasSchedulesEntry,
          hasPresetsEntry,
        }
      })()`)
      console.log('SMOKE_CONSOLE_ERRORS=' + JSON.stringify(consoleErrors))
      console.log('SMOKE_STATE=' + JSON.stringify(state))
      const windowCount = BrowserWindow.getAllWindows().length
      console.log('SMOKE_WINDOW_COUNT=' + windowCount)
      const pass = Boolean(
        state.brandText.startsWith('dsh-web-desktop-base')
        && !state.hasNewSession
        && !state.hasSchedulesEntry
        && !state.hasPresetsEntry
        && windowCount === 1
      )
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
    if (coreLoader) {
      const loader = coreLoader
      coreLoader = null
      loader.disposeAll().catch((err) => {
        log(`coreLoader dispose failed: ${err?.message || err}`)
      })
    }
    if (host) {
      stopDshHost(host.child, log)
      host = null
    }
  })
}
