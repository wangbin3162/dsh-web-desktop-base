import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const runtimeDir = path.join(root, 'build', 'runtime')
const dshDir = path.join(runtimeDir, 'dsh')
const pluginsDestDir = path.join(runtimeDir, 'plugins')
const skipInstall = process.argv.includes('--skip-install')

const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const dshDeps = {}
for (const name of ['@deepseek-ai/dsh', '@deepseek-ai/dsh-web-app']) {
  const version = rootPkg.dependencies?.[name]
  if (!version) {
    throw new Error(`Missing ${name} in package.json dependencies`)
  }
  dshDeps[name] = version
}

function copyDirClean(src, dest) {
  fs.cpSync(src, dest, {
    recursive: true,
    filter: source => {
      const base = path.basename(source)
      return base !== 'node_modules' && base !== '.DS_Store'
    },
  })
}

console.log(`[stage-runtime] cleaning ${runtimeDir}`)
fs.rmSync(runtimeDir, { recursive: true, force: true })
fs.mkdirSync(dshDir, { recursive: true })
fs.mkdirSync(pluginsDestDir, { recursive: true })

// 1. Copy built-in plugins
for (const pluginName of ['brand', 'open-browser']) {
  const src = path.join(root, 'plugins', pluginName)
  const dest = path.join(pluginsDestDir, pluginName)
  if (!fs.existsSync(src)) {
    throw new Error(`Built-in plugin directory not found: ${src}`)
  }
  console.log(`[stage-runtime] copying plugin ${pluginName}`)
  copyDirClean(src, dest)
}

// 2. Write minimal runtime package.json for DSH Host
const runtimePkg = {
  name: `${rootPkg.name}-runtime`,
  private: true,
  type: 'module',
  dependencies: dshDeps,
}
fs.writeFileSync(path.join(dshDir, 'package.json'), JSON.stringify(runtimePkg, null, 2) + '\n', 'utf8')
fs.writeFileSync(path.join(dshDir, '.npmrc'), 'node-linker=hoisted\nshamefully-hoist=true\n', 'utf8')
const rootWorkspaceYaml = path.join(root, 'pnpm-workspace.yaml')
if (fs.existsSync(rootWorkspaceYaml)) {
  fs.copyFileSync(rootWorkspaceYaml, path.join(dshDir, 'pnpm-workspace.yaml'))
}

// 3. Install flat production dependencies with pnpm (no symlinks, safe for extraResources)
if (skipInstall) {
  console.log('[stage-runtime] --skip-install specified, skipped dependency install')
} else {
  console.log('[stage-runtime] installing DSH production dependencies via pnpm (hoisted)...')
  const installArgs = ['install', '--prod', '--no-frozen-lockfile', '--config.node-linker=hoisted']
  const npmExecPath = process.env.npm_execpath
  const res = npmExecPath && fs.existsSync(npmExecPath) && /\.(c?js|mjs)$/i.test(npmExecPath)
    ? spawnSync(process.execPath, [npmExecPath, ...installArgs], { cwd: dshDir, stdio: 'inherit' })
    : spawnSync(
        process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
        installArgs,
        { cwd: dshDir, stdio: 'inherit', shell: true },
      )
  if (res.error) {
    throw new Error(`pnpm install spawn error in ${dshDir}: ${res.error.message}`)
  }
  if (res.status !== 0) {
    throw new Error(`pnpm install failed in ${dshDir} (exit=${res.status})`)
  }
}

// 3b. Prune heavy optional native binaries (office preview & local speech-to-text)
//     unless DSH_KEEP_OPTIONAL_NATIVES=1 is set. Safe for both macOS and Windows builds
//     because the JS wrapper packages remain installed and these binaries are optionalDependencies.
if (process.env.DSH_KEEP_OPTIONAL_NATIVES !== '1') {
  const optionalNativePkgs = [
    '@deepseek-ai/libreoffice-kit-darwin-arm64',
    '@deepseek-ai/libreoffice-kit-darwin-x64',
    '@deepseek-ai/libreoffice-kit-linux-arm64-glibc',
    '@deepseek-ai/libreoffice-kit-linux-x64-glibc',
    '@deepseek-ai/libreoffice-kit-win32-arm64',
    '@deepseek-ai/libreoffice-kit-win32-x64',
    'sherpa-onnx-darwin-arm64',
    'sherpa-onnx-darwin-x64',
    'sherpa-onnx-linux-arm64',
    'sherpa-onnx-linux-x64',
    'sherpa-onnx-win-x64',
    'sherpa-onnx-win-ia32',
  ]
  const nmDir = path.join(dshDir, 'node_modules')
  let pruned = 0
  for (const pkgName of optionalNativePkgs) {
    const target = path.join(nmDir, ...pkgName.split('/'))
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true })
      pruned += 1
      console.log(`[stage-runtime] pruned optional native package ${pkgName}`)
    }
  }
  console.log(`[stage-runtime] optional native pruning done (${pruned} removed; set DSH_KEEP_OPTIONAL_NATIVES=1 to keep)`)
}

// 4. Copy electron-updater and its small pure-JS transitive deps into build/runtime/updater/node_modules
//    so the packaged shell can load it even though app.asar excludes node_modules.
{
  const { createRequire } = await import('node:module')
  const req = createRequire(import.meta.url)
  const updaterModulesDir = path.join(runtimeDir, 'updater', 'node_modules')
  fs.mkdirSync(updaterModulesDir, { recursive: true })
  const visited = new Set()
  const copyPkg = (pkgName, from) => {
    let pkgJsonPath
    try { pkgJsonPath = req.resolve(`${pkgName}/package.json`, { paths: [from] }) } catch { return }
    const pkgDir = path.dirname(pkgJsonPath)
    const meta = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'))
    if (visited.has(meta.name)) return
    visited.add(meta.name)
    const dest = path.join(updaterModulesDir, ...meta.name.split('/'))
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.cpSync(pkgDir, dest, { recursive: true, dereference: true, filter: s => path.basename(s) !== 'node_modules' })
    for (const dep of Object.keys(meta.dependencies || {})) {
      copyPkg(dep, pkgJsonPath)
    }
  }
  copyPkg('electron-updater', root)
  console.log(`[stage-runtime] staged electron-updater (${visited.size} packages) -> ${updaterModulesDir}`)
}

console.log(`[stage-runtime] done -> ${runtimeDir}`)
