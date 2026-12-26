import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const CORE_ORDER = ['brand', 'browser', 'stdin-guard', 'plugin-center']

export async function loadCorePlugins({
  coreDir,
  context = {},
  order = CORE_ORDER,
  required = [],
  log = console,
} = {}) {
  if (typeof coreDir !== 'string' || !coreDir) {
    throw new TypeError('loadCorePlugins requires a non-empty coreDir string')
  }

  const requiredSet = new Set(required)
  for (const id of requiredSet) {
    const dir = path.join(coreDir, id)
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      throw new Error(`Required core plugin "${id}" is missing from ${coreDir}`)
    }
  }

  const loaded = []
  const extraHostEnv = {}
  const patchFiles = []
  const seenPatchFiles = new Set()
  const windowHooks = []
  const disposers = []

  const addHostEnv = (envObj) => {
    if (!envObj || typeof envObj !== 'object') return
    for (const [key, value] of Object.entries(envObj)) {
      if (value === undefined || value === null) continue
      extraHostEnv[key] = String(value)
    }
  }

  const addPatchFile = (filePath) => {
    if (typeof filePath !== 'string' || !filePath) return
    if (seenPatchFiles.has(filePath)) return
    seenPatchFiles.add(filePath)
    patchFiles.push(filePath)
  }

  const addWindowHook = (hook) => {
    if (typeof hook !== 'function') return
    windowHooks.push(hook)
  }

  const registerDisposer = (id, fn) => {
    if (typeof fn !== 'function') return
    disposers.push({ id, fn })
  }

  for (const id of order) {
    const dir = path.join(coreDir, id)
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      if (requiredSet.has(id)) {
        throw new Error(`Required core plugin "${id}" is missing from ${coreDir}`)
      }
      continue
    }

    const mainPath = path.join(dir, 'main.js')
    if (!fs.existsSync(mainPath) || !fs.statSync(mainPath).isFile()) {
      continue
    }

    const mod = await import(pathToFileURL(mainPath).href)
    const setup = typeof mod.setup === 'function'
      ? mod.setup
      : (typeof mod.default?.setup === 'function' ? mod.default.setup : null)

    if (!setup) {
      log?.warn?.(`[core-loader] core plugin "${id}" main.js does not export setup()`)
      continue
    }

    const ctx = {
      ...context,
      id,
      dir,
      log,
      addHostEnv,
      addPatchFile,
      addWindowHook,
      onDispose: (fn) => registerDisposer(id, fn),
    }

    const result = await setup(ctx)
    if (typeof result === 'function') {
      registerDisposer(id, result)
    } else if (result && typeof result === 'object') {
      if (typeof result.dispose === 'function') {
        registerDisposer(id, result.dispose)
      }
      if (result.hostEnv && typeof result.hostEnv === 'object') {
        addHostEnv(result.hostEnv)
      }
      if (Array.isArray(result.patchFiles)) {
        for (const filePath of result.patchFiles) addPatchFile(filePath)
      }
      if (Array.isArray(result.windowHooks)) {
        for (const hook of result.windowHooks) addWindowHook(hook)
      }
    }

    loaded.push(id)
  }

  return {
    loaded,
    extraHostEnv,
    patchFiles,
    windowHooks,
    collectCorePatchFiles: () => [...patchFiles],
    collectCoreHostEnv: () => ({ ...extraHostEnv }),
    collectCoreWindowHooks: () => [...windowHooks],
    async disposeAll() {
      for (let i = disposers.length - 1; i >= 0; i -= 1) {
        const entry = disposers[i]
        try {
          await entry.fn()
        } catch (err) {
          log?.warn?.(`[core-loader] dispose failed for "${entry.id}": ${err?.message || err}`)
        }
      }
    },
  }
}
