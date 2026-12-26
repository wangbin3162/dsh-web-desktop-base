import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const pluginUrl = pathToFileURL(path.resolve(testDir, '../plugins/core/stdin-guard/index.js')).href

function waitForReady(child, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`Child did not become ready in ${timeoutMs}ms. stderr=${stderr}`))
    }, timeoutMs)

    const onData = (chunk) => {
      stdout += chunk.toString('utf8')
      if (stdout.includes('READY')) {
        cleanup()
        resolve()
      }
    }
    const onStderr = (chunk) => {
      stderr += chunk.toString('utf8')
    }
    const onExit = (code, signal) => {
      cleanup()
      reject(new Error(`Child exited early (code=${code}, signal=${signal}). stderr=${stderr}`))
    }
    const cleanup = () => {
      clearTimeout(timer)
      child.stdout.off('data', onData)
      child.stderr.off('data', onStderr)
      child.off('exit', onExit)
    }

    child.stdout.on('data', onData)
    child.stderr.on('data', onStderr)
    child.on('exit', onExit)
  })
}

function waitForExit(child, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit)
      reject(new Error(`Child did not exit within ${timeoutMs}ms`))
    }, timeoutMs)
    const onExit = (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal })
    }
    child.once('exit', onExit)
  })
}

const CHILD_SCRIPT = `
import { apply } from ${JSON.stringify(pluginUrl)};
const listeners = [];
const ctx = {
  on(event, fn) {
    if (event === 'dispose') listeners.push(fn);
  },
};
apply(ctx);
// Keep event loop alive like a running DSH Host server.
setInterval(() => {}, 60_000);
console.log('READY');
`

test('stdin-guard exits with code 0 when parent closes stdin pipe and DSH_DESKTOP_WATCH_STDIN=1', async () => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD_SCRIPT], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, DSH_DESKTOP_WATCH_STDIN: '1' },
  })

  try {
    await waitForReady(child)
    child.stdin.end()
    const { code, signal } = await waitForExit(child, 3000)
    assert.equal(code, 0)
    assert.equal(signal, null)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
  }
})

test('stdin-guard stays idle on stdin EOF when DSH_DESKTOP_WATCH_STDIN is unset', async () => {
  const env = { ...process.env }
  delete env.DSH_DESKTOP_WATCH_STDIN
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD_SCRIPT], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env,
  })

  try {
    await waitForReady(child)
    child.stdin.end()
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal(child.exitCode, null)
    assert.equal(child.signalCode, null)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await waitForExit(child, 2000).catch(() => {})
    }
  }
})
