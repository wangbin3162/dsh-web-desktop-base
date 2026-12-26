import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  createBrowserBridge,
  extractBootstrapLease,
  normalizeWorkspaceKey,
  parseAllowedBrowserUrl,
} from '../plugins/core/browser/main.js'

function createMockSession() {
  const emitter = new EventEmitter()
  emitter.permissionRequestHandler = null
  emitter.permissionCheckHandler = null
  emitter.devicePermissionHandler = null
  emitter.setPermissionRequestHandler = (fn) => { emitter.permissionRequestHandler = fn }
  emitter.setPermissionCheckHandler = (fn) => { emitter.permissionCheckHandler = fn }
  emitter.setDevicePermissionHandler = (fn) => { emitter.devicePermissionHandler = fn }
  return emitter
}

function createMockWebContents(id, { url = '', session = null } = {}) {
  const emitter = new EventEmitter()
  let destroyed = false
  let currentUrl = url
  emitter.id = id
  emitter.session = session
  emitter.windowOpenHandler = null
  emitter.closeCalls = []
  emitter.getURL = () => currentUrl
  emitter.setURL = (next) => { currentUrl = next }
  emitter.isDestroyed = () => destroyed
  emitter.setWindowOpenHandler = (fn) => { emitter.windowOpenHandler = fn }
  emitter.close = (opts) => {
    emitter.closeCalls.push(opts)
    destroyed = true
    emitter.emit('destroyed')
  }
  return emitter
}

function createEvent() {
  let defaultPrevented = false
  return {
    get defaultPrevented() { return defaultPrevented },
    preventDefault() { defaultPrevented = true },
  }
}

function setupBridge(extra = {}) {
  const sessions = new Map()
  const openEvents = []
  const logs = []
  let seq = 0
  const bridge = createBrowserBridge({
    getHostOrigin: () => 'http://127.0.0.1:43123',
    getSessionFromPartition: (partition) => {
      if (!sessions.has(partition)) sessions.set(partition, createMockSession())
      return sessions.get(partition)
    },
    sendOpenRequested: (owner, payload) => {
      openEvents.push({ ownerId: owner.id, ...payload })
    },
    createLeaseId: () => `lease-${++seq}`,
    processSalt: 'test-salt',
    log: (msg) => logs.push(msg),
    ...extra,
  })
  return { bridge, sessions, openEvents, logs }
}

test('helper validators enforce workspace and URL boundaries', () => {
  assert.equal(normalizeWorkspaceKey(' cwd:/tmp/ws '), 'cwd:/tmp/ws')
  assert.equal(normalizeWorkspaceKey(''), null)
  assert.equal(normalizeWorkspaceKey('   '), null)
  assert.equal(normalizeWorkspaceKey(null), null)
  assert.equal(normalizeWorkspaceKey('cwd:/bad\npath'), null)
  assert.equal(normalizeWorkspaceKey('x'.repeat(5000)), null)

  assert.equal(extractBootstrapLease('about:blank#lease-1'), 'lease-1')
  assert.equal(extractBootstrapLease('about:blank'), null)
  assert.equal(extractBootstrapLease('about:blank#'), null)
  assert.equal(extractBootstrapLease('https://example.com/#lease-1'), null)

  const opts = { hostOrigin: 'http://127.0.0.1:43123', allowAboutBlank: true, bootstrapUrl: 'about:blank#lease-1' }
  assert.equal(parseAllowedBrowserUrl('https://example.com/a', opts), 'https://example.com/a')
  assert.equal(parseAllowedBrowserUrl('http://127.0.0.1:8080/app', opts), 'http://127.0.0.1:8080/app')
  assert.equal(parseAllowedBrowserUrl('about:blank', opts), 'about:blank')
  assert.equal(parseAllowedBrowserUrl('about:blank#lease-1', opts), 'about:blank#lease-1')
  assert.equal(parseAllowedBrowserUrl('about:blank#other', opts), null)
  assert.equal(parseAllowedBrowserUrl('http://127.0.0.1:43123/api', opts), null)
  assert.equal(parseAllowedBrowserUrl('http://user:pass@example.com/', opts), null)
  assert.equal(parseAllowedBrowserUrl('file:///etc/passwd', opts), null)
  assert.equal(parseAllowedBrowserUrl('javascript:alert(1)', opts), null)
  assert.equal(parseAllowedBrowserUrl('data:text/html,<script>', opts), null)
  assert.equal(parseAllowedBrowserUrl('blob:https://example.com/123', opts), null)
})

test('acquire shares process-local non-persist partition per workspace and isolates others', () => {
  const { bridge } = setupBridge()
  const owner = createMockWebContents(1)

  const r1 = bridge.acquire(owner, 'cwd:/workspace/a')
  const r2 = bridge.acquire(owner, '  cwd:/workspace/a  ')
  const r3 = bridge.acquire(owner, 'cwd:/workspace/b')
  const r4 = bridge.acquire(owner, '')
  const r5 = bridge.acquire(owner, null)

  assert.notEqual(r1.lease, r2.lease)
  assert.equal(r1.partition, r2.partition)
  assert.notEqual(r1.partition, r3.partition)
  assert.notEqual(r4.partition, r5.partition)
  assert.notEqual(r4.partition, r1.partition)

  for (const r of [r1, r2, r3, r4, r5]) {
    assert.equal(r.partition.startsWith('persist:'), false)
  }
  assert.deepEqual(bridge.getStats(), { leaseCount: 5, ownerCount: 1, partitionCount: 2 })
})

test('release enforces owner boundary, is idempotent, and destroys attached guest', async () => {
  const { bridge, sessions } = setupBridge()
  const owner1 = createMockWebContents(1)
  const owner2 = createMockWebContents(2)
  const res = bridge.acquire(owner1, 'cwd:/ws')

  const guest = createMockWebContents(10, {
    url: `about:blank#${res.lease}`,
    session: sessions.get(res.partition),
  })
  const attachEvent = createEvent()
  owner1.emit('will-attach-webview', attachEvent, {}, { src: `about:blank#${res.lease}`, partition: res.partition })
  assert.equal(attachEvent.defaultPrevented, false)
  owner1.emit('did-attach-webview', createEvent(), guest)

  await assert.rejects(() => bridge.release(owner2, res.lease), /another owner/i)
  assert.equal(guest.isDestroyed(), false)

  await bridge.release(owner1, res.lease)
  assert.equal(guest.isDestroyed(), true)
  assert.deepEqual(guest.closeCalls, [{ waitForBeforeUnload: false }])
  assert.equal(bridge.getStats().leaseCount, 0)

  // Idempotent on already-released and unknown leases.
  await bridge.release(owner1, res.lease)
  await bridge.release(owner1, 'does-not-exist')
})

test('will-attach-webview validates lease, partition, src, and hardens webPreferences', () => {
  const { bridge, sessions } = setupBridge()
  const owner1 = createMockWebContents(1)
  const owner2 = createMockWebContents(2)
  bridge.attachOwner(owner2)

  const res = bridge.acquire(owner1, 'cwd:/ws')

  // Valid attach hardens preferences.
  const prefs = {
    preload: '/evil/preload.js',
    preloadURL: 'file:///evil.js',
    nodeIntegration: true,
    nodeIntegrationInSubFrames: true,
    contextIsolation: false,
    sandbox: false,
    webSecurity: false,
    allowRunningInsecureContent: true,
    experimentalFeatures: true,
    safeDialogs: false,
  }
  const okEvent = createEvent()
  owner1.emit('will-attach-webview', okEvent, prefs, { src: `about:blank#${res.lease}`, partition: res.partition })
  assert.equal(okEvent.defaultPrevented, false)
  assert.equal('preload' in prefs, false)
  assert.equal('preloadURL' in prefs, false)
  assert.equal(prefs.nodeIntegration, false)
  assert.equal(prefs.nodeIntegrationInSubFrames, false)
  assert.equal(prefs.contextIsolation, true)
  assert.equal(prefs.sandbox, true)
  assert.equal(prefs.webSecurity, true)
  assert.equal(prefs.allowRunningInsecureContent, false)
  assert.equal(prefs.experimentalFeatures, false)
  assert.equal(prefs.safeDialogs, true)

  // Attach guest once, then reuse of same lease must be blocked.
  const guest = createMockWebContents(11, {
    url: `about:blank#${res.lease}`,
    session: sessions.get(res.partition),
  })
  owner1.emit('did-attach-webview', createEvent(), guest)

  const reuseEvent = createEvent()
  owner1.emit('will-attach-webview', reuseEvent, {}, { src: `about:blank#${res.lease}`, partition: res.partition })
  assert.equal(reuseEvent.defaultPrevented, true)

  // Fresh lease for negative checks.
  const res2 = bridge.acquire(owner1, 'cwd:/ws')
  const cases = [
    [owner1, { src: `about:blank#${res2.lease}`, partition: 'wrong-partition' }],
    [owner1, { src: 'file:///etc/passwd', partition: res2.partition }],
    [owner1, { src: 'javascript:alert(1)', partition: res2.partition }],
    [owner1, { src: 'https://example.com', partition: res2.partition }],
    [owner1, { src: 'about:blank#unknown-lease', partition: res2.partition }],
    [owner2, { src: `about:blank#${res2.lease}`, partition: res2.partition }],
  ]
  for (const [targetOwner, params] of cases) {
    const ev = createEvent()
    targetOwner.emit('will-attach-webview', ev, {}, params)
    assert.equal(ev.defaultPrevented, true, `expected deny for ${JSON.stringify(params)}`)
  }
})

test('did-attach-webview enforces popup, navigation, redirect, permission, download, and unload policies', () => {
  const { bridge, sessions, openEvents } = setupBridge()
  const owner = createMockWebContents(1)
  const res = bridge.acquire(owner, 'cwd:/ws')
  const guestSession = sessions.get(res.partition)
  const guest = createMockWebContents(12, { url: `about:blank#${res.lease}`, session: guestSession })

  owner.emit('will-attach-webview', createEvent(), {}, { src: `about:blank#${res.lease}`, partition: res.partition })
  owner.emit('did-attach-webview', createEvent(), guest)

  // Permissions & downloads are denied by default.
  let permissionAllowed = null
  guestSession.permissionRequestHandler(guest, 'geolocation', (val) => { permissionAllowed = val })
  assert.equal(permissionAllowed, false)
  assert.equal(guestSession.permissionCheckHandler(guest, 'notifications'), false)
  assert.equal(guestSession.devicePermissionHandler({ deviceType: 'usb' }), false)
  const downloadEvent = createEvent()
  guestSession.emit('will-download', downloadEvent)
  assert.equal(downloadEvent.defaultPrevented, true)

  // Native popups are denied; external http(s) forwards to onOpenRequested.
  assert.deepEqual(guest.windowOpenHandler({ url: 'https://example.com/docs' }), { action: 'deny' })
  assert.deepEqual(guest.windowOpenHandler({ url: 'http://127.0.0.1:43123/secret' }), { action: 'deny' })
  assert.deepEqual(guest.windowOpenHandler({ url: 'file:///etc/passwd' }), { action: 'deny' })
  assert.deepEqual(guest.windowOpenHandler({ url: 'javascript:alert(1)' }), { action: 'deny' })
  assert.deepEqual(openEvents, [
    { ownerId: 1, lease: res.lease, url: 'https://example.com/docs' },
  ])

  // will-navigate and will-redirect block forbidden targets and allow external http(s).
  for (const eventName of ['will-navigate', 'will-redirect']) {
    const allowedEv = Object.assign(createEvent(), { url: 'https://example.org/next' })
    guest.emit(eventName, allowedEv)
    assert.equal(allowedEv.defaultPrevented, false)

    const blankEv = Object.assign(createEvent(), { url: 'about:blank' })
    guest.emit(eventName, blankEv)
    assert.equal(blankEv.defaultPrevented, false)

    for (const blockedUrl of ['file:///etc/hosts', 'javascript:void(0)', 'http://127.0.0.1:43123/', 'https://u:p@example.com']) {
      const blockedEv = Object.assign(createEvent(), { url: blockedUrl })
      guest.emit(eventName, blockedEv)
      assert.equal(blockedEv.defaultPrevented, true, `expected ${eventName} deny for ${blockedUrl}`)
    }
  }

  // will-prevent-unload prevents guest from blocking navigation/close.
  const unloadEv = createEvent()
  guest.emit('will-prevent-unload', unloadEv)
  assert.equal(unloadEv.defaultPrevented, true)

  // Stray unmatched guest is destroyed immediately.
  const strayGuest = createMockWebContents(99, { url: 'about:blank#fake', session: guestSession })
  owner.emit('did-attach-webview', createEvent(), strayGuest)
  assert.equal(strayGuest.isDestroyed(), true)
})

test('owner navigation reload, render crash, and destroy reclaim leases cleanly', () => {
  const { bridge, sessions } = setupBridge()
  const owner = createMockWebContents(1)

  const r1 = bridge.acquire(owner, 'cwd:/ws')
  const g1 = createMockWebContents(21, { url: `about:blank#${r1.lease}`, session: sessions.get(r1.partition) })
  owner.emit('will-attach-webview', createEvent(), {}, { src: `about:blank#${r1.lease}`, partition: r1.partition })
  owner.emit('did-attach-webview', createEvent(), g1)

  // Same-document or subframe navigation must NOT drop active leases.
  owner.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  owner.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
  assert.equal(bridge.getStats().leaseCount, 1)
  assert.equal(g1.isDestroyed(), false)

  // Full main-frame navigation reclaims the lease and destroys the guest.
  owner.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  assert.equal(bridge.getStats().leaseCount, 0)
  assert.equal(g1.isDestroyed(), true)

  // Owner render-process-gone reclaims leases.
  const r2 = bridge.acquire(owner, 'cwd:/ws')
  const g2 = createMockWebContents(22, { url: `about:blank#${r2.lease}`, session: sessions.get(r2.partition) })
  owner.emit('will-attach-webview', createEvent(), {}, { src: `about:blank#${r2.lease}`, partition: r2.partition })
  owner.emit('did-attach-webview', createEvent(), g2)
  owner.emit('render-process-gone')
  assert.equal(bridge.getStats().leaseCount, 0)
  assert.equal(g2.isDestroyed(), true)

  // Owner destroyed reclaims leases and removes owner tracking.
  const r3 = bridge.acquire(owner, 'cwd:/ws')
  const g3 = createMockWebContents(23, { url: `about:blank#${r3.lease}`, session: sessions.get(r3.partition) })
  owner.emit('will-attach-webview', createEvent(), {}, { src: `about:blank#${r3.lease}`, partition: r3.partition })
  owner.emit('did-attach-webview', createEvent(), g3)
  owner.emit('destroyed')
  assert.equal(bridge.getStats().leaseCount, 0)
  assert.equal(bridge.getStats().ownerCount, 0)
  assert.equal(g3.isDestroyed(), true)
})

test('attachOwner works before mainWindow ref is assigned while acquire/release still check isAllowedOwner', async () => {
  let mainWindowWebContents = null
  const { bridge } = setupBridge({
    isAllowedOwner: sender => Boolean(mainWindowWebContents && sender.id === mainWindowWebContents.id),
  })
  const owner = createMockWebContents(42)

  // Called during createMainWindow(...) before mainWindow is assigned.
  bridge.attachOwner(owner)
  assert.throws(() => bridge.acquire(owner, 'cwd:/ws'), /Unauthorized/)

  mainWindowWebContents = owner
  const res = bridge.acquire(owner, 'cwd:/ws')
  assert.equal(bridge.getStats().leaseCount, 1)

  const stranger = createMockWebContents(99)
  assert.throws(() => bridge.acquire(stranger, 'cwd:/ws'), /Unauthorized/)
  await assert.rejects(() => bridge.release(stranger, res.lease), /Unauthorized/)

  await bridge.release(owner, res.lease)
  assert.equal(bridge.getStats().leaseCount, 0)
})
