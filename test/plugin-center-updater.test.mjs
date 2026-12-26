import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { createPluginCenterUpdater } from '../plugins/core/plugin-center/updater.js'

function makeTempDir(prefix = 'plugin-center-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeBuiltinPlugin(baseDir, id, pkg, extraFiles = {}) {
  const dir = path.join(baseDir, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2))
  fs.writeFileSync(path.join(dir, 'index.js'), extraFiles['index.js'] || 'export function apply() {}\n')
  fs.writeFileSync(path.join(dir, 'client.js'), extraFiles['client.js'] || '// client\n')
  fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), extraFiles['cordis.patch.yml'] || `- insert:\n    - id: ${id}\n      name: '${pkg.name}'\n`)
  return dir
}

function makeTarHeader(name, size, typeflag = '0', mode = 0o644) {
  const header = Buffer.alloc(512, 0)
  header.write(name.slice(0, 100), 0, 'utf8')
  header.write(mode.toString(8).padStart(7, '0') + '\0', 100, 'ascii')
  header.write('0000000\0', 108, 'ascii')
  header.write('0000000\0', 116, 'ascii')
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii')
  header.write('00000000000\0', 136, 'ascii')
  header.fill(0x20, 148, 156) // checksum placeholder
  header.write(typeflag, 156, 'ascii')
  header.write('ustar\0', 257, 'ascii')
  header.write('00', 263, 'ascii')

  let sum = 0
  for (let i = 0; i < 512; i += 1) sum += header[i]
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
  return header
}

function buildTgz(entries) {
  const chunks = []
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(String(entry.content ?? ''), 'utf8')
    chunks.push(makeTarHeader(entry.name, data.length, entry.typeflag || '0'))
    if (data.length > 0) {
      chunks.push(data)
      const rem = data.length % 512
      if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0))
    }
  }
  chunks.push(Buffer.alloc(1024, 0)) // EOF blocks
  return zlib.gzipSync(Buffer.concat(chunks))
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function makePluginTgz({ id, name, version, description = '', extraEntries = [] }) {
  const pkg = { name, version, description, type: 'module' }
  return buildTgz([
    { name: 'package/package.json', content: JSON.stringify(pkg, null, 2) },
    { name: 'package/index.js', content: `export const version = '${version}'\nexport function apply() {}\n` },
    { name: 'package/client.js', content: `// ${id} v${version}\n` },
    { name: 'package/cordis.patch.yml', content: `- insert:\n    - id: ${id}\n      name: '${name}'\n` },
    ...extraEntries,
  ])
}

async function startMockServer(routes) {
  const server = http.createServer((req, res) => {
    const urlPath = new URL(req.url, 'http://127.0.0.1').pathname
    const handler = routes[urlPath]
    if (!handler) {
      res.writeHead(404)
      res.end('Not found')
      return
    }
    if (Buffer.isBuffer(handler)) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end(handler)
      return
    }
    if (typeof handler === 'function') {
      handler(req, res)
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(handler))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

test('1. checkAll filters index.json to only locally built-in plugins', async (t) => {
  const root = makeTempDir()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const extensionsDir = path.join(root, 'extensions')
  const businessDir = path.join(root, 'business')
  const pluginsRoot = path.join(root, 'runtime')
  fs.mkdirSync(pluginsRoot, { recursive: true })

  writeBuiltinPlugin(businessDir, 'alpha', {
    name: '@local/alpha',
    version: '1.0.0',
    desktop: { kind: 'business' },
  })

  const tgz = makePluginTgz({ id: 'alpha', name: '@local/alpha', version: '1.1.0' })
  let unknownRequested = false
  const server = await startMockServer({
    '/plugins/index.json': {
      format: 2,
      updatedAt: '2026-12-26T00:00:00Z',
      plugins: [
        { id: 'alpha', name: 'Alpha', kind: 'business', version: '1.1.0', manifestUrl: './alpha/latest.json' },
        { id: 'unbundled-ghost', name: 'Ghost', kind: 'extension', version: '2.0.0', manifestUrl: './unbundled-ghost/latest.json' },
      ],
    },
    '/plugins/alpha/latest.json': {
      format: 2,
      id: 'alpha',
      name: 'Alpha',
      kind: 'business',
      version: '1.1.0',
      description: 'Alpha business plugin',
      required: false,
      requires: {},
      minDesktopVersion: '1.0.0',
      file: 'alpha-1.1.0.tgz',
      url: './alpha-1.1.0.tgz',
      sha256: sha256Hex(tgz),
      notes: 'Bug fixes',
    },
    '/plugins/unbundled-ghost/latest.json': (_req, res) => {
      unknownRequested = true
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
    },
  })
  t.after(() => server.close())

  const updater = createPluginCenterUpdater({
    indexUrl: `${server.baseUrl}/plugins/index.json`,
    pluginsRoot,
    extensionsDir,
    businessDir,
    desktopVersion: '1.2.0',
  })

  const status = await updater.checkAll()
  assert.equal(unknownRequested, false)
  assert.equal(status.plugins.length, 1)
  assert.equal(status.plugins[0].id, 'alpha')
  assert.equal(status.plugins[0].latestVersion, '1.1.0')
  assert.equal(status.plugins[0].updateAvailable, true)
  assert.equal(status.updateCount, 1)
  assert.equal(status.lastError, null)
})

test('2. installOne extracts valid tgz with matching sha256 and sets pendingRestartVersion', async (t) => {
  const root = makeTempDir()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const extensionsDir = path.join(root, 'extensions')
  const businessDir = path.join(root, 'business')
  const pluginsRoot = path.join(root, 'runtime')

  writeBuiltinPlugin(businessDir, 'sales', {
    name: '@local/sales',
    version: '1.0.0',
    desktop: { kind: 'business' },
  })

  const tgz = makePluginTgz({ id: 'sales', name: '@local/sales', version: '1.2.0' })
  const server = await startMockServer({
    '/plugins/index.json': {
      format: 2,
      updatedAt: '2026-12-26T00:00:00Z',
      plugins: [{ id: 'sales', name: 'Sales', kind: 'business', version: '1.2.0', latestPath: 'sales/latest.json' }],
    },
    '/plugins/sales/latest.json': {
      format: 2,
      id: 'sales',
      name: 'Sales',
      kind: 'business',
      version: '1.2.0',
      description: '',
      required: true,
      requires: {},
      minDesktopVersion: '1.0.0',
      file: 'sales-1.2.0.tgz',
      url: './sales-1.2.0.tgz',
      sha256: sha256Hex(tgz),
      notes: 'Release 1.2.0',
    },
    '/plugins/sales/sales-1.2.0.tgz': tgz,
  })
  t.after(() => server.close())

  const events = []
  const updater = createPluginCenterUpdater({
    indexUrl: `${server.baseUrl}/plugins/index.json`,
    pluginsRoot,
    extensionsDir,
    businessDir,
    desktopVersion: '1.0.0',
    onStatusChange: (s) => events.push(s),
  })

  await updater.checkAll()
  const res = await updater.installOne('sales')
  assert.equal(res.ok, true)
  assert.equal(res.version, '1.2.0')

  const installedPkg = JSON.parse(fs.readFileSync(path.join(pluginsRoot, 'sales', '1.2.0', 'package.json'), 'utf8'))
  assert.equal(installedPkg.version, '1.2.0')
  assert.equal(installedPkg.name, '@local/sales')

  const status = updater.getStatus()
  assert.equal(status.pendingRestartCount, 1)
  assert.equal(status.plugins[0].pendingRestartVersion, '1.2.0')
  assert.equal(status.updateCount, 0)
  assert.ok(events.length >= 2)
})

test('3. installAll updates multiple eligible plugins sequentially', async (t) => {
  const root = makeTempDir()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const extensionsDir = path.join(root, 'extensions')
  const businessDir = path.join(root, 'business')
  const pluginsRoot = path.join(root, 'runtime')

  writeBuiltinPlugin(businessDir, 'biz', { name: '@local/biz', version: '1.0.0', desktop: { kind: 'business' } })
  writeBuiltinPlugin(extensionsDir, 'ext', { name: '@local/ext', version: '0.1.0', desktop: { kind: 'extension', hotUpdate: true } })
  writeBuiltinPlugin(extensionsDir, 'recycle', { name: '@local/recycle', version: '0.1.0', desktop: { kind: 'extension' } })

  const bizTgz = makePluginTgz({ id: 'biz', name: '@local/biz', version: '1.1.0' })
  const extTgz = makePluginTgz({ id: 'ext', name: '@local/ext', version: '0.2.0' })
  let recycleRequested = false

  const server = await startMockServer({
    '/plugins/index.json': {
      format: 2,
      updatedAt: '2026-12-26T00:00:00Z',
      plugins: [
        { id: 'biz', name: 'Biz', kind: 'business', version: '1.1.0', manifestUrl: 'biz/latest.json' },
        { id: 'ext', name: 'Ext', kind: 'extension', version: '0.2.0', manifestUrl: 'ext/latest.json' },
        { id: 'recycle', name: 'Recycle', kind: 'extension', version: '0.9.0', manifestUrl: 'recycle/latest.json' },
      ],
    },
    '/plugins/recycle/latest.json': (_req, res) => {
      recycleRequested = true
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
    },
    '/plugins/biz/latest.json': {
      format: 2,
      id: 'biz',
      name: 'Biz',
      kind: 'business',
      version: '1.1.0',
      required: false,
      requires: {},
      minDesktopVersion: null,
      file: 'biz.tgz',
      url: './biz.tgz',
      sha256: sha256Hex(bizTgz),
      notes: '',
    },
    '/plugins/ext/latest.json': {
      format: 2,
      id: 'ext',
      name: 'Ext',
      kind: 'extension',
      version: '0.2.0',
      required: false,
      requires: {},
      minDesktopVersion: null,
      file: 'ext.tgz',
      url: './ext.tgz',
      sha256: sha256Hex(extTgz),
      notes: '',
    },
    '/plugins/biz/biz.tgz': bizTgz,
    '/plugins/ext/ext.tgz': extTgz,
  })
  t.after(() => server.close())

  const updater = createPluginCenterUpdater({
    indexUrl: `${server.baseUrl}/plugins/index.json`,
    pluginsRoot,
    extensionsDir,
    businessDir,
    desktopVersion: '2.0.0',
  })

  await updater.checkAll()
  assert.equal(recycleRequested, false)
  const preStatus = updater.getStatus()
  assert.equal(preStatus.updateCount, 2)
  const recycleItem = preStatus.plugins.find((p) => p.id === 'recycle')
  assert.equal(recycleItem.hotUpdate, false)
  assert.equal(recycleItem.updateAvailable, false)

  const blockedRecycle = await updater.installOne('recycle')
  assert.equal(blockedRecycle.ok, false)
  assert.match(blockedRecycle.error, /不支持单独热更新/)

  const summary = await updater.installAll()
  assert.equal(summary.ok, true)
  assert.equal(summary.installed.length, 2)
  assert.equal(summary.failed.length, 0)
  assert.ok(fs.existsSync(path.join(pluginsRoot, 'biz', '1.1.0', 'package.json')))
  assert.ok(fs.existsSync(path.join(pluginsRoot, 'ext', '0.2.0', 'package.json')))
  assert.equal(updater.getStatus().pendingRestartCount, 2)
})

test('4. sha256 mismatch rejects install without writing target directory', async (t) => {
  const root = makeTempDir()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const extensionsDir = path.join(root, 'extensions')
  const businessDir = path.join(root, 'business')
  const pluginsRoot = path.join(root, 'runtime')

  writeBuiltinPlugin(extensionsDir, 'helper', { name: '@local/helper', version: '1.0.0', desktop: { kind: 'extension', hotUpdate: true } })
  const tgz = makePluginTgz({ id: 'helper', name: '@local/helper', version: '1.1.0' })

  const server = await startMockServer({
    '/plugins/index.json': {
      format: 2,
      updatedAt: '2026-12-26T00:00:00Z',
      plugins: [{ id: 'helper', name: 'Helper', kind: 'extension', version: '1.1.0', manifestUrl: 'helper/latest.json' }],
    },
    '/plugins/helper/latest.json': {
      format: 2,
      id: 'helper',
      name: 'Helper',
      kind: 'extension',
      version: '1.1.0',
      required: false,
      requires: {},
      minDesktopVersion: null,
      file: 'helper.tgz',
      url: './helper.tgz',
      sha256: '0'.repeat(64),
      notes: '',
    },
    '/plugins/helper/helper.tgz': tgz,
  })
  t.after(() => server.close())

  const updater = createPluginCenterUpdater({
    indexUrl: `${server.baseUrl}/plugins/index.json`,
    pluginsRoot,
    extensionsDir,
    businessDir,
    desktopVersion: '1.0.0',
  })

  await updater.checkAll()
  const res = await updater.installOne('helper')
  assert.equal(res.ok, false)
  assert.match(res.error, /SHA-256/)
  assert.equal(fs.existsSync(path.join(pluginsRoot, 'helper', '1.1.0')), false)
})

test('5. tar path traversal (../evil.js) is rejected safely', async (t) => {
  const root = makeTempDir()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const extensionsDir = path.join(root, 'extensions')
  const businessDir = path.join(root, 'business')
  const pluginsRoot = path.join(root, 'runtime')

  writeBuiltinPlugin(extensionsDir, 'safe', { name: '@local/safe', version: '1.0.0', desktop: { kind: 'extension', hotUpdate: true } })
  const badTgz = makePluginTgz({
    id: 'safe',
    name: '@local/safe',
    version: '1.1.0',
    extraEntries: [{ name: '../evil.js', content: 'console.log("pwned")' }],
  })

  const server = await startMockServer({
    '/plugins/index.json': {
      format: 2,
      updatedAt: '2026-12-26T00:00:00Z',
      plugins: [{ id: 'safe', name: 'Safe', kind: 'extension', version: '1.1.0', manifestUrl: 'safe/latest.json' }],
    },
    '/plugins/safe/latest.json': {
      format: 2,
      id: 'safe',
      name: 'Safe',
      kind: 'extension',
      version: '1.1.0',
      required: false,
      requires: {},
      minDesktopVersion: null,
      file: 'safe.tgz',
      url: './safe.tgz',
      sha256: sha256Hex(badTgz),
      notes: '',
    },
    '/plugins/safe/safe.tgz': badTgz,
  })
  t.after(() => server.close())

  const updater = createPluginCenterUpdater({
    indexUrl: `${server.baseUrl}/plugins/index.json`,
    pluginsRoot,
    extensionsDir,
    businessDir,
    desktopVersion: '1.0.0',
  })

  await updater.checkAll()
  const res = await updater.installOne('safe')
  assert.equal(res.ok, false)
  assert.match(res.error, /path traversal/i)
  assert.equal(fs.existsSync(path.join(pluginsRoot, 'safe', '1.1.0')), false)
  assert.equal(fs.existsSync(path.join(pluginsRoot, 'safe', 'evil.js')), false)
})

test('6. minDesktopVersion incompatibility sets blockedReason and blocks install', async (t) => {
  const root = makeTempDir()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const extensionsDir = path.join(root, 'extensions')
  const businessDir = path.join(root, 'business')
  const pluginsRoot = path.join(root, 'runtime')

  writeBuiltinPlugin(businessDir, 'crm', { name: '@local/crm', version: '1.0.0', desktop: { kind: 'business' } })
  const tgz = makePluginTgz({ id: 'crm', name: '@local/crm', version: '2.0.0' })

  const server = await startMockServer({
    '/plugins/index.json': {
      format: 2,
      updatedAt: '2026-12-26T00:00:00Z',
      plugins: [{ id: 'crm', name: 'CRM', kind: 'business', version: '2.0.0', manifestUrl: 'crm/latest.json' }],
    },
    '/plugins/crm/latest.json': {
      format: 2,
      id: 'crm',
      name: 'CRM',
      kind: 'business',
      version: '2.0.0',
      required: false,
      requires: {},
      minDesktopVersion: '3.0.0',
      file: 'crm.tgz',
      url: './crm.tgz',
      sha256: sha256Hex(tgz),
      notes: '',
    },
    '/plugins/crm/crm.tgz': tgz,
  })
  t.after(() => server.close())

  const updater = createPluginCenterUpdater({
    indexUrl: `${server.baseUrl}/plugins/index.json`,
    pluginsRoot,
    extensionsDir,
    businessDir,
    desktopVersion: '1.5.0',
  })

  const status = await updater.checkAll()
  assert.match(status.plugins[0].blockedReason, /桌面端.*v3\.0\.0/)
  assert.equal(status.updateCount, 0)

  const res = await updater.installOne('crm')
  assert.equal(res.ok, false)
  assert.match(res.error, /v3\.0\.0/)
})

test('7. requires incompatibility sets blockedReason and blocks install', async (t) => {
  const root = makeTempDir()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const extensionsDir = path.join(root, 'extensions')
  const businessDir = path.join(root, 'business')
  const pluginsRoot = path.join(root, 'runtime')

  writeBuiltinPlugin(extensionsDir, 'base-ext', { name: '@local/base-ext', version: '1.0.0', desktop: { kind: 'extension' } })
  writeBuiltinPlugin(businessDir, 'app-biz', { name: '@local/app-biz', version: '1.0.0', desktop: { kind: 'business' } })
  const tgz = makePluginTgz({ id: 'app-biz', name: '@local/app-biz', version: '1.5.0' })

  const server = await startMockServer({
    '/plugins/index.json': {
      format: 2,
      updatedAt: '2026-12-26T00:00:00Z',
      plugins: [{ id: 'app-biz', name: 'App Biz', kind: 'business', version: '1.5.0', manifestUrl: 'app-biz/latest.json' }],
    },
    '/plugins/app-biz/latest.json': {
      format: 2,
      id: 'app-biz',
      name: 'App Biz',
      kind: 'business',
      version: '1.5.0',
      required: false,
      requires: { '@local/base-ext': '>=2.0.0' },
      minDesktopVersion: null,
      file: 'app-biz.tgz',
      url: './app-biz.tgz',
      sha256: sha256Hex(tgz),
      notes: '',
    },
    '/plugins/app-biz/app-biz.tgz': tgz,
  })
  t.after(() => server.close())

  const updater = createPluginCenterUpdater({
    indexUrl: `${server.baseUrl}/plugins/index.json`,
    pluginsRoot,
    extensionsDir,
    businessDir,
    desktopVersion: '2.0.0',
  })

  const status = await updater.checkAll()
  const biz = status.plugins.find((p) => p.id === 'app-biz')
  assert.match(biz.blockedReason, /@local\/base-ext >=2\.0\.0/)
  assert.equal(status.updateCount, 0)

  const res = await updater.installOne('app-biz')
  assert.equal(res.ok, false)
  assert.match(res.error, /@local\/base-ext/)
})

test('8. network failure degrades gracefully and preserves last state', async (t) => {
  const root = makeTempDir()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const extensionsDir = path.join(root, 'extensions')
  const businessDir = path.join(root, 'business')
  const pluginsRoot = path.join(root, 'runtime')

  writeBuiltinPlugin(businessDir, 'alpha', { name: '@local/alpha', version: '1.0.0', desktop: { kind: 'business' } })
  const tgz = makePluginTgz({ id: 'alpha', name: '@local/alpha', version: '1.1.0' })

  let shouldFail = false
  const server = await startMockServer({
    '/plugins/index.json': (_req, res) => {
      if (shouldFail) {
        res.writeHead(503)
        res.end('Service Unavailable')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        format: 2,
        updatedAt: '2026-12-26T00:00:00Z',
        plugins: [{ id: 'alpha', name: 'Alpha', kind: 'business', version: '1.1.0', manifestUrl: 'alpha/latest.json' }],
      }))
    },
    '/plugins/alpha/latest.json': {
      format: 2,
      id: 'alpha',
      name: 'Alpha',
      kind: 'business',
      version: '1.1.0',
      required: false,
      requires: {},
      minDesktopVersion: null,
      file: 'alpha.tgz',
      url: './alpha.tgz',
      sha256: sha256Hex(tgz),
      notes: 'Kept note',
    },
  })
  t.after(() => server.close())

  const updater = createPluginCenterUpdater({
    indexUrl: `${server.baseUrl}/plugins/index.json`,
    pluginsRoot,
    extensionsDir,
    businessDir,
    desktopVersion: '1.0.0',
  })

  const first = await updater.checkAll()
  assert.equal(first.updateCount, 1)
  assert.equal(first.lastError, null)

  shouldFail = true
  const second = await updater.checkAll()
  assert.ok(second.lastError)
  assert.equal(second.updateCount, 1)
  assert.equal(second.plugins[0].latestVersion, '1.1.0')
  assert.equal(second.plugins[0].notes, 'Kept note')
})
