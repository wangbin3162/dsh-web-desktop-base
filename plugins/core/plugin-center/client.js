/**
 * @local/plugin-center — browser half.
 *
 * Registers the "扩展与插件" settings section (order 85, right next to 桌面端设置)
 * with an update/pending-restart red dot badge and full multi-plugin hot-update UI.
 */
window.__ModuleLoader__.load({
  id: '@local/plugin-center',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    function installStyles() {
      const existing = document.querySelector('style[data-plugin="plugin-center"]')
      if (existing) return () => {}
      const style = document.createElement('style')
      style.dataset.plugin = 'plugin-center'
      style.textContent = `
.pc-icon-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
}
.pc-icon-dot {
  position: absolute;
  top: -3px;
  right: -4px;
  min-width: 8px;
  height: 8px;
  padding: 0 2px;
  border-radius: 999px;
  background: var(--dsw-alias-state-error-primary, #dc2626);
  box-shadow: 0 0 0 1.5px var(--dsw-alias-bg-base, #fff);
  pointer-events: none;
}
.pc-icon-badge {
  position: absolute;
  top: -5px;
  right: -7px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 999px;
  background: var(--dsw-alias-state-error-primary, #dc2626);
  color: #fff;
  font-size: 9px;
  font-weight: 700;
  line-height: 14px;
  text-align: center;
  box-shadow: 0 0 0 1.5px var(--dsw-alias-bg-base, #fff);
  pointer-events: none;
}
.pc-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 720px;
}
.pc-title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--dsw-alias-label-primary, #1f2937);
}
.pc-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 16px;
  border: 1px solid var(--dsw-alias-border-l1, #e5e7eb);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1, transparent);
  flex-wrap: wrap;
}
.pc-subtitle {
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary, #6b7280);
}
.pc-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.pc-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  background: var(--dsw-alias-bg-base, #fff);
  color: var(--dsw-alias-label-primary, #1f2937);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.pc-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-hover, rgba(0, 0, 0, 0.04));
}
.pc-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.pc-btn-primary {
  border-color: transparent;
  background: var(--dsw-alias-button-info-fill, #2563eb);
  color: #fff;
}
.pc-btn-primary:hover:not(:disabled) {
  filter: brightness(0.95);
  background: var(--dsw-alias-button-info-fill, #2563eb);
}
.pc-btn-danger {
  border-color: transparent;
  background: var(--dsw-alias-state-error-primary, #dc2626);
  color: #fff;
}
.pc-btn-danger:hover:not(:disabled) {
  filter: brightness(0.95);
  background: var(--dsw-alias-state-error-primary, #dc2626);
}
.pc-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 10px;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--dsw-alias-label-primary, #1f2937);
  background: rgba(37, 99, 235, 0.08);
  border: 1px solid rgba(37, 99, 235, 0.24);
  flex-wrap: wrap;
}
.pc-banner-error {
  color: var(--dsw-alias-state-error-primary, #dc2626);
  background: rgba(220, 38, 38, 0.08);
  border: 1px solid rgba(220, 38, 38, 0.25);
}
.pc-banner-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.pc-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.pc-group-title {
  margin: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary, #6b7280);
}
.pc-card {
  border: 1px solid var(--dsw-alias-border-l1, #e5e7eb);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1, transparent);
  overflow: hidden;
}
.pc-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
}
.pc-row + .pc-row {
  border-top: 1px solid var(--dsw-alias-border-l1, #e5e7eb);
}
.pc-row-info {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  flex: 1 1 auto;
}
.pc-row-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.pc-plugin-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary, #1f2937);
}
.pc-plugin-id {
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary, #9ca3af);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.pc-badge {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}
.pc-badge-neutral {
  color: var(--dsw-alias-label-secondary, #4b5563);
  background: var(--dsw-alias-bg-hover, rgba(0, 0, 0, 0.06));
}
.pc-badge-hot {
  color: #1d4ed8;
  background: rgba(37, 99, 235, 0.12);
}
.pc-badge-required {
  color: #047857;
  background: rgba(16, 185, 129, 0.12);
}
.pc-badge-warn {
  color: #b45309;
  background: rgba(245, 158, 11, 0.15);
}
.pc-badge-update {
  color: #fff;
  background: var(--dsw-alias-state-error-primary, #dc2626);
}
.pc-desc {
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary, #6b7280);
  word-break: break-word;
}
.pc-meta {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.pc-notes {
  font-size: 12px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary, #4b5563);
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-hover, rgba(0, 0, 0, 0.04));
  white-space: pre-wrap;
  word-break: break-word;
}
.pc-inline-warn {
  font-size: 12px;
  color: #b45309;
}
.pc-inline-error {
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary, #dc2626);
  word-break: break-word;
}
.pc-row-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
  padding-top: 2px;
}
.pc-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 36px;
  height: 20px;
  flex: 0 0 auto;
  cursor: pointer;
}
.pc-switch-disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.pc-switch input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
  margin: 0;
}
.pc-switch-track {
  position: relative;
  display: block;
  width: 36px;
  height: 20px;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-border-l2, #cbd5e1);
  transition: background 150ms ease;
}
.pc-switch input:checked + .pc-switch-track {
  background: var(--dsw-alias-label-primary, #18181b);
}
.pc-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  corner-shape: round;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
  transition: transform 150ms ease;
}
.pc-switch input:checked + .pc-switch-track .pc-switch-thumb {
  transform: translateX(16px);
}
.pc-empty {
  padding: 20px 16px;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  text-align: center;
  border: 1px dashed var(--dsw-alias-border-l2, #d1d5db);
  border-radius: 12px;
}
.pc-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.pc-modal {
  width: 100%;
  max-width: 400px;
  border-radius: 14px;
  border: 1px solid var(--dsw-alias-border-l1, #e5e7eb);
  background: var(--dsw-alias-bg-base, #fff);
  box-shadow: 0 20px 48px rgba(0, 0, 0, 0.22);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.pc-modal-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary, #1f2937);
}
.pc-modal-body {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary, #4b5563);
}
.pc-modal-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}
`
      document.head.appendChild(style)
      return () => {
        style.remove()
      }
    }

    function createStatusStore() {
      let state = {
        checking: false,
        lastCheckedAt: null,
        lastError: null,
        indexUrl: '',
        plugins: [],
        updateCount: 0,
        pendingRestartCount: 0,
      }
      const listeners = new Set()
      return {
        get: () => state,
        set(next) {
          if (!next || typeof next !== 'object') return
          state = next
          for (const listener of listeners) {
            try { listener(state) } catch {}
          }
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    }

    const store = createStatusStore()

    function isHotUpdatable(plugin) {
      if (!plugin) return false
      if (typeof plugin.hotUpdate === 'boolean') return plugin.hotUpdate
      return plugin.kind === 'business'
    }

    function countAlerts(status) {
      const plugins = Array.isArray(status?.plugins) ? status.plugins : []
      return plugins.filter((p) => {
        if (!isHotUpdatable(p)) return false
        return Boolean((p.updateAvailable && !p.blockedReason) || p.pendingRestartVersion)
      }).length
    }

    function formatTime(iso) {
      if (!iso) return '尚未检查'
      try {
        const d = new Date(iso)
        if (Number.isNaN(d.getTime())) return '尚未检查'
        return d.toLocaleString('zh-CN', {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        })
      } catch {
        return '尚未检查'
      }
    }

    function findEnabledDependentsFor(target, plugins, enabledByPkg) {
      const matchKeys = new Set([target.id])
      if (target.packageName) matchKeys.add(target.packageName)
      if (!target.id.startsWith('@local/')) matchKeys.add(`@local/${target.id}`)
      return plugins.filter((p) => {
        if (p.id === target.id) return false
        const isEnabled = p.required || enabledByPkg.get(p.packageName) !== false
        if (!isEnabled) return false
        const reqs = p.requires && typeof p.requires === 'object' ? Object.keys(p.requires) : []
        return reqs.some((key) => matchKeys.has(key))
      })
    }

    function PluginCenterIcon({ size = 16 }) {
      const { useState, useEffect } = React
      const [status, setStatus] = useState(() => store.get())

      useEffect(() => store.subscribe(setStatus), [])

      const alertCount = countAlerts(status)
      return h('span', { className: 'pc-icon-wrap' },
        h('svg', {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.75,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        },
          h('rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }),
          h('rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }),
          h('rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }),
          h('rect', { x: 14, y: 14, width: 7, height: 7, rx: 1.5 }),
        ),
        alertCount > 0
          ? (alertCount > 1
              ? h('span', { className: 'pc-icon-badge', 'aria-label': `${alertCount} 个插件有更新或待重启` }, String(alertCount))
              : h('span', { className: 'pc-icon-dot', 'aria-label': '有插件更新或待重启' }))
          : null,
      )
    }

    function ToggleSwitch({ checked, disabled, title, label, onChange }) {
      return h('label', {
        className: 'pc-switch' + (disabled ? ' pc-switch-disabled' : ''),
        title: title || '',
      },
        h('input', {
          type: 'checkbox',
          role: 'switch',
          checked: checked === true,
          disabled: disabled === true,
          'aria-label': label,
          onChange: (event) => {
            if (typeof onChange === 'function') onChange(event.target.checked)
          },
        }),
        h('span', { className: 'pc-switch-track', 'aria-hidden': 'true' },
          h('span', { className: 'pc-switch-thumb' }),
        ),
      )
    }

    function getRemoteSafely(ctx) {
      try {
        if (typeof ctx?.get === 'function') return ctx.get('remote') || null
      } catch {}
      try {
        return ctx?.remote || null
      } catch {
        return null
      }
    }

    function getPluginManagerSafely(ctx) {
      try {
        const remote = getRemoteSafely(ctx)
        return remote?.pluginManager || null
      } catch {
        return null
      }
    }

    function makePluginCenterSection(ctx, remoteBridge) {
      return function PluginCenterSection() {
        const { useState, useEffect, useCallback } = React
        const [status, setStatus] = useState(() => store.get())
        const [bundleEnabledMap, setBundleEnabledMap] = useState(() => new Map())
        const [busyIds, setBusyIds] = useState(() => new Set())
        const [batchBusy, setBatchBusy] = useState(false)
        const [bannerDismissed, setBannerDismissed] = useState(false)
        const [toggleRestartNeeded, setToggleRestartNeeded] = useState(false)
        const [showRestartModal, setShowRestartModal] = useState(false)
        const [restarting, setRestarting] = useState(false)
        const [actionError, setActionError] = useState('')

        const pluginsApi = typeof window !== 'undefined' ? window.desktopShell?.plugins : null

        const refreshBundles = useCallback(async () => {
          const pmApi = remoteBridge.getPluginManager() || getPluginManagerSafely(ctx)
          if (!pmApi || typeof pmApi.listBundles !== 'function') return
          try {
            const res = await pmApi.listBundles({})
            const items = res && res.ok === true && Array.isArray(res.value)
              ? res.value
              : (Array.isArray(res) ? res : (Array.isArray(res?.bundles) ? res.bundles : []))
            const next = new Map()
            for (const item of items) {
              const name = item?.name || item?.packageName || item?.id
              if (!name) continue
              next.set(name, item.enabled !== false)
            }
            setBundleEnabledMap(next)
          } catch {}
        }, [])

        useEffect(() => {
          const unsubStore = store.subscribe((next) => {
            setStatus(next)
            if (next.pendingRestartCount > 0) setBannerDismissed(false)
          })
          const unsubRemote = remoteBridge.subscribe(() => {
            void refreshBundles()
          })
          if (pluginsApi && typeof pluginsApi.getStatus === 'function') {
            void pluginsApi.getStatus().then((s) => { if (s) store.set(s) }).catch(() => {})
          }
          void refreshBundles()

          return () => {
            unsubStore()
            unsubRemote()
          }
        }, [pluginsApi, refreshBundles])

        const allPlugins = (Array.isArray(status?.plugins) ? status.plugins : [])
          .filter((p) => p.kind === 'business' || p.kind === 'extension')
        const visiblePlugins = allPlugins.filter(isHotUpdatable)
        const businessPlugins = visiblePlugins.filter((p) => p.kind === 'business')
        const hotExtensionPlugins = visiblePlugins.filter((p) => p.kind === 'extension')

        const updateCount = visiblePlugins.filter(
          (p) => p.updateAvailable && !p.blockedReason && !p.pendingRestartVersion
        ).length
        const pendingRestartCount = visiblePlugins.filter((p) => Boolean(p.pendingRestartVersion)).length

        const handleCheck = async () => {
          if (!pluginsApi || typeof pluginsApi.check !== 'function' || status?.checking) return
          setActionError('')
          try {
            const next = await pluginsApi.check()
            if (next) store.set(next)
          } catch (err) {
            setActionError(err?.message || String(err))
          }
        }

        const handleInstallOne = async (id) => {
          if (!pluginsApi || typeof pluginsApi.install !== 'function' || busyIds.has(id)) return
          setActionError('')
          setBusyIds((prev) => {
            const next = new Set(prev)
            next.add(id)
            return next
          })
          try {
            const res = await pluginsApi.install(id)
            if (res && res.ok === false && res.error) {
              setActionError(res.error)
            }
            if (typeof pluginsApi.getStatus === 'function') {
              const latest = await pluginsApi.getStatus()
              if (latest) store.set(latest)
            }
          } catch (err) {
            setActionError(err?.message || String(err))
          } finally {
            setBusyIds((prev) => {
              const next = new Set(prev)
              next.delete(id)
              return next
            })
          }
        }

        const handleInstallAll = async () => {
          if (!pluginsApi || typeof pluginsApi.installAll !== 'function' || batchBusy) return
          setActionError('')
          setBatchBusy(true)
          try {
            const res = await pluginsApi.installAll()
            if (res && Array.isArray(res.failed) && res.failed.length > 0) {
              setActionError(res.failed.map((f) => `${f.id}: ${f.error}`).join('；'))
            }
            if (typeof pluginsApi.getStatus === 'function') {
              const latest = await pluginsApi.getStatus()
              if (latest) store.set(latest)
            }
          } catch (err) {
            setActionError(err?.message || String(err))
          } finally {
            setBatchBusy(false)
          }
        }

        const handleToggle = async (plugin, nextEnabled) => {
          if (plugin.required) return
          setActionError('')
          try {
            const pmApi = remoteBridge.getPluginManager() || getPluginManagerSafely(ctx)
            if (!pmApi || typeof pmApi.setBundleEnabled !== 'function') {
              throw new Error('插件管理服务尚未就绪，请稍后重试')
            }
            const pmResult = await pmApi.setBundleEnabled(plugin.packageName, nextEnabled)
            if (pmResult && pmResult.ok === false) {
              throw new Error(pmResult.error?.message || pmResult.error?.code || '切换插件状态失败')
            }
            if (pluginsApi && typeof pluginsApi.syncEnabledState === 'function') {
              await pluginsApi.syncEnabledState(plugin.id, nextEnabled)
            }
            setBundleEnabledMap((prev) => {
              const next = new Map(prev)
              next.set(plugin.packageName, nextEnabled)
              return next
            })
            const application = pmResult?.ok === true ? pmResult.value?.application : pmResult?.application
            if (application === 'restart-required') {
              setToggleRestartNeeded(true)
              setBannerDismissed(false)
            }
          } catch (err) {
            setActionError(err?.message || String(err))
          }
        }

        const handleConfirmRestart = async () => {
          if (!pluginsApi || typeof pluginsApi.restartHost !== 'function' || restarting) return
          setRestarting(true)
          setActionError('')
          try {
            const res = await pluginsApi.restartHost()
            if (res && res.ok === false) {
              setActionError(res.error || '重启工作台失败')
              setRestarting(false)
              setShowRestartModal(false)
            }
          } catch (err) {
            setActionError(err?.message || String(err))
            setRestarting(false)
            setShowRestartModal(false)
          }
        }

        const renderPluginRow = (plugin) => {
          const isEnabled = plugin.required || bundleEnabledMap.get(plugin.packageName) !== false
          const dependents = findEnabledDependentsFor(plugin, allPlugins, bundleEnabledMap)
          const depNames = dependents.map((d) => d.name || d.id).join('、')
          const toggleDisabled = !plugin.required && isEnabled && dependents.length > 0
          const isDownloading = Boolean(plugin.downloading) || busyIds.has(plugin.id)
          const canInstall = Boolean(
            plugin.updateAvailable && !plugin.blockedReason && !plugin.pendingRestartVersion
          )

          return h('div', { key: plugin.id, className: 'pc-row' },
            h('div', { className: 'pc-row-info' },
              h('div', { className: 'pc-row-title-line' },
                h('span', { className: 'pc-plugin-name', title: plugin.packageName || plugin.id }, plugin.name || plugin.id),
                h('span', {
                  className: 'pc-badge ' + (plugin.activeSource === 'hot-update' ? 'pc-badge-hot' : 'pc-badge-neutral'),
                }, plugin.activeSource === 'hot-update' ? '热更新' : '内置'),
                plugin.required
                  ? h('span', { className: 'pc-badge pc-badge-required' }, '必需')
                  : null,
                plugin.pendingRestartVersion
                  ? h('span', { className: 'pc-badge pc-badge-hot' }, `待重启生效 v${plugin.pendingRestartVersion}`)
                  : (plugin.updateAvailable && !plugin.blockedReason
                      ? h('span', { className: 'pc-badge pc-badge-update' }, `可更新至 v${plugin.latestVersion}`)
                      : null),
                plugin.blockedReason
                  ? h('span', { className: 'pc-badge pc-badge-warn' }, '暂不兼容')
                  : null,
              ),
              plugin.description
                ? h('div', { className: 'pc-desc' }, plugin.description)
                : null,
              h('div', { className: 'pc-meta' },
                h('span', null, `当前版本：v${plugin.activeVersion || plugin.builtinVersion}`),
                plugin.latestVersion && !plugin.updateAvailable && !plugin.pendingRestartVersion
                  ? h('span', null, '已是最新')
                  : null,
              ),
              plugin.updateAvailable && plugin.notes
                ? h('div', { className: 'pc-notes' }, plugin.notes)
                : null,
              plugin.blockedReason
                ? h('div', { className: 'pc-inline-warn', role: 'status' }, plugin.blockedReason)
                : null,
              toggleDisabled
                ? h('div', { className: 'pc-inline-warn' }, `被 ${depNames} 依赖，请先停用 ${depNames}`)
                : null,
              plugin.error
                ? h('div', { className: 'pc-inline-error', role: 'alert' }, plugin.error)
                : null,
            ),
            h('div', { className: 'pc-row-actions' },
              plugin.updateAvailable && !plugin.pendingRestartVersion
                ? h('button', {
                    type: 'button',
                    className: 'pc-btn pc-btn-primary',
                    disabled: !canInstall || isDownloading || batchBusy,
                    onClick: () => void handleInstallOne(plugin.id),
                  }, isDownloading ? '更新中…' : '更新')
                : null,
              plugin.required
                ? null
                : h(ToggleSwitch, {
                    checked: isEnabled,
                    disabled: toggleDisabled,
                    title: toggleDisabled ? `被 ${depNames} 依赖，请先停用 ${depNames}` : (isEnabled ? '停用插件' : '启用插件'),
                    label: `${plugin.name || plugin.id} 开关`,
                    onChange: (next) => void handleToggle(plugin, next),
                  }),
            ),
          )
        }

        const renderGroup = (title, list) => {
          if (list.length === 0) return null
          return h('section', { className: 'pc-group' },
            h('h3', { className: 'pc-group-title' }, title),
            h('div', { className: 'pc-card' }, list.map(renderPluginRow)),
          )
        }

        const showRestartBanner = !bannerDismissed && (pendingRestartCount > 0 || toggleRestartNeeded)
        const bannerText = pendingRestartCount > 0
          ? `已准备好 ${pendingRestartCount} 个插件更新，重启工作台后生效`
          : '部分插件开关变更需要重启工作台后生效'

        return h('div', { className: 'pc-page', style: { gap: '12px' } },
          h('section', { className: 'pc-group' },
            h('div', {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                flexWrap: 'wrap',
              },
            },
              h('h3', { className: 'pc-group-title' }, '业务插件更新'),
              h('div', { className: 'pc-header-actions' },
                h('span', { className: 'pc-subtitle' }, `上次检查：${formatTime(status?.lastCheckedAt)}`),
                h('button', {
                  type: 'button',
                  className: 'pc-btn',
                  disabled: !pluginsApi || Boolean(status?.checking) || batchBusy,
                  onClick: () => void handleCheck(),
                }, status?.checking ? '检查中…' : '检查更新'),
                updateCount > 1
                  ? h('button', {
                      type: 'button',
                      className: 'pc-btn pc-btn-primary',
                      disabled: !pluginsApi || batchBusy || Boolean(status?.checking),
                      onClick: () => void handleInstallAll(),
                    }, batchBusy ? '更新中…' : `全部更新（${updateCount}）`)
                  : null,
              ),
            ),
          ),

          showRestartBanner
            ? h('div', { className: 'pc-banner', role: 'status' },
                h('span', null, bannerText),
                h('div', { className: 'pc-banner-actions' },
                  h('button', {
                    type: 'button',
                    className: 'pc-btn',
                    onClick: () => setBannerDismissed(true),
                  }, '稍后'),
                  h('button', {
                    type: 'button',
                    className: 'pc-btn pc-btn-primary',
                    onClick: () => setShowRestartModal(true),
                  }, '立即重启'),
                ),
              )
            : null,

          (actionError || status?.lastError)
            ? h('div', { className: 'pc-banner pc-banner-error', role: 'alert' },
                actionError || status.lastError,
              )
            : null,

          visiblePlugins.length === 0
            ? h('div', { className: 'pc-empty' }, '暂无支持热更新的业务插件')
            : null,

          hotExtensionPlugins.length > 0
            ? h(React.Fragment, null,
                renderGroup('业务插件', businessPlugins),
                renderGroup('可热更扩展', hotExtensionPlugins),
              )
            : (businessPlugins.length > 0
                ? h('div', { className: 'pc-card' }, businessPlugins.map(renderPluginRow))
                : null),

          showRestartModal
            ? h('div', {
                className: 'pc-modal-backdrop',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-labelledby': 'pc-restart-modal-title',
                onClick: (event) => {
                  if (event.target === event.currentTarget && !restarting) setShowRestartModal(false)
                },
              },
                h('div', { className: 'pc-modal' },
                  h('h3', { id: 'pc-restart-modal-title', className: 'pc-modal-title' }, '确认重启工作台'),
                  h('p', { className: 'pc-modal-body' }, '重启工作台将中断当前正在进行的会话，确认立即重启吗？'),
                  h('div', { className: 'pc-modal-actions' },
                    h('button', {
                      type: 'button',
                      className: 'pc-btn',
                      disabled: restarting,
                      onClick: () => setShowRestartModal(false),
                    }, '取消'),
                    h('button', {
                      type: 'button',
                      className: 'pc-btn pc-btn-danger',
                      disabled: restarting,
                      onClick: () => void handleConfirmRestart(),
                    }, restarting ? '重启中…' : '确认重启'),
                  ),
                ),
              )
            : null,
        )
      }
    }

    function makeBuiltinExtensionsSection(ctx, remoteBridge) {
      return function BuiltinExtensionsSection() {
        const { useState, useEffect, useCallback } = React
        const [status, setStatus] = useState(() => store.get())
        const [bundleEnabledMap, setBundleEnabledMap] = useState(() => new Map())
        const [toggleRestartNeeded, setToggleRestartNeeded] = useState(false)
        const [showRestartModal, setShowRestartModal] = useState(false)
        const [restarting, setRestarting] = useState(false)
        const [actionError, setActionError] = useState('')

        const pluginsApi = typeof window !== 'undefined' ? window.desktopShell?.plugins : null

        const refreshBundles = useCallback(async () => {
          const pmApi = remoteBridge.getPluginManager() || getPluginManagerSafely(ctx)
          if (!pmApi || typeof pmApi.listBundles !== 'function') return
          try {
            const res = await pmApi.listBundles({})
            const items = res && res.ok === true && Array.isArray(res.value)
              ? res.value
              : (Array.isArray(res) ? res : (Array.isArray(res?.bundles) ? res.bundles : []))
            const next = new Map()
            for (const item of items) {
              const name = item?.name || item?.packageName || item?.id
              if (!name) continue
              next.set(name, item.enabled !== false)
            }
            setBundleEnabledMap(next)
          } catch {}
        }, [])

        useEffect(() => {
          const unsubStore = store.subscribe((next) => setStatus(next))
          const unsubRemote = remoteBridge.subscribe(() => {
            void refreshBundles()
          })
          if (pluginsApi && typeof pluginsApi.getStatus === 'function') {
            void pluginsApi.getStatus().then((s) => { if (s) store.set(s) }).catch(() => {})
          }
          void refreshBundles()
          return () => {
            unsubStore()
            unsubRemote()
          }
        }, [pluginsApi, refreshBundles])

        const allPlugins = (Array.isArray(status?.plugins) ? status.plugins : [])
          .filter((p) => p.kind === 'business' || p.kind === 'extension')
        const builtinExtensions = allPlugins.filter((p) => !isHotUpdatable(p))

        if (builtinExtensions.length === 0) return null

        const handleToggle = async (plugin, nextEnabled) => {
          if (plugin.required) return
          setActionError('')
          try {
            const pmApi = remoteBridge.getPluginManager() || getPluginManagerSafely(ctx)
            if (!pmApi || typeof pmApi.setBundleEnabled !== 'function') {
              throw new Error('插件管理服务尚未就绪，请稍后重试')
            }
            const pmResult = await pmApi.setBundleEnabled(plugin.packageName, nextEnabled)
            if (pmResult && pmResult.ok === false) {
              throw new Error(pmResult.error?.message || pmResult.error?.code || '切换功能状态失败')
            }
            if (pluginsApi && typeof pluginsApi.syncEnabledState === 'function') {
              await pluginsApi.syncEnabledState(plugin.id, nextEnabled)
            }
            setBundleEnabledMap((prev) => {
              const next = new Map(prev)
              next.set(plugin.packageName, nextEnabled)
              return next
            })
            const application = pmResult?.ok === true ? pmResult.value?.application : pmResult?.application
            if (application === 'restart-required') {
              setToggleRestartNeeded(true)
            }
          } catch (err) {
            setActionError(err?.message || String(err))
          }
        }

        const handleConfirmRestart = async () => {
          if (!pluginsApi || typeof pluginsApi.restartHost !== 'function' || restarting) return
          setRestarting(true)
          setActionError('')
          try {
            const res = await pluginsApi.restartHost()
            if (res && res.ok === false) {
              setActionError(res.error || '重启工作台失败')
              setRestarting(false)
              setShowRestartModal(false)
            }
          } catch (err) {
            setActionError(err?.message || String(err))
            setRestarting(false)
            setShowRestartModal(false)
          }
        }

        return h(React.Fragment, null,
          h('div', { className: 'lb-set-subhead' },
            h('span', null, '内置通用功能'),
            h('span', { className: 'lb-set-subhead-hint' }, '随桌面端安装包一起更新'),
          ),
          actionError
            ? h('div', { className: 'pc-banner pc-banner-error', style: { margin: '10px 16px 0' }, role: 'alert' }, actionError)
            : null,
          builtinExtensions.map((plugin) => {
            const isEnabled = plugin.required || bundleEnabledMap.get(plugin.packageName) !== false
            const dependents = findEnabledDependentsFor(plugin, allPlugins, bundleEnabledMap)
            const depNames = dependents.map((d) => d.name || d.id).join('、')
            const toggleDisabled = !plugin.required && isEnabled && dependents.length > 0

            return h('div', { key: plugin.id, className: 'lb-set-row' },
              h('div', { className: 'lb-set-copy' },
                h('div', { className: 'lb-set-title' }, plugin.name || plugin.id),
                plugin.description
                  ? h('div', { className: 'lb-set-desc' }, plugin.description)
                  : null,
                toggleDisabled
                  ? h('div', { className: 'pc-inline-warn' }, `被 ${depNames} 依赖，请先停用 ${depNames}`)
                  : null,
              ),
              plugin.required
                ? h('span', { className: 'pc-badge pc-badge-required' }, '必需')
                : h(ToggleSwitch, {
                    checked: isEnabled,
                    disabled: toggleDisabled,
                    title: toggleDisabled ? `被 ${depNames} 依赖，请先停用 ${depNames}` : (isEnabled ? '停用功能' : '启用功能'),
                    label: `${plugin.name || plugin.id} 开关`,
                    onChange: (next) => void handleToggle(plugin, next),
                  }),
            )
          }),
          toggleRestartNeeded
            ? h('div', { className: 'lb-restart-banner', role: 'status' },
                h('span', null, '部分内置功能开关变更需要重启工作台后生效。'),
                h('button', {
                  type: 'button',
                  className: 'lb-btn lb-btn-primary',
                  onClick: () => setShowRestartModal(true),
                }, '立即重启'),
              )
            : null,
          showRestartModal
            ? h('div', {
                className: 'pc-modal-backdrop',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-labelledby': 'pc-ext-restart-modal-title',
                onClick: (event) => {
                  if (event.target === event.currentTarget && !restarting) setShowRestartModal(false)
                },
              },
                h('div', { className: 'pc-modal' },
                  h('h3', { id: 'pc-ext-restart-modal-title', className: 'pc-modal-title' }, '确认重启工作台'),
                  h('p', { className: 'pc-modal-body' }, '重启工作台将中断当前正在进行的会话，确认立即重启吗？'),
                  h('div', { className: 'pc-modal-actions' },
                    h('button', {
                      type: 'button',
                      className: 'pc-btn',
                      disabled: restarting,
                      onClick: () => setShowRestartModal(false),
                    }, '取消'),
                    h('button', {
                      type: 'button',
                      className: 'pc-btn pc-btn-danger',
                      disabled: restarting,
                      onClick: () => void handleConfirmRestart(),
                    }, restarting ? '重启中…' : '确认重启'),
                  ),
                ),
              )
            : null,
        )
      }
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const disposers = [installStyles()]
          const pluginsApi = typeof window !== 'undefined' ? window.desktopShell?.plugins : null

          if (pluginsApi) {
            if (typeof pluginsApi.onStatusChange === 'function') {
              disposers.push(pluginsApi.onStatusChange((next) => {
                if (next) store.set(next)
              }))
            }
            if (typeof pluginsApi.getStatus === 'function') {
              void pluginsApi.getStatus().then((s) => { if (s) store.set(s) }).catch(() => {})
            }
          }

          let injectedPmApi = null
          const remoteListeners = new Set()
          const notifyRemote = () => {
            for (const fn of remoteListeners) {
              try { fn() } catch {}
            }
          }
          const remoteBridge = {
            getPluginManager: () => injectedPmApi,
            subscribe(fn) {
              remoteListeners.add(fn)
              return () => remoteListeners.delete(fn)
            },
          }

          if (typeof ctx?.inject === 'function') {
            ctx.inject(['remote', 'remote.pluginManager'], (scope) => {
              scope.effect(() => {
                injectedPmApi = scope.remote?.pluginManager || null
                notifyRemote()
                let off = null
                try {
                  if (typeof scope.remote?.$on === 'function') {
                    off = scope.remote.$on('plugin-manager/changed', notifyRemote)
                  }
                } catch {}
                return () => {
                  if (typeof off === 'function') {
                    try { off() } catch {}
                  }
                  injectedPmApi = null
                }
              }, 'local-plugin-center: bind remote.pluginManager')
            })
          }

          const notifyRegistry = () => {
            try { window.__dshVersionUpdatePanels?.notify?.() } catch {}
          }
          disposers.push(store.subscribe(notifyRegistry))

          const PluginCenterSection = makePluginCenterSection(ctx, remoteBridge)
          const BuiltinExtensionsSection = makeBuiltinExtensionsSection(ctx, remoteBridge)
          if (typeof window !== 'undefined') {
            if (!window.__dshVersionUpdatePanels) {
              const entries = new Map()
              const listeners = new Set()
              const notify = () => {
                for (const listener of listeners) {
                  try { listener() } catch {}
                }
              }
              window.__dshVersionUpdatePanels = {
                register(id, entry) {
                  if (!id || !entry || typeof entry.component !== 'function') return () => {}
                  entries.set(id, { id, order: Number.isFinite(entry.order) ? entry.order : 50, ...entry })
                  notify()
                  return () => {
                    entries.delete(id)
                    notify()
                  }
                },
                list() {
                  return Array.from(entries.values()).sort((a, b) => (a.order - b.order) || String(a.id).localeCompare(String(b.id)))
                },
                getTotalAlerts() {
                  let total = 0
                  for (const entry of entries.values()) {
                    if (typeof entry.getAlertCount === 'function') {
                      try { total += Number(entry.getAlertCount()) || 0 } catch {}
                    }
                  }
                  return total
                },
                notify,
                subscribe(listener) {
                  listeners.add(listener)
                  return () => listeners.delete(listener)
                },
              }
            }
            disposers.push(window.__dshVersionUpdatePanels.register('plugin-center', {
              order: 10,
              slot: 'main',
              component: PluginCenterSection,
              getAlertCount: () => countAlerts(store.get()),
            }))
            disposers.push(window.__dshVersionUpdatePanels.register('plugin-center-extensions', {
              order: 10,
              slot: 'advanced',
              component: BuiltinExtensionsSection,
              getAlertCount: () => 0,
            }))
          } else {
            disposers.push(ctx.slots.inject('settings.section', () =>
              ctx.slots.register({
                name: 'settings.section',
                id: 'plugin-center',
                order: 85,
                label: () => '扩展与插件',
              }, PluginCenterSection)
            ))
            disposers.push(ctx.slots.inject('settings.section.icon', () =>
              ctx.slots.register({
                name: 'settings.section.icon',
                id: 'plugin-center',
              }, PluginCenterIcon)
            ))
          }

          return () => {
            for (const dispose of disposers.reverse()) {
              try { dispose() } catch {}
            }
          }
        }, 'local-plugin-center: extension & plugin settings')
      },
    }
  },
})
