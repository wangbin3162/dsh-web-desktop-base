# dsh-web-desktop-base

可复用的轻量 **Electron** 桌面端薄外壳模板：在不修改 DeepSeek Harness（DSH）源码、不魔改 DSH 官方桌面端的前提下，运行内置 `@deepseek-ai/dsh` + `@deepseek-ai/dsh-web-app`（当前 `0.3.0-rc.5`），并提供标准化的**三类插件分层架构**与**多插件热更新框架**。

> 参考架构分析与打包清单见 [docs/reference-architecture.md](docs/reference-architecture.md)  
> AI Agent 协作规范与验证命令见 [AGENTS.md](AGENTS.md)

---

## 三类插件架构与核心特性

严格遵循单向依赖 **`business -> extensions -> core`**：

1. **第 1 类 · 核心组件（`plugins/core/*`）**——含 Electron 主进程 / Preload 逻辑，通过 `--patch` 强制注入，随桌面安装包发版、不可卸载、不热更：
   - **`brand`（`@local/brand`）**：屏蔽官方品牌/账号/模型/遥测与消息反馈（保留自定义模型配置），默认简体中文，注入自定义品牌 Logo 与名称，提供托底的 **「桌面端与更新」**（`order: 999`）设置页与底部折叠 **「高级选项 → 原生界面入口」** 动态补丁开关（`brand-settings.json` -> `brand-ui.patch.yml`）。
   - **`browser`（`@local/browser`）**：右侧栏原生 Electron `<webview>` 沙箱桥接（`window.dshDesktop.browser`，`protocolVersion: 1`），按工作区隔离非持久化 partition 与安全拦截策略。
   - **`stdin-guard`（`@local/stdin-guard`）**：监听父进程关闭 `stdin` 管道（`DSH_DESKTOP_WATCH_STDIN=1`）时优雅退出 DSH Host，防止僵尸进程。
   - **`plugin-center`（`@local/plugin-center`）**：多插件热更新引擎（`format: 2` `index.json` + `<id>/latest.json`、`sha256` 校验、纯 Node 安全 tar 解压、兼容校验、红点角标与定向失败回滚），在「桌面端与更新」内渲染可热更插件更新卡片，并在「高级选项 → 内置通用功能」提供非热更内置扩展启停开关。
2. **第 2 类 · 内置通用扩展（`plugins/extensions/*`）**——纯 DSH 插件、业务无关：
   - 默认随桌面客户端安装包一起更新（`hotUpdate: false`，除非在 `package.json` 显式声明 `desktop.hotUpdate: true`），不进入热更新索引；可在 **「桌面端与更新 → 高级选项 → 内置通用功能」** 中开关并与 DSH 原生插件页实时同步。
   - 当前内置 **`recycle`（`@local/recycle` · 会话回收站）**：归档会话摘要预览、批量恢复与安全彻底删除。
   - 外部主题/皮肤与第三方独立插件不在本仓库维护，进阶用户可在「高级选项 → 原生界面入口」开启侧栏「插件」入口后走 DSH 原生插件体系管理。
3. **第 3 类 · 业务插件（`plugins/business/*`）**——保留给下游业务产品分支（`main` / `base` 保持为空），默认开启在线热更新（`desktop.hotUpdate: true`）。

其他基建特性：
- **零 DSH 源码修改**：直接运行官方 `@deepseek-ai/dsh` + `@deepseek-ai/dsh-web-app`（`0.3.0-rc.5`），Electron 版本 `44.11.5`。
- **Preload 沙箱合并**：窗口保持 `contextIsolation: true`、`sandbox: true`，由 `scripts/build-preload.mjs` 将 `src/preload/base.cjs` 与 `plugins/core/*/preload.cjs` 按 IIFE 隔离合并为 `src/preload/index.cjs`。
- **多插件解析与定向回滚**：`src/main/plugin-manager.js` 维护 `last-good.json` 与每插件独立 `failed-versions.json`；热更新引发 Host 启动失败时优先定向回滚本次变更插件，仍失败则全部回退内置版；`builtin-state.json` 持久化用户启停选择。
- **桌面端自动/手动更新**：`src/main/updater.js` 集成 `electron-updater`（Windows 自动安装，macOS 手动 `.dmg` 安装流程）。
- **无边框窗口与数据隔离**：macOS `hiddenInset` + 原生 `[data-window-drag]` 拖拽避让，Windows 融合标题栏；独立 `DSH_HOME`（开发 `.dsh-home/`，打包 `userData/dsh-home`）。

---

## 目录结构

```text
dsh-web-desktop-base/
├── AGENTS.md                        # AI Agent 协作规范与验证命令
├── README.md                        # 本说明文档
├── package.json                     # 依赖与脚本（DSH 0.3.0-rc.5, Electron 44.11.5）
├── pnpm-lock.yaml
├── pnpm-workspace.yaml
├── electron-builder.yml             # macOS / Windows 打包配置
├── assets/
│   └── logo.png                     # 512×512 圆角 App 图标（Dock / 窗口 / 启动页）
├── docs/
│   └── reference-architecture.md    # 参考架构分析与打包清单
├── plugins/
│   ├── core/                        # 第 1 类：核心组件（--patch，随壳发版，不热更）
│   │   ├── brand/                   # 品牌、官方入口裁剪、「桌面端与更新」页（order: 999）
│   │   ├── browser/                 # 右侧栏原生 <webview> 桥接与安全策略
│   │   ├── stdin-guard/             # 父进程断开时优雅退出 DSH Host
│   │   └── plugin-center/           # 多插件热更新器、更新卡片与高级内置功能开关
│   └── extensions/                  # 第 2 类：内置通用扩展（纯 DSH，默认随壳更新）
│       └── recycle/                 # 会话回收站（@local/recycle）
├── src/
│   ├── main/
│   │   ├── main.js                  # 入口、单实例锁、Dock/托盘、菜单、core-loader 启动与回滚
│   │   ├── core-loader.js           # 按固定 CORE_ORDER 加载核心组件并逆序释放
│   │   ├── paths.js                 # 开发/打包路径与环境变量解析
│   │   ├── profile.js               # 隔离 profile 初始化、builtin-state 同步与插件挂载
│   │   ├── plugin-manager.js        # 多插件发现、hotUpdate 解析、兼容校验与定向回滚
│   │   ├── updater.js               # 桌面端更新（electron-updater / macOS DMG 流程）
│   │   ├── host.js                  # DSH Host 子进程启停、URL 解析与日志脱敏
│   │   └── window.js                # 无边框 BrowserWindow、标题锁定、windowHooks 挂载
│   ├── preload/
│   │   ├── base.cjs                 # 桌面壳基础 preload 源码
│   │   └── index.cjs                # 由 scripts/build-preload.mjs 合并生成的最终 preload
│   └── renderer/
│       └── splash.html              # 启动加载页（可拖拽）
├── scripts/
│   ├── build-preload.mjs            # 合并 base.cjs + core/*/preload.cjs 并语法校验
│   ├── dev.mjs                      # 本地开发启动脚本（先构建 preload）
│   ├── stage-runtime.mjs            # 打包前组装 build/runtime（三类插件 + 生产依赖）
│   ├── pack-plugin.mjs              # 通用 format: 2 插件打包（默认仅打 hotUpdate: true）
│   └── gen-plugins-index.mjs        # 生成顶层 dist/plugins/index.json（默认仅含可热更插件）
└── test/
    ├── browser-bridge.test.mjs
    ├── core-loader.test.mjs
    ├── host.test.mjs
    ├── pack-plugin.test.mjs
    ├── plugin-center-updater.test.mjs
    ├── plugin-manager.test.mjs
    ├── profile.test.mjs
    ├── stdin-guard.test.mjs
    └── updater.test.mjs
```

---

## 快速开始

### 环境要求
- Node.js 22+、`pnpm`
- macOS 或 Windows
- 首次启动会自动创建本地 `.dsh-home/` 与 `.logs/`（已在 `.gitignore` 中忽略）

### 安装与启动

```bash
pnpm install
pnpm dev
```

### 检查与测试

```bash
npm run build:preload   # 合并生成 src/preload/index.cjs
npm run check           # 语法检查（主进程、脚本、核心组件与内置扩展）
npm test                # 全量单元测试（test/*.test.mjs）
pnpm smoke              # Electron 启动冒烟测试
```

### 打包构建（macOS / Windows）与插件热更包

```bash
# 插件热更新包（输出到 dist/plugins/）
npm run pack:plugin -- <id>    # 打包指定单个插件（.tgz + latest.json + .zip）
npm run pack:plugin            # 打包全部可热更插件（默认 business + 显式 hotUpdate: true）
npm run pack:plugins-index     # 生成顶层 dist/plugins/index.json（format: 2）

# 桌面端安装包
pnpm stage:runtime             # 组装 build/runtime（内置插件 + 生产依赖）
pnpm build:dir                 # 输出未压缩应用目录到 dist/（本地快速验证）
pnpm build:mac                 # 构建 macOS (.dmg + .zip) 到 dist/
pnpm build:win                 # 构建 Windows (NSIS .exe) 到 dist/
```

> 打包后默认优先使用 `resources/runtime/node/<platform>/` 中的独立 Node；若未放置，则自动回退到 Electron 内置 Node（`ELECTRON_RUN_AS_NODE=1`），减少约 90MB 安装包体积。

### 校验 `--patch` 最终配置树

```bash
DSH_HOME=.dsh-home node node_modules/@deepseek-ai/dsh/lib/bin.js \
  --profile dsh-desktop \
  --patch plugins/core/brand/cordis.patch.yml \
  --patch plugins/core/browser/cordis.patch.yml \
  --patch plugins/core/stdin-guard/cordis.patch.yml \
  --patch plugins/core/plugin-center/cordis.patch.yml \
  --dump-config
```

---

## 环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `DSH_DESKTOP_HOME` | 开发 `.dsh-home` / 打包 `userData/dsh-home` | 隔离的 `DSH_HOME` 目录 |
| `DSH_DESKTOP_PROFILE` | `dsh-desktop` | DSH profile 名称 |
| `DSH_DESKTOP_NODE` | `node` | 启动 DSH Host 的 Node 可执行路径（开发态） |
| `DSH_DESKTOP_LOG_DIR` | 开发 `.logs` / 打包 `userData/logs` | 日志输出目录 |
| `DSH_DESKTOP_SMOKE` | 未设置 | 设为 `1` 时执行自动冒烟验证并退出 |
| `DSH_DESKTOP_UPDATE_URL` | 未设置 | 桌面端安装包更新源基址 |
| `DSH_DESKTOP_PLUGINS_DIR` | 开发 `.dsh-home/plugins` / 打包 `userData/plugins` | 多插件热更新运行态目录 |
| `DSH_DESKTOP_PLUGIN_INDEX_URL` | 见 `src/main/paths.js` | 多插件热更新 `index.json` 地址 |
| `DSH_DESKTOP_PLUGIN_BASE_URL` | `https://example.com/releases/plugins/` | 打包脚本生成的清单基址 |

---

## 如何基于本仓库定制你的产品

1. **修改名称与图标**：修改 `package.json`、`src/main/window.js` 的 `APP_TITLE`、`src/renderer/splash.html`、`plugins/core/brand/client.js` 的 `BRAND_NAME`，并替换 `assets/logo.png` 与 `plugins/core/brand/assets/logo.png`。
2. **接入业务插件**：在下游产品分支放到 `plugins/business/<id>/`，在 `package.json` 中声明 `desktop: { kind: "business", required: true, minDesktopVersion: "0.1.0" }`（自动被 `plugin-manager.js` 发现并启用热更新；若注册 `settings.section`，将 `order` 保持在 `50–200` 以保证「桌面端与更新」`order: 999` 固定托底）。
3. **接入通用扩展**：放到 `plugins/extensions/<id>/`（默认随桌面端安装包升级，如需热更显式声明 `desktop.hotUpdate: true`）。
4. **控制官方能力开关**：按需编辑 `plugins/core/brand/cordis.patch.yml` 或调整 `plugins/core/brand/main.js` 中的默认原生入口开关。
5. **配置发布源与签名**：配置 `electron-builder.yml`、`src/main/updater.js`、`src/main/paths.js`、`scripts/pack-plugin.mjs` 中的发布地址；正式对外分发前需配置 macOS Developer ID 签名/公证与 Windows 代码签名，并保留 DSH 的 `LICENSE` / `THIRD_PARTY_NOTICES.md`。
