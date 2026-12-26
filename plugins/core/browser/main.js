import crypto from 'node:crypto'
import path from 'node:path'

export const BROWSER_IPC_CHANNELS = Object.freeze({
  acquire: 'browser:acquire',
  release: 'browser:release',
  openRequested: 'browser:open-requested',
})

const BOOTSTRAP_PREFIX = 'about:blank#'
const PARTITION_PREFIX = 'dsh-sidebar-browser-'
const MAX_WORKSPACE_LENGTH = 4096
const MAX_URL_LENGTH = 16 * 1024
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

function normalizeHostOrigin(hostOrigin) {
  if (typeof hostOrigin !== 'string' || !hostOrigin.trim() || hostOrigin === 'null') {
    return null
  }
  try {
    return new URL(hostOrigin).origin
  } catch {
    return null
  }
}

/**
 * Normalize a workspace storage key.
 * Returns null for empty, oversized, non-string, or control-character-bearing values
 * so callers can fall back to an isolated single-use partition.
 */
export function normalizeWorkspaceKey(workspace) {
  if (typeof workspace !== 'string') return null
  const trimmed = workspace.trim()
  if (!trimmed || trimmed.length > MAX_WORKSPACE_LENGTH) return null
  if (CONTROL_CHAR_RE.test(trimmed)) return null
  return trimmed
}

/**
 * Extract the bootstrap lease ID from a webview's initial src (`about:blank#<lease>`).
 */
export function extractBootstrapLease(src) {
  if (typeof src !== 'string' || !src.startsWith(BOOTSTRAP_PREFIX)) return null
  const lease = src.slice(BOOTSTRAP_PREFIX.length)
  if (!lease || lease.length > 256 || CONTROL_CHAR_RE.test(lease)) return null
  return lease
}

/**
 * Validate a guest navigation or popup URL.
 * Allows http(s) without embedded credentials and outside the DSH host origin.
 * Optionally allows `about:blank` (and the guest's exact bootstrap URL).
 */
export function parseAllowedBrowserUrl(input, { hostOrigin = null, allowAboutBlank = false, bootstrapUrl = null } = {}) {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null
  if (allowAboutBlank && (trimmed === 'about:blank' || (bootstrapUrl && trimmed === bootstrapUrl))) {
    return trimmed
  }
  let url
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username !== '' || url.password !== '') return null
  const blockedOrigin = normalizeHostOrigin(hostOrigin)
  if (blockedOrigin && url.origin === blockedOrigin) return null
  return url.href
}

function getEventUrl(details, legacyUrl) {
  if (typeof legacyUrl === 'string' && legacyUrl) return legacyUrl
  if (details && typeof details === 'object' && typeof details.url === 'string') return details.url
  return ''
}

function isMainFrameFullNavigation(details, legacyIsInPlace, legacyIsMainFrame) {
  if (details && typeof details === 'object' && typeof details.isMainFrame === 'boolean') {
    return details.isMainFrame && !details.isSameDocument
  }
  return Boolean(legacyIsMainFrame) && !legacyIsInPlace
}

function safeGetUrl(webContents) {
  if (!webContents || typeof webContents.getURL !== 'function') return ''
  try {
    return String(webContents.getURL() || '')
  } catch {
    return ''
  }
}

function isDestroyed(webContents) {
  if (!webContents) return true
  if (typeof webContents.isDestroyed !== 'function') return false
  try {
    return Boolean(webContents.isDestroyed())
  } catch {
    return true
  }
}

function destroyGuestWebContents(guest) {
  if (!guest || isDestroyed(guest)) return
  try {
    if (typeof guest.close === 'function') {
      guest.close({ waitForBeforeUnload: false })
    } else if (typeof guest.destroy === 'function') {
      guest.destroy()
    }
  } catch {}
}

function addManagedListener(target, eventName, handler, cleanups) {
  if (!target || typeof target.on !== 'function') return
  target.on(eventName, handler)
  cleanups.push(() => {
    try {
      if (typeof target.removeListener === 'function') {
        target.removeListener(eventName, handler)
      } else if (typeof target.off === 'function') {
        target.off(eventName, handler)
      }
    } catch {}
  })
}

function hardenWebPreferences(webPreferences) {
  if (!webPreferences || typeof webPreferences !== 'object') return
  delete webPreferences.preload
  delete webPreferences.preloadURL
  webPreferences.nodeIntegration = false
  webPreferences.nodeIntegrationInSubFrames = false
  webPreferences.contextIsolation = true
  webPreferences.sandbox = true
  webPreferences.webSecurity = true
  webPreferences.allowRunningInsecureContent = false
  webPreferences.experimentalFeatures = false
  webPreferences.safeDialogs = true
}

/**
 * Main-process owner for DSH sidebar browser `<webview>` leases, partitions,
 * attachment validation, and guest security policies.
 */
export function createBrowserBridge({
  getHostOrigin = () => null,
  getSessionFromPartition = () => null,
  isAllowedOwner = () => true,
  sendOpenRequested = () => {},
  createLeaseId = () => crypto.randomUUID(),
  processSalt = crypto.randomBytes(12).toString('hex'),
  log = () => {},
} = {}) {
  const leases = new Map()
  const owners = new Map()
  const workspacePartitions = new Map()
  const configuredPartitions = new Set()

  function resolvePartition(workspace) {
    const normalized = normalizeWorkspaceKey(workspace)
    if (!normalized) {
      // Invalid or missing workspace gets a fresh isolated in-memory partition.
      return `${PARTITION_PREFIX}anon-${crypto.randomUUID()}`
    }
    let partition = workspacePartitions.get(normalized)
    if (!partition) {
      const digest = crypto.createHash('sha256')
        .update(`${processSalt}\0${normalized}`)
        .digest('hex')
        .slice(0, 24)
      partition = `${PARTITION_PREFIX}${digest}`
      workspacePartitions.set(normalized, partition)
    }
    return partition
  }

  function configurePartitionSession(partition) {
    if (configuredPartitions.has(partition)) return getSessionFromPartition(partition)
    let guestSession = null
    try {
      guestSession = getSessionFromPartition(partition)
    } catch (error) {
      log(`browser-bridge: failed to resolve session for partition ${partition}: ${error?.message || error}`)
      return null
    }
    if (!guestSession) return null
    configuredPartitions.add(partition)

    if (typeof guestSession.setPermissionRequestHandler === 'function') {
      guestSession.setPermissionRequestHandler((_wc, _permission, callback) => {
        if (typeof callback === 'function') callback(false)
      })
    }
    if (typeof guestSession.setPermissionCheckHandler === 'function') {
      guestSession.setPermissionCheckHandler(() => false)
    }
    if (typeof guestSession.setDevicePermissionHandler === 'function') {
      guestSession.setDevicePermissionHandler(() => false)
    }
    if (typeof guestSession.on === 'function') {
      guestSession.on('will-download', (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
      })
    }
    return guestSession
  }

  function cleanupLease(record, { destroyGuest = true } = {}) {
    if (!record || record.released) return
    record.released = true
    leases.delete(record.lease)

    const ownerState = owners.get(record.ownerWebContentsId)
    if (ownerState) {
      ownerState.leases.delete(record.lease)
      const pendingIndex = ownerState.pendingAttach.indexOf(record)
      if (pendingIndex !== -1) ownerState.pendingAttach.splice(pendingIndex, 1)
    }

    const cleanups = record.guestCleanups
    record.guestCleanups = []
    for (const fn of cleanups) fn()

    const guest = record.guestWebContents
    record.guestWebContents = null
    if (destroyGuest && guest) {
      destroyGuestWebContents(guest)
    }
  }

  function releaseOwner(ownerWebContentsId, { detachOwner = false } = {}) {
    const ownerState = owners.get(ownerWebContentsId)
    if (!ownerState) return
    const leaseIds = [...ownerState.leases]
    for (const leaseId of leaseIds) {
      cleanupLease(leases.get(leaseId), { destroyGuest: true })
    }
    ownerState.pendingAttach.length = 0
    if (detachOwner) {
      owners.delete(ownerWebContentsId)
      const cleanups = ownerState.ownerCleanups
      ownerState.ownerCleanups = []
      for (const fn of cleanups) fn()
    }
  }

  function ensureOwner(ownerWebContents, { checkAllowed = true } = {}) {
    if (!ownerWebContents || typeof ownerWebContents.id !== 'number') {
      throw new Error('Invalid browser lease owner')
    }
    if (checkAllowed && !isAllowedOwner(ownerWebContents)) {
      throw new Error('Unauthorized browser lease owner')
    }
    let ownerState = owners.get(ownerWebContents.id)
    if (ownerState) return ownerState

    ownerState = {
      id: ownerWebContents.id,
      webContents: ownerWebContents,
      leases: new Set(),
      pendingAttach: [],
      ownerCleanups: [],
    }
    owners.set(ownerWebContents.id, ownerState)

    addManagedListener(ownerWebContents, 'will-attach-webview', (event, webPreferences, params) => {
      handleWillAttachWebview(ownerWebContents, event, webPreferences, params)
    }, ownerState.ownerCleanups)

    addManagedListener(ownerWebContents, 'did-attach-webview', (event, guestWebContents) => {
      handleDidAttachWebview(ownerWebContents, event, guestWebContents)
    }, ownerState.ownerCleanups)

    addManagedListener(ownerWebContents, 'did-start-navigation', (details, _url, isInPlace, isMainFrame) => {
      if (isMainFrameFullNavigation(details, isInPlace, isMainFrame)) {
        releaseOwner(ownerState.id, { detachOwner: false })
      }
    }, ownerState.ownerCleanups)

    addManagedListener(ownerWebContents, 'render-process-gone', () => {
      releaseOwner(ownerState.id, { detachOwner: false })
    }, ownerState.ownerCleanups)

    addManagedListener(ownerWebContents, 'destroyed', () => {
      releaseOwner(ownerState.id, { detachOwner: true })
    }, ownerState.ownerCleanups)

    return ownerState
  }

  function acquire(ownerWebContents, workspace) {
    const ownerState = ensureOwner(ownerWebContents)
    const partition = resolvePartition(workspace)
    const guestSession = configurePartitionSession(partition)
    const lease = createLeaseId()
    const record = {
      lease,
      partition,
      session: guestSession,
      ownerWebContentsId: ownerState.id,
      ownerWebContents,
      bootstrapUrl: `${BOOTSTRAP_PREFIX}${lease}`,
      attached: false,
      released: false,
      guestWebContents: null,
      guestCleanups: [],
    }
    leases.set(lease, record)
    ownerState.leases.add(lease)
    return { lease, partition }
  }

  async function release(ownerWebContents, lease) {
    if (!ownerWebContents || typeof ownerWebContents.id !== 'number') {
      throw new Error('Invalid browser lease owner')
    }
    if (!isAllowedOwner(ownerWebContents)) {
      throw new Error('Unauthorized browser lease owner')
    }
    if (typeof lease !== 'string' || !lease) return
    const record = leases.get(lease)
    if (!record) return
    if (record.ownerWebContentsId !== ownerWebContents.id) {
      throw new Error('Browser lease belongs to another owner')
    }
    cleanupLease(record, { destroyGuest: true })
  }

  function handleWillAttachWebview(ownerWebContents, event, webPreferences, params) {
    const deny = (reason) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault()
      log(`browser-bridge: denied webview attach (${reason})`)
      return false
    }

    if (!ownerWebContents || !isAllowedOwner(ownerWebContents)) {
      return deny('unauthorized-owner')
    }
    const ownerState = owners.get(ownerWebContents.id)
    if (!ownerState) return deny('untracked-owner')

    const src = typeof params?.src === 'string' ? params.src : ''
    const lease = extractBootstrapLease(src)
    if (!lease) return deny('invalid-bootstrap-src')

    const record = leases.get(lease)
    if (!record || record.released) return deny('unknown-lease')
    if (record.ownerWebContentsId !== ownerWebContents.id) return deny('lease-owner-mismatch')
    if (record.attached) return deny('lease-already-attached')
    if (typeof params?.partition !== 'string' || params.partition !== record.partition) {
      return deny('partition-mismatch')
    }

    hardenWebPreferences(webPreferences)
    if (!ownerState.pendingAttach.includes(record)) {
      ownerState.pendingAttach.push(record)
    }
    return true
  }

  function matchPendingRecord(ownerState, guestWebContents) {
    const urlLease = extractBootstrapLease(safeGetUrl(guestWebContents))
    if (urlLease) {
      const candidate = leases.get(urlLease)
      if (candidate && !candidate.released && !candidate.attached && candidate.ownerWebContentsId === ownerState.id) {
        const idx = ownerState.pendingAttach.indexOf(candidate)
        if (idx !== -1) ownerState.pendingAttach.splice(idx, 1)
        return candidate
      }
    }

    while (ownerState.pendingAttach.length > 0) {
      const candidate = ownerState.pendingAttach[0]
      if (!candidate || candidate.released || candidate.attached || candidate.ownerWebContentsId !== ownerState.id) {
        ownerState.pendingAttach.shift()
        continue
      }
      if (candidate.session && guestWebContents?.session && candidate.session !== guestWebContents.session) {
        const idx = ownerState.pendingAttach.findIndex((item) => (
          item && !item.released && !item.attached
          && item.ownerWebContentsId === ownerState.id
          && (!item.session || item.session === guestWebContents.session)
        ))
        if (idx === -1) return null
        return ownerState.pendingAttach.splice(idx, 1)[0]
      }
      ownerState.pendingAttach.shift()
      return candidate
    }
    return null
  }

  function hardenGuestContents(guestWebContents, record) {
    const cleanups = record.guestCleanups
    const guardNavigation = (event, details, legacyUrl) => {
      const targetUrl = getEventUrl(details, legacyUrl)
      const allowed = parseAllowedBrowserUrl(targetUrl, {
        hostOrigin: getHostOrigin(),
        allowAboutBlank: true,
        bootstrapUrl: record.bootstrapUrl,
      })
      if (!allowed) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        log(`browser-bridge: blocked guest navigation for lease ${record.lease}`)
      }
    }

    addManagedListener(guestWebContents, 'will-navigate', (details, legacyUrl) => {
      guardNavigation(details, details, legacyUrl)
    }, cleanups)

    addManagedListener(guestWebContents, 'will-redirect', (details, legacyUrl) => {
      guardNavigation(details, details, legacyUrl)
    }, cleanups)

    addManagedListener(guestWebContents, 'will-prevent-unload', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault()
    }, cleanups)

    if (typeof guestWebContents.setWindowOpenHandler === 'function') {
      guestWebContents.setWindowOpenHandler(({ url }) => {
        const allowed = parseAllowedBrowserUrl(url, {
          hostOrigin: getHostOrigin(),
          allowAboutBlank: false,
        })
        if (allowed && !record.released && !isDestroyed(record.ownerWebContents)) {
          try {
            sendOpenRequested(record.ownerWebContents, { lease: record.lease, url: allowed })
          } catch (error) {
            log(`browser-bridge: openRequested dispatch failed: ${error?.message || error}`)
          }
        }
        return { action: 'deny' }
      })
    }

    addManagedListener(guestWebContents, 'render-process-gone', () => {
      cleanupLease(record, { destroyGuest: false })
    }, cleanups)

    addManagedListener(guestWebContents, 'destroyed', () => {
      cleanupLease(record, { destroyGuest: false })
    }, cleanups)

    if (guestWebContents.session && !configuredPartitions.has(record.partition)) {
      if (typeof guestWebContents.session.setPermissionRequestHandler === 'function') {
        guestWebContents.session.setPermissionRequestHandler((_wc, _permission, callback) => {
          if (typeof callback === 'function') callback(false)
        })
      }
      if (typeof guestWebContents.session.setPermissionCheckHandler === 'function') {
        guestWebContents.session.setPermissionCheckHandler(() => false)
      }
      if (typeof guestWebContents.session.setDevicePermissionHandler === 'function') {
        guestWebContents.session.setDevicePermissionHandler(() => false)
      }
      if (typeof guestWebContents.session.on === 'function') {
        guestWebContents.session.on('will-download', (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault()
        })
      }
      configuredPartitions.add(record.partition)
    }
  }

  function handleDidAttachWebview(ownerWebContents, _event, guestWebContents) {
    if (!ownerWebContents || !isAllowedOwner(ownerWebContents)) {
      destroyGuestWebContents(guestWebContents)
      return false
    }
    const ownerState = owners.get(ownerWebContents.id)
    if (!ownerState) {
      destroyGuestWebContents(guestWebContents)
      return false
    }
    const record = matchPendingRecord(ownerState, guestWebContents)
    if (!record) {
      log('browser-bridge: destroying unmatched attached webview guest')
      destroyGuestWebContents(guestWebContents)
      return false
    }
    record.attached = true
    record.guestWebContents = guestWebContents
    hardenGuestContents(guestWebContents, record)
    return true
  }

  function attachOwner(ownerWebContents) {
    const ownerState = ensureOwner(ownerWebContents, { checkAllowed: false })
    return () => releaseOwner(ownerState.id, { detachOwner: true })
  }

  function dispose() {
    for (const ownerId of [...owners.keys()]) {
      releaseOwner(ownerId, { detachOwner: true })
    }
    for (const record of [...leases.values()]) {
      cleanupLease(record, { destroyGuest: true })
    }
    workspacePartitions.clear()
    configuredPartitions.clear()
  }

  function getStats() {
    return {
      leaseCount: leases.size,
      ownerCount: owners.size,
      partitionCount: workspacePartitions.size,
    }
  }

  return {
    acquire,
    release,
    attachOwner,
    handleWillAttachWebview,
    handleDidAttachWebview,
    releaseOwner,
    dispose,
    getStats,
  }
}

export function setup(ctx = {}) {
  const ipcMain = ctx.ipcMain
  const isAuthorizedMainFrame = typeof ctx.isAuthorizedMainFrame === 'function'
    ? ctx.isAuthorizedMainFrame
    : () => false

  if (ctx.dir) {
    ctx.addPatchFile?.(path.join(ctx.dir, 'cordis.patch.yml'))
  }

  const browserBridge = createBrowserBridge({
    getHostOrigin: ctx.getHostOrigin,
    getSessionFromPartition: ctx.getSessionFromPartition,
    isAllowedOwner: ctx.isAllowedOwner,
    sendOpenRequested: ctx.sendOpenRequested,
    log: typeof ctx.log === 'function'
      ? ctx.log
      : (msg) => ctx.log?.info?.(msg),
  })

  if (ipcMain && typeof ipcMain.handle === 'function') {
    ipcMain.handle(BROWSER_IPC_CHANNELS.acquire, (event, workspace) => {
      if (!isAuthorizedMainFrame(event)) {
        throw new Error('Unauthorized browser:acquire sender')
      }
      return browserBridge.acquire(event.sender, workspace)
    })
    ipcMain.handle(BROWSER_IPC_CHANNELS.release, (event, lease) => {
      if (!isAuthorizedMainFrame(event)) {
        throw new Error('Unauthorized browser:release sender')
      }
      return browserBridge.release(event.sender, lease)
    })
  }

  ctx.addWindowHook?.((win) => {
    browserBridge.attachOwner(win.webContents)
  })

  ctx.onDispose?.(() => {
    if (ipcMain && typeof ipcMain.removeHandler === 'function') {
      ipcMain.removeHandler(BROWSER_IPC_CHANNELS.acquire)
      ipcMain.removeHandler(BROWSER_IPC_CHANNELS.release)
    }
    browserBridge.dispose()
  })

  return browserBridge
}
