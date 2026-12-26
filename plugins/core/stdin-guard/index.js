export const name = 'stdin-guard'

/**
 * Watch parent process stdin pipe and invoke `onParentExit` once on EOF/close.
 * Returns a cleanup function that detaches listeners.
 */
export function attachStdinGuard({
  stdin = process.stdin,
  onParentExit = () => process.exit(0),
  enabled = process.env.DSH_DESKTOP_WATCH_STDIN === '1',
} = {}) {
  if (!enabled || !stdin || typeof stdin.on !== 'function') {
    return () => {}
  }

  let exiting = false
  const handleExit = (reason) => {
    if (exiting) return
    exiting = true
    onParentExit(reason)
  }

  const onEnd = () => handleExit('end')
  const onClose = () => handleExit('close')

  stdin.on('end', onEnd)
  stdin.on('close', onClose)
  if (typeof stdin.resume === 'function') {
    stdin.resume()
  }

  return () => {
    if (typeof stdin.removeListener === 'function') {
      stdin.removeListener('end', onEnd)
      stdin.removeListener('close', onClose)
    } else if (typeof stdin.off === 'function') {
      stdin.off('end', onEnd)
      stdin.off('close', onClose)
    }
  }
}

export function apply(ctx) {
  const detach = attachStdinGuard({
    onParentExit: () => {
      process.exit(0)
    },
  })
  if (ctx && typeof ctx.on === 'function') {
    ctx.on('dispose', detach)
  }
}
