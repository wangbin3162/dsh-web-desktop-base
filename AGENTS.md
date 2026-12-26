# AGENTS.md

Guidelines for AI agents working in `dsh-web-desktop-base` (`main` / `base` branch).

## Project Identity

`dsh-web-desktop-base` is a reusable thin **Electron** desktop shell running bundled **DeepSeek Harness (DSH) Web** (`@deepseek-ai/dsh` + `@deepseek-ai/dsh-web-app`, currently `0.3.0-rc.5`) with a **3-tier plugin architecture**:
1. **Core components (`plugins/core/*`)**: Electron main-process + preload + DSH patch overlays, injected via `dsh --patch` (NOT removable, shipped with the desktop installer, never hot-updated).
   - `plugins/core/brand/` — generic branding, official-entry hiding, `brand-settings` IPC, and «桌面端设置» settings section (`order: 84`).
   - `plugins/core/browser/` — right-sidebar native `<webview>` bridge (`window.dshDesktop.browser`, `protocolVersion: 1`).
   - `plugins/core/stdin-guard/` — exits DSH Host gracefully when parent closes stdin pipe (`DSH_DESKTOP_WATCH_STDIN=1`).
   - `plugins/core/plugin-center/` — multi-plugin hot updater (`format: 2` `index.json` + `<id>/latest.json`), `window.desktopShell.plugins.*`, and «扩展与插件» settings section (`order: 85`).
2. **General extensions (`plugins/extensions/*`)**: pure DSH plugins, business-agnostic, hot-updatable (includes `recycle`).
3. **Business plugins (`plugins/business/*`)**: reserved for downstream product branches (keep empty on `main` / `base`).

- **Strict one-way dependency**: `business -> extensions -> core`.
- **Do not patch DSH `node_modules` directly**: all branding, official-entry hiding, telemetry disabling, locale defaults, and feature additions must go through `plugins/` and DSH's `--patch` overlay mechanism.
- **Keep preload sandboxed**: windows run with `contextIsolation: true` and `sandbox: true`; `scripts/build-preload.mjs` merges `src/preload/base.cjs` + `plugins/core/*/preload.cjs` into `src/preload/index.cjs` with a single `contextBridge.exposeInMainWorld` call per key.

## Verification Commands

```bash
npm run build:preload
npm run check
npm test
```

When changing core `cordis.patch.yml` files or `src/main/profile.js`:

```bash
DSH_HOME=.dsh-home node node_modules/@deepseek-ai/dsh/lib/bin.js \
  --profile dsh-desktop \
  --patch plugins/core/brand/cordis.patch.yml \
  --patch plugins/core/browser/cordis.patch.yml \
  --patch plugins/core/stdin-guard/cordis.patch.yml \
  --patch plugins/core/plugin-center/cordis.patch.yml \
  --dump-config
```

## Packaging Plugins

```bash
npm run pack:plugin -- <id>    # single plugin (.tgz + latest.json + .zip)
npm run pack:plugin            # all extensions/business plugins
npm run pack:plugins-index     # generate dist/plugins/index.json (format: 2)
```
