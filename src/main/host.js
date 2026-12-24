import { spawn } from 'node:child_process'
import fs from 'node:fs'
import readline from 'node:readline'

const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]/g
const WEB_URL_RE = /^dsh web:\s+(http:\/\/127\.0\.0\.1:\d+(?:\/\S*)?)\s*$/

export function stripAnsi(text) {
  return String(text).replace(ANSI_RE, '')
}

export function parseDshWebUrl(line) {
  const match = stripAnsi(line).trim().match(WEB_URL_RE)
  return match ? match[1] : null
}

function redactUrl(url) {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host}/<redacted>`
  } catch {
    return '<redacted-url>'
  }
}

/**
 * Start a bundled DSH Host in web profile mode and wait for its loopback URL.
 * Resolves once the URL line is printed; the child keeps running until stop().
 */
export function startDshHost({
  nodeBin,
  dshBin,
  dshHome,
  profile,
  patchFiles = [],
  extraEnv = {},
  useElectronAsNode = false,
  cwd,
  logDir,
  log = () => {},
  timeoutMs = 45000,
}) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(logDir, { recursive: true })
    const outLog = fs.createWriteStream(`${logDir}/host-out.log`, { flags: 'a' })
    const errLog = fs.createWriteStream(`${logDir}/host-err.log`, { flags: 'a' })

    const env = { ...process.env, ...extraEnv, DSH_HOME: dshHome }
    if (useElectronAsNode) {
      env.ELECTRON_RUN_AS_NODE = '1'
    } else {
      delete env.ELECTRON_RUN_AS_NODE
    }
    delete env.ELECTRON_NO_ATTACH_CONSOLE
    delete env.NODE_OPTIONS

    const patchArgs = patchFiles.flatMap(file => ['--patch', file])
    const args = [dshBin, '--profile', profile, ...patchArgs, '--no-open', '--port', '0']
    log(`spawn host: ${nodeBin} ${args.join(' ')}`)
    // Keep stdin as a pipe so child processes can detect parent exit cleanly.
    const child = spawn(nodeBin, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let settled = false
    let urlFound = null
    let stderrTail = ''

    const cleanupFds = () => {
      try { outLog.end() } catch {}
      try { errLog.end() } catch {}
    }

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill('SIGTERM') } catch {}
      reject(new Error(`DSH Host did not print its web URL within ${timeoutMs}ms`))
    }, timeoutMs)

    const onLine = line => {
      const clean = stripAnsi(line).trimEnd()
      outLog.write(clean + '\n')
      const url = parseDshWebUrl(clean)
      if (url && !settled) {
        settled = true
        clearTimeout(timer)
        urlFound = url
        log(`DSH Host ready at ${redactUrl(url)}`)
        resolve({
          url,
          child,
          stop: () => stopDshHost(child, log),
        })
      } else if (clean && !urlFound) {
        log(`[host] ${clean}`)
      }
    }

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
    rl.on('line', onLine)

    child.stderr.on('data', chunk => {
      const text = chunk.toString('utf8')
      errLog.write(text)
      stderrTail = (stderrTail + text).slice(-4000)
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) log(`[host:err] ${stripAnsi(line)}`)
      }
    })

    child.once('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanupFds()
      reject(error)
    })

    child.once('exit', (code, signal) => {
      cleanupFds()
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(new Error(`DSH Host exited early (code=${code}, signal=${signal})\n${stderrTail}`))
      } else if (urlFound) {
        log(`DSH Host exited (code=${code}, signal=${signal})`)
      }
    })
  })
}

export function stopDshHost(child, log = () => {}) {
  if (!child || child.exitCode !== null || child.killed) return
  log(`stopping DSH Host pid=${child.pid}`)
  try { child.stdin?.end?.() } catch {}
  try { child.kill('SIGTERM') } catch {}
  const killer = setTimeout(() => {
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      } else {
        child.kill('SIGKILL')
      }
    } catch {}
  }, 3000)
  killer.unref?.()
  child.once('exit', () => clearTimeout(killer))
}

export function stopDshHostAsync(child, log = () => {}, timeoutMs = 4000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(killer)
      resolve()
    }
    log(`stopping DSH Host pid=${child.pid} (awaiting exit)`)
    child.once('exit', finish)
    try { child.stdin?.end?.() } catch {}
    try { child.kill('SIGTERM') } catch {}
    const killer = setTimeout(() => {
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        } else {
          child.kill('SIGKILL')
        }
      } catch {}
      setTimeout(finish, 500)
    }, timeoutMs)
    killer.unref?.()
  })
}
