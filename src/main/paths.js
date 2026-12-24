import { app } from 'electron'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

/**
 * Resolve runtime paths for development and packaged builds.
 * In dev: project root contains node_modules, plugins and .dsh-home.
 * In packaged builds: app code lives in app.asar; runtime assets live under process.resourcesPath/runtime.
 */
export function resolvePaths() {
  const isPackaged = app.isPackaged
  const projectRoot = isPackaged
    ? process.resourcesPath
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

  const appRoot = isPackaged ? app.getAppPath() : projectRoot
  const resourcesRoot = isPackaged ? process.resourcesPath : projectRoot
  const dshHome = process.env.DSH_DESKTOP_HOME
    || (isPackaged ? path.join(app.getPath('userData'), 'dsh-home') : path.join(projectRoot, '.dsh-home'))
  const logDir = process.env.DSH_DESKTOP_LOG_DIR
    || (isPackaged ? path.join(app.getPath('userData'), 'logs') : path.join(projectRoot, '.logs'))

  let nodeBin
  let dshBin
  let useElectronAsNode = false
  if (isPackaged) {
    const platformDir = process.platform === 'win32' ? 'win-x64' : `${process.platform}-${process.arch}`
    const bundledNode = path.join(resourcesRoot, 'runtime', 'node', platformDir, process.platform === 'win32' ? 'node.exe' : 'bin/node')
    if (fs.existsSync(bundledNode)) {
      nodeBin = bundledNode
    } else {
      // Fall back to Electron's embedded Node runtime (no extra 90MB node binary required).
      nodeBin = process.execPath
      useElectronAsNode = true
    }
    const dshAsarBin = path.join(resourcesRoot, 'runtime', 'dsh.asar', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
    const dshLooseBin = path.join(resourcesRoot, 'runtime', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
    dshBin = fs.existsSync(dshAsarBin) ? dshAsarBin : dshLooseBin
  } else {
    nodeBin = process.env.DSH_DESKTOP_NODE || 'node'
    dshBin = require.resolve('@deepseek-ai/dsh/lib/bin.js')
  }

  const pluginDir = isPackaged
    ? path.join(resourcesRoot, 'runtime', 'plugins', 'open-browser')
    : path.join(projectRoot, 'plugins', 'open-browser')

  const brandPluginDir = isPackaged
    ? path.join(resourcesRoot, 'runtime', 'plugins', 'brand')
    : path.join(projectRoot, 'plugins', 'brand')

  const logoPath = isPackaged
    ? path.join(resourcesRoot, 'assets', 'logo.png')
    : path.join(projectRoot, 'assets', 'logo.png')

  return {
    isPackaged,
    projectRoot,
    appRoot,
    resourcesRoot,
    dshHome,
    logDir,
    nodeBin,
    dshBin,
    useElectronAsNode,
    pluginDir,
    brandPluginDir,
    logoPath,
    preloadMain: path.join(appRoot, 'src', 'preload', 'index.cjs'),
    rendererDir: path.join(appRoot, 'src', 'renderer'),
    profileName: process.env.DSH_DESKTOP_PROFILE || 'dsh-desktop',
  }
}
