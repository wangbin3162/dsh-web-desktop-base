import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  checkPluginCompatibility,
  cleanupAllStalePluginDirs,
  clearFailedVersion,
  compareVersions,
  computeRollbackTargets,
  discoverBuiltinPlugins,
  findEnabledDependents,
  isNewerVersion,
  loadBuiltinState,
  loadFailedVersions,
  loadLastGood,
  markVersionFailed,
  readPluginManifest,
  resolveActivePlugin,
  resolveAllActivePlugins,
  saveLastGood,
  setPluginBuiltinEnabled,
} from '../src/main/plugin-manager.js'

function writePlugin(dir, {
  name = '@local/alpha',
  version = '0.1.0',
  description = '',
  desktop = undefined,
  valid = true,
} = {}) {
  fs.mkdirSync(dir, { recursive: true })
  const pkg = { name, version }
  if (description) pkg.description = description
  if (desktop !== undefined) pkg.desktop = desktop
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2), 'utf8')
  if (valid) {
    fs.writeFileSync(path.join(dir, 'index.js'), 'export default {}\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'client.js'), '// client\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), '[]\n', 'utf8')
  }
}

function withTmp(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-pm-test-'))
  try {
    fn(tmp)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

function createThreeMockBuiltins(tmp) {
  const extensionsDir = path.join(tmp, 'builtin', 'extensions')
  const businessDir = path.join(tmp, 'builtin', 'business')
  const pluginsRoot = path.join(tmp, 'runtime-plugins')

  writePlugin(path.join(extensionsDir, 'alpha'), {
    name: '@local/alpha',
    version: '0.2.0',
    description: 'Alpha extension',
    desktop: { kind: 'extension', required: false, hotUpdate: true, minDesktopVersion: '0.1.0' },
  })
  writePlugin(path.join(extensionsDir, 'beta'), {
    name: '@local/beta',
    version: '0.1.0',
    description: 'Beta extension depending on alpha',
    desktop: { kind: 'extension', required: false, requires: { '@local/alpha': '>=0.2.0' } },
  })
  writePlugin(path.join(businessDir, 'gamma'), {
    name: '@local/gamma',
    version: '1.0.0',
    description: 'Gamma required business plugin',
    desktop: { kind: 'business', required: true, minDesktopVersion: '0.1.0' },
  })

  // Noise entries that should be skipped
  fs.mkdirSync(path.join(extensionsDir, '.hidden'), { recursive: true })
  fs.writeFileSync(path.join(extensionsDir, 'README.md'), 'ignore', 'utf8')

  return { extensionsDir, businessDir, pluginsRoot }
}

test('compareVersions and isNewerVersion handle semver and prereleases', () => {
  assert.equal(compareVersions('0.2.10', '0.2.9'), 1)
  assert.equal(compareVersions('0.3.0', '0.2.17'), 1)
  assert.equal(compareVersions('0.2.17', '0.2.17'), 0)
  assert.equal(compareVersions('0.2.17-beta.1', '0.2.17'), -1)
  assert.equal(isNewerVersion('0.2.18', '0.2.17'), true)
  assert.equal(isNewerVersion('0.2.17', '0.3.0'), false)
})

test('readPluginManifest normalizes description and desktop metadata', () => {
  withTmp((tmp) => {
    const dir = path.join(tmp, 'ext')
    writePlugin(dir, {
      name: '@local/ext',
      version: '1.2.3',
      description: '  Demo ext  ',
      desktop: { kind: 'extension', required: 1, requires: { '@local/alpha': '>=0.2.0', '': 'bad' }, minDesktopVersion: '0.2.0' },
    })
    const manifest = readPluginManifest(dir)
    assert.deepEqual(manifest, {
      name: '@local/ext',
      displayName: null,
      version: '1.2.3',
      description: 'Demo ext',
      desktop: {
        kind: 'extension',
        required: true,
        hotUpdate: null,
        requires: { '@local/alpha': '>=0.2.0' },
        minDesktopVersion: '0.2.0',
      },
    })
  })
})

test('discoverBuiltinPlugins and resolveAllActivePlugins support multi-plugin selection', () => {
  withTmp((tmp) => {
    const { extensionsDir, businessDir, pluginsRoot } = createThreeMockBuiltins(tmp)
    const builtins = discoverBuiltinPlugins({ extensionsDir, businessDir })
    assert.deepEqual(builtins.map((b) => b.id), ['alpha', 'beta', 'gamma'])
    assert.equal(builtins[0].kind, 'extension')
    assert.equal(builtins[0].hotUpdate, true)
    assert.equal(builtins[1].kind, 'extension')
    assert.equal(builtins[1].hotUpdate, false)
    assert.equal(builtins[2].kind, 'business')
    assert.equal(builtins[2].required, true)
    assert.equal(builtins[2].hotUpdate, true)

    // Hot updates: alpha (explicit hotUpdate: true) has valid 0.2.5 + invalid 0.9.9 + wrong pkg 1.0.0;
    // beta (default extension hotUpdate: false) must ignore hot-update dirs and stay builtin;
    // gamma (business) has older 0.9.0
    writePlugin(path.join(pluginsRoot, 'alpha', '0.2.5'), { name: '@local/alpha', version: '0.2.5' })
    writePlugin(path.join(pluginsRoot, 'alpha', '0.9.9-broken'), { name: '@local/alpha', version: '0.9.9', valid: false })
    writePlugin(path.join(pluginsRoot, 'alpha', '1.0.0-wrong'), { name: '@other/alpha', version: '1.0.0' })
    writePlugin(path.join(pluginsRoot, 'beta', '0.9.0'), { name: '@local/beta', version: '0.9.0' })
    writePlugin(path.join(pluginsRoot, 'gamma', '0.9.0'), { name: '@local/gamma', version: '0.9.0' })
    fs.mkdirSync(path.join(pluginsRoot, 'gamma', '.tmp-1.1.0-123'), { recursive: true })

    const activeMap = resolveAllActivePlugins({ builtins, pluginsRoot })
    assert.equal(activeMap.alpha.source, 'hot-update')
    assert.equal(activeMap.alpha.version, '0.2.5')
    assert.equal(activeMap.alpha.builtinVersion, '0.2.0')
    assert.equal(activeMap.beta.source, 'builtin')
    assert.equal(activeMap.beta.version, '0.1.0')
    assert.equal(activeMap.beta.hotUpdate, false)
    assert.equal(activeMap.gamma.source, 'builtin')
    assert.equal(activeMap.gamma.version, '1.0.0')

    const removed = cleanupAllStalePluginDirs({
      builtins,
      pluginsRoot,
      keepVersions: { alpha: '0.2.5' },
    })
    assert.ok(removed.gamma.includes('0.9.0'))
    assert.ok(removed.gamma.includes('.tmp-1.1.0-123'))
    assert.equal(fs.existsSync(path.join(pluginsRoot, 'alpha', '0.2.5')), true)
  })
})

test('per-plugin failed-versions blacklist is isolated between plugins', () => {
  withTmp((tmp) => {
    const { extensionsDir, businessDir, pluginsRoot } = createThreeMockBuiltins(tmp)
    const builtins = discoverBuiltinPlugins({ extensionsDir, businessDir })
    const alpha = builtins.find((b) => b.id === 'alpha')
    const beta = builtins.find((b) => b.id === 'beta')

    writePlugin(path.join(pluginsRoot, 'alpha', '0.3.0'), { name: '@local/alpha', version: '0.3.0' })
    writePlugin(path.join(pluginsRoot, 'beta', '0.3.0'), { name: '@local/beta', version: '0.3.0' })

    markVersionFailed(pluginsRoot, 'beta', '0.3.0', 'crash on boot')
    assert.ok(loadFailedVersions(pluginsRoot, 'beta')['0.3.0'])
    assert.equal(loadFailedVersions(pluginsRoot, 'alpha')['0.3.0'], undefined)

    const resolvedAlpha = resolveActivePlugin({
      id: alpha.id,
      packageName: alpha.packageName,
      builtinDir: alpha.dir,
      pluginsRoot,
    })
    const resolvedBeta = resolveActivePlugin({
      id: beta.id,
      packageName: beta.packageName,
      builtinDir: beta.dir,
      pluginsRoot,
    })
    assert.equal(resolvedAlpha.source, 'hot-update')
    assert.equal(resolvedAlpha.version, '0.3.0')
    assert.equal(resolvedBeta.source, 'builtin')
    assert.equal(resolvedBeta.version, '0.1.0')

    clearFailedVersion(pluginsRoot, 'beta', '0.3.0')
    assert.equal(
      resolveActivePlugin({
        id: beta.id,
        packageName: beta.packageName,
        builtinDir: beta.dir,
        pluginsRoot,
      }).version,
      '0.3.0',
    )
  })
})

test('targeted rollback isolates newly changed hot-update and falls back all when unchanged', () => {
  withTmp((tmp) => {
    const pluginsRoot = path.join(tmp, 'runtime-plugins')
    const previousActive = {
      alpha: { version: '0.3.0', source: 'hot-update' },
      beta: { version: '0.2.0', source: 'hot-update' },
      gamma: { version: '1.0.0', source: 'builtin' },
    }
    saveLastGood(pluginsRoot, previousActive)
    const lastGood = loadLastGood(pluginsRoot)
    assert.equal(lastGood.plugins.alpha.version, '0.3.0')
    assert.equal(lastGood.plugins.beta.version, '0.2.0')

    // Case 1: alpha stayed at 0.3.0 (known good), beta updated to 0.3.0 (changed) -> only blacklist beta
    const currentWithNewBeta = {
      alpha: { version: '0.3.0', source: 'hot-update' },
      beta: { version: '0.3.0', source: 'hot-update' },
      gamma: { version: '1.0.0', source: 'builtin' },
    }
    const targeted = computeRollbackTargets({ activeMap: currentWithNewBeta, lastGood })
    assert.deepEqual(targeted.map((t) => ({ id: t.id, version: t.version })), [
      { id: 'beta', version: '0.3.0' },
    ])

    // Case 2: nothing changed relative to lastGood -> roll back ALL hot-updates to builtin
    const fallbackAll = computeRollbackTargets({ activeMap: previousActive, lastGood })
    assert.deepEqual(
      fallbackAll.map((t) => ({ id: t.id, version: t.version })).sort((a, b) => a.id.localeCompare(b.id)),
      [
        { id: 'alpha', version: '0.3.0' },
        { id: 'beta', version: '0.2.0' },
      ],
    )
  })
})

test('builtin-state persistence helpers save and update enabled state', () => {
  withTmp((tmp) => {
    const pluginsRoot = path.join(tmp, 'runtime-plugins')
    setPluginBuiltinEnabled(pluginsRoot, 'alpha', false)
    const state = loadBuiltinState(pluginsRoot)
    assert.equal(state.alpha.enabled, false)
    assert.ok(state.alpha.firstAddedAt)
    const firstAddedAt = state.alpha.firstAddedAt

    setPluginBuiltinEnabled(pluginsRoot, 'alpha', true)
    const updated = loadBuiltinState(pluginsRoot)
    assert.equal(updated.alpha.enabled, true)
    assert.equal(updated.alpha.firstAddedAt, firstAddedAt)
  })
})

test('checkPluginCompatibility validates minDesktopVersion and requires (>=)', () => {
  const ok = checkPluginCompatibility(
    { minDesktopVersion: '0.2.0', requires: { '@local/alpha': '>=0.2.0' } },
    { desktopVersion: '0.2.1', installedVersions: { '@local/alpha': '0.2.0' } },
  )
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.reasons, [])

  const bad = checkPluginCompatibility(
    { minDesktopVersion: '0.3.0', requires: { '@local/alpha': '>=0.5.0', '@local/missing': '>=1.0.0' } },
    { desktopVersion: '0.2.0', installedVersions: { '@local/alpha': '0.2.0' } },
  )
  assert.equal(bad.ok, false)
  assert.ok(bad.reasons.some((r) => r.includes('需先升级桌面端至 v0.3.0')))
  assert.ok(bad.reasons.some((r) => r.includes('需要依赖 @local/alpha >=0.5.0')))
  assert.ok(bad.reasons.some((r) => r.includes('需要依赖 @local/missing >=1.0.0')))
})

test('findEnabledDependents detects enabled plugins referencing target id or packageName', () => {
  withTmp((tmp) => {
    const { extensionsDir, businessDir } = createThreeMockBuiltins(tmp)
    const builtins = discoverBuiltinPlugins({ extensionsDir, businessDir })

    const whenEnabled = findEnabledDependents('alpha', builtins, {
      alpha: { enabled: true },
      beta: { enabled: true },
      gamma: { enabled: true },
    })
    assert.deepEqual(whenEnabled.map((d) => d.id), ['beta'])

    const whenDisabled = findEnabledDependents('alpha', builtins, {
      alpha: { enabled: true },
      beta: { enabled: false },
      gamma: { enabled: true },
    })
    assert.deepEqual(whenDisabled, [])
  })
})
