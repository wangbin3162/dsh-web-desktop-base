/**
 * @local/recycle — browser half.
 *
 * Registers the 「会话回收站」 settings section under DSH Settings (`settings.section`, order 88).
 */
window.__ModuleLoader__.load({
  id: '@local/recycle',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    function TrashIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('path', { d: 'M3 6h18' }),
      h('path', { d: 'M8 6V4h8v2' }),
      h('path', { d: 'M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14' }),
      h('path', { d: 'M10 11v6' }),
      h('path', { d: 'M14 11v6' }))
    }

    function installStyles() {
      const style = document.createElement('style')
      style.dataset.plugin = 'local-recycle'
      style.textContent = `
.eco-rec-panel { display: flex; flex-direction: column; gap: 14px; color: var(--dsw-alias-label-primary, #1f2937); font-size: 13px; }
.eco-rec-card { border: 1px solid var(--dsw-alias-border-l1, #e5e7eb); border-radius: 10px; padding: 14px 16px; background: var(--dsw-alias-bg-layer-1, #ffffff); display: flex; flex-direction: column; gap: 10px; }
.eco-rec-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.eco-rec-title { font-size: 14px; font-weight: 600; margin: 0; }
.eco-rec-desc { font-size: 12px; color: var(--dsw-alias-label-tertiary, #6b7280); margin: 0; line-height: 1.5; }
.eco-rec-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding-bottom: 10px; border-bottom: 1px solid var(--dsw-alias-border-l1, #f1f5f9); }
.eco-rec-check-label { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: var(--dsw-alias-label-secondary, #475569); cursor: pointer; user-select: none; }
.eco-rec-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 0; border-top: 1px solid var(--dsw-alias-border-l1, #f1f5f9); }
.eco-rec-row:first-child { border-top: 0; padding-top: 0; }
.eco-rec-row-main { display: flex; align-items: flex-start; gap: 9px; min-width: 0; flex: 1; }
.eco-rec-checkbox { margin: 2px 0 0; cursor: pointer; accent-color: var(--dsw-alias-brand-primary, #4d6bfe); }
.eco-rec-info { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }
.eco-rec-item-title { font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-primary, #1f2937); word-break: break-word; }
.eco-rec-meta { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; font-size: 11px; color: var(--dsw-alias-label-tertiary, #6b7280); }
.eco-rec-actions { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
.eco-rec-btn { height: 28px; padding: 0 10px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-base, #ffffff); color: var(--dsw-alias-label-primary, #1f2937); font: inherit; font-size: 12px; cursor: pointer; }
.eco-rec-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, .05)); }
.eco-rec-btn-danger { border-color: #ef4444; color: #dc2626; }
.eco-rec-btn-danger:hover:not(:disabled) { background: rgba(239, 68, 68, .08); }
.eco-rec-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; word-break: break-all; }
.eco-rec-preview { max-height: 280px; overflow: auto; display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: 8px; background: var(--dsw-alias-bg-base, #f8fafc); border: 1px solid var(--dsw-alias-border-l1, #e5e7eb); }
.eco-rec-msg { padding: 6px 10px; border-radius: 7px; font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
.eco-rec-msg-user { background: rgba(77, 107, 254, .1); }
.eco-rec-msg-ai { background: var(--dsw-alias-bg-layer-1, #ffffff); border: 1px solid var(--dsw-alias-border-l1, #e5e7eb); }
.eco-rec-err { font-size: 12px; color: #dc2626; }
`
      document.head.appendChild(style)
      return () => style.remove()
    }

    function normalizeItem(raw) {
      if (raw && typeof raw === 'object') {
        const id = String(raw.id || raw.sessionId || '')
        return {
          id,
          title: typeof raw.title === 'string' ? raw.title.trim() : '',
          updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : null,
          messageCount: typeof raw.messageCount === 'number' && Number.isFinite(raw.messageCount) ? raw.messageCount : null,
        }
      }
      return { id: String(raw || ''), title: '', updatedAt: null, messageCount: null }
    }

    function formatTime(ts) {
      if (!ts) return ''
      try {
        const d = new Date(ts)
        if (Number.isNaN(d.getTime())) return ''
        const pad = (n) => String(n).padStart(2, '0')
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
      } catch {
        return ''
      }
    }

    function RecycleSection() {
      const [items, setItems] = React.useState([])
      const [pendingCount, setPendingCount] = React.useState(0)
      const [loading, setLoading] = React.useState(true)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [confirmId, setConfirmId] = React.useState('')
      const [confirmBatch, setConfirmBatch] = React.useState(false)
      const [selectedIds, setSelectedIds] = React.useState([])
      const [previewTarget, setPreviewTarget] = React.useState('')
      const [previewData, setPreviewData] = React.useState(null)

      const applyLoadedItems = React.useCallback((rawItems, nextPendingCount) => {
        const normalized = Array.isArray(rawItems) ? rawItems.map(normalizeItem).filter((item) => item.id) : []
        const validIds = new Set(normalized.map((item) => item.id))
        setItems(normalized)
        setPendingCount(Number(nextPendingCount) || 0)
        setSelectedIds((prev) => prev.filter((id) => validIds.has(id)))
        setConfirmBatch(false)
      }, [])

      const load = React.useCallback(async () => {
        setLoading(true)
        setError('')
        try {
          const res = await fetch('/api/eco.recycle', { credentials: 'same-origin' })
          const json = await res.json()
          if (!res.ok || !json?.ok) throw new Error(json?.error || '读取回收站失败')
          applyLoadedItems(json.data?.items, json.data?.pendingCount)
        } catch (err) {
          setError(err?.message || String(err))
        } finally {
          setLoading(false)
        }
      }, [applyLoadedItems])

      React.useEffect(() => { void load() }, [load])

      const toggleOne = React.useCallback((id) => {
        setConfirmBatch(false)
        setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
      }, [])

      const allSelected = items.length > 0 && selectedIds.length === items.length
      const toggleAll = React.useCallback(() => {
        setConfirmBatch(false)
        setSelectedIds((prev) => (items.length > 0 && prev.length === items.length ? [] : items.map((item) => item.id)))
      }, [items])

      const openPreview = React.useCallback(async (id) => {
        setBusy(true)
        setError('')
        setPreviewTarget(id)
        try {
          const res = await fetch('/api/eco.recycle', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ op: 'preview', id }),
          })
          const json = await res.json()
          if (!res.ok || !json?.ok) throw new Error(json?.error || '预览失败')
          setPreviewData(json.data)
        } catch (err) {
          setError(err?.message || String(err))
          setPreviewData(null)
        } finally {
          setBusy(false)
        }
      }, [])

      const purgeIds = React.useCallback(async (ids) => {
        if (!ids.length) return
        setBusy(true)
        setError('')
        try {
          const res = await fetch('/api/eco.recycle', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ op: 'purge', ids }),
          })
          const json = await res.json()
          if (!res.ok || !json?.ok) throw new Error(json?.error || '删除失败')
          applyLoadedItems(json.data?.items, json.data?.pendingCount)
          setConfirmId('')
          if (previewTarget && ids.includes(previewTarget)) {
            setPreviewTarget('')
            setPreviewData(null)
          }
        } catch (err) {
          setError(err?.message || String(err))
        } finally {
          setBusy(false)
        }
      }, [applyLoadedItems, previewTarget])

      return h('div', { className: 'eco-rec-panel', 'data-eco-recycle-panel': 'true' },
        h('div', { className: 'eco-rec-card' },
          h('div', { className: 'eco-rec-head' },
            h('div', null,
              h('h3', { className: 'eco-rec-title' }, '会话回收站'),
              h('p', { className: 'eco-rec-desc' }, '查看已归档会话摘要或彻底清理底层日志（彻底删除后无法还原）。'),
            ),
            h('button', { type: 'button', className: 'eco-rec-btn', disabled: loading || busy, onClick: load }, '刷新'),
          ),
          pendingCount > 0 ? h('p', { className: 'eco-rec-desc' }, `当前有 ${pendingCount} 个会话等待后台释放后完成清理。`) : null,
          error ? h('div', { className: 'eco-rec-err', role: 'alert' }, error) : null,
        ),
        h('div', { className: 'eco-rec-card' },
          loading && !items.length
            ? h('p', { className: 'eco-rec-desc' }, '正在加载回收站…')
            : items.length
              ? h('div', null,
                h('div', { className: 'eco-rec-toolbar' },
                  h('label', { className: 'eco-rec-check-label' },
                    h('input', {
                      type: 'checkbox',
                      className: 'eco-rec-checkbox',
                      checked: allSelected,
                      disabled: busy,
                      onChange: toggleAll,
                    }),
                    h('span', null, allSelected ? `取消全选 (${selectedIds.length}/${items.length})` : `全选 (${selectedIds.length}/${items.length})`),
                  ),
                  selectedIds.length > 0
                    ? h('div', { className: 'eco-rec-actions' },
                      confirmBatch
                        ? h(React.Fragment, null,
                          h('button', {
                            type: 'button',
                            className: 'eco-rec-btn eco-rec-btn-danger',
                            disabled: busy,
                            onClick: () => purgeIds(selectedIds),
                          }, `确认删除选中 (${selectedIds.length})`),
                          h('button', {
                            type: 'button',
                            className: 'eco-rec-btn',
                            disabled: busy,
                            onClick: () => setConfirmBatch(false),
                          }, '取消'))
                        : h('button', {
                          type: 'button',
                          className: 'eco-rec-btn eco-rec-btn-danger',
                          disabled: busy,
                          onClick: () => setConfirmBatch(true),
                        }, `删除选中 (${selectedIds.length})`),
                    )
                    : null,
                ),
                items.map((item) => {
                  const id = item.id
                  const checked = selectedIds.includes(id)
                  const timeText = formatTime(item.updatedAt)
                  return h('div', { key: id, className: 'eco-rec-row' },
                    h('div', { className: 'eco-rec-row-main' },
                      h('input', {
                        type: 'checkbox',
                        className: 'eco-rec-checkbox',
                        checked,
                        disabled: busy,
                        'aria-label': `选择会话 ${item.title || id}`,
                        onChange: () => toggleOne(id),
                      }),
                      h('div', { className: 'eco-rec-info' },
                        h('span', { className: item.title ? 'eco-rec-item-title' : 'eco-rec-mono' }, item.title || id),
                        h('div', { className: 'eco-rec-meta' },
                          item.title ? h('span', { className: 'eco-rec-mono' }, id) : null,
                          timeText ? h('span', null, `更新于 ${timeText}`) : null,
                          item.messageCount !== null ? h('span', null, `${item.messageCount} 条消息`) : null,
                        ),
                      ),
                    ),
                    h('div', { className: 'eco-rec-actions' },
                      h('button', {
                        type: 'button', className: 'eco-rec-btn', disabled: busy,
                        onClick: () => openPreview(id),
                      }, '预览'),
                      confirmId === id
                        ? h(React.Fragment, null,
                            h('button', {
                              type: 'button', className: 'eco-rec-btn eco-rec-btn-danger', disabled: busy,
                              onClick: () => purgeIds([id]),
                            }, '确认彻底删除'),
                            h('button', {
                              type: 'button', className: 'eco-rec-btn', disabled: busy,
                              onClick: () => setConfirmId(''),
                            }, '取消'))
                        : h('button', {
                            type: 'button', className: 'eco-rec-btn eco-rec-btn-danger', disabled: busy,
                            onClick: () => setConfirmId(id),
                          }, '彻底删除'),
                    ),
                  )
                }))
              : h('p', { className: 'eco-rec-desc' }, '回收站为空。归档后的会话会显示在这里。'),
        ),
        previewTarget && previewData ? h('div', { className: 'eco-rec-card' },
          h('div', { className: 'eco-rec-head' },
            h('h3', { className: 'eco-rec-title' }, `预览：${previewTarget}`),
            h('button', {
              type: 'button', className: 'eco-rec-btn',
              onClick: () => { setPreviewTarget(''); setPreviewData(null) },
            }, '关闭'),
          ),
          h('div', { className: 'eco-rec-preview' },
            previewData.lines?.length
              ? previewData.lines.map((line, idx) =>
                  h('div', {
                    key: idx,
                    className: `eco-rec-msg ${line.user ? 'eco-rec-msg-user' : 'eco-rec-msg-ai'}`,
                  }, `${line.user ? '用户：' : '助手：'}${line.text}`))
              : h('p', { className: 'eco-rec-desc' }, '该会话暂无可预览的文本消息。'),
            previewData.truncated ? h('p', { className: 'eco-rec-desc' }, '（内容已截断，仅展示前 80 KB 摘要）') : null,
          ),
        ) : null,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const disposers = [installStyles()]
          disposers.push(ctx.slots.inject('settings.section', () =>
            ctx.slots.register({
              name: 'settings.section',
              id: 'eco-recycle',
              order: 88,
              label: () => '会话回收站',
            }, RecycleSection)))
          disposers.push(ctx.slots.inject('settings.section.icon', () =>
            ctx.slots.register({
              name: 'settings.section.icon',
              id: 'eco-recycle',
            }, TrashIcon)))
          return () => {
            for (const dispose of disposers.reverse()) {
              try { dispose() } catch {}
            }
          }
        }, 'eco-recycle: settings section')
      },
    }
  },
})
