# AGENTS.md

Guidelines for AI agents working in `dsh-web-desktop-base` (`main` / `base` branch).

## Project Identity

`dsh-web-desktop-base` is a reusable thin **Electron** desktop shell running bundled **DeepSeek Harness (DSH) Web** (`@deepseek-ai/dsh` + `@deepseek-ai/dsh-web-app`, currently `0.3.0-rc.5`) with a **3-tier plugin architecture**:
1. **Core components (`plugins/core/*`)**: Electron main-process + preload + DSH patch overlays, injected via `dsh --patch` (NOT removable, shipped with the desktop installer, never hot-updated).
   - `plugins/core/brand/` — generic branding, official-entry hiding, `brand-settings` IPC, and «桌面端与更新» settings section (`order: 999`, anchored at the bottom; hosting desktop updater, hot-updatable plugin updates, and collapsible «高级选项»).
   - `plugins/core/browser/` — right-sidebar native `<webview>` bridge (`window.dshDesktop.browser`, `protocolVersion: 1`).
   - `plugins/core/stdin-guard/` — exits DSH Host gracefully when parent closes stdin pipe (`DSH_DESKTOP_WATCH_STDIN=1`).
   - `plugins/core/plugin-center/` — multi-plugin hot updater (`format: 2` `index.json` + `<id>/latest.json`), `window.desktopShell.plugins.*`, hot-updatable plugin update panel, and collapsible built-in extension toggles inside «桌面端与更新».
2. **General extensions (`plugins/extensions/*`)**: pure DSH plugins, business-agnostic (includes `recycle`); by default ship and update with the desktop installer (`hotUpdate: false` unless explicitly opted in via `desktop.hotUpdate: true`), with enable/disable toggles under «桌面端与更新 → 高级选项 → 内置通用功能». External themes and third-party plugins live outside this repo and use DSH's native Plugins UI.
3. **Business plugins (`plugins/business/*`)**: reserved for downstream product branches (keep empty on `main` / `base`; hot-updatable by default via `desktop.hotUpdate: true`). If registering a `settings.section`, keep `order` in `50–200` so «桌面端与更新» (`order: 999`) always stays anchored at the bottom.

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
npm run pack:plugin            # all hot-updatable plugins (default: business + hotUpdate: true)
npm run pack:plugins-index     # generate dist/plugins/index.json (format: 2, hot-updatable only)
```
