#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolvePluginHotUpdate } from '../src/main/plugin-manager.js'
import { DEFAULT_BASE_URL, normalizeBaseUrl } from './pack-plugin.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(__dirname, '..')
const INDEX_FORMAT = 2

function normalizeRequires(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return { ...value }
}

function readJsonIfExists(filePath) {
  if (!existsSync(filePath)) return null
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function scanCategory(dir, defaultKind, outDir, baseUrl, { includeNonHotUpdate = false } = {}) {
  if (!existsSync(dir)) return []
  const entries = []
  for (const dirent of readdirSync(dir, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue
    const id = dirent.name
    const pkgPath = path.join(dir, id, 'package.json')
    if (!existsSync(pkgPath)) continue

    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    const desktop = pkg.desktop && typeof pkg.desktop === 'object' ? pkg.desktop : {}
    const latest = readJsonIfExists(path.join(outDir, id, 'latest.json'))

    const kind = latest?.kind || desktop.kind || defaultKind
    if (!includeNonHotUpdate && !resolvePluginHotUpdate(desktop, kind)) {
      continue
    }
    const name = latest?.name || pkg.name || `@local/${id}`
    const version = latest?.version || pkg.version || '0.0.0'
    const description = typeof latest?.description === 'string'
      ? latest.description
      : (typeof pkg.description === 'string' ? pkg.description : '')
    const required = typeof latest?.required === 'boolean'
      ? latest.required
      : Boolean(desktop.required)
    const requires = normalizeRequires(latest?.requires ?? desktop.requires)
    const minDesktopVersion = typeof latest?.minDesktopVersion === 'string' && latest.minDesktopVersion
      ? latest.minDesktopVersion
      : (typeof desktop.minDesktopVersion === 'string' && desktop.minDesktopVersion
          ? desktop.minDesktopVersion
          : '0.1.0')
    const latestPath = `${id}/latest.json`
    const manifestUrl = `${baseUrl}${latestPath}`

    entries.push({
      id,
      name,
      kind,
      version,
      description,
      required,
      requires,
      minDesktopVersion,
      manifestUrl,
      latestPath,
    })
  }
  return entries
}

export function generatePluginsIndex({
  rootDir = PROJECT_ROOT,
  baseUrl = process.env.DSH_DESKTOP_PLUGIN_BASE_URL || DEFAULT_BASE_URL,
  outDir = path.join(rootDir, 'dist', 'plugins'),
  extensionsDir = path.join(rootDir, 'plugins', 'extensions'),
  businessDir = path.join(rootDir, 'plugins', 'business'),
  includeNonHotUpdate = false,
} = {}) {
  const resolvedBaseUrl = normalizeBaseUrl(baseUrl)
  const resolvedOutDir = path.resolve(outDir)

  const plugins = [
    ...scanCategory(path.resolve(extensionsDir), 'extension', resolvedOutDir, resolvedBaseUrl, { includeNonHotUpdate }),
    ...scanCategory(path.resolve(businessDir), 'business', resolvedOutDir, resolvedBaseUrl, { includeNonHotUpdate }),
  ]

  plugins.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1
    if (a.id !== b.id) return a.id < b.id ? -1 : 1
    return 0
  })

  const index = {
    format: INDEX_FORMAT,
    updatedAt: new Date().toISOString(),
    plugins,
  }

  mkdirSync(resolvedOutDir, { recursive: true })
  const indexPath = path.join(resolvedOutDir, 'index.json')
  writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`, 'utf8')

  return { indexPath, index }
}

function parseCliArgs(argv) {
  const options = {
    baseUrl: process.env.DSH_DESKTOP_PLUGIN_BASE_URL || DEFAULT_BASE_URL,
    outDir: path.join(PROJECT_ROOT, 'dist', 'plugins'),
    pluginsDir: path.join(PROJECT_ROOT, 'plugins'),
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--base-url') {
      const value = argv[++i]
      if (!value) throw new Error('--base-url requires a URL')
      options.baseUrl = value
    } else if (arg.startsWith('--base-url=')) {
      const value = arg.slice('--base-url='.length)
      if (!value) throw new Error('--base-url requires a URL')
      options.baseUrl = value
    } else if (arg === '--out-dir') {
      const value = argv[++i]
      if (!value) throw new Error('--out-dir requires a directory path')
      options.outDir = path.resolve(value)
    } else if (arg.startsWith('--out-dir=')) {
      const value = arg.slice('--out-dir='.length)
      if (!value) throw new Error('--out-dir requires a directory path')
      options.outDir = path.resolve(value)
    } else if (arg === '--plugins-dir') {
      const value = argv[++i]
      if (!value) throw new Error('--plugins-dir requires a directory path')
      options.pluginsDir = path.resolve(value)
    } else if (arg.startsWith('--plugins-dir=')) {
      const value = arg.slice('--plugins-dir='.length)
      if (!value) throw new Error('--plugins-dir requires a directory path')
      options.pluginsDir = path.resolve(value)
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  return {
    baseUrl: options.baseUrl,
    outDir: options.outDir,
    extensionsDir: path.join(options.pluginsDir, 'extensions'),
    businessDir: path.join(options.pluginsDir, 'business'),
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const options = parseCliArgs(process.argv.slice(2))
  const { indexPath, index } = generatePluginsIndex(options)
  console.log(`Generated ${indexPath} (${index.plugins.length} plugin(s))`)
}
