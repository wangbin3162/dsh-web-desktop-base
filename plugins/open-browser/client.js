/**
 * @local/open-browser — browser half.
 *
 * Adds a "打开浏览器" entry to the left sidebar right under New Session
 * (`sidebar.panellist`, order -10) and registers a matching `main` panel.
 * Clicking the entry switches the DSH main area to an in-app browser view
 * (Electron `<webview>` in the desktop shell, sandboxed iframe fallback).
 */
window.__ModuleLoader__.load({
  id: '@local/open-browser',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PANEL_ID = 'open-browser'
    const DEFAULT_URL = 'https://www.baidu.com'

    function isElectron() {
      return Boolean(
        (window.desktopShell && window.desktopShell.isElectron) ||
        /Electron/i.test(navigator.userAgent || ''),
      )
    }

    function OpenBrowserIcon({ size = 18 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('circle', { cx: 12, cy: 12, r: 9 }),
        h('path', { d: 'M3 12h18' }),
        h('path', { d: 'M12 3a14 14 0 0 1 0 18' }),
        h('path', { d: 'M12 3a14 14 0 0 0 0 18' }),
      )
    }

    function normalizeInput(raw) {
      const value = String(raw || '').trim()
      if (!value) return ''
      if (/^https?:\/\//i.test(value)) return value
      if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(value)) return 'http://' + value
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(value)) return 'https://' + value
      return 'https://www.baidu.com/s?wd=' + encodeURIComponent(value)
    }

    function BrowserGlyph({ size = 15 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('path', { d: 'M15 18l-6-6 6-6' }),
      )
    }

    function ForwardGlyph({ size = 15 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('path', { d: 'M9 18l6-6-6-6' }),
      )
    }

    function ReloadGlyph({ size = 15 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('path', { d: 'M20 11a8 8 0 1 0-2.34 5.66' }),
        h('path', { d: 'M20 4v7h-7' }),
      )
    }

    function OpenBrowserPanel() {
      const [address, setAddress] = React.useState(DEFAULT_URL)
      const [status, setStatus] = React.useState('')
      const [canBack, setCanBack] = React.useState(false)
      const [canForward, setCanForward] = React.useState(false)
      const hostRef = React.useRef(null)
      const viewRef = React.useRef(null)
      const electron = React.useMemo(isElectron, [])

      React.useEffect(() => {
        const host = hostRef.current
        if (!host) return undefined
        const disposers = []

        if (electron) {
          const view = document.createElement('webview')
          view.setAttribute('partition', 'persist:internal-browser')
          view.setAttribute('src', DEFAULT_URL)
          view.setAttribute('data-open-browser-view', 'true')
          host.appendChild(view)
          viewRef.current = view

          const on = (name, fn) => {
            view.addEventListener(name, fn)
            disposers.push(() => view.removeEventListener(name, fn))
          }
          const updateNav = () => {
            try {
              const current = view.getURL ? view.getURL() : ''
              if (/^https?:\/\//i.test(current)) setAddress(current)
              setCanBack(Boolean(view.canGoBack && view.canGoBack()))
              setCanForward(Boolean(view.canGoForward && view.canGoForward()))
            } catch {}
          }
          const navigateFromEvent = url => {
            if (url && /^https?:\/\//i.test(url)) {
              try { view.loadURL(url) } catch { view.src = url }
            }
          }
          on('did-start-loading', () => setStatus('加载中…'))
          on('did-stop-loading', () => { setStatus(''); updateNav() })
          on('did-navigate', event => {
            if (event.url) setAddress(event.url)
            updateNav()
          })
          on('did-navigate-in-page', event => {
            if (event.url) setAddress(event.url)
            updateNav()
          })
          on('did-fail-load', event => {
            if (event.errorCode === -3) return
            setStatus('加载失败：' + (event.errorDescription || '网络不可用'))
          })
          on('new-window', event => {
            // Keep navigations inside the in-app browser instead of opening another window.
            if (event.url) {
              try { event.preventDefault && event.preventDefault() } catch {}
              navigateFromEvent(event.url)
            }
          })
          return () => {
            for (const dispose of disposers) {
              try { dispose() } catch {}
            }
            try { view.remove() } catch {}
            viewRef.current = null
          }
        }

        // Non-Electron fallback: sandboxed iframe (sites may refuse embedding).
        const iframe = document.createElement('iframe')
        iframe.setAttribute('src', DEFAULT_URL)
        iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin allow-popups')
        iframe.setAttribute('data-open-browser-view', 'true')
        iframe.style.border = '0'
        host.appendChild(iframe)
        viewRef.current = iframe
        return () => {
          try { iframe.remove() } catch {}
          viewRef.current = null
        }
      }, [electron])

      const navigate = React.useCallback(raw => {
        const target = normalizeInput(raw)
        if (!target) return
        setAddress(target)
        setStatus('正在打开…')
        const view = viewRef.current
        if (!view) return
        try {
          if (typeof view.loadURL === 'function') {
            Promise.resolve(view.loadURL(target)).catch(err => {
              setStatus('打开失败：' + (err && err.message ? err.message : String(err)))
            })
          } else {
            view.setAttribute('src', target)
          }
        } catch (error) {
          setStatus('打开失败：' + (error && error.message ? error.message : String(error)))
        }
      }, [])

      const goBack = React.useCallback(() => {
        const view = viewRef.current
        try { if (view && view.canGoBack && view.canGoBack()) view.goBack() } catch {}
      }, [])
      const goForward = React.useCallback(() => {
        const view = viewRef.current
        try { if (view && view.canGoForward && view.canGoForward()) view.goForward() } catch {}
      }, [])
      const reload = React.useCallback(() => {
        const view = viewRef.current
        try { if (view && typeof view.reload === 'function') view.reload() } catch {}
      }, [])

      const onAddressKeyDown = event => {
        if (event.key === 'Enter') {
          event.preventDefault()
          navigate(address)
        }
      }

      return h('div', { className: 'dsh-ob-panel', 'data-open-browser-panel': 'true' },
        h('div', { className: 'dsh-ob-toolbar' },
          h('button', {
            type: 'button',
            className: 'dsh-ob-nav',
            title: '后退',
            'aria-label': '后退',
            disabled: !canBack,
            onClick: goBack,
          }, h(BrowserGlyph)),
          h('button', {
            type: 'button',
            className: 'dsh-ob-nav',
            title: '前进',
            'aria-label': '前进',
            disabled: !canForward,
            onClick: goForward,
          }, h(ForwardGlyph)),
          h('button', {
            type: 'button',
            className: 'dsh-ob-nav',
            title: '刷新',
            'aria-label': '刷新',
            onClick: reload,
          }, h(ReloadGlyph)),
          h('input', {
            className: 'dsh-ob-address',
            type: 'text',
            spellCheck: false,
            value: address,
            placeholder: '输入网址或搜索关键词',
            'aria-label': '地址栏',
            'data-open-browser-address': 'true',
            onChange: event => setAddress(event.target.value),
            onKeyDown: onAddressKeyDown,
          }),
          h('button', {
            type: 'button',
            className: 'dsh-ob-go',
            onClick: () => navigate(address),
          }, '打开'),
          status ? h('span', { className: 'dsh-ob-status', role: 'status' }, status) : null,
        ),
        h('div', { className: 'dsh-ob-view', ref: hostRef, 'data-open-browser-host': 'true' }),
      )
    }

    function installStyles() {
      const style = document.createElement('style')
      style.dataset.plugin = 'open-browser'
      style.textContent = `
.dsh-ob-panel {
  height: 100%;
  width: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--dsw-alias-bg-base, #ffffff);
  color: var(--dsw-alias-label-primary, #1f2937);
}
.dsh-ob-toolbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, #e2e8f0);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
}
.dsh-ob-nav {
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #475569);
  cursor: pointer;
}
.dsh-ob-nav:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, .06));
  color: var(--dsw-alias-label-primary, #0f172a);
}
.dsh-ob-nav:disabled { opacity: .35; cursor: default; }
.dsh-ob-address {
  flex: 1;
  min-width: 0;
  height: 30px;
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2, #cbd5e1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-base, #f8fafc);
  color: var(--dsw-alias-label-primary, #1f2937);
  font: inherit;
  font-size: 13px;
  outline: none;
}
.dsh-ob-address:focus {
  border-color: var(--dsw-alias-brand-primary, #4d6bfe);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
}
.dsh-ob-go {
  height: 30px;
  padding: 0 12px;
  flex: 0 0 auto;
  border: 0;
  border-radius: 8px;
  background: var(--dsw-alias-brand-primary, #4d6bfe);
  color: #ffffff;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.dsh-ob-go:hover { filter: brightness(.95); }
.dsh-ob-status {
  flex: 0 1 auto;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary, #64748b);
}
.dsh-ob-view {
  position: relative;
  flex: 1;
  min-height: 0;
  background: #ffffff;
}
.dsh-ob-view webview,
.dsh-ob-view iframe {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  background: #ffffff;
}
`
      document.head.appendChild(style)
      return () => style.remove()
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const disposers = [installStyles()]
          disposers.push(ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: -10,
            label: () => '打开浏览器',
          }, OpenBrowserIcon)))
          disposers.push(ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
          }, OpenBrowserPanel)))
          return () => {
            for (const dispose of disposers.reverse()) {
              try { dispose() } catch {}
            }
          }
        }, 'open-browser: sidebar panel + main panel')
      },
    }
  },
})
