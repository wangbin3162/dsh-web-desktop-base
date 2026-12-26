import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

import { CORE_ORDER, loadCorePlugins } from '../src/main/core-loader.js'
import { buildPreload } from '../scripts/build-preload.mjs'

function makeTempDir(prefix = 'core-loader-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, 'utf8')
}

test('CORE_ORDER matches expected core plugin loading order', () => {
  assert.deepEqual(CORE_ORDER, ['brand', 'browser', 'stdin-guard', 'plugin-center'])
})

test('loadCorePlugins runs setup in fixed order and skips missing optional plugins', async () => {
  const coreDir = makeTempDir()
  const events = []

  // Intentionally create out of order and omit 'browser'
  for (const id of ['plugin-center', 'stdin-guard', 'brand']) {
    writeFile(
      path.join(coreDir, id, 'main.js'),
      `export function setup(ctx) {
        ctx.events.push('setup:' + ctx.id)
        ctx.onDispose(() => { ctx.events.push('dispose:' + ctx.id) })
      }\n`,
    )
  }

  try {
    const loader = await loadCorePlugins({ coreDir, context: { events } })
    assert.deepEqual(loader.loaded, ['brand', 'stdin-guard', 'plugin-center'])
    assert.deepEqual(events, [
      'setup:brand',
      'setup:stdin-guard',
      'setup:plugin-center',
    ])

    await loader.disposeAll()
    assert.deepEqual(events.slice(3), [
      'dispose:plugin-center',
      'dispose:stdin-guard',
      'dispose:brand',
    ])
  } finally {
    fs.rmSync(coreDir, { recursive: true, force: true })
  }
})

test('loadCorePlugins throws when a required component is missing', async () => {
  const coreDir = makeTempDir()
  writeFile(
    path.join(coreDir, 'brand', 'main.js'),
    'export function setup() {}\n',
  )

  try {
    await assert.rejects(
      () => loadCorePlugins({ coreDir, required: ['brand', 'browser'] }),
      /Required core plugin "browser" is missing/,
    )
  } finally {
    fs.rmSync(coreDir, { recursive: true, force: true })
  }
})

test('loadCorePlugins collects hostEnv, patchFiles (deduped), and windowHooks', async () => {
  const coreDir = makeTempDir()
  const hookA = () => 'a'
  const hookB = () => 'b'

  writeFile(
    path.join(coreDir, 'brand', 'main.js'),
    `export function setup(ctx) {
      ctx.addHostEnv({ BRAND_FLAG: '1', SHARED_KEY: 'brand' })
      ctx.addPatchFile('/tmp/brand.patch.yml')
      ctx.addPatchFile('/tmp/brand.patch.yml')
      ctx.addWindowHook(ctx.hookA)
    }\n`,
  )
  writeFile(
    path.join(coreDir, 'stdin-guard', 'main.js'),
    `export function setup() {
      return {
        hostEnv: { DSH_DESKTOP_WATCH_STDIN: '1', SHARED_KEY: 'stdin-guard' },
        patchFiles: ['/tmp/stdin.patch.yml', '/tmp/brand.patch.yml'],
        windowHooks: [],
      }
    }\n`,
  )
  writeFile(
    path.join(coreDir, 'plugin-center', 'main.js'),
    `export function setup(ctx) {
      ctx.addWindowHook(ctx.hookB)
    }\n`,
  )

  try {
    const loader = await loadCorePlugins({ coreDir, context: { hookA, hookB } })

    const env = loader.collectCoreHostEnv()
    assert.deepEqual(env, {
      BRAND_FLAG: '1',
      SHARED_KEY: 'stdin-guard',
      DSH_DESKTOP_WATCH_STDIN: '1',
    })
    env.MUTATED = 'nope'
    assert.equal(loader.collectCoreHostEnv().MUTATED, undefined)

    const patches = loader.collectCorePatchFiles()
    assert.deepEqual(patches, ['/tmp/brand.patch.yml', '/tmp/stdin.patch.yml'])
    patches.push('/tmp/extra.yml')
    assert.equal(loader.collectCorePatchFiles().length, 2)

    const hooks = loader.collectCoreWindowHooks()
    assert.deepEqual(hooks, [hookA, hookB])
    hooks.pop()
    assert.equal(loader.collectCoreWindowHooks().length, 2)
  } finally {
    fs.rmSync(coreDir, { recursive: true, force: true })
  }
})

test('disposeAll runs LIFO and continues if a disposer throws', async () => {
  const coreDir = makeTempDir()
  const events = []
  const warnings = []
  const log = { warn: (msg) => warnings.push(msg) }

  writeFile(
    path.join(coreDir, 'brand', 'main.js'),
    `export function setup(ctx) {
      return () => { ctx.events.push('dispose:brand') }
    }\n`,
  )
  writeFile(
    path.join(coreDir, 'browser', 'main.js'),
    `export function setup(ctx) {
      return {
        dispose: async () => {
          ctx.events.push('dispose:browser:start')
          throw new Error('boom')
        },
      }
    }\n`,
  )
  writeFile(
    path.join(coreDir, 'plugin-center', 'main.js'),
    `export function setup(ctx) {
      ctx.onDispose(() => { ctx.events.push('dispose:plugin-center') })
    }\n`,
  )

  try {
    const loader = await loadCorePlugins({ coreDir, context: { events }, log })
    await loader.disposeAll()

    assert.deepEqual(events, [
      'dispose:plugin-center',
      'dispose:browser:start',
      'dispose:brand',
    ])
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /browser/)
    assert.match(warnings[0], /boom/)
  } finally {
    fs.rmSync(coreDir, { recursive: true, force: true })
  }
})

test('buildPreload merges base and core preloads in isolated IIFEs with valid syntax', () => {
  const tmpDir = makeTempDir('build-preload-test-')
  const basePath = path.join(tmpDir, 'base.cjs')
  const coreDir = path.join(tmpDir, 'core')
  const outPath = path.join(tmpDir, 'out', 'index.cjs')

  writeFile(basePath, `const sharedName = 'base'\n`)
  writeFile(path.join(coreDir, 'brand', 'preload.cjs'), `const sharedName = 'brand'\n`)
  writeFile(path.join(coreDir, 'plugin-center', 'preload.cjs'), `const sharedName = 'plugin-center'\n`)
  writeFile(path.join(coreDir, 'zebra', 'preload.cjs'), `const sharedName = 'zebra'\n`)
  writeFile(path.join(coreDir, 'alpha', 'preload.cjs'), `const sharedName = 'alpha'\n`)

  try {
    const result = buildPreload({ rootDir: tmpDir, basePath, coreDir, outPath })
    assert.deepEqual(result.parts, ['base', 'brand', 'plugin-center', 'alpha', 'zebra'])

    const merged = fs.readFileSync(outPath, 'utf8')
    assert.doesNotMatch(merged, /\brequire\s*\(\s*['"]\.\.?[/\\]/)

    // Valid JS syntax and IIFE isolation (const sharedName in each block does not collide)
    const script = new vm.Script(merged, { filename: outPath })
    script.runInNewContext({})

    const brandIdx = merged.indexOf('// --- core: brand ---')
    const centerIdx = merged.indexOf('// --- core: plugin-center ---')
    const alphaIdx = merged.indexOf('// --- core: alpha ---')
    const zebraIdx = merged.indexOf('// --- core: zebra ---')
    assert.ok(brandIdx < centerIdx && centerIdx < alphaIdx && alphaIdx < zebraIdx)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('buildPreload rejects relative require() in core preload', () => {
  const tmpDir = makeTempDir('build-preload-req-')
  const basePath = path.join(tmpDir, 'base.cjs')
  const coreDir = path.join(tmpDir, 'core')
  const outPath = path.join(tmpDir, 'index.cjs')

  writeFile(basePath, `const ok = true\n`)
  writeFile(path.join(coreDir, 'brand', 'preload.cjs'), `const x = require('./helper.cjs')\n`)

  try {
    assert.throws(
      () => buildPreload({ rootDir: tmpDir, basePath, coreDir, outPath }),
      /Relative require\(\) is not allowed/,
    )
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('real merged preload exposes desktopShell and dshDesktop exactly once with all methods', () => {
  const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
  const tmpDir = makeTempDir('real-preload-test-')
  const outPath = path.join(tmpDir, 'index.cjs')

  try {
    const result = buildPreload({ rootDir, outPath })
    assert.ok(result.parts.includes('base'))
    assert.ok(result.parts.includes('brand'))
    assert.ok(result.parts.includes('browser'))

    const merged = fs.readFileSync(outPath, 'utf8')
    const calls = []
    const exposed = {}
    const mockIpc = {
      invoke: () => Promise.resolve(),
      on: () => {},
      removeListener: () => {},
    }
    const mockElectron = {
      contextBridge: {
        exposeInMainWorld: (key, api) => {
          calls.push(key)
          exposed[key] = api
        },
      },
      ipcRenderer: mockIpc,
    }

    const script = new vm.Script(merged, { filename: outPath })
    script.runInNewContext({
      require: (id) => {
        if (id === 'electron') return mockElectron
        throw new Error(`Unexpected require: ${id}`)
      },
      process: { platform: 'darwin' },
    })

    assert.deepEqual(calls, ['desktopShell', 'dshDesktop'])
    for (const key of [
      'isElectron',
      'platform',
      'titleBarHeight',
      'getAppInfo',
      'restartHost',
      'getDesktopUpdateStatus',
      'checkDesktopUpdate',
      'downloadDesktopUpdate',
      'installDesktopUpdate',
      'revealDesktopUpdate',
      'getBrandSettings',
      'setBrandSettings',
      'popupMenu',
      'setTitleBarOverlay',
      'onFullscreenChange',
      'onDesktopUpdateStatus',
    ]) {
      assert.ok(key in exposed.desktopShell, `missing desktopShell.${key}`)
    }
    assert.equal(exposed.dshDesktop.protocolVersion, 1)
    assert.equal(typeof exposed.dshDesktop.browser.acquire, 'function')
    assert.equal(typeof exposed.dshDesktop.browser.release, 'function')
    assert.equal(typeof exposed.dshDesktop.browser.onOpenRequested, 'function')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
