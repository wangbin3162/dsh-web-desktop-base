import fs from 'node:fs'
import path from 'node:path'
import { CORE_ORDER } from './core-loader.js'
import { loadBuiltinState, saveBuiltinState } from './plugin-manager.js'
import {
  DEFAULT_BRAND_SETTINGS,
  brandSettingsPath,
  normalizeBrandSettings,
  readBrandSettings,
  writeBrandSettings,
  buildBrandUiPatchYml,
} from '../../plugins/core/brand/main.js'

export {
  DEFAULT_BRAND_SETTINGS,
  brandSettingsPath,
  normalizeBrandSettings,
  readBrandSettings,
  writeBrandSettings,
}

const CORDIS_YML = `# dsh profile root — an empty entry list. The tree is composed as patches:
# each bundle in package.json's dsh.profile.bundles, then cordis.patch.yml, then any
# --patch overlays. Edit cordis.patch.yml, not this file.
[]
`

const CORDIS_PATCH_YML = `# Your patch layer for this dsh profile, applied after every bundle layer:
# a top-level YAML array of loader patch entries (id-targeted config
# overrides, disables, and insert lists; !!js expressions allowed).
- id: ui-chat
  name: "@deepseek-ai/dsh-client-ui-chat"
  config:
    transcriptView: standard
`

function removeLinkOrDir(targetPath) {
  let stat
  try {
    stat = fs.lstatSync(targetPath)
  } catch {
    return
  }
  if (stat.isSymbolicLink()) {
    try {
      fs.unlinkSync(targetPath)
    } catch (err) {
      // On Windows, removing a directory junction can require rmdirSync without recursive deletion.
      if (err?.code === 'EISDIR' || err?.code === 'EPERM') {
        try { fs.rmdirSync(targetPath) } catch {}
      } else if (err?.code !== 'ENOENT') {
        throw err
      }
    }
    return
  }
  fs.rmSync(targetPath, { recursive: true, force: true })
}

function linkPlugin(profileDir, packageName, folderName, pluginDir, log = () => {}) {
  const targetDir = path.join(profileDir, 'node_modules', '@local')
  const linkPath = path.join(targetDir, folderName)
  fs.mkdirSync(targetDir, { recursive: true })
  try {
    removeLinkOrDir(linkPath)
  } catch {}
  fs.symlinkSync(pluginDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
  log(`linked plugin ${packageName} -> ${linkPath}`)
}

function discoverCorePlugins(corePluginsDir, brandPluginDir) {
  const found = []
  const seen = new Set()

  if (corePluginsDir && fs.existsSync(corePluginsDir)) {
    const tryAdd = (id) => {
      if (seen.has(id)) return
      const dir = path.join(corePluginsDir, id)
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return
      seen.add(id)
      found.push({ id, dir, packageName: `@local/${id}` })
    }

    for (const id of CORE_ORDER) {
      tryAdd(id)
    }

    const extras = fs.readdirSync(corePluginsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !seen.has(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b))

    for (const id of extras) {
      tryAdd(id)
    }
  } else if (brandPluginDir) {
    found.push({ id: 'brand', dir: brandPluginDir, packageName: '@local/brand' })
  }

  return found
}

function normalizeActivePlugins(activePlugins) {
  if (Array.isArray(activePlugins)) return activePlugins
  if (activePlugins && typeof activePlugins === 'object') return Object.values(activePlugins)
  return []
}

/**
 * Ensure the isolated DSH profile exists, mounts all discovered extension/business
 * plugins according to `builtin-state.json`, and keeps core plugins patch-only.
 * Never overwrites user `cordis.patch.yml` or other data files.
 */
export function ensureProfile({
  dshHome,
  profileName,
  activePlugins = [],
  pluginsRoot = null,
  brandPluginDir,
  corePluginsDir,
  log = () => {},
}) {
  const profileDir = path.join(dshHome, 'profiles', profileName)
  fs.mkdirSync(profileDir, { recursive: true })

  const cordisYml = path.join(profileDir, 'cordis.yml')
  if (!fs.existsSync(cordisYml)) fs.writeFileSync(cordisYml, CORDIS_YML, 'utf8')

  const cordisPatch = path.join(profileDir, 'cordis.patch.yml')
  if (!fs.existsSync(cordisPatch)) fs.writeFileSync(cordisPatch, CORDIS_PATCH_YML, 'utf8')

  const pnpmWorkspace = path.join(profileDir, 'pnpm-workspace.yaml')
  if (!fs.existsSync(pnpmWorkspace)) fs.writeFileSync(pnpmWorkspace, 'packages: []\n', 'utf8')

  const pkgPath = path.join(profileDir, 'package.json')
  let pkg
  if (fs.existsSync(pkgPath)) {
    try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) } catch { pkg = undefined }
  }
  if (!pkg || typeof pkg !== 'object') {
    pkg = { name: `dsh-profile-${profileName}`, private: true, dependencies: {}, dsh: { profile: { bundles: [] } } }
  }
  pkg.name ||= `dsh-profile-${profileName}`
  pkg.private = true
  pkg.dependencies = pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}
  pkg.dsh = pkg.dsh && typeof pkg.dsh === 'object' ? pkg.dsh : {}
  pkg.dsh.profile = pkg.dsh.profile && typeof pkg.dsh.profile === 'object' ? pkg.dsh.profile : {}
  const bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : []

  for (const required of ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']) {
    if (!bundles.includes(required)) bundles.push(required)
  }

  const pluginList = normalizeActivePlugins(activePlugins)
  const builtinState = pluginsRoot ? loadBuiltinState(pluginsRoot) : {}
  const now = new Date().toISOString()

  for (const plugin of pluginList) {
    if (!plugin || !plugin.id || !plugin.packageName || !plugin.dir) continue
    const { id, packageName, dir, required } = plugin
    const rel = path.relative(profileDir, dir).replaceAll(path.sep, '/')
    pkg.dependencies[packageName] = `link:${rel}`

    const hasRecord = Object.prototype.hasOwnProperty.call(builtinState, id)
    const firstAddedAt = hasRecord && builtinState[id]?.firstAddedAt
      ? builtinState[id].firstAddedAt
      : now

    if (required === true) {
      if (!bundles.includes(packageName)) bundles.push(packageName)
      builtinState[id] = { enabled: true, firstAddedAt }
    } else if (!hasRecord) {
      if (!bundles.includes(packageName)) bundles.push(packageName)
      builtinState[id] = { enabled: true, firstAddedAt: now }
    } else {
      // Preserve user's actual enable/disable/uninstall choice in DSH's Plugins UI.
      const inBundles = bundles.includes(packageName)
      builtinState[id] = { enabled: inBundles, firstAddedAt }
    }
  }

  if (pluginsRoot) {
    saveBuiltinState(pluginsRoot, builtinState)
  }

  // Clean up legacy @local/open-browser if present in an existing profile.
  const obIndex = bundles.indexOf('@local/open-browser')
  if (obIndex !== -1) bundles.splice(obIndex, 1)
  delete pkg.dependencies['@local/open-browser']

  const corePlugins = discoverCorePlugins(corePluginsDir, brandPluginDir)
  for (const core of corePlugins) {
    const idx = bundles.indexOf(core.packageName)
    if (idx !== -1) bundles.splice(idx, 1)
    delete pkg.dependencies[core.packageName]
  }

  pkg.dsh.profile.bundles = bundles
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')

  for (const plugin of pluginList) {
    if (!plugin || !plugin.id || !plugin.packageName || !plugin.dir) continue
    linkPlugin(profileDir, plugin.packageName, plugin.id, plugin.dir, log)
  }
  try {
    removeLinkOrDir(path.join(profileDir, 'node_modules', '@local', 'open-browser'))
  } catch {}

  const patchFiles = []
  for (const core of corePlugins) {
    linkPlugin(profileDir, core.packageName, core.id, core.dir, log)
    const patchPath = path.join(core.dir, 'cordis.patch.yml')
    if (core.id === 'brand' || fs.existsSync(patchPath)) {
      patchFiles.push(patchPath)
    }
    if (core.id === 'brand') {
      const brandUiPatchPath = path.join(profileDir, 'brand-ui.patch.yml')
      fs.writeFileSync(brandUiPatchPath, buildBrandUiPatchYml(readBrandSettings(dshHome)), 'utf8')
      patchFiles.push(brandUiPatchPath)
    }
  }
  return { profileDir, profile: profileName, patchFiles, builtinState }
}
