#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'
import { resolvePluginHotUpdate } from '../src/main/plugin-manager.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(__dirname, '..')

export const DEFAULT_BASE_URL = 'https://example.com/releases/plugins/'
const MANIFEST_FORMAT = 2
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]*$/i
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function createZipBuffer(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data)
    const crc = crc32(data)
    const deflated = deflateRawSync(data)
    const useDeflate = deflated.length < data.length
    const method = useDeflate ? 8 : 0
    const body = useDeflate ? deflated : data

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0) // local file header signature
    localHeader.writeUInt16LE(20, 4) // version needed to extract
    localHeader.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8) // compression method
    localHeader.writeUInt16LE(0, 10) // mod time
    localHeader.writeUInt16LE(0x0021, 12) // mod date (1980-01-01)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(body.length, 18)
    localHeader.writeUInt32LE(data.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28) // extra length

    localParts.push(localHeader, nameBuf, body)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // central file header signature
    centralHeader.writeUInt16LE(20, 4) // version made by
    centralHeader.writeUInt16LE(20, 6) // version needed to extract
    centralHeader.writeUInt16LE(0x0800, 8) // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(0, 12) // mod time
    centralHeader.writeUInt16LE(0x0021, 14) // mod date
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(body.length, 20)
    centralHeader.writeUInt32LE(data.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30) // extra length
    centralHeader.writeUInt16LE(0, 32) // comment length
    centralHeader.writeUInt16LE(0, 34) // disk number start
    centralHeader.writeUInt16LE(0, 36) // internal file attrs
    centralHeader.writeUInt32LE(0, 38) // external file attrs
    centralHeader.writeUInt32LE(offset, 42) // local header offset

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + body.length
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0) // end of central dir signature
  eocd.writeUInt16LE(0, 4) // disk number
  eocd.writeUInt16LE(0, 6) // central dir start disk
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20) // comment length

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

export function normalizeBaseUrl(raw) {
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`Invalid base URL: ${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Base URL must use http:// or https://: ${raw}`)
  }
  if (url.username || url.password) {
    throw new Error('Base URL must not contain credentials')
  }
  url.search = ''
  url.hash = ''
  let href = url.href
  if (!href.endsWith('/')) href += '/'
  return href
}

function resolvePluginDir(rootDir, id) {
  if (!id || !PLUGIN_ID_RE.test(id)) {
    throw new Error(`Invalid plugin id: ${String(id)}`)
  }
  const candidates = [
    { kind: 'extension', dir: path.join(rootDir, 'plugins', 'extensions', id) },
    { kind: 'business', dir: path.join(rootDir, 'plugins', 'business', id) },
  ]
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate.dir, 'package.json'))) {
      return candidate
    }
  }
  throw new Error(
    `Plugin "${id}" not found under plugins/extensions/${id} or plugins/business/${id}`
  )
}

function normalizeRequires(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return { ...value }
}

function runCommand(cmd, args, cwd, label) {
  const result = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${label} failed (exit ${result.status}):\n${result.stderr || result.stdout}`)
  }
  return result
}

function runNpmPack(pluginDir, destDir) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const before = new Set(existsSync(destDir) ? readdirSync(destDir) : [])
  const result = runCommand(
    npmCmd,
    ['pack', '--json', '--pack-destination', destDir],
    pluginDir,
    'npm pack'
  )

  let filename
  try {
    const parsed = JSON.parse(result.stdout)
    filename = Array.isArray(parsed) ? parsed[0]?.filename : undefined
  } catch {
    filename = undefined
  }

  if (!filename) {
    const created = readdirSync(destDir).filter(
      (name) => name.endsWith('.tgz') && !before.has(name)
    )
    if (created.length === 1) filename = created[0]
  }
  if (!filename) {
    const tarballs = readdirSync(destDir).filter((name) => name.endsWith('.tgz'))
    if (tarballs.length === 1) filename = tarballs[0]
  }
  if (!filename) {
    throw new Error(`Unable to determine packed tarball name from npm pack output:\n${result.stdout}`)
  }

  const tarballPath = path.join(destDir, filename)
  if (!existsSync(tarballPath)) {
    throw new Error(`Packed tarball not found: ${tarballPath}`)
  }
  return tarballPath
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

export function packPlugin({
  rootDir = PROJECT_ROOT,
  id,
  baseUrl = process.env.DSH_DESKTOP_PLUGIN_BASE_URL || DEFAULT_BASE_URL,
  outDir = path.join(rootDir, 'dist', 'plugins'),
  notes = '',
  skipBuild = false,
} = {}) {
  const resolvedBaseUrl = normalizeBaseUrl(baseUrl)
  const resolvedOutDir = path.resolve(outDir)
  const { kind: detectedKind, dir: pluginDir } = resolvePluginDir(path.resolve(rootDir), id)

  const pkgPath = path.join(pluginDir, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  if (!pkg.name || !pkg.version) {
    throw new Error(`${pkgPath} must declare name and version`)
  }
  if (!VERSION_RE.test(pkg.version)) {
    throw new Error(`package.json version must be a plain semver string: ${pkg.version}`)
  }

  const desktop = pkg.desktop && typeof pkg.desktop === 'object' ? pkg.desktop : {}
  const kind = desktop.kind || detectedKind
  if (kind !== 'extension' && kind !== 'business') {
    throw new Error(`Unsupported plugin kind "${kind}" for "${id}" (expected "extension" or "business")`)
  }

  if (!skipBuild && pkg.scripts?.['build:client']) {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    runCommand(npmCmd, ['run', 'build:client'], pluginDir, `npm run build:client (${id})`)
  }

  const pluginOutDir = path.join(resolvedOutDir, id)
  mkdirSync(pluginOutDir, { recursive: true })

  const file = `${id}-${pkg.version}.tgz`
  const targetTarballPath = path.join(pluginOutDir, file)
  const packedPath = runNpmPack(pluginDir, pluginOutDir)
  if (path.resolve(packedPath) !== path.resolve(targetTarballPath)) {
    rmSync(targetTarballPath, { force: true })
    renameSync(packedPath, targetTarballPath)
  }

  const tarballBuffer = readFileSync(targetTarballPath)
  const sha256 = sha256Buffer(tarballBuffer)
  const url = `${resolvedBaseUrl}${id}/${file}`

  const manifest = {
    format: MANIFEST_FORMAT,
    id,
    name: pkg.name,
    kind,
    version: pkg.version,
    description: typeof pkg.description === 'string' ? pkg.description : '',
    required: Boolean(desktop.required),
    requires: normalizeRequires(desktop.requires),
    minDesktopVersion: typeof desktop.minDesktopVersion === 'string' && desktop.minDesktopVersion
      ? desktop.minDesktopVersion
      : '0.1.0',
    file,
    url,
    sha256,
    notes: typeof notes === 'string' ? notes : '',
  }

  const manifestPath = path.join(pluginOutDir, 'latest.json')
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`
  writeFileSync(manifestPath, manifestJson, 'utf8')

  const zipPath = path.join(resolvedOutDir, `${id}-${pkg.version}.zip`)
  const zipBuffer = createZipBuffer([
    { name: `${id}/latest.json`, data: Buffer.from(manifestJson, 'utf8') },
    { name: `${id}/${file}`, data: tarballBuffer },
  ])
  writeFileSync(zipPath, zipBuffer)

  return {
    id,
    kind,
    version: pkg.version,
    tarballPath: targetTarballPath,
    manifestPath,
    zipPath,
    manifest,
  }
}

export function listPackablePluginIds(rootDir = PROJECT_ROOT, { includeNonHotUpdate = false } = {}) {
  const ids = []
  for (const category of ['extensions', 'business']) {
    const defaultKind = category === 'business' ? 'business' : 'extension'
    const dir = path.join(path.resolve(rootDir), 'plugins', category)
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const pkgPath = path.join(dir, entry.name, 'package.json')
      if (!existsSync(pkgPath)) continue
      if (!includeNonHotUpdate) {
        try {
          const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
          const desktop = pkg.desktop && typeof pkg.desktop === 'object' ? pkg.desktop : {}
          const kind = desktop.kind || defaultKind
          if (!resolvePluginHotUpdate(desktop, kind)) continue
        } catch {
          continue
        }
      }
      ids.push(entry.name)
    }
  }
  return ids
}

export function packAllPlugins({
  rootDir = PROJECT_ROOT,
  baseUrl = process.env.DSH_DESKTOP_PLUGIN_BASE_URL || DEFAULT_BASE_URL,
  outDir = path.join(rootDir, 'dist', 'plugins'),
  notes = '',
  skipBuild = false,
} = {}) {
  const ids = listPackablePluginIds(rootDir)
  if (ids.length === 0) {
    throw new Error(`No packable plugins found under ${path.join(rootDir, 'plugins')}/{extensions,business}`)
  }
  return ids.map((id) => packPlugin({ rootDir, id, baseUrl, outDir, notes, skipBuild }))
}

function parseCliArgs(argv) {
  const options = {
    id: undefined,
    all: false,
    baseUrl: process.env.DSH_DESKTOP_PLUGIN_BASE_URL || DEFAULT_BASE_URL,
    outDir: path.join(PROJECT_ROOT, 'dist', 'plugins'),
    notes: '',
    skipBuild: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--all') {
      options.all = true
    } else if (arg === '--base-url') {
      const value = argv[++i]
      if (!value) throw new Error('--base-url requires a URL')
      options.baseUrl = value
    } else if (arg.startsWith('--base-url=')) {
      const value = arg.slice('--base-url='.length)
      if (!value) throw new Error('--base-url requires a URL')
      options.baseUrl = value
    } else if (arg === '--notes') {
      const value = argv[++i]
      if (value === undefined) throw new Error('--notes requires text')
      options.notes = value
    } else if (arg.startsWith('--notes=')) {
      options.notes = arg.slice('--notes='.length)
    } else if (arg === '--out-dir') {
      const value = argv[++i]
      if (!value) throw new Error('--out-dir requires a directory path')
      options.outDir = path.resolve(value)
    } else if (arg.startsWith('--out-dir=')) {
      const value = arg.slice('--out-dir='.length)
      if (!value) throw new Error('--out-dir requires a directory path')
      options.outDir = path.resolve(value)
    } else if (arg === '--skip-build') {
      options.skipBuild = true
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else if (!options.id) {
      options.id = arg
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`)
    }
  }

  if (!options.id) {
    options.all = true
  }

  return options
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const options = parseCliArgs(process.argv.slice(2))
  const results = options.all ? packAllPlugins(options) : [packPlugin(options)]
  for (const result of results) {
    console.log(`Packed ${result.id}@${result.version}`)
    console.log(`  tarball:  ${result.tarballPath}`)
    console.log(`  manifest: ${result.manifestPath}`)
    console.log(`  zip:      ${result.zipPath}`)
    console.log(`  sha256:   ${result.manifest.sha256}`)
  }
}
