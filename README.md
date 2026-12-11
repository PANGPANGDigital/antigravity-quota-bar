<div align="center">

<p>
  <img src="assets/logo.svg" alt="Quota Bar Logo" width="72" />
</p>

<h1>antigravity-quota-bar</h1>

<p><strong>Google Antigravity 原生插件形态的轻量级侧栏模型额度显示插件</strong></p>

<p>
  <a href="#核心特性">核心特性</a> ·
  <a href="#远程安装">远程安装</a> ·
  <a href="#更新与回滚机制">更新与回滚</a> ·
  <a href="#样式与交互">样式与交互</a> ·
  <a href="#配置说明">配置说明</a> ·
  <a href="#常用命令">常用命令</a>
</p>

<p>
  <img src="https://img.shields.io/static/v1?label=version&message=v0.0.2&color=2B7FFF&labelColor=363636" alt="version v0.0.2">
  <img src="https://img.shields.io/static/v1?label=Node.js&message=%3E%3D%2022.13.0&color=339933&labelColor=363636" alt="Node.js >= 22.13.0">
  <img src="https://img.shields.io/static/v1?label=platform&message=macOS%20%C2%B7%20Linux%20%C2%B7%20Windows&color=4B5563&labelColor=363636" alt="macOS · Linux · Windows">
  <a href="LICENSE"><img src="https://img.shields.io/static/v1?label=license&message=MIT&color=10B981&labelColor=363636" alt="MIT License"></a>
</p>

</div>

从 [antigravity-codex-theme](https://github.com/nkjDSLcvanv/antigravity-codex-theme) 单独提取的**纯侧栏模型额度显示插件**。通过本地 CDP 后台守护进程实时注入，**不修改 Antigravity 安装包**，也不附带主题、整站汉化、输入预测或底部 Token 统计面板，可与 [antigravity-usage-monitor](https://github.com/yuhuan-dev/antigravity-usage-monitor) 无冲突共存。

---

## 核心特性

- **纯侧栏常驻显示**：固定挂载在侧栏「系统设置」按钮上方，侧栏折叠时自动隐藏；自动适配 Antigravity 原生浅色与深色模式，常规炭墨 / `≤30%` 暖金 / `≤10%` 砖红，周限额耗尽时以置灰态保留暂停中的 `5h` 窗口。
- **6 × 6 样式组合**：
  - **当前模型池**：`分段格 (segments)`、`细线 (bar)`、`双环 (rings)`、`仪表 (gauge)`、`点阵 (dots)`、`紧凑 (compact)`
  - **其他模型池**：`标签细线 (lines)`、`纯文字 (text)`、`迷你分段 (segments)`、`迷你环 (rings)`、`两行 (rows)`、`不显示 (hidden)`
- **无侵入悬浮样式切换卡**：悬停侧栏额度块右上角点击齿轮图标（或直接在额度块上右键），弹出悬浮卡片实时切换样式、数据源、中英文并支持一键检查/热更新，修改即时写回 `user/config.json`。
- **双源融合模式（`hybrid`，默认）**：
  - **优先同步 `usage-monitor` 快照**：监听 `~/.gemini/antigravity/sidecar_data/usage-monitor/panel/data/cli-status-snapshot.json`，启动秒出并与「用量与速度监控」插件数据同步。
  - **宿主 `cloudCodeService` 实时兜底与强刷**：当本地快照缺失、超过 120s 未更新、倒计时归零，或你**单击侧栏额度块**手动刷新时，直接调用 Antigravity 内置接口实时拉取最新额度。
  - 也支持随时切换为 **仅用量监控（`usage-monitor`）** 或 **仅宿主直连（`native`）**。
- **远程自更新与安全回滚**：支持从 GitHub 仓库拉取 `core/manifest.json` 校验每个核心文件的 SHA-256 校验和后原子替换，自动备份至 `core.prev/` 与 `backups/`，**完全保留 `user/` 个人配置**。

---

## 远程安装

> **前置要求**：**Node.js >= 22.13.0** 与 Google Antigravity（macOS / Linux / Windows），零外部 npm 依赖。

### 方式一：AI Agent 读取 Skill 一键安装（推荐）

仓库根目录内置了 Agent 专用操作指南 [`SKILL.md`](SKILL.md)。安装时只需把仓库链接发给 Antigravity 或任意 AI 编程助手，让它读取 Skill 自动完成克隆、部署、CDP 状态诊断与生效校验：

> 请读取 `https://github.com/PANGPANGDigital/antigravity-quota-bar` 仓库中的 `SKILL.md`，按照指引在本地帮我安装并校验 `antigravity-quota-bar`。

### 方式二：命令行安装（标准 Antigravity 插件目录）

```bash
git clone https://github.com/PANGPANGDigital/antigravity-quota-bar.git ~/.gemini/config/plugins/antigravity-quota-bar
node ~/.gemini/config/plugins/antigravity-quota-bar/install.mjs install
node --disable-warning=ExperimentalWarning ~/.gemini/config/plugins/antigravity-quota-bar/install.mjs doctor
```

安装后即可在 Antigravity 的 **「插件（Plugins）」** 界面中直接看到 **Quota Bar**（支持页面内一键启用、禁用与卸载；通过零工具开销的 MCP 宿主保活入口管理后台进程，**零系统级 `LaunchAgent` 残留**）。

> 若 `doctor` 返回 `cdpStatus: "missing_opt_in_flag"`（Antigravity 启动时未携带 `--remote-debugging-port=0`），执行一次重启接力即可生效：
> ```bash
> node ~/.gemini/config/plugins/antigravity-quota-bar/install.mjs relaunch
> ```

---

## 更新与回滚机制

本插件内置基于 GitHub 仓库（`PANGPANGDigital/antigravity-quota-bar`）的远程自更新机制，支持 **面板内一键热更新** 与 **命令行更新**：

1. **悬浮卡片内检查与热更新**
   - 打开侧栏额度块悬浮设置卡，点击底部的 **「检查更新」**；
   - 若检测到新版 Release Tag 或 `main` 分支文件哈希变更，按钮会变为 **「更新 vX.Y.Z」** / **「同步更新」**；
   - 点击后后台自动下载并逐个校验 `core/` 内文件的 **SHA-256**，备份旧版本到 `core.prev/` 并保留 `user/config.json`，完成后自动重启守护服务并重新注入页面。

2. **命令行检查、更新与回滚**

```bash
# 仅检查远端是否有新版本或文件差异
node ~/.gemini/antigravity/quota-bar/install.mjs update --check

# 拉取最新更新并热重启服务（默认追踪 main 或最新 Release）
node ~/.gemini/antigravity/quota-bar/install.mjs update

# 指定分支或 Tag 更新
node ~/.gemini/antigravity/quota-bar/install.mjs update --ref v0.0.2

# 如需回退到上一版本
node ~/.gemini/antigravity/quota-bar/install.mjs rollback
```

> 远程安装包版本需在仓库更新提交前执行 `node install.mjs build-manifest`（或 `npm run manifest`）刷新 `core/manifest.json` 校验清单，远端安装的用户即可自动感知变更。

---

## 样式与交互

| 操作 | 效果 |
| :--- | :--- |
| **单击侧栏额度块** | 立即强制刷新额度（`hybrid` / `native` 调宿主接口，`usage-monitor` 重读快照） |
| **点击右上角齿轮 / 右键额度块** | 打开无侵入悬浮设置卡，实时预览并持久化样式、数据源、语言与检查更新 |
| **侧栏折叠 / 展开** | 随原生 `[data-testid="settings-button"]` 自动隐藏或恢复挂载 |

---

## 配置说明

配置文件位于 Antigravity 插件数据目录 `~/.gemini/antigravity/plugin_data/antigravity-quota-bar/config.json`（修改后守护进程自动热重载，且不会污染仓库目录）：

```json
{
  "enabled": true,
  "channel": "auto",
  "language": "zh",
  "quotaStyle": "segments",
  "quotaOtherStyle": "lines",
  "quotaSource": "hybrid",
  "usageMonitorSnapshotPath": ""
}
```

| 字段 | 可选值 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `enabled` | `true` / `false` | `true` | 总开关 |
| `channel` | `"auto"` / `"stable"` / `"insiders"` | `"auto"` | Antigravity 发行通道 |
| `language` | `"zh"` / `"en"` | `"zh"` | 额度块与悬浮卡片语言 |
| `quotaStyle` | `segments` / `bar` / `rings` / `gauge` / `dots` / `compact` | `"segments"` | 当前使用模型池的展示样式 |
| `quotaOtherStyle` | `lines` / `text` / `segments` / `rings` / `rows` / `hidden` | `"lines"` | 其他未使用模型池的展示样式 |
| `quotaSource` | `"hybrid"` / `"usage-monitor"` / `"native"` | `"hybrid"` | 数据源模式 |
| `usageMonitorSnapshotPath` | 文件路径或空字符串 | `""` | 自定义 `cli-status-snapshot.json` 路径；留空时使用默认路径 |

---

## 常用命令

| 命令 | 用途 |
| :--- | :--- |
| `node install.mjs install [--channel auto\|stable\|insiders] [--sync-user] [--with-service]` | 部署至 `~/.gemini/config/plugins/antigravity-quota-bar` 并完成 CDP 就绪配置 |
| `node --disable-warning=ExperimentalWarning install.mjs doctor` | 诊断 Node、守护进程、CDP 端口、`usage-monitor` 快照与挂载状态 |
| `node --disable-warning=ExperimentalWarning install.mjs verify` | 单次注入并校验页面挂载状态 |
| `node install.mjs relaunch [--force]` | 携带 `--remote-debugging-port=0` 重启 Antigravity 并完成注入 |
| `node install.mjs update [--check] [--ref <branch\|tag>]` | 检查或应用 GitHub 远端 SHA-256 校验更新 |
| `node install.mjs rollback` | 从 `core.prev/` 回滚至上一个版本 |
| `node install.mjs uninstall` | 停止进程、清理页面挂载元素并移除插件目录 |
| `npm run check && npm test` | 校验全部脚本语法并运行单元测试 |

---

## 致谢与协议

- 侧栏额度 UI 与 Ink 视觉设计提取并改编自 [nkjDSLcvanv/antigravity-codex-theme](https://github.com/nkjDSLcvanv/antigravity-codex-theme)。
- 双源融合支持读取 [yuhuan-dev/antigravity-usage-monitor](https://github.com/yuhuan-dev/antigravity-usage-monitor) 的本地快照。
- 基于 [MIT License](LICENSE) 开源。
