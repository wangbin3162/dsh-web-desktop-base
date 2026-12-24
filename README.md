# dsh-web-desktop-base

一个轻量、通用的 **Electron 薄外壳基建项目**，用于在不修改 DeepSeek Harness（DSH）源码、不魔改 DSH 官方桌面端的前提下，将 `@deepseek-ai/dsh-web-app` 与自定义 DSH 插件打包为独立品牌桌面应用（macOS / Windows）。

> 关于本架构的选型背景、与「星小原AI」v6.5.13 安装目录的对比分析及打包建议，见 [docs/reference-architecture.md](docs/reference-architecture.md)。

---

## 核心特性

- **零 DSH 源码修改**：直接运行官方 `@deepseek-ai/dsh` + `@deepseek-ai/dsh-web-app`（当前锁定 `0.3.0-rc.4`）。
- **不可卸载的强制覆盖层（`--patch`）**：品牌替换与官方入口裁剪通过 CLI `--patch` 在 profile 层之后强制注入，不会出现在用户的可卸载插件列表中，也无法被用户覆盖或禁用。
- **内置品牌插件 `plugins/brand/`（`@local/brand`）**：
  - 禁用官方品牌（`ui-brand-official`，含鱼形 Logo 与首页点击鲸鱼彩蛋）；
  - 禁用官方登录/账号与导入（`ui-settings-account`、`ui-account-notifications`、`deepseek-chat-import`）；
  - 禁用 DeepSeek 官方模型（`llm-deepseek-account`、`llm-deepseek`），**保留** `ui-settings-models` / `llm-pi-ai` / `ui-model-selection` 供自行配置模型；
  - 禁用官方遥测/埋点与消息反馈（`desktop-product-telemetry`、`product-analytics`、`ui-message-feedback`、`message-feedback`）；
  - 通过官方 slot（`sidebar.brand.mark`、`sidebar.brand.name`、`conversation.hero.brand.mark`）注入自定义品牌 Logo 与名称（无 DOM hack、零闪烁）。
- **无边框现代化窗口**：
  - macOS：`titleBarStyle: 'hiddenInset'`（保留左上角红黄绿窗口按钮，顶部预留拖拽区与避让间距）；
  - Windows：`titleBarStyle: 'hidden'` + `titleBarOverlay`；
  - 拦截 `page-title-updated`，锁定窗口标题不被网页 `<title>` 覆盖。
- **完全数据隔离**：通过独立 `DSH_HOME`（开发默认 `.dsh-home/`，打包默认 `userData/dsh-home`）运行，与用户本机已安装的 DSH 互不干扰。
- **内置示例插件 `plugins/open-browser/`**：在侧栏「新会话」下方注册「打开浏览器」入口，主区域内嵌 Electron `<webview>`（并加固禁用 guest Node/preload，外链自动走系统浏览器）。

---

## 技术架构

```mermaid
flowchart TB
  subgraph Electron["Electron 薄壳 (macOS / Windows)"]
    Main["src/main/*\n单实例锁 / 隔离 DSH_HOME / 无边框窗口 / 菜单 / Dock 图标"]
    Preload["src/preload/index.cjs\n极简 window.desktopShell 桥接"]
    Renderer["BrowserWindow (Chromium)\nsplash.html -> http://127.0.0.1:<port>"]
  end

  subgraph Host["DSH Web Host 子进程 (Node.js)"]
    DSH["@deepseek-ai/dsh + dsh-web-app\n(0.3.0-rc.4)"]
    Bundles["Profile Bundles\n@local/open-browser 等可选内置插件"]
    Patch["强制 --patch 覆盖层\nplugins/brand/cordis.patch.yml"]
    Brand["@local/brand\n品牌 slot / 禁用官方入口与遥测"]
  end

  Main -- "spawn (--profile dsh-desktop --patch ... --port 0)" --> DSH
  DSH --> Bundles
  DSH --> Patch
  Patch --> Brand
  Main -- "解析 loopback URL（日志脱敏 token）" --> Renderer
  Renderer -- "本地 HTTP / WebSocket" --> DSH
```

---

## 目录结构

```text
dsh-web-desktop-base/
├── AGENTS.md                     # 给 AI Agent 的协作与架构约束
├── README.md                     # 本说明文档
├── package.json                  # 依赖与脚本
├── assets/
│   └── logo.png                  # 512×512 圆角 App 图标（Dock / 窗口 / 启动页）
├── docs/
│   └── reference-architecture.md # 参考架构分析与打包清单
├── plugins/
│   ├── brand/                    # 强制 --patch 注入的品牌与裁剪插件（不可卸载）
│   │   ├── assets/logo.png       # 160×160 全出血圆角 UI 图标
│   │   ├── cordis.patch.yml      # 禁用官方入口 + 挂载 @local/brand
│   │   ├── index.js
│   │   ├── client.js             # 注册 sidebar / hero 品牌 slot + 无边框避让样式
│   │   └── package.json
│   └── open-browser/             # 示例内置业务插件（挂载在 profile bundles）
├── src/
│   ├── main/
│   │   ├── main.js               # 入口、单实例锁、Dock 图标、菜单、IPC、冒烟测试
│   │   ├── paths.js              # 开发/打包路径与环境变量解析
│   │   ├── profile.js            # 初始化隔离 profile、链接内置插件
│   │   ├── host.js               # DSH Host 子进程启停、URL 解析与日志脱敏
│   │   └── window.js             # 无边框 BrowserWindow、标题锁定、安全策略
│   ├── preload/
│   │   └── index.cjs             # window.desktopShell（isElectron / getAppInfo）
│   └── renderer/
│       └── splash.html           # 启动加载页（可拖拽）
├── scripts/
│   ├── dev.mjs                   # 本地开发启动脚本
│   └── stage-runtime.mjs         # 打包前组装 build/runtime（pnpm hoisted）
├── electron-builder.yml          # macOS / Windows 打包配置
└── test/
    └── host.test.mjs             # Host URL 解析单元测试
```

---

## 快速开始

### 环境要求
- Node.js 22+
- macOS 或 Windows
- 首次安装会创建本地 `.dsh-home/` 与 `.logs/`（已在 `.gitignore` 中忽略）

### 安装与启动（推荐使用 `pnpm`）

```bash
pnpm install
pnpm dev
```

### 检查与测试

```bash
pnpm check      # 语法检查（主进程、脚本、内置插件）
pnpm test       # 单元测试
pnpm smoke      # Electron 启动冒烟测试
```

### 打包构建（macOS / Windows）

```bash
pnpm stage:runtime   # 组装 build/runtime（内置插件 + flat 生产依赖）
pnpm build:dir       # 输出未压缩的应用目录到 dist/（本地快速验证）
pnpm build:mac       # 构建 macOS (.dmg + .zip) 到 dist/
pnpm build:win       # 构建 Windows (NSIS .exe) 到 dist/
```

> 打包后默认优先使用 `resources/runtime/node/<platform>/` 中的独立 Node；若未放置独立 Node，则自动回退到 Electron 内置 Node（`ELECTRON_RUN_AS_NODE=1`），减少约 90MB 安装包体积。

### 校验 `--patch` 最终配置树

```bash
DSH_HOME=.dsh-home node node_modules/@deepseek-ai/dsh/lib/bin.js \
  --profile dsh-desktop \
  --patch plugins/brand/cordis.patch.yml \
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

---

## 如何基于本仓库定制你的产品

1. **修改名称**：修改 `package.json` 的 `name`、`src/main/window.js` 的 `APP_TITLE`、`src/renderer/splash.html` 以及 `plugins/brand/client.js` 的 `BRAND_NAME`。
2. **替换 Logo**：替换 `assets/logo.png`（Dock/窗口/启动页）与 `plugins/brand/assets/logo.png`（重新内联到 `plugins/brand/client.js`）。
3. **接入业务插件**：放到 `plugins/<your-plugin>/`，在 `src/main/profile.js` 中链接挂载（普通插件进 `dsh.profile.bundles`，强制不可卸载插件走 `--patch`）。
4. **控制官方能力开关**：按需编辑 `plugins/brand/cordis.patch.yml`。
5. **打包分发**：参考 [docs/reference-architecture.md](docs/reference-architecture.md) 中的 `extraResources` 与 Node 运行时打包策略接入 `electron-builder`。

---

## 当前基建边界 / 待补齐项

- 尚未加入类似星小原AI `lifetime.cjs` 的 `stdin` 管道保活（建议正式分发前补入以防主进程崩溃残留子进程）。
- 正式对外分发前需配置 macOS Developer ID 签名/公证与 Windows 代码签名，并保留 DSH 的 `LICENSE` / `THIRD_PARTY_NOTICES.md`。
- DSH Web profile 不包含官方 Desktop 独有的私有集成（如 `dsh-desktop-host` 专属鉴权）。
