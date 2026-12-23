import fs from 'node:fs'
import path from 'node:path'

const OPEN_BROWSER_PACKAGE = '@local/open-browser'
const BRAND_PACKAGE = '@local/brand'

const CORDIS_YML = `# dsh profile root — an empty entry list. The tree is composed as patches:
# each bundle in package.json's dsh.profile.bundles, then cordis.patch.yml, then any
# --patch overlays. Edit cordis.patch.yml, not this file.
[]
`

const CORDIS_PATCH_YML = `# Your patch layer for this dsh profile, applied after every bundle layer:
# a top-level YAML array of loader patch entries (id-targeted config
# overrides, disables, and insert lists; !!js expressions allowed).
[]
`

function linkPlugin(profileDir, packageName, folderName, pluginDir, log = () => {}) {
  const targetDir = path.join(profileDir, 'node_modules', '@local')
  const linkPath = path.join(targetDir, folderName)
  fs.mkdirSync(targetDir, { recursive: true })
  try {
    fs.rmSync(linkPath, { recursive: true, force: true })
  } catch {}
  fs.symlinkSync(pluginDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
  log(`linked plugin ${packageName} -> ${linkPath}`)
}

/**
 * Ensure the isolated DSH profile exists and mounts the built-in plugins.
 * Never overwrites user cordis.patch.yml or other data files.
 */
export function ensureProfile({ dshHome, profileName, pluginDir, brandPluginDir, log = () => {} }) {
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

  // Open-browser stays as a normal built-in bundle; brand is applied via --patch so users cannot uninstall/disable it.
  if (!bundles.includes(OPEN_BROWSER_PACKAGE)) bundles.push(OPEN_BROWSER_PACKAGE)
  const brandIndex = bundles.indexOf(BRAND_PACKAGE)
  if (brandIndex !== -1) bundles.splice(brandIndex, 1)

  const openBrowserRel = path.relative(profileDir, pluginDir).replaceAll(path.sep, '/')
  pkg.dependencies[OPEN_BROWSER_PACKAGE] = `link:${openBrowserRel}`
  delete pkg.dependencies[BRAND_PACKAGE]

  pkg.dsh.profile.bundles = bundles
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')

  linkPlugin(profileDir, OPEN_BROWSER_PACKAGE, 'open-browser', pluginDir, log)
  const patchFiles = []
  if (brandPluginDir) {
    linkPlugin(profileDir, BRAND_PACKAGE, 'brand', brandPluginDir, log)
    patchFiles.push(path.join(brandPluginDir, 'cordis.patch.yml'))
  }
  return { profileDir, profile: profileName, patchFiles }
}
