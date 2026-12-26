import fs from 'node:fs'
import path from 'node:path'

const FAILED_VERSIONS_FILE = 'failed-versions.json'
const LAST_GOOD_FILE = 'last-good.json'
const BUILTIN_STATE_FILE = 'builtin-state.json'
const DEFAULT_REQUIRED_FILES = ['package.json', 'index.js', 'client.js', 'cordis.patch.yml']

function parseVersionParts(raw) {
  const text = String(raw ?? '').trim().replace(/^v/i, '').replace(/\+.*$/, '')
  const [core, prerelease = ''] = text.split('-', 2)
  const parts = core.split('.').map((part) => {
    const value = Number.parseInt(part, 10)
    return Number.isFinite(value) && value >= 0 ? value : 0
  })
  while (parts.length < 3) parts.push(0)
  return { parts: parts.slice(0, 4), prerelease }
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function writeJsonAtomic(targetPath, data) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2) + '\n', 'utf8')
  fs.renameSync(tempPath, targetPath)
}

function readJsonObject(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    return isPlainObject(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

/**
 * Compare two semver-like version strings (numeric core, then prerelease).
 * @param {string} left
 * @param {string} right
 * @returns {number} -1, 0 or 1
 */
export function compareVersions(left, right) {
  const a = parseVersionParts(left)
  const b = parseVersionParts(right)
  const length = Math.max(a.parts.length, b.parts.length)
  for (let index = 0; index < length; index += 1) {
    const av = a.parts[index] ?? 0
    const bv = b.parts[index] ?? 0
    if (av > bv) return 1
    if (av < bv) return -1
  }
  if (a.prerelease === b.prerelease) return 0
  if (!a.prerelease) return 1
  if (!b.prerelease) return -1
  return a.prerelease > b.prerelease ? 1 : -1
}

export function isNewerVersion(candidate, baseline) {
  return compareVersions(candidate, baseline) > 0
}

export function resolvePluginHotUpdate(desktop, kind = '') {
  if (typeof desktop?.hotUpdate === 'boolean') return desktop.hotUpdate
  const effectiveKind = typeof kind === 'string' && kind.trim()
    ? kind.trim()
    : (typeof desktop?.kind === 'string' ? desktop.kind.trim() : '')
  return effectiveKind === 'business'
}

function normalizeDesktopMeta(raw) {
  const desktop = isPlainObject(raw) ? raw : {}
  const requires = {}
  if (isPlainObject(desktop.requires)) {
    for (const [key, value] of Object.entries(desktop.requires)) {
      const k = String(key).trim()
      if (!k) continue
      if (typeof value === 'string' && value.trim()) {
        requires[k] = value.trim()
      }
    }
  }
  const minDesktopVersion = typeof desktop.minDesktopVersion === 'string' && desktop.minDesktopVersion.trim()
    ? desktop.minDesktopVersion.trim()
    : null
  const kind = typeof desktop.kind === 'string' && desktop.kind.trim()
    ? desktop.kind.trim()
    : ''
  const hotUpdate = typeof desktop.hotUpdate === 'boolean' ? desktop.hotUpdate : null
  return {
    kind,
    required: Boolean(desktop.required),
    hotUpdate,
    requires,
    minDesktopVersion,
  }
}

function readZhLocaleMeta(dir) {
  try {
    const zhPath = path.join(dir, 'locale', 'zh.json')
    if (!fs.existsSync(zhPath)) return null
    const parsed = JSON.parse(fs.readFileSync(zhPath, 'utf8'))
    const meta = isPlainObject(parsed?.meta) ? parsed.meta : null
    if (!meta) return null
    return {
      title: typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : null,
      description: typeof meta.description === 'string' && meta.description.trim() ? meta.description.trim() : null,
    }
  } catch {
    return null
  }
}

export function readPluginManifest(dir) {
  try {
    const pkgPath = path.join(dir, 'package.json')
    if (!fs.existsSync(pkgPath)) return null
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    if (!isPlainObject(parsed)) return null
    const name = typeof parsed.name === 'string' ? parsed.name.trim() : ''
    const zhMeta = readZhLocaleMeta(dir)
    const displayName = typeof parsed.displayName === 'string' && parsed.displayName.trim()
      ? parsed.displayName.trim()
      : (typeof parsed.desktop?.title === 'string' && parsed.desktop.title.trim()
          ? parsed.desktop.title.trim()
          : (zhMeta?.title || null))
    const version = typeof parsed.version === 'string' ? parsed.version.trim() : ''
    if (!version) return null
    const pkgDesc = typeof parsed.description === 'string' ? parsed.description.trim() : ''
    const description = zhMeta?.description || pkgDesc
    const desktop = normalizeDesktopMeta(parsed.desktop)
    return {
      name,
      displayName,
      version,
      description,
      desktop,
    }
  } catch {
    return null
  }
}

export function readPackageVersion(dir) {
  return readPluginManifest(dir)?.version || '0.0.0'
}

export function isValidPluginDir(
  dir,
  expectedPackageName,
  requiredFiles = DEFAULT_REQUIRED_FILES,
) {
  if (!dir || !fs.existsSync(dir)) return false
  for (const rel of requiredFiles) {
    if (!fs.existsSync(path.join(dir, rel))) return false
  }
  const manifest = readPluginManifest(dir)
  if (!manifest) return false
  if (expectedPackageName && manifest.name !== expectedPackageName) return false
  return true
}

/**
 * Scan built-in extension and business plugin directories and return
 * deterministically sorted plugin descriptors.
 */
export function discoverBuiltinPlugins({ extensionsDir, businessDir } = {}) {
  const sources = [
    { dir: extensionsDir, defaultKind: 'extension', order: 0 },
    { dir: businessDir, defaultKind: 'business', order: 1 },
  ]
  const found = []

  for (const source of sources) {
    if (!source.dir || !fs.existsSync(source.dir)) continue
    let entries
    try {
      entries = fs.readdirSync(source.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('.')) continue
      const pluginDir = path.join(source.dir, entry.name)
      const manifest = readPluginManifest(pluginDir)
      if (!manifest || !manifest.name) continue
      const kind = manifest.desktop.kind || source.defaultKind
      const hotUpdate = resolvePluginHotUpdate(manifest.desktop, kind)
      found.push({
        _sortOrder: source.order,
        id: entry.name,
        packageName: manifest.name,
        displayName: manifest.displayName,
        dir: pluginDir,
        version: manifest.version,
        description: manifest.description,
        kind,
        required: manifest.desktop.required,
        hotUpdate,
        requires: manifest.desktop.requires,
        minDesktopVersion: manifest.desktop.minDesktopVersion,
        desktop: {
          ...manifest.desktop,
          kind,
          hotUpdate,
        },
      })
    }
  }

  found.sort((a, b) => {
    if (a._sortOrder !== b._sortOrder) return a._sortOrder - b._sortOrder
    return a.id.localeCompare(b.id)
  })

  return found.map(({ _sortOrder, ...descriptor }) => descriptor)
}

function failedFilePath(pluginsRoot, id) {
  return path.join(pluginsRoot, id, FAILED_VERSIONS_FILE)
}

export function loadFailedVersions(pluginsRoot, id) {
  if (!pluginsRoot || !id) return {}
  return readJsonObject(failedFilePath(pluginsRoot, id), {})
}

export function markVersionFailed(pluginsRoot, id, version, reason = 'startup-failed') {
  if (!pluginsRoot || !id || !version) return {}
  const current = loadFailedVersions(pluginsRoot, id)
  current[version] = {
    reason: String(reason || 'startup-failed').slice(0, 500),
    failedAt: new Date().toISOString(),
  }
  writeJsonAtomic(failedFilePath(pluginsRoot, id), current)
  return current
}

export function clearFailedVersion(pluginsRoot, id, version) {
  if (!pluginsRoot || !id || !version) return {}
  const current = loadFailedVersions(pluginsRoot, id)
  if (!(version in current)) return current
  delete current[version]
  writeJsonAtomic(failedFilePath(pluginsRoot, id), current)
  return current
}

/**
 * Choose the newest valid, non-blacklisted hot-updated version in
 * `<pluginsRoot>/<id>/<ver>` strictly newer than the builtin version.
 * Falls back to `builtinDir` when no newer hot-updated version qualifies.
 */
export function resolveActivePlugin({
  id,
  packageName,
  builtinDir,
  pluginsRoot,
  failedMap,
  log = () => {},
}) {
  const builtinVersion = readPackageVersion(builtinDir)
  const fallback = {
    id,
    packageName,
    dir: builtinDir,
    version: builtinVersion,
    builtinVersion,
    source: 'builtin',
  }
  if (!pluginsRoot || !id) return fallback
  const pluginRuntimeDir = path.join(pluginsRoot, id)
  if (!fs.existsSync(pluginRuntimeDir)) return fallback

  const failed = isPlainObject(failedMap) ? failedMap : loadFailedVersions(pluginsRoot, id)
  let entries
  try {
    entries = fs.readdirSync(pluginRuntimeDir, { withFileTypes: true })
  } catch {
    return fallback
  }

  const candidates = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('.')) continue
    const candidateDir = path.join(pluginRuntimeDir, entry.name)
    if (!isValidPluginDir(candidateDir, packageName)) {
      log(`plugin-manager: skipping invalid hot-update dir ${id}/${entry.name}`)
      continue
    }
    const manifest = readPluginManifest(candidateDir)
    const version = manifest.version
    if (version in failed) {
      log(`plugin-manager: skipping blacklisted version ${id}@${version}`)
      continue
    }
    if (!isNewerVersion(version, builtinVersion)) {
      continue
    }
    candidates.push({ dir: candidateDir, version })
  }

  if (candidates.length === 0) return fallback
  candidates.sort((a, b) => compareVersions(b.version, a.version))
  const chosen = candidates[0]
  log(`plugin-manager: selected hot-updated ${packageName} v${chosen.version} (builtin v${builtinVersion})`)
  return {
    id,
    packageName,
    dir: chosen.dir,
    version: chosen.version,
    builtinVersion,
    source: 'hot-update',
  }
}

export function resolveAllActivePlugins({ builtins = [], pluginsRoot, log = () => {} }) {
  const activeMap = {}
  for (const plugin of builtins) {
    if (!plugin || !plugin.id || !plugin.packageName || !plugin.dir) continue
    const kind = plugin.kind || 'extension'
    const hotUpdate = typeof plugin.hotUpdate === 'boolean'
      ? plugin.hotUpdate
      : resolvePluginHotUpdate(plugin.desktop, kind)
    const builtinVersion = readPackageVersion(plugin.dir)
    const resolved = hotUpdate
      ? resolveActivePlugin({
          id: plugin.id,
          packageName: plugin.packageName,
          builtinDir: plugin.dir,
          pluginsRoot,
          log,
        })
      : {
          id: plugin.id,
          packageName: plugin.packageName,
          dir: plugin.dir,
          version: builtinVersion,
          builtinVersion,
          source: 'builtin',
        }
    activeMap[plugin.id] = {
      ...resolved,
      kind,
      required: Boolean(plugin.required),
      hotUpdate,
      requires: isPlainObject(plugin.requires) ? plugin.requires : {},
      minDesktopVersion: plugin.minDesktopVersion ?? null,
      description: plugin.description || '',
      builtinDir: plugin.dir,
    }
  }
  return activeMap
}

function lastGoodFilePath(pluginsRoot) {
  return path.join(pluginsRoot, LAST_GOOD_FILE)
}

export function loadLastGood(pluginsRoot) {
  if (!pluginsRoot) return null
  const parsed = readJsonObject(lastGoodFilePath(pluginsRoot), null)
  if (!parsed || !isPlainObject(parsed.plugins)) return null
  return {
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    plugins: parsed.plugins,
  }
}

export function saveLastGood(pluginsRoot, activeMap) {
  if (!pluginsRoot || !isPlainObject(activeMap)) return null
  const plugins = {}
  for (const [id, entry] of Object.entries(activeMap)) {
    if (!entry || typeof entry !== 'object') continue
    plugins[id] = {
      version: entry.version,
      source: entry.source,
    }
  }
  const payload = {
    updatedAt: new Date().toISOString(),
    plugins,
  }
  writeJsonAtomic(lastGoodFilePath(pluginsRoot), payload)
  return payload
}

/**
 * Compute which hot-updated plugins should be blacklisted on host startup failure.
 * 1. Prefer targeted rollback: only hot-updated plugins whose version/source changed
 *    relative to `lastGood`.
 * 2. Otherwise (no change relative to `lastGood`, or `lastGood` itself started failing),
 *    roll back ALL active hot-update plugins to builtin.
 */
export function computeRollbackTargets({ activeMap = {}, lastGood = null } = {}) {
  const activeHotUpdates = Object.entries(activeMap)
    .filter(([, entry]) => entry && entry.source === 'hot-update' && entry.version)
    .map(([id, entry]) => ({ id, version: entry.version, source: entry.source }))

  if (activeHotUpdates.length === 0) return []

  const lastPlugins = isPlainObject(lastGood?.plugins) ? lastGood.plugins : null
  const changed = activeHotUpdates.filter((item) => {
    if (!lastPlugins || !isPlainObject(lastPlugins[item.id])) return true
    const prev = lastPlugins[item.id]
    return prev.version !== item.version || prev.source !== item.source
  })

  if (changed.length > 0) {
    return changed.map((item) => ({
      id: item.id,
      version: item.version,
      reason: 'startup-failed-changed-from-last-good',
    }))
  }

  return activeHotUpdates.map((item) => ({
    id: item.id,
    version: item.version,
    reason: 'startup-failed-fallback-to-builtin',
  }))
}

function builtinStateFilePath(pluginsRoot) {
  return path.join(pluginsRoot, BUILTIN_STATE_FILE)
}

export function loadBuiltinState(pluginsRoot) {
  if (!pluginsRoot) return {}
  return readJsonObject(builtinStateFilePath(pluginsRoot), {})
}

export function saveBuiltinState(pluginsRoot, state) {
  if (!pluginsRoot || !isPlainObject(state)) return {}
  writeJsonAtomic(builtinStateFilePath(pluginsRoot), state)
  return state
}

export function setPluginBuiltinEnabled(pluginsRoot, id, enabled) {
  if (!pluginsRoot || !id) return {}
  const state = loadBuiltinState(pluginsRoot)
  const existing = isPlainObject(state[id]) ? state[id] : null
  state[id] = {
    enabled: Boolean(enabled),
    firstAddedAt: existing?.firstAddedAt || new Date().toISOString(),
  }
  return saveBuiltinState(pluginsRoot, state)
}

function lookupInstalledVersion(installedVersions, depKey) {
  if (!isPlainObject(installedVersions)) return null
  if (typeof installedVersions[depKey] === 'string' && installedVersions[depKey].trim()) {
    return installedVersions[depKey].trim()
  }
  if (depKey.startsWith('@local/')) {
    const shortId = depKey.slice('@local/'.length)
    if (typeof installedVersions[shortId] === 'string' && installedVersions[shortId].trim()) {
      return installedVersions[shortId].trim()
    }
  } else {
    const scoped = `@local/${depKey}`
    if (typeof installedVersions[scoped] === 'string' && installedVersions[scoped].trim()) {
      return installedVersions[scoped].trim()
    }
  }
  return null
}

/**
 * Check `minDesktopVersion` and `requires` (>=<semver>) compatibility.
 * @returns {{ ok: boolean, reasons: string[] }}
 */
export function checkPluginCompatibility(
  { minDesktopVersion = null, requires = {} } = {},
  { desktopVersion = '0.0.0', installedVersions = {} } = {},
) {
  const reasons = []
  if (minDesktopVersion && compareVersions(desktopVersion, minDesktopVersion) < 0) {
    const displayVer = String(minDesktopVersion).replace(/^v/i, '')
    reasons.push(`需先升级桌面端至 v${displayVer}`)
  }

  if (isPlainObject(requires)) {
    for (const [depKey, rawRange] of Object.entries(requires)) {
      const range = String(rawRange ?? '').trim()
      if (!range) continue
      const match = range.match(/^>=\s*(.+)$/)
      const installed = lookupInstalledVersion(installedVersions, depKey)
      if (!installed) {
        reasons.push(`需要依赖 ${depKey} ${range}`)
        continue
      }
      if (match) {
        const minDep = match[1].trim()
        if (compareVersions(installed, minDep) < 0) {
          reasons.push(`需要依赖 ${depKey} >=${minDep}`)
        }
      }
    }
  }

  return {
    ok: reasons.length === 0,
    reasons,
  }
}

/**
 * Find enabled builtin plugins (other than `targetId`) whose `requires`
 * references `targetId` or the target plugin's `packageName`.
 */
export function findEnabledDependents(targetId, builtins = [], enabledState = {}) {
  if (!targetId || !Array.isArray(builtins)) return []
  const target = builtins.find((plugin) => plugin && plugin.id === targetId)
  const matchKeys = new Set([targetId])
  if (target?.packageName) matchKeys.add(target.packageName)
  if (!targetId.startsWith('@local/')) matchKeys.add(`@local/${targetId}`)

  return builtins.filter((plugin) => {
    if (!plugin || plugin.id === targetId) return false
    const rawState = enabledState?.[plugin.id]
    const isEnabled = plugin.required
      || (typeof rawState === 'boolean' ? rawState : Boolean(rawState?.enabled))
    if (!isEnabled) return false
    const reqs = isPlainObject(plugin.requires) ? Object.keys(plugin.requires) : []
    return reqs.some((key) => matchKeys.has(key))
  })
}

function cleanupStaleDirsForPlugin({ id, builtinDir, pluginsRoot, keepVersion = null, log = () => {} }) {
  const pluginRuntimeDir = path.join(pluginsRoot, id)
  if (!fs.existsSync(pluginRuntimeDir)) return []
  const builtinVersion = readPackageVersion(builtinDir)
  const removed = []
  let entries
  try {
    entries = fs.readdirSync(pluginRuntimeDir, { withFileTypes: true })
  } catch {
    return removed
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const fullPath = path.join(pluginRuntimeDir, entry.name)
    if (entry.name.startsWith('.tmp-')) {
      try {
        fs.rmSync(fullPath, { recursive: true, force: true })
        removed.push(entry.name)
      } catch {}
      continue
    }
    if (entry.name.startsWith('.')) continue
    const manifest = readPluginManifest(fullPath)
    const version = manifest?.version || entry.name
    if (keepVersion && version === keepVersion) continue
    if (!manifest || !isNewerVersion(version, builtinVersion)) {
      try {
        fs.rmSync(fullPath, { recursive: true, force: true })
        removed.push(entry.name)
        log(`plugin-manager: removed stale hot-update dir ${id}/${entry.name} (builtin v${builtinVersion})`)
      } catch {}
    }
  }
  return removed
}

/**
 * Remove stale hot-update directories (<= builtinVersion) and leftover `.tmp-*`
 * directories for every builtin plugin.
 */
export function cleanupAllStalePluginDirs({
  builtins = [],
  pluginsRoot,
  keepVersions = {},
  log = () => {},
}) {
  const results = {}
  if (!pluginsRoot || !fs.existsSync(pluginsRoot)) return results
  for (const plugin of builtins) {
    if (!plugin || !plugin.id || !plugin.dir) continue
    const keepVersion = keepVersions?.[plugin.id] || null
    results[plugin.id] = cleanupStaleDirsForPlugin({
      id: plugin.id,
      builtinDir: plugin.dir,
      pluginsRoot,
      keepVersion,
      log,
    })
  }
  return results
}
