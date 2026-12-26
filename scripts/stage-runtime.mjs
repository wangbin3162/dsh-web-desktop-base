import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPreload } from './build-preload.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const runtimeDir = path.join(root, 'build', 'runtime')
const dshDir = path.join(runtimeDir, 'dsh')
const pluginsDestDir = path.join(runtimeDir, 'plugins')
const skipInstall = process.argv.includes('--skip-install')

const preloadResult = buildPreload({ rootDir: root })
console.log(`[stage-runtime] built preload (${preloadResult.parts.join(' + ')}) -> ${preloadResult.outPath}`)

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
      return base !== 'node_modules' && base !== 'dist' && base !== '.DS_Store'
    },
  })
}

console.log(`[stage-runtime] cleaning ${runtimeDir}`)
fs.rmSync(runtimeDir, { recursive: true, force: true })
fs.mkdirSync(dshDir, { recursive: true })
fs.mkdirSync(pluginsDestDir, { recursive: true })

// 1. Copy built-in plugins by category (core / extensions / business)
for (const category of ['core', 'extensions', 'business']) {
  const categorySrc = path.join(root, 'plugins', category)
  const categoryDest = path.join(pluginsDestDir, category)
  fs.mkdirSync(categoryDest, { recursive: true })
  if (!fs.existsSync(categorySrc)) continue
  for (const entry of fs.readdirSync(categorySrc, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const src = path.join(categorySrc, entry.name)
    const dest = path.join(categoryDest, entry.name)
    console.log(`[stage-runtime] copying plugin ${category}/${entry.name}`)
    copyDirClean(src, dest)
  }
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

// 3c. Optimization 1: safely prune non-runtime files from dsh/node_modules
function countFilesAndBytes(dir) {
  let files = 0
  let bytes = 0
  if (!fs.existsSync(dir)) return { files, bytes }
  const walk = (curr) => {
    for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
      const full = path.join(curr, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile()) {
        files += 1
        try { bytes += fs.statSync(full).size } catch {}
      }
    }
  }
  walk(dir)
  return { files, bytes }
}

function packageUsesSrcAtRuntime(pkgDir) {
  const pkgPath = path.join(pkgDir, 'package.json')
  if (!fs.existsSync(pkgPath)) return true
  let pkg
  try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) } catch { return true }
  const usesSrc = (v) => typeof v === 'string' && /^(\.\/)?src\//.test(v)
  if (usesSrc(pkg.main) || usesSrc(pkg.module)) return true
  if (typeof pkg.bin === 'string' && usesSrc(pkg.bin)) return true
  if (pkg.bin && typeof pkg.bin === 'object') {
    for (const v of Object.values(pkg.bin)) if (usesSrc(v)) return true
  }
  if (pkg.exports && typeof pkg.exports === 'object') {
    for (const [key, val] of Object.entries(pkg.exports)) {
      if (key === './src/*' || key === './src') continue
      if (usesSrc(val)) return true
      if (val && typeof val === 'object' && usesSrc(val.default)) return true
    }
  }
  // Guard against packages (e.g. koffi, protobufjs, restructure) whose root JS entry points
  // import or require from ./src/ even though package.json only lists ./index.js.
  try {
    for (const entry of fs.readdirSync(pkgDir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.(m?js|cjs)$/i.test(entry.name)) continue
      const content = fs.readFileSync(path.join(pkgDir, entry.name), 'utf8')
      if (/["'](\.\/)?src\//.test(content)) return true
    }
  } catch {
    return true
  }
  return false
}

function pruneRuntimeFiles(nmDir) {
  if (!fs.existsSync(nmDir)) {
    console.log(`[stage-runtime] skipping non-runtime file pruning (${nmDir} not present)`)
    return
  }
  const before = countFilesAndBytes(nmDir)
  let removedFiles = 0
  let removedDirs = 0

  const dropDirNames = new Set(['test', 'tests', '__tests__'])
  const dropFileRe = /(\.map|\.d\.ts|\.d\.mts|\.d\.cts|\.tsbuildinfo)$/i
  const dropDocRe = /^(README|CHANGELOG|HISTORY|LICENSE)(\..+)?$/i

  // Only prune unused src/ dirs inside @deepseek-ai/* packages that ship compiled lib/ or dist/
  // and do not reference src/ at runtime. Third-party packages (e.g. koffi, protobufjs, restructure)
  // may ship runtime JS under src/ even when lib/ or dist/ also exists.
  const maybePrunePackageSrc = (pkgDir) => {
    const srcDir = path.join(pkgDir, 'src')
    if (!fs.existsSync(srcDir)) return
    const hasCompiled = fs.existsSync(path.join(pkgDir, 'lib')) || fs.existsSync(path.join(pkgDir, 'dist'))
    if (!hasCompiled) return
    if (packageUsesSrcAtRuntime(pkgDir)) return
    fs.rmSync(srcDir, { recursive: true, force: true })
    removedDirs += 1
  }

  for (const entry of fs.readdirSync(nmDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name !== '@deepseek-ai') continue
    const full = path.join(nmDir, entry.name)
    for (const scoped of fs.readdirSync(full, { withFileTypes: true })) {
      if (scoped.isDirectory()) maybePrunePackageSrc(path.join(full, scoped.name))
    }
  }

  // Then walk recursively to drop maps, type defs, tests, and docs.
  const walk = (curr) => {
    for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
      const full = path.join(curr, entry.name)
      if (entry.isDirectory()) {
        if (dropDirNames.has(entry.name)) {
          fs.rmSync(full, { recursive: true, force: true })
          removedDirs += 1
        } else {
          walk(full)
        }
      } else if (entry.isFile()) {
        if (dropFileRe.test(entry.name) || dropDocRe.test(entry.name)) {
          fs.rmSync(full, { force: true })
          removedFiles += 1
        }
      }
    }
  }
  walk(nmDir)

  const after = countFilesAndBytes(nmDir)
  const fmtMb = (b) => `${(b / 1024 / 1024).toFixed(1)} MB`
  console.log(
    `[stage-runtime] pruned non-runtime files: ${before.files} -> ${after.files} files `
    + `(${fmtMb(before.bytes)} -> ${fmtMb(after.bytes)}; removed ${removedDirs} dirs, ${removedFiles} files)`
  )
}

pruneRuntimeFiles(path.join(dshDir, 'node_modules'))

// 3d. Optimization 2: pack build/runtime/dsh into build/runtime/dsh.asar
//     (with native binaries unpacked to dsh.asar.unpacked) to eliminate tens of
//     thousands of loose small files during Windows NSIS install and cold boot.
//     Set DSH_SKIP_ASAR=1 to keep loose build/runtime/dsh/ for debugging.
if (process.env.DSH_SKIP_ASAR !== '1') {
  const { createRequire } = await import('node:module')
  const req = createRequire(import.meta.url)
  const ebPkg = req.resolve('electron-builder/package.json', { paths: [root] })
  const appBuilderPkg = req.resolve('app-builder-lib/package.json', { paths: [ebPkg] })
  const asar = req(req.resolve('@electron/asar', { paths: [appBuilderPkg] }))

  const dshAsarPath = path.join(runtimeDir, 'dsh.asar')
  fs.rmSync(dshAsarPath, { force: true })
  fs.rmSync(`${dshAsarPath}.unpacked`, { recursive: true, force: true })

  console.log(`[stage-runtime] packing ${dshDir} -> ${dshAsarPath} ...`)
  await asar.createPackageWithOptions(dshDir, dshAsarPath, {
    // Unpack native binaries, prebuilds, and spawn helpers so OS dynamic loaders & spawn can execute them directly.
    unpack: '{**/*.node,**/*.dll,**/*.dylib,**/*.so,**/*.exe,**/spawn-helper,**/node-pty/prebuilds/**,**/node-pty/third_party/**}',
  })
  fs.rmSync(dshDir, { recursive: true, force: true })
  const asarSizeMb = (fs.statSync(dshAsarPath).size / 1024 / 1024).toFixed(1)
  const unpackedStats = countFilesAndBytes(`${dshAsarPath}.unpacked`)
  console.log(
    `[stage-runtime] packed dsh.asar (${asarSizeMb} MB), `
    + `dsh.asar.unpacked (${unpackedStats.files} files, ${(unpackedStats.bytes / 1024 / 1024).toFixed(1)} MB)`
  )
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
