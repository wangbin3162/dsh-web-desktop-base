import path from 'node:path'
import { createPluginCenterUpdater } from './updater.js'

const IPC_CHANNELS = [
  'plugins:get-status',
  'plugins:check',
  'plugins:install',
  'plugins:install-all',
  'plugins:set-enabled-state',
  'plugins:restart-host',
]

export function setup(ctx = {}) {
  const {
    ipcMain,
    isAuthorizedMainFrame,
    getMainWindow,
    restartHost,
    paths,
    app,
    log,
  } = ctx

  if (ctx.dir) {
    ctx.addPatchFile?.(path.join(ctx.dir, 'cordis.patch.yml'))
  }

  const indexUrl = paths?.pluginIndexUrl || ctx.pluginIndexUrl || ''
  const pluginsRoot = paths?.pluginsRuntimeDir || ctx.pluginsRuntimeDir || ''
  const extensionsDir = paths?.pluginsBuiltinRoot?.extensions || ctx.pluginsBuiltinRoot?.extensions || ''
  const businessDir = paths?.pluginsBuiltinRoot?.business || ctx.pluginsBuiltinRoot?.business || ''
  const desktopVersion = ctx.desktopVersion || app?.getVersion?.() || '0.0.0'

  const sendStatus = (status) => {
    try {
      const win = typeof getMainWindow === 'function' ? getMainWindow() : null
      if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.send('plugins:status-changed', status)
      }
    } catch {}
  }

  const updater = createPluginCenterUpdater({
    indexUrl,
    pluginsRoot,
    extensionsDir,
    businessDir,
    desktopVersion,
    onStatusChange: sendStatus,
    log: typeof log === 'function'
      ? log
      : (msg) => log?.info?.(msg),
  })

  const guard = (event) => {
    if (typeof isAuthorizedMainFrame === 'function' && !isAuthorizedMainFrame(event)) {
      throw new Error('Unauthorized IPC sender')
    }
  }

  if (ipcMain && typeof ipcMain.handle === 'function') {
    ipcMain.handle('plugins:get-status', (event) => {
      guard(event)
      return updater.getStatus()
    })
    ipcMain.handle('plugins:check', async (event) => {
      guard(event)
      return updater.checkAll()
    })
    ipcMain.handle('plugins:install', async (event, id) => {
      guard(event)
      return updater.installOne(String(id || ''))
    })
    ipcMain.handle('plugins:install-all', async (event) => {
      guard(event)
      return updater.installAll()
    })
    ipcMain.handle('plugins:set-enabled-state', (event, id, enabled) => {
      guard(event)
      return updater.syncEnabledState(String(id || ''), Boolean(enabled))
    })
    ipcMain.handle('plugins:restart-host', async (event) => {
      guard(event)
      if (typeof restartHost !== 'function') {
        return { ok: false, error: '当前环境不支持重启工作台' }
      }
      return restartHost()
    })
  }

  updater.startAutoCheck()

  const dispose = () => {
    updater.dispose()
    if (ipcMain && typeof ipcMain.removeHandler === 'function') {
      for (const ch of IPC_CHANNELS) {
        ipcMain.removeHandler(ch)
      }
    }
  }

  ctx.onDispose?.(dispose)

  return { updater, dispose }
}
