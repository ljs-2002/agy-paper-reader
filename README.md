<div align="center">
  <img src="assets/logo.svg" width="56" height="56" alt="agy-paper-reader logo" />
  <h1>Paper Reader (<code>paper-reader</code>)</h1>
  <p>
    <strong>Interactive bilingual academic paper reader, multi-file LaTeX writing &amp; Git 4-column diff workspace, inline AI revision proposals, explicit-recipe LaTeX compiler, and venue-calibrated external peer review for Google Antigravity.</strong>
  </p>
  <p>
    <a href="README.md"><strong>English</strong></a> &nbsp;|&nbsp; <a href="README.zh-CN.md">简体中文</a>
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

**Paper Reader** (`agy-paper-reader`) turns Google Antigravity's side pane (`aux_pane`) and full-page view (`global`) into a dual-mode academic workspace:

- **📖 Read Paper Mode (PDF Reading & Peer Review)**: Extract reading-order sections and high-DPI figures from any academic PDF, highlight across multiple passages into a single question, send doubts directly to the Antigravity Agent, and see answers written back **both** in the Notes Drawer and inline underneath the target paragraph or figure.
- **✍ Write Paper Mode (Multi-File LaTeX Authoring & Revision)**: Import multi-file LaTeX projects (`\input` / `\include` / `.bib` / figures), compare Git or snapshot versions in **4-column bilingual diff** (`[Old EN | New EN | Old ZH | New ZH]`), review multi-variant **inline AI revision proposals** with atomic write-back and persistent Undo/Redo, compile PDFs with explicit LaTeX Workshop-style recipes, run **venue-calibrated external LLM peer review** & **PaperReview.ai** polling, enforce **global Writing Skills** & glossary constraints, and run fast local LaTeX linting.

---

## Screenshots

### ✍ Write Paper Mode — Multi-File LaTeX, Inline AI Proposals & Simulated Peer Review

<p align="center">
  <img src="assets/screenshot-write-light.png" alt="Paper Reader Write Paper Mode (light theme): multi-file LaTeX chapter tree, Git version & compile bar with deadline countdown, inline multi-variant AI revision proposal card, and right-side WWW 2026 simulated peer review drawer" width="100%" />
</p>

<table>
  <tr>
    <td width="54%" align="center">
      <img src="assets/screenshot-diff-dark.png" alt="4-column bilingual Git diff in dark theme showing Old EN, New EN, Old ZH, and New ZH side-by-side" width="100%" />
      <br />
      <sub><strong>4-Column Bilingual Git Diff (Dark Theme)</strong> — <code>[Old EN | New EN | Old ZH | New ZH]</code> with per-version Chinese cache, Changed-Only filter &amp; color-marked <code>.tex</code> export</sub>
    </td>
    <td width="46%" align="center">
      <img src="assets/screenshot-settings-skills-light.png" alt="Unified Global Settings modal showing searchable Writing Skills binding with separate Main Agent and External Model checkboxes" width="100%" />
      <br />
      <sub><strong>Unified Settings Modal &amp; Writing Skills</strong> — searchable local skills with separate <strong>Main Agent (Mandatory)</strong> vs. <strong>External Model (Opt-In)</strong> binding</sub>
    </td>
  </tr>
</table>

### 📖 Read Paper Mode — Bilingual PDF Reading, Multi-Highlight & Dual-Place Agent Q&A

<p align="center">
  <img src="assets/screenshot-reader-light.png" alt="Paper Reader Read Paper Mode (light theme): distraction-free bilingual PDF reader, multi-highlight annotations, collapsible inline Q&A cards, and right Notes Drawer" width="100%" />
</p>

<table>
  <tr>
    <td width="42%" align="center">
      <img src="assets/screenshot-sidebar-dark.png" alt="Paper Reader side-pane view (dark theme)" width="100%" />
      <br />
      <sub><strong>Side Pane / Dark Theme (<code>aux_pane</code>)</strong> — adaptive host theming with stacked bilingual layout &amp; inline Q&amp;A cards</sub>
    </td>
    <td width="58%" align="center">
      <img src="assets/screenshot-reports-light.png" alt="Paper Reader Reports tab: synthesized Peer Review and Reading Notes" width="100%" />
      <br />
      <sub><strong>Reports Tab</strong> — persistent one-click Peer Reviews, Reading Notes, Rebuttals &amp; Changelogs</sub>
    </td>
  </tr>
</table>

---

## Key Features

### Dual-Mode Workspace (`📖 Read Paper` / `✍ Write Paper`)
- **Clean Mode Separation**: Switch between **Read Paper Mode** (PDF reading & reviewing, zero writing/Diff clutter) and **Write Paper Mode** (multi-file LaTeX editing, Git/snapshot versioning, inline proposals, compilation, simulated peer review, and static linting).
- **Unified Global Settings Modal (`⚙ 设置`)**: Centered modal dialog with scroll lock and left-side navigation covering **API & Translation Channels**, **Writing Skills Binding**, **Global + Per-Paper Glossary & Style Rules**, and **Highlight Tags**.

### Multi-File LaTeX Writing, Diff & Compilation *(New in v0.2.0)*
- **Multi-File LaTeX Parser & Live Watcher**: Recursively expands `\input` / `\include` chapters, resolves `.bib` citations and `\graphicspath` figures, renders KaTeX math inline & display equations, and watches disk changes while tracking `zhStale` flags on modified paragraphs.
- **Git-First Versioning & 4-Column Bilingual Diff**: Create Git tags (safely staging only `.tex`/`.bib` files) or non-Git local snapshots while caching Chinese translations per version; compare versions inline or side-by-side (`[Old EN | New EN | Old ZH | New ZH]`), and export color-marked revised `.tex` directories (`\pradd` / `\prdel`).
- **Inline Multi-Variant AI Proposals & Persistent Undo/Redo**: Agent submits non-destructive proposals (`propose_revisions`) with candidate variants (`Scheme A / B / C`), synchronized Chinese translations, and cross-paragraph `ripple` hunks; accept/dismiss hunk-by-hunk with stale-hash protection and full disk-persisted Undo/Redo (`Ctrl+Z` / `Ctrl+Y`).
- **Explicit-Recipe LaTeX Compilation & Custom Chains**: One-click compile button with LaTeX Workshop-style recipe picker (`pdflatex -> bibtex -> pdflatex*2`, `lualatex -> bibtex -> lualatex*2` with automatic `\DocumentMetadata` / `acmart` detection, `xelatex -> bibtex -> xelatex*2`, `pdflatex -> biber -> pdflatex*2`, `latexmk`, single-pass `pdflatex`/`lualatex`/`xelatex`, `bibtex`, and **globally reusable multi-step Custom Compile Chains**), live page count, structured error/warning log parser, aux cleanup, and cancel support.

### Venue-Calibrated External Peer Review, Writing Skills & Linting *(New in v0.2.0)*
- **Code Reviewer Sync & Split Translation/Review Channels**: Auto-syncs read-only API profiles from `code-reviewer` (`~/.gemini/config/plugin-data/code-reviewer/config.json`) alongside standalone Paper Reader profiles; independently configure fast translation (`agent_flash` / `external_api` / `agent_main`) vs. strong external review models.
- **Global Writing Skills Binding (Split Channels)**: Auto-discovers installed Antigravity skills across workspace, global `~/.gemini/config/skills`, and enabled plugins with live search and separate checkboxes:
  - **🤖 Main Agent (Mandatory)**: Injects `required_skills=...` + `SKILL.md` paths into all write-mode prompts and enforces Rule 0 in `rules/AGENTS.md` so the main Agent reads every bound skill before drafting.
  - **🌐 External Model (Opt-In)**: Injects only checked external skill `SKILL.md` guidelines (bounded) into external review prompts.
- **Simulated Peer Review, PaperReview.ai & One-Click Handoff**: Run venue-calibrated reviews (WWW, NeurIPS, ICML, ICLR, KDD, ACL, CVPR, SIGIR, SIGMOD, CCS, custom venues/templates), auto-poll **PaperReview.ai** tokens in the background, or paste OpenReview/advisor feedback; hand off any weakness with your own revision idea to the main Agent (`proposal_linked` tracking) and generate Rebuttal / Changelog drafts.
- **Local Static LaTeX Linter (`🩺 体检`)**: Instant offline checks for undefined `\cite` / `\ref`, unreferenced figures/tables, `Fig.`/`Figure` inconsistency, `TODO`/`??`, `\textcolor{red}` leftovers, and glossary violations.

### Bilingual PDF Reading & Dual-Place Agent Q&A
- **Dual-Place Agent Q&A Sync (Channel 2)**:
  - Ask questions on any highlight, section, figure, or follow-up thread with `🤖 发给 Agent` (or toggle **Background Silent Ask**).
  - Agent replies write back via `reply_to_note` / `reply_to_notes_batch` and appear **both** in the right-side Notes Drawer and as **collapsible inline Q&A cards** directly underneath the target paragraph, section, or figure.
- **Multi-Highlight Notes & Direct Anchors**: Highlight in English, Chinese, or figure captions with customizable tags, merge multiple quotes across sections into one note, or attach direct notes to sections/figures/overall paper.
- **Dual-Mode PDF Import & Prompt-Injection Defense**: Fast PyMuPDF extraction (3× cropped figures + on-demand translation) or full bilingual Agent import, with automatic hidden-text/canary prompt-injection stripping.
- **One-Click Peer Review & Reading Notes**: Synthesize highlights and Q&A into persistent **Peer Review**, **Reading Notes**, **Rebuttal**, or **Changelog** reports.

---

## Architecture

```mermaid
flowchart LR
  PDF["Local Academic PDF"] -->|"scripts/extract_pdf.py (PyMuPDF + PIL)"| STORE["Local Store (~/.gemini/antigravity/plugin_data/paper-reader/)"]
  TEX["Multi-File LaTeX + Git Repo"] <-->|"Parser / Watcher / Diff / Compiler"| STORE
  SKILLS["Local Writing Skills + Code Reviewer Profiles"] -.->|"Auto-Discovery & Read-Only Sync"| UI["Dual-Mode MCP App UI (dist/ui.html)"]
  STORE <-->|"MCP Tools (dist/server.cjs)"| UI
  UI -->|"Channel 2 + Bound required_skills"| AGY["Antigravity Agent (rules/AGENTS.md)"]
  AGY -->|"propose_revisions / reply_to_note / update_translations"| STORE
  UI <-->|"Optional External Review & Translation"| EXT["External LLM APIs & PaperReview.ai"]
  STORE -->|"app_poll_updates (live sync)"| UI
```

---

## Prerequisites

- **Node.js 20+** (`node` in `PATH`) — runs the self-contained MCP server bundle (`dist/server.cjs`).
- **Python 3** with `pymupdf` and `pillow` — required for local PDF extraction (`scripts/extract_pdf.py`):
  ```bash
  pip install pymupdf pillow
  ```
- ***(Optional, Write Mode)*** **TeX distribution** (`TeX Live` / `MiKTeX` / `MacTeX` with `pdflatex` / `xelatex` / `bibtex` / `latexmk`) for one-click PDF compilation, and **Git** for Git-first versioning (automatically falls back to local snapshots if Git is unavailable).

---

## Installation

### Option 1: From Release Archive *(Recommended, Zero Build)*

1. Download `paper-reader-v0.2.1.zip` from [GitHub Releases](https://github.com/ljs-2002/agy-paper-reader/releases).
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

| Mode / Action | How to Use |
| :--- | :--- |
| **Switch Read / Write Mode** | Toggle `📖 读论文` (PDF reading & reviewing) or `✍ 写论文` (multi-file LaTeX authoring & revision) in the top-left bar. |
| **Import LaTeX Project** | In **Write Paper Mode** → `项目/导入` tab → enter local LaTeX directory → click `📝 导入 LaTeX 工程`, or say `"Import LaTeX project <dir> into Paper Reader"`. |
| **Git Versions & 4-Column Diff** | Click `存版号` to save a Git tag (or snapshot) with cached Chinese translations; switch between `行内 Git` / `双栏对比` (`[Old EN \| New EN \| Old ZH \| New ZH]`), filter `仅看改动`, or export `标色.tex`. |
| **Inline AI Revision Proposals** | Click `✨ 请 Agent 改此段` / `改本节` or hand off a review item. Compare candidate variants (`方案 A / B / C`) inline, click `✓ 接受写回` or `✕ 叉掉`, and use persistent `Ctrl+Z` / `Ctrl+Y` Undo/Redo. |
| **One-Click LaTeX Compile** | Pick a compile recipe (`pdflatex+bib`, `lualatex+bib`, `xelatex+bib`, `latexmk`) or manage reusable multi-step **Custom Compile Chains** next to `▶ 编译`, view live page count (`📄 N 页`), inspect parsed errors/warnings, or clean aux files. |
| **Simulated Peer Review & PaperReview.ai** | Open right drawer → `⚖ 模拟审稿` → run venue-calibrated external LLM review, paste a **PaperReview.ai** token for background polling, or paste OpenReview comments; click `💡 附思路转交主对话修改` to revise directly. |
| **Global Settings & Writing Skills** | Click `⚙ 设置` to open the centered modal for **API & Translation Channels**, **Writing Skills** (separate Main Agent vs. External Model checkboxes + search), **Glossary & Style Rules**, and **Highlight Tags**. |
| **Local Static Linter** | Open right drawer → `🩺 体检` to scan for broken `\cite` / `\ref`, unreferenced figures/tables, `Fig.`/`Figure` drift, `TODO`/`??`, and glossary violations offline. |
| **Import PDF (Fast / Bilingual)** | In **Read Paper Mode** → `书库/导入` tab → paste local PDF path → click `⚡ 快速导入` or `🌐 交由 Agent 完整中英对照导入`. |
| **Multi-Highlight & Dual-Place Q&A** | Select text to highlight; use `＋追加到笔记` to attach multiple quotes across sections; click `🤖 发给 Agent` or `🤖 批量发未答` for dual-place write-back. |
| **Reports / Rebuttal / Changelog** | Click `✨ 一键总结` or `导 Rebuttal` / `导修订日志` to synthesize persistent markdown reports in the `报告` tab. |

---

## Data Storage & Privacy

| Location | Contents | Shared / Committed? |
| :--- | :--- | :---: |
| `~/.gemini/antigravity/plugin_data/paper-reader/` | `settings.json` (global API profiles, Writing Skills bindings, global glossary, highlight tags), `papers/<id>/paper.json`, `notes.json`, `proposals.json`, `reviews.json`, `edit_history.json`, `reports/`, `zh-cache/`, `snapshots/`, `figures/*.png` | Never |
| `~/.gemini/config/plugin-data/code-reviewer/config.json` | Optional read-only profile sync for external review/translation APIs (secrets stay local and are masked in UI) | Never |
| `~/.gemini/config/plugins/paper-reader/` | Stateless plugin binaries, rules, skill, and extractor script only | Safe to distribute |

---

## Development & Release

```bash
npm run typecheck   # TypeScript check
npm run build       # Bundle dist/server.cjs + dist/ui.html and sync to local AGY plugins
npm test            # Run end-to-end MCP server & store test suite
npm run pack        # Build, sync, and create release/paper-reader-v<version>.zip
```

Tagging a release (`git tag v0.2.1 && git push origin v0.2.1`) triggers `.github/workflows/release.yml` to verify versions, typecheck, build, test, checksum, and publish the release zip automatically.

---

## License

[MIT](LICENSE)
