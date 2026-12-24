# AGENTS.md

Guidelines for AI agents working in `dsh-web-desktop-base`.

## Project Identity

`dsh-web-desktop-base` is a reusable, thin **Electron** desktop shell that runs bundled **DeepSeek Harness (DSH) Web** (`@deepseek-ai/dsh` + `@deepseek-ai/dsh-web-app`) without modifying DSH source code or forking the official DSH desktop app.

- **Keep the shell thin**: Electron main handles window chrome, single-instance locking, isolated `DSH_HOME`, profile bootstrapping, DSH Host subprocess lifecycle, and native menus/icons. Do not put business logic in `src/main/`.
- **Do not patch DSH `node_modules` directly**: all branding, official-entry hiding, telemetry disabling, and feature additions must go through `plugins/` and DSH's `--patch` overlay mechanism.
- **Keep mandatory overrides un-removable**: `@local/brand` and its `cordis.patch.yml` are injected via `dsh --patch` (NOT added to `dsh.profile.bundles`), so users cannot uninstall or disable them from the Plugins UI.

## Key Paths

- `src/main/main.js` — app entry, single-instance lock, Dock icon, menus, IPC, smoke runner.
- `src/main/paths.js` — dev vs packaged path resolution (`DSH_DESKTOP_*` env vars).
- `src/main/profile.js` — creates isolated DSH profile, mounts normal built-in bundles (`@local/open-browser`), links `@local/brand` for resolution without listing it in `dsh.profile.bundles`, and returns `patchFiles`.
- `src/main/host.js` — spawns `dsh --profile <name> --patch <file> --no-open --port 0`, parses loopback URL (token redacted from logs), and stops the child cleanly.
- `src/main/window.js` — frameless titlebar setup (`hiddenInset` on macOS, `titleBarOverlay` on Windows), title locking, `<webview>` hardening, external link interception.
- `src/renderer/splash.html` — lightweight draggable splash screen shown while DSH Host boots.
- `plugins/brand/` — mandatory brand overlay plugin (`cordis.patch.yml` disables official brand/login/DeepSeek models/telemetry/feedback while keeping `ui-settings-models` and `llm-pi-ai`).
- `plugins/open-browser/` — example built-in DSH bundle adding an in-app browser (`<webview>` with iframe fallback).
- `assets/logo.png` — rounded Dock/window/splash icon (512×512).
- `plugins/brand/assets/logo.png` — full-bleed rounded UI icon (160×160, inlined in `plugins/brand/client.js`).
- `docs/reference-architecture.md` — architecture rationale, reference patterns extracted from 星小原AI, and packaging checklist.

## Verification Commands

Always run these after code or patch changes:

```bash
npm run check
npm test
```

When changing `plugins/brand/cordis.patch.yml` or `src/main/profile.js`, also verify the composed Cordis tree:

```bash
DSH_HOME=.dsh-home node node_modules/@deepseek-ai/dsh/lib/bin.js \
  --profile dsh-desktop \
  --patch plugins/brand/cordis.patch.yml \
  --dump-config
```

Note: `DSH_DESKTOP_SMOKE=1 npm run dev` launches Electron for end-to-end verification of the sidebar entry and in-app browser panel.

## Conventions

- Pure ESM (`"type": "module"`) for `src/main/*.js`, `scripts/*.mjs`, and plugin host halves; `src/preload/index.cjs` stays CommonJS for Electron preload compatibility.
- Client plugin bundles (`plugins/*/client.js`) use DSH's `window.__ModuleLoader__.load(...)` convention without bundling React.
- Never commit `.dsh-home/`, `.logs/`, `node_modules/`, or `dist/`.
- Never log auth tokens from the `dsh web: http://127.0.0.1:<port>/?token=...` startup line.
- Keep `ui-settings-models`, `llm-pi-ai`, and `ui-model-selection` enabled by default unless the product explicitly replaces model configuration.

## Adding a New Built-in Plugin

- **User-visible / optional plugin**: place under `plugins/<name>/`, link and add to `dsh.profile.bundles` in `src/main/profile.js` (same pattern as `plugins/open-browser`).
- **Mandatory / non-removable override**: place under `plugins/<name>/`, symlink into `<profile>/node_modules/@local/<name>` in `src/main/profile.js`, and pass its `cordis.patch.yml` via `patchFiles` (`--patch`) instead of `dsh.profile.bundles` (same pattern as `plugins/brand`).
