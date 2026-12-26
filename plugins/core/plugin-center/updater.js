import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import {
  checkPluginCompatibility,
  discoverBuiltinPlugins,
  isNewerVersion,
  isValidPluginDir,
  readPluginManifest,
  resolveAllActivePlugins,
  setPluginBuiltinEnabled,
} from '../../../src/main/plugin-manager.js'

const DEFAULT_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const DEFAULT_INITIAL_DELAY_MS = 15000
const DEFAULT_FETCH_TIMEOUT_MS = 15000
const TAR_BLOCK_SIZE = 512
const INSTALL_REQUIRED_FILES = ['package.json', 'cordis.patch.yml']

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function readTarString(buf, start, end) {
  let last = end
  for (let i = start; i < end; i += 1) {
    if (buf[i] === 0) {
      last = i
      break
    }
  }
  return buf.subarray(start, last).toString('utf8').trim()
}

function readTarOctal(buf, start, end) {
  const raw = readTarString(buf, start, end)
  if (!raw) return 0
  const parsed = Number.parseInt(raw, 8)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

function parsePaxHeaders(content) {
  const headers = {}
  let offset = 0
  const text = content.toString('utf8')
  while (offset < text.length) {
    const spaceIdx = text.indexOf(' ', offset)
    if (spaceIdx === -1) break
    const len = Number.parseInt(text.slice(offset, spaceIdx), 10)
    if (!Number.isFinite(len) || len <= 0) break
    const record = text.slice(spaceIdx + 1, offset + len)
    const eqIdx = record.indexOf('=')
    if (eqIdx !== -1) {
      const key = record.slice(0, eqIdx)
      const val = record.slice(eqIdx + 1).replace(/\n$/, '')
      headers[key] = val
    }
    offset += len
  }
  return headers
}

function normalizeArchivePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath) {
    throw new Error('Invalid tar entry: empty path')
  }
  if (rawPath.includes('\0')) {
    throw new Error('Invalid tar entry: null byte in path')
  }
  const slashPath = rawPath.replace(/\\/g, '/')
  if (slashPath.startsWith('/') || /^[a-zA-Z]:/.test(slashPath)) {
    throw new Error(`Unsafe tar entry (absolute path): ${rawPath}`)
  }
  const parts = slashPath.split('/')
  for (const part of parts) {
    if (part === '..') {
      throw new Error(`Unsafe tar entry (path traversal): ${rawPath}`)
    }
  }
  // Strip leading "." segments
  while (parts.length > 0 && (parts[0] === '' || parts[0] === '.')) {
    parts.shift()
  }
  // Strip npm pack leading "package/" wrapper
  if (parts[0] === 'package') {
    parts.shift()
  }
  const clean = parts.filter(Boolean).join('/')
  return clean
}

function resolveContainedPath(rootDir, relPath) {
  const rootResolved = path.resolve(rootDir)
  const targetResolved = path.resolve(rootResolved, relPath)
  if (
    targetResolved !== rootResolved &&
    !targetResolved.startsWith(rootResolved + path.sep)
  ) {
    throw new Error(`Unsafe tar entry (escapes target directory): ${relPath}`)
  }
  return targetResolved
}

/**
 * Safely extract a gzipped POSIX tar buffer into `destDir`.
 * Rejects path traversal, absolute paths, and escaping symlinks/hardlinks.
 * Strips npm pack's leading `package/` wrapper directory.
 */
export function extractTarGzBuffer(tgzBuffer, destDir) {
  if (!Buffer.isBuffer(tgzBuffer) && !(tgzBuffer instanceof Uint8Array)) {
    throw new TypeError('tgzBuffer must be a Buffer or Uint8Array')
  }
  const tarBuffer = zlib.gunzipSync(tgzBuffer)
  fs.mkdirSync(destDir, { recursive: true })
  const rootResolved = path.resolve(destDir)

  let offset = 0
  let pendingLongName = null
  let pendingLongLink = null
  let pendingPax = null

  while (offset + TAR_BLOCK_SIZE <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + TAR_BLOCK_SIZE)
    offset += TAR_BLOCK_SIZE

    let allZero = true
    for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
      if (header[i] !== 0) {
        allZero = false
        break
      }
    }
    if (allZero) break

    const size = readTarOctal(header, 124, 136)
    const mode = readTarOctal(header, 100, 108)
    const typeflagByte = header[156]
    const typeflag = typeflagByte === 0 ? '0' : String.fromCharCode(typeflagByte)
    const dataStart = offset
    const dataEnd = dataStart + size
    if (dataEnd > tarBuffer.length) {
      throw new Error('Truncated tar archive entry')
    }
    const data = tarBuffer.subarray(dataStart, dataEnd)
    offset += Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE

    if (typeflag === 'L') {
      pendingLongName = data.toString('utf8').replace(/\0.*$/, '')
      continue
    }
    if (typeflag === 'K') {
      pendingLongLink = data.toString('utf8').replace(/\0.*$/, '')
      continue
    }
    if (typeflag === 'x') {
      pendingPax = parsePaxHeaders(data)
      continue
    }
    if (typeflag === 'g') {
      continue
    }

    const baseName = readTarString(header, 0, 100)
    const magic = readTarString(header, 257, 263)
    const prefix = magic.startsWith('ustar') ? readTarString(header, 345, 500) : ''
    let rawName = pendingPax?.path || pendingLongName || (prefix ? `${prefix}/${baseName}` : baseName)
    let rawLink = pendingPax?.linkpath || pendingLongLink || readTarString(header, 157, 257)
    pendingLongName = null
    pendingLongLink = null
    pendingPax = null

    if (rawName === './' || rawName === '.' || rawName === 'package/' || rawName === 'package') {
      continue
    }

    const relPath = normalizeArchivePath(rawName)
    if (!relPath) continue

    const targetPath = resolveContainedPath(rootResolved, relPath)

    if (typeflag === '5') {
      fs.mkdirSync(targetPath, { recursive: true })
      continue
    }

    if (typeflag === '2' || typeflag === '1') {
      if (!rawLink || rawLink.includes('\0')) {
        throw new Error(`Unsafe tar link entry: ${rawName}`)
      }
      const normalizedLink = rawLink.replace(/\\/g, '/')
      if (normalizedLink.startsWith('/') || /^[a-zA-Z]:/.test(normalizedLink)) {
        throw new Error(`Unsafe tar link (absolute target): ${rawName} -> ${rawLink}`)
      }
      const linkTarget = typeflag === '1'
        ? resolveContainedPath(rootResolved, normalizeArchivePath(normalizedLink))
        : path.resolve(path.dirname(targetPath), normalizedLink)
      if (
        linkTarget !== rootResolved &&
        !linkTarget.startsWith(rootResolved + path.sep)
      ) {
        throw new Error(`Unsafe tar link (escapes target directory): ${rawName} -> ${rawLink}`)
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true })
      if (typeflag === '2') {
        fs.symlinkSync(normalizedLink, targetPath)
      } else {
        fs.linkSync(linkTarget, targetPath)
      }
      continue
    }

    if (typeflag === '0') {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true })
      fs.writeFileSync(targetPath, data)
      if (mode & 0o111) {
        try {
          fs.chmodSync(targetPath, mode & 0o777)
        } catch {}
      }
    }
  }
}

function appendCacheBuster(urlStr) {
  try {
    const parsed = new URL(urlStr)
    parsed.searchParams.set('ts', String(Date.now()))
    return parsed.toString()
  } catch {
    const sep = String(urlStr).includes('?') ? '&' : '?'
    return `${urlStr}${sep}ts=${Date.now()}`
  }
}

function resolveRelativeUrl(target, baseUrl) {
  return new URL(String(target), String(baseUrl)).toString()
}

function computeSha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex').toLowerCase()
}

function validateManifest(manifest, expectedId) {
  if (!isPlainObject(manifest)) {
    throw new Error('Manifest is not a valid JSON object')
  }
  if (manifest.format !== 2) {
    throw new Error(`Unsupported manifest format: ${String(manifest.format)}`)
  }
  if (typeof manifest.id !== 'string' || !manifest.id.trim()) {
    throw new Error('Manifest missing required field: id')
  }
  if (expectedId && manifest.id.trim() !== expectedId) {
    throw new Error(`Manifest id mismatch: expected "${expectedId}", got "${manifest.id}"`)
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    throw new Error('Manifest missing required field: name')
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new Error('Manifest missing required field: version')
  }
  if (typeof manifest.sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(manifest.sha256.trim())) {
    throw new Error('Manifest missing valid sha256 digest')
  }
  const downloadRef = typeof manifest.url === 'string' && manifest.url.trim()
    ? manifest.url.trim()
    : (typeof manifest.file === 'string' && manifest.file.trim() ? manifest.file.trim() : '')
  if (!downloadRef) {
    throw new Error('Manifest missing download url/file')
  }
  return {
    id: manifest.id.trim(),
    name: manifest.name.trim(),
    kind: typeof manifest.kind === 'string' ? manifest.kind.trim() : '',
    version: manifest.version.trim(),
    description: typeof manifest.description === 'string' ? manifest.description.trim() : '',
    required: typeof manifest.required === 'boolean' ? manifest.required : undefined,
    requires: isPlainObject(manifest.requires) ? manifest.requires : {},
    minDesktopVersion: typeof manifest.minDesktopVersion === 'string' && manifest.minDesktopVersion.trim()
      ? manifest.minDesktopVersion.trim()
      : null,
    downloadRef,
    sha256: manifest.sha256.trim().toLowerCase(),
    notes: typeof manifest.notes === 'string' ? manifest.notes : '',
  }
}

async function fetchWithTimeout(fetchFn, url, timeoutMs) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer = controller
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null
  if (timer && typeof timer.unref === 'function') timer.unref()
  try {
    const res = await fetchFn(url, {
      ...(controller ? { signal: controller.signal } : {}),
      cache: 'no-store',
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`)
    }
    return res
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Create a multi-plugin hot updater manager with zero Electron/SalesDesk dependencies.
 */
export function createPluginCenterUpdater({
  indexUrl = '',
  pluginsRoot = '',
  extensionsDir = '',
  businessDir = '',
  desktopVersion = '0.0.0',
  fetchFn = globalThis.fetch,
  onStatusChange = () => {},
  log = () => {},
  checkIntervalMs = DEFAULT_CHECK_INTERVAL_MS,
  initialDelayMs = DEFAULT_INITIAL_DELAY_MS,
  fetchTimeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
} = {}) {
  let checking = false
  let lastCheckedAt = null
  let lastError = null
  let disposed = false
  let initialTimer = null
  let intervalTimer = null

  /** @type {Map<string, object>} */
  const remoteState = new Map()

  const logMsg = (msg) => {
    try {
      if (typeof log === 'function') log(msg)
      else if (typeof log?.info === 'function') log.info(msg)
    } catch {}
  }

  function loadLocalPlugins() {
    const builtins = discoverBuiltinPlugins({ extensionsDir, businessDir })
      .filter((plugin) => plugin.kind === 'business' || plugin.kind === 'extension')
    const activeMap = resolveAllActivePlugins({
      builtins,
      pluginsRoot,
      log: logMsg,
    })
    return { builtins, activeMap }
  }

  function buildStatus() {
    const { builtins, activeMap } = loadLocalPlugins()
    const plugins = builtins.map((builtin) => {
      const active = activeMap[builtin.id]
      const activeManifest = active?.dir && active.dir !== builtin.dir ? readPluginManifest(active.dir) : null
      const localName = activeManifest?.displayName || builtin.displayName || null
      const localDesc = activeManifest?.description || builtin.description || ''
      const hotUpdate = Boolean(builtin.hotUpdate)
      const remote = hotUpdate ? (remoteState.get(builtin.id) || {}) : {}
      const activeVersion = active?.version || builtin.version
      const pendingRestartVersion = hotUpdate ? (remote.pendingRestartVersion || null) : null
      const latestVersion = hotUpdate ? (remote.latestVersion || null) : null
      const updateAvailable = Boolean(
        hotUpdate &&
        latestVersion &&
        !pendingRestartVersion &&
        isNewerVersion(latestVersion, activeVersion)
      )
      return {
        id: builtin.id,
        packageName: builtin.packageName,
        name: localName || remote.name || builtin.id,
        kind: builtin.kind,
        hotUpdate,
        description: localDesc || remote.description || '',
        required: Boolean(builtin.required),
        requires: isPlainObject(builtin.requires) ? { ...builtin.requires } : {},
        minDesktopVersion: remote.minDesktopVersion ?? builtin.minDesktopVersion ?? null,
        builtinVersion: builtin.version,
        activeVersion,
        activeSource: active?.source || 'builtin',
        latestVersion,
        updateAvailable,
        blockedReason: hotUpdate ? (remote.blockedReason || null) : null,
        pendingRestartVersion,
        downloading: hotUpdate ? Boolean(remote.downloading) : false,
        error: hotUpdate ? (remote.error || null) : null,
        notes: hotUpdate ? (remote.notes || '') : '',
      }
    })

    const updateCount = plugins.filter(
      (p) => p.hotUpdate && p.updateAvailable && !p.blockedReason && !p.pendingRestartVersion
    ).length
    const pendingRestartCount = plugins.filter((p) => p.hotUpdate && Boolean(p.pendingRestartVersion)).length

    return {
      checking,
      lastCheckedAt,
      lastError,
      indexUrl,
      plugins,
      updateCount,
      pendingRestartCount,
    }
  }

  function emitStatus() {
    const snapshot = buildStatus()
    try {
      onStatusChange(snapshot)
    } catch {}
    return snapshot
  }

  function buildInstalledVersionsMap(activeMap) {
    const map = {}
    for (const [id, entry] of Object.entries(activeMap)) {
      if (!entry?.version) continue
      map[id] = entry.version
      if (entry.packageName) map[entry.packageName] = entry.version
    }
    return map
  }

  async function checkAll() {
    if (checking) return buildStatus()
    if (!indexUrl) {
      lastError = '未配置插件更新索引地址'
      return emitStatus()
    }
    if (typeof fetchFn !== 'function') {
      lastError = '当前环境不支持网络请求'
      return emitStatus()
    }

    checking = true
    lastError = null
    emitStatus()

    try {
      const idxRes = await fetchWithTimeout(fetchFn, appendCacheBuster(indexUrl), fetchTimeoutMs)
      const idxText = await idxRes.text()
      let indexJson
      try {
        indexJson = JSON.parse(idxText)
      } catch {
        throw new Error('暂未获取到有效的插件更新索引（服务端可能尚未发布 releases/plugins/index.json）')
      }
      if (!isPlainObject(indexJson) || indexJson.format !== 2 || !Array.isArray(indexJson.plugins)) {
        throw new Error('插件索引格式无效（需要 format: 2）')
      }

      const { builtins, activeMap } = loadLocalPlugins()
      const hotUpdatableBuiltins = builtins.filter((b) => b.hotUpdate === true)
      const builtinById = new Map(hotUpdatableBuiltins.map((b) => [b.id, b]))
      const installedVersions = buildInstalledVersionsMap(activeMap)

      const matchedEntries = indexJson.plugins.filter(
        (entry) => isPlainObject(entry) && typeof entry.id === 'string' && builtinById.has(entry.id)
      )

      await Promise.all(matchedEntries.map(async (entry) => {
        const id = entry.id
        const builtin = builtinById.get(id)
        const active = activeMap[id]
        const prev = remoteState.get(id) || {}
        const manifestRef = entry.manifestUrl || entry.latestPath || `${id}/latest.json`
        let manifestUrl
        try {
          manifestUrl = resolveRelativeUrl(manifestRef, indexUrl)
        } catch {
          remoteState.set(id, { ...prev, error: `无效的清单地址: ${String(manifestRef)}` })
          return
        }

        try {
          const res = await fetchWithTimeout(fetchFn, appendCacheBuster(manifestUrl), fetchTimeoutMs)
          const rawManifest = await res.json()
          const manifest = validateManifest(rawManifest, id)
          const compat = checkPluginCompatibility(
            {
              minDesktopVersion: manifest.minDesktopVersion,
              requires: manifest.requires,
            },
            {
              desktopVersion,
              installedVersions,
            },
          )
          const activeVersion = active?.version || builtin.version
          const updateAvailable = isNewerVersion(manifest.version, activeVersion)
          const alreadyPending = prev.pendingRestartVersion === manifest.version
          const downloadUrl = resolveRelativeUrl(manifest.downloadRef, manifestUrl)

          remoteState.set(id, {
            ...prev,
            name: manifest.name,
            description: manifest.description || builtin.description || '',
            minDesktopVersion: manifest.minDesktopVersion,
            requires: manifest.requires,
            latestVersion: manifest.version,
            downloadUrl,
            sha256: manifest.sha256,
            notes: manifest.notes,
            blockedReason: updateAvailable && !compat.ok ? compat.reasons.join('；') : null,
            pendingRestartVersion: alreadyPending ? prev.pendingRestartVersion : prev.pendingRestartVersion || null,
            error: null,
          })
        } catch (err) {
          remoteState.set(id, {
            ...prev,
            error: err?.message || String(err),
          })
        }
      }))

      lastCheckedAt = new Date().toISOString()
    } catch (err) {
      lastError = err?.message || String(err)
      logMsg(`plugin-center: checkAll failed: ${lastError}`)
    } finally {
      checking = false
    }

    return emitStatus()
  }

  async function installOne(id) {
    const { builtins, activeMap } = loadLocalPlugins()
    const builtin = builtins.find((b) => b.id === id)
    if (!builtin) {
      return { ok: false, id, error: `未找到本地内置插件: ${id}` }
    }
    if (!builtin.hotUpdate) {
      return { ok: false, id, error: `内置扩展 ${id} 随桌面端安装包一起更新，不支持单独热更新` }
    }
    const remote = remoteState.get(id)
    if (!remote || !remote.latestVersion || !remote.downloadUrl || !remote.sha256) {
      return { ok: false, id, error: `插件 ${id} 暂无可用更新信息，请先检查更新` }
    }
    const activeVersion = activeMap[id]?.version || builtin.version
    if (!isNewerVersion(remote.latestVersion, activeVersion)) {
      return { ok: false, id, error: `插件 ${id} 已是最新版本 v${activeVersion}` }
    }
    if (remote.blockedReason) {
      return { ok: false, id, error: remote.blockedReason }
    }
    if (remote.pendingRestartVersion === remote.latestVersion) {
      return { ok: true, id, version: remote.latestVersion, alreadyInstalled: true }
    }
    if (remote.downloading) {
      return { ok: false, id, error: `插件 ${id} 正在下载中` }
    }

    remoteState.set(id, { ...remote, downloading: true, error: null })
    emitStatus()

    const pluginRuntimeDir = path.join(pluginsRoot, id)
    const targetVersion = remote.latestVersion
    const tempDir = path.join(pluginRuntimeDir, `.tmp-${id}-${targetVersion}-${process.pid}`)
    const targetDir = path.join(pluginRuntimeDir, targetVersion)

    try {
      const res = await fetchWithTimeout(fetchFn, appendCacheBuster(remote.downloadUrl), fetchTimeoutMs)
      const arrayBuf = await res.arrayBuffer()
      const tgzBuffer = Buffer.from(arrayBuf)

      const actualSha = computeSha256(tgzBuffer)
      if (actualSha !== remote.sha256) {
        throw new Error(`校验失败（SHA-256 不匹配）：期望 ${remote.sha256.slice(0, 12)}…，实际 ${actualSha.slice(0, 12)}…`)
      }

      fs.rmSync(tempDir, { recursive: true, force: true })
      fs.mkdirSync(pluginRuntimeDir, { recursive: true })
      extractTarGzBuffer(tgzBuffer, tempDir)

      if (!isValidPluginDir(tempDir, builtin.packageName, INSTALL_REQUIRED_FILES)) {
        const extractedManifest = readPluginManifest(tempDir)
        if (!extractedManifest) {
          throw new Error('插件包缺少有效的 package.json 或 cordis.patch.yml')
        }
        throw new Error(`插件包名不匹配：期望 ${builtin.packageName}，实际 ${extractedManifest.name}`)
      }

      if (fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true })
      }
      fs.renameSync(tempDir, targetDir)

      remoteState.set(id, {
        ...remoteState.get(id),
        downloading: false,
        pendingRestartVersion: targetVersion,
        error: null,
      })
      logMsg(`plugin-center: installed ${id} v${targetVersion} (pending restart)`)
      emitStatus()
      return { ok: true, id, version: targetVersion }
    } catch (err) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true })
      } catch {}
      const message = err?.message || String(err)
      remoteState.set(id, {
        ...remoteState.get(id),
        downloading: false,
        error: message,
      })
      logMsg(`plugin-center: installOne(${id}) failed: ${message}`)
      emitStatus()
      return { ok: false, id, error: message }
    }
  }

  async function installAll() {
    const status = buildStatus()
    const targets = status.plugins.filter(
      (p) => p.hotUpdate && p.updateAvailable && !p.blockedReason && !p.pendingRestartVersion
    )
    const installed = []
    const failed = []

    for (const plugin of targets) {
      const result = await installOne(plugin.id)
      if (result.ok) {
        installed.push({ id: plugin.id, version: result.version })
      } else {
        failed.push({ id: plugin.id, error: result.error })
      }
    }

    return {
      ok: failed.length === 0,
      installed,
      failed,
    }
  }

  function syncEnabledState(id, enabled) {
    if (!id) return { ok: false, error: 'Missing plugin id' }
    if (!pluginsRoot) return { ok: false, error: 'Missing pluginsRoot' }
    setPluginBuiltinEnabled(pluginsRoot, id, Boolean(enabled))
    return { ok: true, id, enabled: Boolean(enabled) }
  }

  function startAutoCheck() {
    if (disposed || initialTimer || intervalTimer) return
    if (initialDelayMs >= 0) {
      initialTimer = setTimeout(() => {
        initialTimer = null
        if (!disposed) void checkAll()
      }, initialDelayMs)
      if (typeof initialTimer.unref === 'function') initialTimer.unref()
    }
    if (checkIntervalMs > 0) {
      intervalTimer = setInterval(() => {
        if (!disposed) void checkAll()
      }, checkIntervalMs)
      if (typeof intervalTimer.unref === 'function') intervalTimer.unref()
    }
  }

  function dispose() {
    disposed = true
    if (initialTimer) {
      clearTimeout(initialTimer)
      initialTimer = null
    }
    if (intervalTimer) {
      clearInterval(intervalTimer)
      intervalTimer = null
    }
  }

  return {
    getStatus: buildStatus,
    checkAll,
    installOne,
    installAll,
    syncEnabledState,
    startAutoCheck,
    dispose,
  }
}
