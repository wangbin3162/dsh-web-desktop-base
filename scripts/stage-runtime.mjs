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

// 3. Install flat production dependencies with pnpm (no symlinks, safe for extraResources)
if (skipInstall) {
  console.log('[stage-runtime] --skip-install specified, skipped dependency install')
} else {
  console.log('[stage-runtime] installing DSH production dependencies via pnpm (hoisted)...')
  const res = spawnSync(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['install', '--prod', '--no-frozen-lockfile', '--config.node-linker=hoisted'],
    { cwd: dshDir, stdio: 'inherit', shell: process.platform === 'win32' },
  )
  if (res.status !== 0) {
    throw new Error(`pnpm install failed in ${dshDir} (exit=${res.status})`)
  }
}

console.log(`[stage-runtime] done -> ${runtimeDir}`)
