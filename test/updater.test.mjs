import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_DESKTOP_UPDATE_URL,
  compareVersions,
  createDesktopUpdater,
  parseLatestMacYml,
  resolveDesktopUpdateUrl,
} from '../src/main/updater.js'

test('resolveDesktopUpdateUrl defaults to empty string and normalizes trailing slash', () => {
  assert.equal(DEFAULT_DESKTOP_UPDATE_URL, '')
  assert.equal(resolveDesktopUpdateUrl({}), '')
  assert.equal(
    resolveDesktopUpdateUrl({ DSH_DESKTOP_UPDATE_URL: 'https://cdn.example.com/desktop' }),
    'https://cdn.example.com/desktop/',
  )
})

test('parseLatestMacYml extracts dmg artifact entry and compareVersions orders semver correctly', () => {
  const yml = [
    'version: 0.1.2',
    'files:',
    '  - url: app-0.1.2-arm64-mac.zip',
    '    sha512: ziphash==',
    '    size: 123',
    '  - url: app-0.1.2-arm64.dmg',
    '    sha512: dmghash==',
    '    size: 456',
    'path: app-0.1.2-arm64-mac.zip',
    "releaseDate: '2026-12-24T00:00:00.000Z'",
  ].join('\n')
  const parsed = parseLatestMacYml(yml, 'https://example.com/releases/desktop/')
  assert.equal(parsed.version, '0.1.2')
  assert.equal(parsed.fileName, 'app-0.1.2-arm64.dmg')
  assert.equal(parsed.downloadUrl, 'https://example.com/releases/desktop/app-0.1.2-arm64.dmg')
  assert.equal(parsed.sha512, 'dmghash==')
  assert.equal(parsed.size, 456)
  assert.equal(compareVersions('0.1.2', '0.1.1'), 1)
})

test('createDesktopUpdater safely skips in development mode or without update URL', async () => {
  let loaderCalled = false
  const devUpdater = createDesktopUpdater({
    app: { isPackaged: false, getVersion: () => '0.1.0' },
    platform: 'win32',
    env: { DSH_DESKTOP_UPDATE_URL: 'https://updates.example.com/desktop' },
    autoUpdaterLoader: () => {
      loaderCalled = true
      throw new Error('should not be called')
    },
  })
  assert.equal(devUpdater.getStatus().supported, false)
  assert.equal(devUpdater.getStatus().status, 'unsupported')
  assert.equal((await devUpdater.checkForUpdates()).status, 'unsupported')
  assert.equal(devUpdater.quitAndInstall().ok, false)

  const unconfigured = createDesktopUpdater({
    app: { isPackaged: true, getVersion: () => '0.1.0' },
    platform: 'win32',
    env: {},
    autoUpdaterLoader: () => {
      loaderCalled = true
      throw new Error('should not be called')
    },
  })
  assert.equal(unconfigured.getStatus().supported, false)
  assert.equal(unconfigured.getStatus().status, 'unsupported')
  assert.equal(loaderCalled, false)
})

test('createDesktopUpdater uses DMG manual-install flow on macOS', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dmg-test-'))
  try {
    const fakeDmg = Buffer.from('fake-dmg-binary-payload')
    const sha512 = createHash('sha512').update(fakeDmg).digest('base64')
    const yml = [
      'version: 0.1.2',
      'files:',
      '  - url: app-0.1.2-arm64.dmg',
      `    sha512: ${sha512}`,
      `    size: ${fakeDmg.length}`,
    ].join('\n')
    const opened = []
    const revealed = []
    const events = []

    const updater = createDesktopUpdater({
      app: {
        isPackaged: true,
        getVersion: () => '0.1.1',
        getPath: () => tmpDir,
      },
      platform: 'darwin',
      shell: {
        openPath: async (p) => { opened.push(p); return '' },
        showItemInFolder: (p) => { revealed.push(p) },
      },
      env: { DSH_DESKTOP_UPDATE_URL: 'https://updates.example.com/desktop' },
      getMainWindow: () => ({
        isDestroyed: () => false,
        webContents: { send: (channel, payload) => events.push({ channel, payload }) },
      }),
      fetchImpl: async (url) => {
        if (url.includes('latest-mac.yml')) {
          return { ok: true, status: 200, text: async () => yml }
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => String(fakeDmg.length) },
          arrayBuffer: async () => fakeDmg.buffer.slice(fakeDmg.byteOffset, fakeDmg.byteOffset + fakeDmg.byteLength),
        }
      },
    })

    const checked = await updater.checkForUpdates()
    assert.equal(checked.installMode, 'dmg')
    assert.equal(checked.status, 'available')
    assert.equal(checked.availableVersion, '0.1.2')
    assert.equal(checked.dmgFileName, 'app-0.1.2-arm64.dmg')

    const downloaded = await updater.downloadUpdate()
    assert.equal(downloaded.status, 'downloaded')
    assert.equal(downloaded.downloadedVersion, '0.1.2')
    const expectedPath = path.join(tmpDir, 'app-0.1.2-arm64.dmg')
    assert.equal(downloaded.downloadedPath, expectedPath)
    assert.deepEqual(fs.readFileSync(expectedPath), fakeDmg)

    const installRes = await updater.quitAndInstall()
    assert.equal(installRes.ok, true)
    assert.equal(installRes.opened, true)
    assert.deepEqual(opened, [expectedPath])

    const revealRes = updater.revealDownload()
    assert.equal(revealRes.ok, true)
    assert.deepEqual(revealed, [expectedPath])
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('createDesktopUpdater handles generic update lifecycle on Windows in packaged mode', async () => {
  class FakeAutoUpdater extends EventEmitter {
    constructor() {
      super()
      this.feed = null
      this.installed = false
    }
    setFeedURL(feed) { this.feed = feed }
    async checkForUpdates() {
      this.emit('checking-for-update')
      this.emit('update-available', { version: '0.2.0' })
    }
    async downloadUpdate() {
      this.emit('download-progress', { percent: 55.4, transferred: 55, total: 100, bytesPerSecond: 10 })
      this.emit('update-downloaded', { version: '0.2.0' })
    }
    quitAndInstall() {
      this.installed = true
    }
  }

  const fake = new FakeAutoUpdater()
  const events = []
  const updater = createDesktopUpdater({
    app: { isPackaged: true, getVersion: () => '0.1.0' },
    platform: 'win32',
    env: { DSH_DESKTOP_UPDATE_URL: 'https://updates.example.com/desktop' },
    getMainWindow: () => ({
      isDestroyed: () => false,
      webContents: { send: (channel, payload) => events.push({ channel, payload }) },
    }),
    autoUpdaterLoader: () => fake,
  })

  const checked = await updater.checkForUpdates()
  assert.equal(checked.installMode, 'auto')
  assert.deepEqual(fake.feed, { provider: 'generic', url: 'https://updates.example.com/desktop/' })
  assert.equal(checked.status, 'available')
  assert.equal(checked.availableVersion, '0.2.0')

  const downloaded = await updater.downloadUpdate()
  assert.equal(downloaded.status, 'downloaded')
  assert.equal(downloaded.downloadedVersion, '0.2.0')
  assert.ok(events.some(e => e.channel === 'shell:update-status' && e.payload.status === 'downloading' && e.payload.progress.percent === 55.4))

  const res = updater.quitAndInstall()
  assert.equal(res.ok, true)
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(fake.installed, true)
})
