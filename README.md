<div align="center">
  <img src="assets/logo.svg" width="56" height="56" alt="agy-paper-reader logo" />
  <h1>Paper Reader (<code>paper-reader</code>)</h1>
  <p>
    <strong>Interactive bilingual academic paper reader &amp; peer-review workspace for Google Antigravity — with multi-highlight annotations and Agent-integrated Q&amp;A write-back.</strong>
  </p>
  <p>
    <a href="README.md"><strong>English</strong></a> &nbsp;|&nbsp; <a href="README.zh-CN.md">简体中文</a>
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

**Paper Reader** (`agy-paper-reader`) turns Google Antigravity's side pane (`aux_pane`) and full-page view (`global`) into a synchronized bilingual paper-reading and peer-review workspace. Extract reading-order sections and high-DPI figures from any academic PDF, highlight across multiple passages into a single question, send doubts directly to the Antigravity Agent, and see answers written back **both** in the Notes Drawer and inline underneath the corresponding paragraph or figure.

---

## Screenshots

<p align="center">
  <img src="assets/screenshot-reader-light.png" alt="Paper Reader full bilingual workspace (light theme): side-by-side reader, cropped figures, multi-highlights, inline Q&A, and right Notes Drawer" width="100%" />
</p>

<table>
  <tr>
    <td width="40%" align="center">
      <img src="assets/screenshot-sidebar-dark.png" alt="Paper Reader side-pane view (dark theme)" width="100%" />
      <br />
      <sub><strong>Sidebar / Dark Theme (<code>aux_pane</code>)</strong> — adaptive host theming with inline Q&amp;A cards</sub>
    </td>
    <td width="60%" align="center">
      <img src="assets/screenshot-reports-light.png" alt="Paper Reader Reports tab: synthesized Peer Review and Reading Notes" width="100%" />
      <br />
      <sub><strong>Reports Tab</strong> — persistent one-click Peer Reviews &amp; Reading Notes synthesized from your annotations</sub>
    </td>
  </tr>
</table>

---

## Key Features

- **Dual-Place Agent Q&A Sync (Channel 2)**:
  - Ask questions on any highlight, section, figure, or follow-up thread with `🤖 发给 Agent` — sent directly to your active Antigravity conversation (with an optional **Background Silent Ask** toggle for zero interruption).
  - Agent replies are written back via `reply_to_note` / `reply_to_notes_batch` and appear **both** in the right-side Notes Drawer and as **collapsible inline Q&A cards** directly underneath the target paragraph, section, or figure.
  - Individual long Agent replies can be **collapsed/expanded** (`收起 ▲` / `展开 ▼` or batch `↕ 折叠回答`) so long explanations never block subsequent reading.
- **Multi-Highlight Notes & Direct Anchors**:
  - Select text in English, Chinese, or figure captions to highlight with customizable color tags, append multiple passages across different sections into one note (`＋追加到笔记` or continuous lock-append mode), or create direct notes on any section, figure, or the overall paper without selecting text.
- **Customizable Tag System**:
  - Ships with sensible defaults (`问题 / 缺点`, `亮点 / 优点`, `疑问`, `灵感 / 批注`) and a built-in **Tag Manager (`🏷 标签`)** to add, rename, recolor (8 palette colors), or remove tags at any time.
- **Dual-Mode PDF Import & Progressive Translation**:
  - **Fast Mode**: `scripts/extract_pdf.py` (PyMuPDF + Pillow) extracts two-column reading-order English blocks and 3× cropped figures in seconds so you can start reading immediately, then click `🌐 译此段` / `🌐 译本节` / `🌐 译摘要` to populate Chinese translations on demand.
  - **Full Bilingual Mode**: Tell the Agent to import a PDF in bilingual mode (`SKILL.md`); it extracts figures/sections and streams Chinese translations progressively via `update_translations`.
  - **Prompt-Injection Defense**: Automatically detects and strips white/tiny hidden text and repeated cross-page canary blocks during PDF extraction, surfacing a clean warning banner without ever exposing injected instructions.
- **One-Click Peer Review & Reading Notes**:
  - Synthesize all highlights, notes, and Q&A threads into a structured **Peer Review** or **Reading Notes** report persisted in the dedicated **Reports (`总结`)** tab, with inline editing and Markdown export.

---

## Architecture

```mermaid
flowchart LR
  PDF["Local Academic PDF"] -->|"scripts/extract_pdf.py (PyMuPDF + PIL)"| STORE["Local JSON & Figures (~/.gemini/antigravity/plugin_data/paper-reader/)"]
  STORE <-->|"MCP Tools (dist/server.cjs)"| UI["MCP App Workspace (dist/ui.html)"]
  UI -->|"app.sendMessage([paper-reader-ask / translate / report])"| AGY["Antigravity Agent (rules/AGENTS.md)"]
  AGY -->|"reply_to_note / update_translations / save_paper_report"| STORE
  STORE -->|"app_poll_updates (1.5s live sync)"| UI
```

---

## Prerequisites

- **Node.js 20+** (`node` in `PATH`) — runs the self-contained MCP server bundle (`dist/server.cjs`).
- **Python 3** with `pymupdf` and `pillow` — required for local PDF extraction (`scripts/extract_pdf.py`):
  ```bash
  pip install pymupdf pillow
  ```

---

## Installation

### Option 1: From Release Archive *(Recommended, Zero Build)*

1. Download `paper-reader-v0.1.0.zip` from [GitHub Releases](https://github.com/ljs-2002/agy-paper-reader/releases).
2. Extract the `paper-reader/` folder into Antigravity's global plugins directory on the host where the agent backend runs:
   - **Windows**: `C:\Users\<YourName>\.gemini\config\plugins\paper-reader\`
   - **macOS / Linux**: `~/.gemini/config/plugins/paper-reader/`
3. Verify the extracted layout:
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
4. Reload MCP servers or restart Antigravity, then open **Paper Reader** from the side-pane `+` menu (recommended for direct Agent Q&A) or left navigation sidebar.

### Option 2: Build & Sync from Source

```bash
git clone https://github.com/ljs-2002/agy-paper-reader.git
cd agy-paper-reader
npm install
npm run build   # Bundles dist/server.cjs & dist/ui.html and syncs to ~/.gemini/config/plugins/paper-reader/
```

---

## Usage

| Action | How to Use |
| :--- | :--- |
| **Fast Import PDF** | Open **Paper Reader** → `书库/导入` tab → paste local PDF path → click `⚡ 快速导入`, or say `"Fast-import <path> into Paper Reader"`. |
| **Full Bilingual Import** | Say `"Import <path> into Paper Reader with full bilingual translation"`, or click `🌐 交由 Agent 完整中英对照导入`. |
| **Highlight & Multi-Quote** | Select text to pick a tag color; use `＋追加到笔记` or `+ 追加高亮` on any card to attach multiple passages across sections to one question. |
| **Ask Agent & Sync Back** | Click `🤖 发给 Agent` on a card, `🤖 批量发未答` for all pending doubts, or follow up inline. Answers auto-sync below the passage & in the drawer. |
| **Collapse Long Replies** | Click any `🤖 Agent` message header (`收起 ▲` / `展开 ▼`) or `↕ 折叠回答` in the drawer toolbar. |
| **Progressive Translation** | Click `🌐 译此段` / `🌐 译本节` / `🌐 译摘要` on untranslated blocks in Fast Mode. |
| **Generate Review / Notes** | Click `✨ 一键总结` in the Notes Drawer or open the `总结` tab to generate a persistent Peer Review or Reading Notes report. |

---

## Data Storage & Privacy

| Location | Contents | Shared / Committed? |
| :--- | :--- | :---: |
| `~/.gemini/antigravity/plugin_data/paper-reader/` | `settings.json` (custom tags & preferences), `papers/<id>/paper.json`, `notes.json`, `figures/*.png` | Never |
| `~/.gemini/config/plugins/paper-reader/` | Stateless plugin binaries, rules, skill, and extractor script only | Safe to distribute |

---

## Development & Release

```bash
npm run typecheck   # TypeScript check
npm run build       # Bundle dist/server.cjs + dist/ui.html and sync to local AGY plugins
npm test            # Run end-to-end MCP server & store test suite
npm run pack        # Build, sync, and create release/paper-reader-v<version>.zip
```

Tagging a release (`git tag v0.1.0 && git push origin v0.1.0`) triggers `.github/workflows/release.yml` to verify versions, typecheck, build, test, checksum, and publish the release zip automatically.

---

## License

[MIT](LICENSE)
