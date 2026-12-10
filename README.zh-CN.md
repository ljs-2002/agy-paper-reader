<div align="center">
  <img src="assets/logo.svg" width="56" height="56" alt="agy-paper-reader logo" />
  <h1>Paper Reader (<code>paper-reader</code>)</h1>
  <p>
    <strong>面向 Google Antigravity 的交互式双语论文精读与审稿工作台 —— 支持多处高亮批注与 Agent 问答自动回填。</strong>
  </p>
  <p>
    <a href="README.md">English</a> &nbsp;|&nbsp; <a href="README.zh-CN.md"><strong>简体中文</strong></a>
  </p>
  <p>
    <a href="https://github.com/ljs-2002/agy-paper-reader/actions/workflows/ci.yml"><img src="https://github.com/ljs-2002/agy-paper-reader/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <img src="https://img.shields.io/badge/Antigravity-Plugin%20%2B%20MCP%20App-6366f1?style=flat-square" alt="Antigravity Plugin" />
    <img src="https://img.shields.io/badge/version-0.1.0-10b981?style=flat-square" alt="Version 0.1.0" />
    <img src="https://img.shields.io/badge/node-%3E%3D20-339933?style=flat-square" alt="Node 20+" />
    <img src="https://img.shields.io/badge/python-3%20%2B%20PyMuPDF-3776ab?style=flat-square" alt="Python 3 + PyMuPDF" />
    <img src="https://img.shields.io/badge/license-MIT-6b7280?style=flat-square" alt="MIT License" />
  </p>
</div>

---

**Paper Reader**（`agy-paper-reader`）将 Google Antigravity 的侧边辅助面板（`aux_pane`）与全屏视图（`global`）打造成一个集双语精读、论文审稿与实时问答为一体的工作台。你可以秒级导入学术 PDF 并裁剪高清原图，在正文中多处划词归并到同一疑问下，一键发送给 Antigravity Agent 解答，回答不仅在对话中实时流式输出，还会自动回填并同步展示在**右侧笔记面板**与**正文对应段落/图表下方**。

---

## 界面截图

<p align="center">
  <img src="assets/screenshot-reader-light.png" alt="Paper Reader 完整双语阅读与审稿工作台（浅色主题）：中英对照、高清配图、多色高亮、内联问答卡片与右侧笔记面板" width="100%" />
</p>

<table>
  <tr>
    <td width="40%" align="center">
      <img src="assets/screenshot-sidebar-dark.png" alt="Paper Reader 侧边栏深色主题视图" width="100%" />
      <br />
      <sub><strong>侧边栏 / 深色主题（<code>aux_pane</code>）</strong> — 自适应宿主主题与正文内联问答卡片</sub>
    </td>
    <td width="60%" align="center">
      <img src="assets/screenshot-reports-light.png" alt="Paper Reader 总结与审稿意见标签页" width="100%" />
      <br />
      <sub><strong>总结与审稿意见标签页</strong> — 基于全部高亮与问答一键生成的持久化报告</sub>
    </td>
  </tr>
</table>

---

## 核心特性

- **双处同步的 Agent 问答回填（Channel 2）**：
  - 任意高亮卡片或疑问支持点击 `🤖 发给 Agent` 直接发往**当前对话窗口**（实时看流式回答并共享全文上下文），也支持开启 **「后台静默问」** 发往后台新对话。
  - Agent 解答后通过 `reply_to_note` / `reply_to_notes_batch` 持久化写回，自动同步展示在**右侧笔记面板**与**正文对应段落/章节/原图下方的可折叠内联问答卡片**中。
  - 支持单条多轮追问、`🤖 批量发未答` 批量解答，以及**单条/一键折叠模型长回答**（`收起 ▲` / `展开 ▼` 与 `↕ 折叠回答`），避免长回复遮挡后续笔记。
- **多高亮归并与免划词直接笔记**：
  - 支持在英文、中文或图注中划词高亮，通过悬浮工具条 `＋追加到笔记` 或卡片上的 `+ 追加高亮` 锁定连续追加模式，把跨多节的证据归并到同一条疑问下。
  - 无需划词也可直接在任意章节标题（`✎ 本节记笔记`）、原图下方（`✎ 对此图做笔记`）或全篇（`✎ 添加总体笔记`）记录疑问。
- **完全可自定义的标签体系**：
  - 内置通用默认标签（`问题 / 缺点`、`亮点 / 优点`、`疑问`、`灵感 / 批注`），可通过顶部 `🏷 标签` 打开标签管理器自由增删改名称与 8 种配色。
- **双模式 PDF 导入与按需渐进翻译**：
  - **快速导入模式**：内置 [extract_pdf.py](scripts/extract_pdf.py)（PyMuPDF + Pillow）秒级提取双栏阅读顺序英文段落与 3× 清晰度原图，导入即读；阅读中随时点击 `🌐 译此段` / `🌐 译本节` / `🌐 译摘要` 让 Agent 渐进补全中文对照。
  - **完整中英对照模式**：交由 Agent 按 [SKILL.md](skills/paper-reader/SKILL.md) 流程结构化提取并逐节补全双语对照。
  - **隐藏提示词注入防护**：提取阶段自动检测并剥离白色/极小隐藏文本及跨页重复的 Canary 提示词注入块，并给出安全提示横幅。
- **一键生成审稿意见 / 精读总结**：
  - 点击 `✨ 一键总结` 即可基于全部高亮、笔记与问答记录生成**同行审稿意见（Peer Review）**或**精读笔记总结**，持久化保存在独立的 **「总结」** 标签页（支持在线编辑与复制）。

---

## 系统架构

```mermaid
flowchart LR
  PDF["本地学术 PDF"] -->|"scripts/extract_pdf.py (PyMuPDF + PIL)"| STORE["本地持久化数据 (~/.gemini/antigravity/plugin_data/paper-reader/)"]
  STORE <-->|"MCP 工具 (dist/server.cjs)"| UI["MCP App 交互界面 (dist/ui.html)"]
  UI -->|"app.sendMessage([paper-reader-ask / translate / report])"| AGY["Antigravity Agent (rules/AGENTS.md)"]
  AGY -->|"reply_to_note / update_translations / save_paper_report"| STORE
  STORE -->|"app_poll_updates (1.5s 自动同步)"| UI
```

---

## 环境依赖

- **Node.js 20+**（确保 `node` 在 `PATH` 中）— 运行自包含 MCP 服务端（`dist/server.cjs`）。
- **Python 3** 及 `pymupdf`、`pillow` — 用于本地 PDF 解析与高清原图裁剪：
  ```bash
  pip install pymupdf pillow
  ```

---

## 安装方式

### 方式一：下载 Release 压缩包 *（推荐，免编译）*

1. 前往 [GitHub Releases](https://github.com/ljs-2002/agy-paper-reader/releases) 下载 `paper-reader-v0.1.0.zip`。
2. 将压缩包内的 `paper-reader/` 文件夹解压到 Antigravity 全局插件目录（需安装在 Agent 后端所在主机）：
   - **Windows**：`C:\Users\<用户名>\.gemini\config\plugins\paper-reader\`
   - **macOS / Linux**：`~/.gemini/config/plugins/paper-reader/`
3. 确认目录结构如下：
   ```text
   paper-reader/
   ├── plugin.json
   ├── mcp_config.json
   ├── README.md
   ├── assets/logo.svg
   ├── rules/AGENTS.md
   ├── skills/paper-reader/SKILL.md
   ├── scripts/extract_pdf.py
   └── dist/
       ├── server.cjs
       └── ui.html
   ```
4. 刷新 MCP Servers 或重启 Antigravity，即可从侧边栏 **`+` 菜单**（推荐，支持直连当前对话问答）或左侧导航栏打开 **Paper Reader**。

### 方式二：源码编译并自动同步

```bash
git clone https://github.com/ljs-2002/agy-paper-reader.git
cd agy-paper-reader
npm install
npm run build   # 自动打包 dist/server.cjs 与 dist/ui.html 并同步到 ~/.gemini/config/plugins/paper-reader/
```

---

## 使用指南

| 场景 | 操作方式 |
| :--- | :--- |
| **快速导入 PDF** | 打开 **Paper Reader** → `书库/导入` 标签页 → 输入本地 PDF 路径 → 点击 `⚡ 快速导入`，或对 Agent 说 `"Fast-import <路径> into Paper Reader"`。 |
| **完整中英对照导入** | 对 Agent 说 `"Import <路径> into Paper Reader with full bilingual translation"`，或在导入页点击 `🌐 交由 Agent 完整中英对照导入`。 |
| **划词高亮与多处归并** | 在正文或图注划词选择标签高亮；点击 `＋追加到笔记` 或卡片底部 `+ 追加高亮` 可把多处段落归并到同一条笔记。 |
| **向 Agent 提问与回填** | 点击卡片 `🤖 发给 Agent`、`🤖 批量发未答` 或底部追问输入框；Agent 回复后自动同步显示在右侧面板与原文下方。 |
| **折叠模型长回答** | 点击任意 `🤖 Agent` 气泡标题栏（`收起 ▲` / `展开 ▼`），或点击面板顶部 `↕ 折叠回答` 一键收起全部回答。 |
| **按需渐进翻译** | 快速模式下点击未译段落旁的 `🌐 译此段`、`🌐 译本节` 或 `🌐 译摘要` 即可实时补全中文。 |
| **生成最终审稿/精读报告** | 点击 `✨ 一键总结` 或进入 `总结` 标签页，一键生成并持久保存审稿意见或精读笔记。 |

---

## 数据存储与隐私

| 存储路径 | 内容 | 是否随插件打包分享 |
| :--- | :--- | :---: |
| `~/.gemini/antigravity/plugin_data/paper-reader/` | `settings.json`（自定义标签与偏好）、`papers/<id>/paper.json`、`notes.json`、`figures/*.png` | 永不 |
| `~/.gemini/config/plugins/paper-reader/` | 纯净无状态的插件运行产物、规则、技能与提取脚本 | 可安全打包分发 |

---

## 开发与自动化发布

```bash
npm run typecheck   # TypeScript 类型检查
npm run build       # 构建 dist/server.cjs + dist/ui.html 并同步到本地 AGY 插件目录
npm test            # 运行 MCP 服务与存储端到端测试
npm run pack        # 构建、同步并生成 release/paper-reader-v<version>.zip
```

推送版本标签（例如 `git tag v0.1.0 && git push origin v0.1.0`）将自动触发 `.github/workflows/release.yml`，完成版本校验、构建、测试、SHA-256 校验与 GitHub Release 自动发布。

---

## 开源协议

[MIT](LICENSE)
