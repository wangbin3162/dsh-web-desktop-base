# 参考架构说明：从「星小原AI」拆解到 DSH Web 薄桌面壳

本文档整理了两个阶段的分析结论，供 `dsh-web-desktop-base` 后续演进参考：
1. 对「星小原AI」（v6.5.13）安装目录的逆向/静态结构分析——提取其中值得借鉴的工程模式；
2. 结合 DSH `0.3.0-rc.4` 的薄 Electron 壳技术路线与打包/演进方案。

---

## 一、「星小原AI」（v6.5.13）技术架构要点

### 1. 核心判定
- **基于 DeepSeek Harness (`@deepseek-ai/dsh` `0.3.0-alpha.1`) 深度二次开发**，而非从零自研。
- **采用“DSH Web + 原生 WebView 壳”路线**，**不是**基于 Electron / DSH 官方桌面端。
  - 外壳为 `.NET WinForms + Microsoft WebView2`（`星小原AI.exe` + `WebView2Loader.dll`）。
  - `node_modules/` 中无 `electron` 依赖，保留了完整的 `@deepseek-ai/*` 官方包与 MIT `LICENSE` / `THIRD_PARTY_NOTICES.md`。
- **Node 为唯一常驻主服务；内置 Python 3.12 并非独立后端服务**，而是由 Node 通过 `spawn(python, ['-I', '-B', '-X', 'utf8', script])` 按需拉起的一次性 `stdin`/`stdout` JSON 子进程适配器（负责 Office/PDF 解析与安全回写、OCR 调用，以及通过 `workbuddy_ipc` 桥接本机 WorkBuddy 桌面端）。

### 2. 最值得本基建项目借鉴的 5 个工程设计

| 借鉴点 | 星小原AI 的做法 | 在 `dsh-web-desktop-base` 中的对应实现 |
| --- | --- | --- |
| **1. 不改 DSH 源码，用 patch 层定制** | `desktop.runtime.yml` 通过标准 Cordis patch/overlay 覆写插件配置、注入自定义插件与预设 | `plugins/brand/cordis.patch.yml` 通过 CLI `--patch` 强行注入（层级高于用户 `cordis.patch.yml` 且不在可卸载插件列表内） |
| **2. 数据目录完全隔离** | 通过 `XXYAI_SESSIONS`、`XXYAI_STORAGES`、`XXYAI_HOST_DATA` 覆盖默认 `dshHomePath()` | 通过 `DSH_DESKTOP_HOME`（默认 `.dsh-home` / `userData/dsh-home`）向子进程注入独立 `DSH_HOME`，不与用户本机 DSH 串数据 |
| **3. 父子进程生命周期绑定** | `lifetime.cjs` 监听 `process.stdin` 的 `end` 事件，父窗口关闭管道时触发 `SIGINT`（5s 后强制退出） | 建议后续在 `src/main/host.js` 中补入 `stdin` 管道保活脚本，防止主进程崩溃后残留僵尸 `node`/`dsh` 进程 |
| **4. 外壳与业务插件分离** | 原生壳仅管窗口、托盘、密钥解密（`--unseal`）、子进程保活；业务能力全放在插件/模块层 | Electron 壳只管生命周期与窗口，内嵌浏览器放在 `plugins/open-browser/`，品牌与官方入口裁剪放在 `plugins/brand/` |
| **5. 禁用官方冗余入口与遥测** | `system-prompt` 关闭 `includeHarnessIdentity`，按需裁剪官方插件 | 通过 `--patch` 统一禁用官方品牌、登录、DeepSeek 官方模型、遥测埋点与反馈入口 |

---

## 二、为什么选择「薄 Electron 壳 + DSH Web」？

| 方案 | 运行时 | 双端一致性 | 维护/升级成本 | 结论 |
| --- | --- | --- | --- | --- |
| **魔改 DSH 官方桌面端（fork / 改 `app.asar`）** | Electron | 高 | **高**（上游 `0.3.0-rc.x` 迭代快，合并与重签名成本大） | 不推荐 |
| **`pywebview` + PyInstaller 套壳** | Python + Node（双运行时冗余） | 较差（macOS WKWebView vs Windows WebView2） | 中（适合 Python 业务后端，不适合纯 Node/Web 插件） | 仅适合临时 POC 或 Python 后端产品 |
| **WinForms + WebView2（星小原AI 路线）** | .NET + Node | 仅限 Windows | 中（需维护 C# 壳） | 仅 Windows 且极致看重体积时考虑 |
| **薄 Electron 壳 + DSH Web（本项目）** | 纯 JS/TS（Electron + DSH） | **极高**（macOS / Windows 同版本 Chromium，与 DSH 桌面端一致） | **低**（不改 DSH 源码，插件可独立研发与复用） | **首选通用基建方案** |

---

## 三、后续产品化与打包建议

### 1. Node 运行时打包策略
- **策略 A（优先尝试）**：复用 Electron 内置 Node（`ELECTRON_RUN_AS_NODE=1`），可减少约 80–100MB 体积；需验证内置 Node 版本与 DSH / 原生依赖 ABI 兼容性。
- **策略 B（兜底）**：将与开发验证一致的官方 Node 二进制随 `resources/runtime/node/` 分发（当前 `src/main/paths.js` 已预留该路径约定）。

### 2. `electron-builder` 打包要点
- **`extraResources`**：将 `runtime/`（DSH 生产依赖、内置插件、`lifetime.cjs`）放到 `resources/runtime/`，**不要**打进只读的 `app.asar`。
- **更新分层**：
  - 业务插件更新：走插件自身的热更新/增量更新；
  - 底座（Electron / Node / DSH）更新：走 `electron-updater` 整包更新。
- **开源合规**：随安装包保留 DSH 的 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`（MIT 协议要求保留版权声明）。

### 3. 上线前验收清单
- [ ] 无系统 Node.js 与无 DSH 环境下可独立冷启动。
- [ ] 与本机已安装的 DSH 桌面端并行运行时，端口、会话、配置、附件互不干扰。
- [ ] 正常关窗退出与强制杀主进程后，无 `node` / `dsh` 僵尸进程残留。
- [ ] macOS / Windows 均完成外链拦截、内嵌 `<webview>` 浏览、品牌替换、自定义模型配置验证。
- [ ] 启用代码签名/公证（macOS Developer ID + Notarization / Windows 代码签名）。
