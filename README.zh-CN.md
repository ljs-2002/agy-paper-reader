<div align="center">
  <img src="assets/logo.svg" width="56" height="56" alt="agy-paper-reader logo" />
  <h1>Paper Reader (<code>paper-reader</code>)</h1>
  <p>
    <strong>面向 Google Antigravity 的双模式论文精读与 LaTeX 写作工作台 —— 支持双语对照批注、分章 LaTeX 四栏 Diff、内联 AI 修改提案、配方化一键编译、外部模型模拟审稿与全局写作 Skills 绑定。</strong>
  </p>
  <p>
    <a href="README.md">English</a> &nbsp;|&nbsp; <a href="README.zh-CN.md"><strong>简体中文</strong></a>
  </p>
  <p>
    <a href="https://github.com/ljs-2002/agy-paper-reader/actions/workflows/ci.yml"><img src="https://github.com/ljs-2002/agy-paper-reader/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <img src="https://img.shields.io/badge/Antigravity-Plugin%20%2B%20MCP%20App-6366f1?style=flat-square" alt="Antigravity Plugin" />
    <img src="https://img.shields.io/badge/version-0.2.1-10b981?style=flat-square" alt="Version 0.2.1" />
    <img src="https://img.shields.io/badge/node-%3E%3D20-339933?style=flat-square" alt="Node 20+" />
    <img src="https://img.shields.io/badge/python-3%20%2B%20PyMuPDF-3776ab?style=flat-square" alt="Python 3 + PyMuPDF" />
    <img src="https://img.shields.io/badge/license-MIT-6b7280?style=flat-square" alt="MIT License" />
  </p>
</div>

---

**Paper Reader**（`agy-paper-reader`）将 Google Antigravity 的侧边辅助面板（`aux_pane`）与全屏视图（`global`）打造成**读论文 + 写论文双模式学术工作台**：

- **📖 读论文模式（精读与审稿）**：秒级导入学术 PDF 并裁剪高清原图，支持中英对照、跨节多高亮归并批注、向 Agent 实时提问并双处同步回填（右侧笔记面板 + 正文段落下方可折叠内联卡片）以及一键生成审稿意见/精读笔记。
- **✍ 写论文模式（分章 LaTeX 协作与修稿）**：自动展开 `\input` / `\include` 分章 `.tex`、`.bib` 与本地图表，提供 Git/快照版本对比与**四栏中英 Diff**（`[旧英 | 新英 | 旧中 | 新中]`）、多方案**内联 AI 修改提案**与持久化撤销/重做、类 LaTeX Workshop 显式编译链一键编译、**目标顶会外部模型模拟审稿**与 PaperReview.ai 后台轮询、本地静态体检，以及全局统一的设置弹窗与写作 Skills 强制注入机制。

---

## 界面截图

### ✍ 写论文模式 — 分章 LaTeX、内联多方案 AI 提案与模拟审稿

<p align="center">
  <img src="assets/screenshot-write-light.png" alt="Paper Reader 写论文模式（浅色主题）：左侧分章 .tex 文件树、顶部 Git 版本与显式编译链和截止倒计时、正文内联多方案 AI 修改提案卡片、右侧 WWW 2026 模拟审稿与追踪抽屉" width="100%" />
</p>

<table>
  <tr>
    <td width="54%" align="center">
      <img src="assets/screenshot-diff-dark.png" alt="深色主题四栏中英对照 Git Diff：同步展示旧英文、新英文、旧中文、新中文差异" width="100%" />
      <br />
      <sub><strong>四栏中英 Git Diff（深色主题）</strong> — <code>[旧英 | 新英 | 旧中 | 新中]</code> 按版本缓存译文、支持「仅看改动」与导出标色 <code>.tex</code></sub>
    </td>
    <td width="46%" align="center">
      <img src="assets/screenshot-settings-skills-light.png" alt="居中全局设置弹窗中的写作 Skills 绑定界面，支持搜索与主 Agent / 外部模型分开勾选" width="100%" />
      <br />
      <sub><strong>全局设置弹窗与写作 Skills 绑定</strong> — 支持关键词搜索，<strong>主 Agent（必注入）</strong>与<strong>外部模型（按需注入）</strong>独立勾选</sub>
    </td>
  </tr>
</table>

### 📖 读论文模式 — 双语 PDF 精读、跨节多高亮与双处同步问答

<p align="center">
  <img src="assets/screenshot-reader-light.png" alt="Paper Reader 读论文模式（浅色主题）：无写作干扰的清爽双语阅读区、多色高亮、可折叠内联问答卡片与右侧笔记面板" width="100%" />
</p>

<table>
  <tr>
    <td width="42%" align="center">
      <img src="assets/screenshot-sidebar-dark.png" alt="Paper Reader 侧边栏深色主题视图" width="100%" />
      <br />
      <sub><strong>侧边栏 / 深色主题（<code>aux_pane</code>）</strong> — 自适应宿主主题、紧凑双语堆叠布局与正文内联问答卡片</sub>
    </td>
    <td width="58%" align="center">
      <img src="assets/screenshot-reports-light.png" alt="Paper Reader 报告标签页：持久化审稿意见与精读笔记" width="100%" />
      <br />
      <sub><strong>报告标签页</strong> — 基于高亮、问答与审稿追踪一键生成的持久化审稿意见、精读笔记、Rebuttal 与修订日志</sub>
    </td>
  </tr>
</table>

---

## 核心特性

### 双模式工作区与统一设置弹窗
- **📖 读论文 / ✍ 写论文 清晰分离**：读论文模式专注 PDF 双语精读与审稿，界面清爽无写作/Diff 干扰；写论文模式专注多文件 LaTeX 协作、版本对比、一键编译、模拟审稿与静态体检。
- **居中统一设置弹窗（`⚙ 设置`）**：带背景滚动锁定的居中模态窗，集中管理跨论文通用的 **API 与翻译通道**、**写作 Skills 绑定**、**全局 + 单篇补充术语与风格** 和 **高亮标签**。

### 分章 LaTeX 写作、四栏 Diff 与一键编译 *(v0.2.0 新增)*
- **分章工程解析与实时监听**：自动展开 `\input` / `\include` 分章 `.tex`、`.bib` 参考文献与本地图表，内置 KaTeX 公式渲染，磁盘改动后自动重载并标注待更新译文（`zhStale`）。
- **Git 优先版本管理与四栏中英 Diff**：一键存版号（仅安全提交 `.tex`/`.bib`，无 Git 时自动降级本地快照）并按版本缓存中文译文；支持行内与四栏双语对比（`[旧英 | 新英 | 旧中 | 新中]`），以及一键导出带 `\pradd`/`\prdel` 标色的独立修订版 `.tex` 目录。
- **内联多方案 AI 修改提案与持久化 Undo/Redo**：通过 `propose_revisions` 在正文段落下方内联展示方案 A/B/C（含同步中文翻译与跨段 `ripple` 关联修改），支持逐块采纳/放弃、过期冲突拦截以及跨重启持久化的 `Ctrl+Z` / `Ctrl+Y` 撤销重做。
- **显式编译链一键编译与自定义编译链**：顶部提供类似 LaTeX Workshop 的配方切换（`pdflatex -> bibtex -> pdflatex*2`、`lualatex -> bibtex -> lualatex*2` 且导入含 `\DocumentMetadata` 的 `acmart` 工程时自动默认选中、`xelatex -> bibtex -> xelatex*2`、`pdflatex -> biber -> pdflatex*2`、`latexmk`、单步引擎，以及支持自由编排并跨项目全局复用的**多步自定义编译链**），实时回显页数、解析错误/警告日志、清理辅助文件与终止编译。

### 外部模型模拟审稿、全局写作 Skills 与静态体检 *(v0.2.0 新增)*
- **免密同步 Code Reviewer 与审稿/翻译分通道**：自动只读同步 `code-reviewer` 已配置的 API Profile，也支持添加独立 Profile；可分别为翻译（Flash 轻量通道 / 外部快速 API / 主对话）与外部强模型审稿指定不同模型。
- **全局写作 Skills 绑定（主 Agent / 外部模型分开勾选 + 搜索）**：自动发现项目、全局与已安装插件中的本地 Skills，支持关键词搜索与分通道勾选：
  - **🤖 主 Agent（必注入）**：写论文模式下的改写、批注与审稿转交消息均会在顶部附带 `required_skills` 与 `SKILL.md` 路径，并配合 `rules/AGENTS.md` Rule 0 强制主 Agent 先读取再动笔。
  - **🌐 外部模型（按需注入）**：仅将外部模型列勾选的 `SKILL.md` 规范（带长度保护）注入外部审稿提示词。
- **目标顶会模拟审稿、PaperReview.ai 与附思路转交**：支持按 WWW / NeurIPS / ICML / ICLR / KDD / ACL / CVPR / SIGIR / SIGMOD / CCS 或自定义模板发起外部审稿，支持 PaperReview.ai Token 后台低频轮询与粘贴 OpenReview/导师意见；每条缺点可附带修改思路一键转交主 Agent 生成关联提案，并可导出 Rebuttal 与版本修订日志。
- **本地静态 LaTeX 体检（`🩺 体检`）**：毫秒级离线排查缺失 `\cite` / `\ref`、未引用图表、`Fig.`/`Figure` 不一致、`TODO`/`??`、残留红色批注与术语锁违规。

### 双语 PDF 精读与双处同步问答
- **双处同步的 Agent 问答回填（Channel 2）**：支持当前对话直问与「后台静默问」，回答自动写回右侧笔记面板与正文段落/图表下方的可折叠内联卡片，支持多轮追问与批量发未答。
- **多高亮归并与免划词直接笔记**：支持跨节多处划词归并到同一笔记，以及对章节、原图或全篇直接记笔记。
- **双模式 PDF 导入与提示词注入防护**：快速导入（PyMuPDF 秒级提取 + 3× 高清原图 + 按需翻译）与完整中英对照导入，自动检测并剥离隐藏/白色 Canary 提示词注入。
- **一键生成审稿意见 / 精读总结**：基于全部高亮与问答持久化生成并在线编辑报告。

---

## 系统架构

```mermaid
flowchart LR
  PDF["本地学术 PDF"] -->|"scripts/extract_pdf.py (PyMuPDF + PIL)"| STORE["本地持久化数据 (~/.gemini/antigravity/plugin_data/paper-reader/)"]
  TEX["分章 LaTeX 工程 + Git 仓库"] <-->|"分章解析 / 实时监听 / 四栏 Diff / 编译"| STORE
  SKILLS["本地写作 Skills + Code Reviewer 配置"] -.->|"自动发现与免密只读同步"| UI["双模式 MCP App 界面 (dist/ui.html)"]
  STORE <-->|"MCP 工具 (dist/server.cjs)"| UI
  UI -->|"Channel 2 + 强制附带 required_skills"| AGY["Antigravity 主 Agent (rules/AGENTS.md)"]
  AGY -->|"propose_revisions / reply_to_note / update_translations"| STORE
  UI <-->|"可选外部模型审稿与翻译"| EXT["外部大模型 API & PaperReview.ai"]
  STORE -->|"app_poll_updates (自动增量同步)"| UI
```

---

## 环境依赖

- **Node.js 20+**（确保 `node` 在 `PATH` 中）— 运行自包含 MCP 服务端（`dist/server.cjs`）。
- **Python 3** 及 `pymupdf`、`pillow` — 用于本地 PDF 解析与高清原图裁剪：
  ```bash
  pip install pymupdf pillow
  ```
- ***(可选，写论文模式)*** 本地 **TeX 发行版**（`TeX Live` / `MiKTeX` / `MacTeX`，含 `pdflatex` / `xelatex` / `bibtex` / `latexmk`）用于一键编译，以及 **Git** 用于 Git 优先版本管理（无 Git 时自动降级本地快照）。

---

## 安装方式

### 方式一：下载 Release 压缩包 *（推荐，免编译）*

1. 前往 [GitHub Releases](https://github.com/ljs-2002/agy-paper-reader/releases) 下载 `paper-reader-v0.2.1.zip`。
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

| 模式 / 场景 | 操作方式 |
| :--- | :--- |
| **切换读/写论文模式** | 点击左上角 `📖 读论文`（PDF 精读与审稿）或 `✍ 写论文`（分章 LaTeX 协作、Diff、编译与模拟审稿）。 |
| **导入分章 LaTeX 工程** | 在**写论文模式** → `项目/导入` 标签页输入本地 LaTeX 工程目录 → 点击 `📝 导入 LaTeX 工程`，或对 Agent 说 `"把 <目录> 导入 Paper Reader"`。 |
| **存版号与四栏中英 Diff** | 点击顶部 `存版号` 创建 Git Tag（或本地快照）并缓存译文；切换 `行内 Git` / `双栏对比` 查看 `[旧英 \| 新英 \| 旧中 \| 新中]`，支持 `仅看改动` 与导出 `标色.tex`。 |
| **内联多方案 AI 修改提案** | 点击段落/章节旁 `✨ 请 Agent 改此段` 或从审稿卡片转交修改；在正文下方对比 `方案 A / B / C`，逐块 `✓ 接受写回` 或 `✕ 叉掉`，支持跨重启 `Ctrl+Z` / `Ctrl+Y` 撤销重做。 |
| **配方化一键编译** | 在顶部 `▶ 编译` 旁选择显式编译链（`pdflatex+bib`、`lualatex+bib`、`xelatex+bib`、`latexmk`），或点 `⚙ 管理 / 新建自定义编译链...` 编排可全局复用的多步编译链；实时回显页数（`📄 N 页`）、结构化报错日志与辅助文件清理。 |
| **模拟审稿与 PaperReview.ai** | 打开右侧抽屉 → `⚖ 模拟审稿` → 发起目标顶会外部模型审稿、粘贴 **PaperReview.ai** Token 自动后台轮询或粘贴 OpenReview 意见；每条缺点可点 `💡 附思路转交主对话修改`。 |
| **全局设置与写作 Skills** | 点击右上角 `⚙ 设置` 打开居中弹窗，统一配置 **API 与翻译通道**、**写作 Skills（主 Agent / 外部模型分开勾选 + 搜索）**、**术语与风格** 和 **高亮标签**。 |
| **本地静态体检** | 打开右侧抽屉 → `🩺 体检`，离线排查缺失 `\cite` / `\ref`、未引用图表、`Fig.`/`Figure` 混用、`TODO`/`??` 与术语规范冲突。 |
| **导入 PDF（快速/双语）** | 在**读论文模式** → `书库/导入` 输入 PDF 路径 → 点击 `⚡ 快速导入`（按需点 `🌐 译此段`）或 `🌐 交由 Agent 完整中英对照导入`。 |
| **多高亮归并与双处同步问答** | 划词高亮并可用 `＋追加到笔记` 跨节归并多处引文；点击 `🤖 发给 Agent` 或 `🤖 批量发未答`，回答同步回填右侧面板与原文下方可折叠卡片。 |
| **生成报告 / Rebuttal / 修订日志** | 点击 `✨ 一键总结`、`导 Rebuttal` 或 `导修订日志`，在 `报告` 标签页持久保存并编辑 Markdown 报告。 |

---

## 数据存储与隐私

| 存储路径 | 内容 | 是否随插件打包分享 |
| :--- | :--- | :---: |
| `~/.gemini/antigravity/plugin_data/paper-reader/` | `settings.json`（全局 API Profile、写作 Skills 绑定、全局术语风格与高亮标签）、`papers/<id>/paper.json`、`notes.json`、`proposals.json`、`reviews.json`、`edit_history.json`、`reports/`、`zh-cache/`、`snapshots/`、`figures/*.png` | 永不 |
| `~/.gemini/config/plugin-data/code-reviewer/config.json` | 可选的只读外部模型配置同步来源（密钥仅保存在本地并在界面脱敏展示） | 永不 |
| `~/.gemini/config/plugins/paper-reader/` | 纯净无状态的插件运行产物、规则、技能与提取脚本 | 可安全打包分发 |

---

## 开发与自动化发布

```bash
npm run typecheck   # TypeScript 类型检查
npm run build       # 构建 dist/server.cjs + dist/ui.html 并同步到本地 AGY 插件目录
npm test            # 运行 MCP 服务与存储端到端测试
npm run pack        # 构建、同步并生成 release/paper-reader-v<version>.zip
```

推送版本标签（例如 `git tag v0.2.1 && git push origin v0.2.1`）将自动触发 `.github/workflows/release.yml`，完成版本校验、构建、测试、SHA-256 校验与 GitHub Release 自动发布。

---

## 开源协议

[MIT](LICENSE)
