import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { packAllPlugins, packPlugin } from '../scripts/pack-plugin.mjs'
import { generatePluginsIndex } from '../scripts/gen-plugins-index.mjs'

function makeTempRoot(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'salesdesk-pack-plugin-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function writeMockPlugin(rootDir, categoryDir, id, pkg) {
  const pluginDir = path.join(rootDir, 'plugins', categoryDir, id)
  mkdirSync(pluginDir, { recursive: true })
  writeFileSync(path.join(pluginDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
  writeFileSync(path.join(pluginDir, 'index.js'), 'export const name = "demo"\n', 'utf8')
  return pluginDir
}

function listZipEntries(zipBuffer) {
  const names = []
  let offset = 0
  while (offset + 30 <= zipBuffer.length) {
    const sig = zipBuffer.readUInt32LE(offset)
    if (sig !== 0x04034b50) break
    const compressedSize = zipBuffer.readUInt32LE(offset + 18)
    const nameLen = zipBuffer.readUInt16LE(offset + 26)
    const extraLen = zipBuffer.readUInt16LE(offset + 28)
    const nameStart = offset + 30
    names.push(zipBuffer.subarray(nameStart, nameStart + nameLen).toString('utf8'))
    offset = nameStart + nameLen + extraLen + compressedSize
  }
  return names
}

test('packPlugin writes versioned tarball, format-2 latest.json, and upload zip', (t) => {
  const rootDir = makeTempRoot(t)
  const outDir = path.join(rootDir, 'dist', 'plugins')
  const baseUrl = 'https://example.com/releases/plugins'

  writeMockPlugin(rootDir, 'extensions', 'demo', {
    name: '@local/demo',
    version: '1.2.3',
    type: 'module',
    description: 'Demo extension plugin',
    files: ['index.js'],
    desktop: {
      kind: 'extension',
      required: false,
      requires: { base: '>=0.1.0' },
      minDesktopVersion: '0.2.0',
    },
  })

  const result = packPlugin({
    rootDir,
    id: 'demo',
    baseUrl,
    outDir,
    notes: 'Initial release',
    skipBuild: true,
  })

  const expectedTarball = path.join(outDir, 'demo', 'demo-1.2.3.tgz')
  const expectedManifest = path.join(outDir, 'demo', 'latest.json')
  const expectedZip = path.join(outDir, 'demo-1.2.3.zip')

  assert.equal(result.tarballPath, expectedTarball)
  assert.equal(result.manifestPath, expectedManifest)
  assert.equal(result.zipPath, expectedZip)
  assert.equal(existsSync(expectedTarball), true)
  assert.equal(existsSync(expectedManifest), true)
  assert.equal(existsSync(expectedZip), true)

  const tarballBytes = readFileSync(expectedTarball)
  const expectedSha256 = createHash('sha256').update(tarballBytes).digest('hex')
  const manifest = JSON.parse(readFileSync(expectedManifest, 'utf8'))

  assert.deepEqual(manifest, {
    format: 2,
    id: 'demo',
    name: '@local/demo',
    kind: 'extension',
    version: '1.2.3',
    description: 'Demo extension plugin',
    required: false,
    requires: { base: '>=0.1.0' },
    minDesktopVersion: '0.2.0',
    file: 'demo-1.2.3.tgz',
    url: 'https://example.com/releases/plugins/demo/demo-1.2.3.tgz',
    sha256: expectedSha256,
    notes: 'Initial release',
  })

  const zipBytes = readFileSync(expectedZip)
  assert.ok(zipBytes.length > 0)
  assert.equal(zipBytes.readUInt32LE(0), 0x04034b50)
  assert.deepEqual(listZipEntries(zipBytes), ['demo/latest.json', 'demo/demo-1.2.3.tgz'])
  assert.ok(zipBytes.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06])))
})

test('generatePluginsIndex creates format-2 index.json sorted by kind then id', (t) => {
  const rootDir = makeTempRoot(t)
  const outDir = path.join(rootDir, 'dist', 'plugins')
  const baseUrl = 'https://example.com/releases/plugins/'

  writeMockPlugin(rootDir, 'extensions', 'demo', {
    name: '@local/demo',
    version: '1.0.0',
    type: 'module',
    description: 'Old description from package.json',
    files: ['index.js'],
    desktop: {
      kind: 'extension',
      hotUpdate: true,
      required: false,
      requires: {},
      minDesktopVersion: '0.1.0',
    },
  })

  writeMockPlugin(rootDir, 'extensions', 'recycle', {
    name: '@local/recycle',
    version: '0.1.0',
    type: 'module',
    description: 'Built-in non-hot-update extension',
    files: ['index.js'],
    desktop: {
      kind: 'extension',
      required: false,
      requires: {},
      minDesktopVersion: '0.1.0',
    },
  })

  // Write a newer packed latest.json to confirm index prefers latest.json metadata
  const demoOutDir = path.join(outDir, 'demo')
  mkdirSync(demoOutDir, { recursive: true })
  writeFileSync(
    path.join(demoOutDir, 'latest.json'),
    `${JSON.stringify({
      format: 2,
      id: 'demo',
      name: '@local/demo',
      kind: 'extension',
      version: '1.2.3',
      description: 'Packed demo extension',
      required: true,
      requires: { helper: '^1.0.0' },
      minDesktopVersion: '0.2.0',
      file: 'demo-1.2.3.tgz',
      url: `${baseUrl}demo/demo-1.2.3.tgz`,
      sha256: 'abc123',
      notes: '',
    }, null, 2)}\n`,
    'utf8'
  )

  writeMockPlugin(rootDir, 'business', 'alpha', {
    name: '@local/alpha',
    version: '0.3.0',
    type: 'module',
    description: 'Alpha business plugin',
    files: ['index.js'],
    desktop: {
      kind: 'business',
      required: true,
      requires: {},
      minDesktopVersion: '0.1.0',
    },
  })

  const { indexPath, index } = generatePluginsIndex({
    rootDir,
    baseUrl,
    outDir,
    extensionsDir: path.join(rootDir, 'plugins', 'extensions'),
    businessDir: path.join(rootDir, 'plugins', 'business'),
  })

  assert.equal(indexPath, path.join(outDir, 'index.json'))
  assert.equal(existsSync(indexPath), true)
  assert.equal(index.format, 2)
  assert.ok(!Number.isNaN(Date.parse(index.updatedAt)))

  assert.deepEqual(index.plugins, [
    {
      id: 'alpha',
      name: '@local/alpha',
      kind: 'business',
      version: '0.3.0',
      description: 'Alpha business plugin',
      required: true,
      requires: {},
      minDesktopVersion: '0.1.0',
      manifestUrl: 'https://example.com/releases/plugins/alpha/latest.json',
      latestPath: 'alpha/latest.json',
    },
    {
      id: 'demo',
      name: '@local/demo',
      kind: 'extension',
      version: '1.2.3',
      description: 'Packed demo extension',
      required: true,
      requires: { helper: '^1.0.0' },
      minDesktopVersion: '0.2.0',
      manifestUrl: 'https://example.com/releases/plugins/demo/latest.json',
      latestPath: 'demo/latest.json',
    },
  ])
})

test('packAllPlugins packs only hot-updatable plugins by default', (t) => {
  const rootDir = makeTempRoot(t)
  const outDir = path.join(rootDir, 'dist', 'plugins')
  const baseUrl = 'https://example.com/releases/plugins/'

  writeMockPlugin(rootDir, 'extensions', 'recycle', {
    name: '@local/recycle',
    version: '0.1.0',
    type: 'module',
    files: ['index.js'],
    desktop: { kind: 'extension' },
  })
  writeMockPlugin(rootDir, 'extensions', 'hotext', {
    name: '@local/hotext',
    version: '0.3.0',
    type: 'module',
    files: ['index.js'],
    desktop: { kind: 'extension', hotUpdate: true },
  })
  writeMockPlugin(rootDir, 'business', 'salesdesk', {
    name: '@local/salesdesk',
    version: '0.2.0',
    type: 'module',
    files: ['index.js'],
    desktop: { kind: 'business', required: true },
  })

  const results = packAllPlugins({ rootDir, baseUrl, outDir, skipBuild: true })
  assert.deepEqual(results.map((r) => `${r.id}@${r.version}`), ['hotext@0.3.0', 'salesdesk@0.2.0'])
  assert.equal(existsSync(path.join(outDir, 'recycle-0.1.0.zip')), false)
  assert.equal(existsSync(path.join(outDir, 'hotext-0.3.0.zip')), true)
  assert.equal(existsSync(path.join(outDir, 'salesdesk-0.2.0.zip')), true)
})
