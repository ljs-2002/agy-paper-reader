import { diffTextTokens } from '../shared/diff.js';
import {
  BibEntry,
  COMPILE_RECIPE_LABELS,
  CompileJobState,
  CompileRecipeId,
  CustomCompileChain,
  DeadlineConfig,
  DeadlineEntry,
  DiffBlockPair,
  DiffMode,
  PaperDocument,
  ProposalBatch,
  ProposalHunk,
  VersionRef,
  ViewMode,
} from '../shared/types.js';
import { renderAcademicText, renderDiffTokensHtml, splitAlignedSubParagraphs } from './latexRender.js';
import { escHtml } from './markdown.js';

export function parseDeadlineInputToUtcIso(rawInput: string, inputMode: 'aoe' | 'beijing'): string | null {
  const clean = rawInput.trim();
  if (!clean) return null;
  // Accept YYYY-MM-DD or YYYY-MM-DD HH:mm or YYYY-MM-DDTHH:mm
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2}))?$/.exec(clean);
  if (!m) {
    const parsed = Date.parse(clean);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  }
  const yr = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const da = Number(m[3]);
  const hr = m[4] !== undefined ? Number(m[4]) : 23;
  const mi = m[5] !== undefined ? Number(m[5]) : 59;
  const sec = m[4] !== undefined ? 0 : 59;
  // AoE is UTC-12 -> UTC = local + 12h; Beijing is UTC+8 -> UTC = local - 8h
  const offsetHours = inputMode === 'aoe' ? 12 : -8;
  const utcMs = Date.UTC(yr, mo, da, hr + offsetHours, mi, sec);
  return new Date(utcMs).toISOString();
}

export function formatBeijingTime(isoUtc: string): string {
  const ms = Date.parse(isoUtc);
  if (!Number.isFinite(ms)) return isoUtc;
  const bj = new Date(ms + 8 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())} 北京时间`;
}

function formatRemainingShort(isoUtc: string): { text: string; urgent: boolean; expired: boolean } {
  const diffMs = Date.parse(isoUtc) - Date.now();
  if (!Number.isFinite(diffMs)) return { text: '无效时间', urgent: false, expired: false };
  if (diffMs <= 0) return { text: '已截止', urgent: true, expired: true };
  const totalMin = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  const urgent = days < 3;
  if (days > 0) return { text: `${days}天${hours}时`, urgent, expired: false };
  return { text: `${hours}时${mins}分`, urgent: true, expired: false };
}

export function renderDeadlinePill(deadlines?: DeadlineConfig): string {
  const entries: Array<{ prefix: string; item: DeadlineEntry }> = [];
  if (deadlines?.abstractDeadline?.isoUtc) {
    entries.push({ prefix: '摘要', item: deadlines.abstractDeadline });
  }
  if (deadlines?.fullPaperDeadline?.isoUtc) {
    entries.push({ prefix: '全文', item: deadlines.fullPaperDeadline });
  }

  if (entries.length === 0) {
    return `<button class="page-pill" data-action="open-deadlines" title="设置投稿倒计时（支持 AoE / 北京时间）">⏱ 设截稿倒计时</button>`;
  }

  let anyUrgent = false;
  const parts: string[] = [];
  const tips: string[] = [];
  for (const e of entries) {
    const rem = formatRemainingShort(e.item.isoUtc);
    if (rem.urgent && !rem.expired) anyUrgent = true;
    parts.push(`${e.prefix} ${rem.text}`);
    tips.push(`${e.prefix}截止：${formatBeijingTime(e.item.isoUtc)}（原始：${e.item.rawInput} ${e.item.inputMode === 'aoe' ? 'AoE' : 'UTC+8'}）`);
  }

  return `
    <button class="deadline-pill ${anyUrgent ? 'urgent' : ''}" data-action="open-deadlines" title="${escHtml(tips.join('\n'))}">
      ⏱ ${deadlines?.venueName ? `<strong>${escHtml(deadlines.venueName)}</strong> · ` : ''}${escHtml(parts.join(' | '))}
    </button>
  `;
}

export function renderWritingSubbar(params: {
  paper: PaperDocument;
  versions: VersionRef[];
  baseRef: string;
  targetRef: string;
  diffMode: DiffMode;
  diffOnlyChanged: boolean;
  diffStats?: { modified: number; added: number; removed: number; unchanged: number } | null;
  undoCount: number;
  redoCount: number;
  compileState: CompileJobState | null;
  customCompileChains?: CustomCompileChain[];
}): string {
  const {
    paper,
    versions,
    baseRef,
    targetRef,
    diffMode,
    diffOnlyChanged,
    diffStats,
    undoCount,
    redoCount,
    compileState,
    customCompileChains = [],
  } = params;

  const isLatex = paper.sourceType === 'latex';
  const pageCount = compileState?.pageCount ?? paper.compiledPageCount ?? paper.latex?.compile?.lastPageCount;
  const activeRecipe: CompileRecipeId = paper.latex?.compile?.recipe || 'pdflatex_bibtex';
  const activeChainId = paper.latex?.compile?.customChainId;
  const activeChain =
    activeRecipe === 'custom_chain' ? customCompileChains.find((c) => c.id === activeChainId) : undefined;
  const shortChainName = activeChain
    ? activeChain.name.length > 14
      ? `${activeChain.name.slice(0, 14)}…`
      : activeChain.name
    : '自定义链';
  const recipeShort: Record<CompileRecipeId, string> = {
    pdflatex_bibtex: 'pdflatex+bib',
    lualatex_bibtex: 'lualatex+bib',
    xelatex_bibtex: 'xelatex+bib',
    pdflatex_biber: 'pdflatex+biber',
    pdflatex: 'PDFLaTeX',
    lualatex: 'LuaLaTeX',
    xelatex: 'XeLaTeX',
    bibtex: 'BibTeX',
    latexmk: 'LaTeXmk',
    custom_chain: shortChainName,
    custom: '自定义',
  };
  const compileBtnTitle = activeChain
    ? `${activeChain.name}: ${activeChain.steps.map((s) => s.label || s.tool).join(' → ')}`
    : COMPILE_RECIPE_LABELS[activeRecipe];

  const versionOpts = (selectedId: string, includeNone = false) => {
    const out: string[] = [];
    if (includeNone) {
      out.push(`<option value="" ${!selectedId ? 'selected' : ''}>选择基线版本...</option>`);
    }
    for (const v of versions) {
      out.push(
        `<option value="${escHtml(v.id)}" ${v.id === selectedId ? 'selected' : ''}>${escHtml(v.label)}${v.hasZhCache ? '' : ' (无旧译)'}</option>`,
      );
    }
    return out.join('');
  };

  const diffStatText =
    diffMode !== 'off' && diffStats
      ? `<span style="font-size:11px;color:var(--text-soft);">改 ${diffStats.modified} · 增 ${diffStats.added} · 删 ${diffStats.removed}</span>`
      : '';

  return `
    <div class="subbar">
      <div class="subbar-group">
        <span style="font-size:11.5px;color:var(--text-soft);font-weight:600;">版本:</span>
        <select class="ver-select" id="baseVersionSelect" title="选择对比基线版本（旧版本）">
          ${versionOpts(baseRef, true)}
        </select>
        <span style="font-size:11.5px;color:var(--text-soft);">→</span>
        <select class="ver-select" id="targetVersionSelect" title="选择目标版本（默认当前工作区）">
          ${versionOpts(targetRef, false)}
        </select>
        <div class="seg" title="切换版本差异显示模式">
          <button class="${diffMode === 'off' ? 'active' : ''}" data-action="set-diff-mode" data-diff-mode="off">关 Diff</button>
          <button class="${diffMode === 'inline' ? 'active' : ''}" data-action="set-diff-mode" data-diff-mode="inline">行内 Git</button>
          <button class="${diffMode === 'side_by_side' ? 'active' : ''}" data-action="set-diff-mode" data-diff-mode="side_by_side">双栏对比</button>
        </div>
        ${
          diffMode !== 'off'
            ? `<button class="mini-btn ${diffOnlyChanged ? 'active' : ''}" data-action="toggle-diff-only">仅看改动</button>${diffStatText}`
            : ''
        }
        <button class="icon-btn" data-action="open-create-version" title="将当前论文状态设置一个版本号存档">🏷 存版号</button>
        ${
          isLatex && baseRef && diffMode !== 'off'
            ? `<button class="icon-btn" data-action="export-revised-tex" title="导出带新增标蓝/删除线的修订版 .tex">⬇ 标色.tex</button>`
            : ''
        }
      </div>

      <div class="subbar-group">
        ${
          isLatex
            ? `
          <button class="icon-btn" data-action="undo-edit" ${undoCount === 0 ? 'disabled' : ''} title="持久化撤销上次写回 (Ctrl+Z)，当前可撤 ${undoCount} 步">↶ ${undoCount > 0 ? undoCount : ''}</button>
          <button class="icon-btn" data-action="redo-edit" ${redoCount === 0 ? 'disabled' : ''} title="重做 (Ctrl+Y)">↷</button>
          <div class="split-btn">
            <button class="icon-btn ${compileState?.running ? 'active' : 'primary'}" data-action="run-compile" title="${escHtml(compileBtnTitle)}">
              ${compileState?.running ? `⏳ ${escHtml(compileState.currentStep.slice(0, 22))}` : `▶ 编译 (${escHtml(recipeShort[activeRecipe])})`}
            </button>
            <button class="icon-btn ${compileState?.running ? 'active' : 'primary'}" data-action="toggle-compile-menu" title="切换编译配方 / 管理自定义编译链 / 清理辅助文件">▾</button>
          </div>
          ${
            compileState?.running
              ? `<button class="icon-btn danger" data-action="cancel-compile" title="终止 LaTeX 编译器进程">■ 终止</button>`
              : ''
          }
          ${
            compileState && !compileState.running
              ? `<button class="mini-btn ${compileState.ok ? '' : 'dismiss'}" data-action="open-compile-log" title="查看最近一次编译日志">${compileState.ok ? '✓ 日志' : `⚠ 错误(${compileState.issues.filter((i) => i.severity === 'error').length})`}</button>`
              : ''
          }
        `
            : ''
        }
        ${
          typeof pageCount === 'number' && pageCount > 0
            ? `<button class="page-pill" data-action="open-compiled-pdf" title="点击用系统默认阅读器打开已编译 PDF">📄 ${pageCount} 页</button>`
            : ''
        }
        ${renderDeadlinePill(paper.deadlines)}
      </div>
    </div>
  `;
}

export function renderCompileDropdownMenu(
  paper: PaperDocument,
  compileState: CompileJobState | null,
  customChains: CustomCompileChain[] = [],
): string {
  const current: CompileRecipeId = paper.latex?.compile?.recipe || 'pdflatex_bibtex';
  const currentChainId = paper.latex?.compile?.customChainId;
  const legacyCustomCmd = (paper.latex?.compile?.customCommand || '').trim();
  const order: CompileRecipeId[] = [
    'pdflatex_bibtex',
    'lualatex_bibtex',
    'xelatex_bibtex',
    'pdflatex_biber',
    'pdflatex',
    'lualatex',
    'xelatex',
    'bibtex',
    'latexmk',
  ];

  const customSection =
    customChains.length > 0 || (current === 'custom' && legacyCustomCmd)
      ? `
    <div class="dropdown-sep"></div>
    <div style="font-size:11px;font-weight:700;color:var(--text-soft);padding:3px 8px;">自定义编译链（全局复用）</div>
    ${customChains
      .map((chain) => {
        const isActive = current === 'custom_chain' && currentChainId === chain.id;
        const summary = chain.steps.map((s) => s.label || s.tool).join(' → ');
        return `
      <button class="dropdown-item ${isActive ? 'active' : ''}" data-action="pick-compile-recipe" data-recipe="custom_chain" data-chain-id="${escHtml(chain.id)}">
        <span class="dropdown-item-col">
          <span>${isActive ? '✓ ' : '⛓ '}${escHtml(chain.name)}</span>
          <span class="dropdown-item-sub">${escHtml(summary)}</span>
        </span>
      </button>`;
      })
      .join('')}
    ${
      current === 'custom' && legacyCustomCmd
        ? `
      <button class="dropdown-item active" data-action="pick-compile-recipe" data-recipe="custom">
        <span class="dropdown-item-col">
          <span>✓ 旧版自定义命令</span>
          <span class="dropdown-item-sub">${escHtml(legacyCustomCmd.replace(/\r?\n/g, ' ; '))}</span>
        </span>
      </button>`
        : ''
    }
  `
      : '';

  return `
    <div style="font-size:11px;font-weight:700;color:var(--text-soft);padding:3px 8px;">选择编译配方（按项目记忆）</div>
    ${order
      .map(
        (id) => `
      <button class="dropdown-item ${id === current ? 'active' : ''}" data-action="pick-compile-recipe" data-recipe="${id}">
        <span>${id === current ? '✓ ' : ''}${escHtml(COMPILE_RECIPE_LABELS[id])}</span>
      </button>
    `,
      )
      .join('')}
    ${customSection}
    <div class="dropdown-sep"></div>
    <button class="dropdown-item" data-action="open-custom-compile">⚙ 管理 / 新建自定义编译链...</button>
    <button class="dropdown-item" data-action="clean-aux">🧹 清理辅助文件 (.aux/.log/.blg...)</button>
    ${compileState?.running ? `<button class="dropdown-item" style="color:var(--tag-red-fg);" data-action="cancel-compile">■ 终止 LaTeX 编译器进程</button>` : ''}
    <button class="dropdown-item" data-action="open-compiled-pdf">📄 打开编译好的 PDF</button>
    <button class="dropdown-item" data-action="reload-latex">🔄 重新从磁盘解析 .tex</button>
  `;
}

export type ProposalViewMode = 'inline' | 'split' | 'raw';

export function renderProposalStickyBar(
  batches: ProposalBatch[],
  defaultViewMode: 'inline' | 'split' = 'inline',
): string {
  const openBatches = batches.filter((b) => b.status === 'open');
  if (openBatches.length === 0) return '';

  let pendingTotal = 0;
  let rippleTotal = 0;
  let firstBatch: ProposalBatch | null = null;
  let firstBatchPending = 0;
  for (const b of openBatches) {
    const v = b.variants.find((x) => x.id === b.activeVariantId) || b.variants[0];
    if (!v) continue;
    let batchPending = 0;
    for (const h of v.hunks) {
      if (h.status === 'pending') {
        pendingTotal++;
        batchPending++;
        if (h.role === 'ripple') rippleTotal++;
      }
    }
    if (!firstBatch && batchPending > 0) {
      firstBatch = b;
      firstBatchPending = batchPending;
    }
  }
  if (pendingTotal === 0 || !firstBatch) return '';

  const multiBatch = openBatches.length > 1;
  return `
    <div class="proposal-sticky-bar">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <strong>✨ 待审 AI 修改提案</strong>
        <span class="badge">${multiBatch ? `共 ${openBatches.length} 批 / ${pendingTotal} 处待定` : `${pendingTotal} 处待定`}</span>
        ${rippleTotal > 0 ? `<span class="status-pill st-ripple">含 ${rippleTotal} 处跨段关联修改</span>` : ''}
        <span style="color:var(--text-muted);">${escHtml(firstBatch.title)}</span>
      </div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
        <div class="proposal-mode-seg" title="一键切换全部待审提案的展示方式">
          <button class="proposal-mode-btn ${defaultViewMode === 'inline' ? 'active' : ''}" data-action="set-proposal-view-all" data-mode="inline">行内 Diff</button>
          <button class="proposal-mode-btn ${defaultViewMode === 'split' ? 'active' : ''}" data-action="set-proposal-view-all" data-mode="split">前后分块</button>
        </div>
        <button class="mini-btn" data-action="jump-proposal-hunk" data-dir="prev">↑ 上一处</button>
        <button class="mini-btn" data-action="jump-proposal-hunk" data-dir="next">↓ 下一处</button>
        <button class="mini-btn accept" data-action="accept-proposal-batch" data-batch-id="${escHtml(firstBatch.id)}">✓ 接受本批 (${firstBatchPending})</button>
        <button class="mini-btn dismiss" data-action="dismiss-proposal-batch" data-batch-id="${escHtml(firstBatch.id)}">✕ 叉掉本批</button>
      </div>
    </div>
  `;
}

function splitProposalParas(text: string): string[] {
  return splitAlignedSubParagraphs(text);
}

function normProposalCompare(s: string): string {
  return (s || '').replace(/\s+/g, ' ').trim();
}

export function hasPendingReplaceProposal(blockId: string, batches: ProposalBatch[]): boolean {
  for (const b of batches) {
    if (b.status === 'dismissed') continue;
    const v = b.variants.find((x) => x.id === b.activeVariantId) || b.variants[0];
    if (!v) continue;
    for (const h of v.hunks) {
      if (
        h.status === 'pending' &&
        h.blockId === blockId &&
        h.operation !== 'insert_in_section' &&
        h.operation !== 'insert_after'
      ) {
        return true;
      }
    }
  }
  return false;
}

function renderCleanBiRowsHtml(enText: string, zhText: string, bibEntries?: Record<string, BibEntry>, emptyZhText = '（暂无中文对照）'): string {
  const enParas = splitProposalParas(enText);
  const zhParas = splitProposalParas(zhText);
  if (enParas.length > 1 && enParas.length === zhParas.length) {
    return enParas
      .map(
        (ep, i) => `
          <div class="bi-row proposal-bi-row">
            <div class="bi-en">${renderAcademicText(ep, bibEntries)}</div>
            <div class="bi-zh">${renderAcademicText(zhParas[i], bibEntries)}</div>
          </div>
        `,
      )
      .join('');
  }
  if (enParas.length > 1 && zhParas.length > 0) {
    const rowCount = Math.max(enParas.length, zhParas.length);
    const rows: string[] = [];
    for (let i = 0; i < rowCount; i++) {
      rows.push(`
        <div class="bi-row proposal-bi-row">
          <div class="bi-en">${enParas[i] ? renderAcademicText(enParas[i], bibEntries) : ''}</div>
          <div class="bi-zh">${zhParas[i] ? renderAcademicText(zhParas[i], bibEntries) : `<span style="font-size:12px;color:var(--text-soft);">（此段暂无对应中文）</span>`}</div>
        </div>
      `);
    }
    return rows.join('');
  }
  return `
    <div class="bi-row proposal-bi-row">
      <div class="bi-en">${enText ? renderAcademicText(enText, bibEntries) : `<span style="font-size:12px;color:var(--text-soft);">（无英文原文）</span>`}</div>
      <div class="bi-zh">${zhText ? renderAcademicText(zhText, bibEntries) : `<span style="font-size:12px;color:var(--text-soft);">${emptyZhText}</span>`}</div>
    </div>
  `;
}

function renderProposalCardHtml(
  batch: ProposalBatch,
  variantId: string,
  hunk: ProposalHunk,
  expandedProposalIds: Set<string>,
  opts?: {
    oldZh?: string;
    bibEntries?: Record<string, BibEntry>;
    inPlace?: boolean;
    defaultViewMode?: 'inline' | 'split';
    hunkViewModes?: Record<string, ProposalViewMode>;
  },
): string {
  const isInsert = hunk.operation === 'insert_in_section' || hunk.operation === 'insert_after';
  const origEn = hunk.originalEn || hunk.originalTex || '';
  const propEn = hunk.proposedEn || hunk.proposedTex || '';
  const oldZh = (opts?.oldZh || '').trim();
  const propZh = (hunk.proposedZh || '').trim();
  const bibEntries = opts?.bibEntries;
  const isRipple = hunk.role === 'ripple';
  const rawLegacy = expandedProposalIds.has(`raw:${hunk.id}`);
  const requestedMode: ProposalViewMode = opts?.hunkViewModes?.[hunk.id] || (rawLegacy ? 'raw' : (opts?.defaultViewMode || 'inline'));
  const viewMode: ProposalViewMode = isInsert && requestedMode === 'split' ? 'inline' : requestedMode;
  const badgeText = isInsert ? '➕ 新增段落提案' : isRipple ? '🔗 关联修改提案' : '✨ AI 修改提案';
  const acceptLabel = isInsert ? '✓ 接受插入' : '✓ 接受写回';

  let diffBodyHtml = '';
  if (viewMode === 'raw') {
    const rawEnHtml = renderDiffTokensHtml(diffTextTokens(isInsert ? '' : hunk.originalTex, hunk.proposedTex), 'inline', {
      raw: true,
    });
    const rawZhHtml =
      oldZh && propZh && !isInsert
        ? renderDiffTokensHtml(diffTextTokens(oldZh, propZh), 'inline', { raw: true })
        : propZh
          ? `<div class="proposal-ins-block">${escHtml(propZh).replace(/\n/g, '<br/>')}</div>`
          : `<span style="font-size:12px;color:var(--text-soft);">（未提供同步中文译文）</span>`;
    diffBodyHtml = `
      <div class="proposal-bi-rows">
        <div class="bi-row proposal-bi-row">
          <div class="bi-en" style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.6;">${rawEnHtml}</div>
          <div class="bi-zh" style="font-size:12.5px;line-height:1.65;">${rawZhHtml}</div>
        </div>
      </div>
    `;
  } else if (viewMode === 'split' && !isInsert) {
    const hideBefore = expandedProposalIds.has(`hide-before:${hunk.id}`);
    diffBodyHtml = `
      <div class="proposal-split-wrap">
        <div class="proposal-split-section is-before">
          <div class="proposal-split-label">
            <span>修改前（原稿）</span>
            <button class="mini-btn" data-action="toggle-proposal-before" data-hunk-id="${escHtml(hunk.id)}">${hideBefore ? '展开原稿' : '收起原稿'}</button>
          </div>
          ${hideBefore ? '' : `<div class="proposal-bi-rows" style="margin-bottom:0;">${renderCleanBiRowsHtml(origEn, oldZh, bibEntries, '（原稿暂无中文对照）')}</div>`}
        </div>
        <div class="proposal-split-section is-after">
          <div class="proposal-split-label">
            <span>修改后（新稿）</span>
          </div>
          <div class="proposal-bi-rows" style="margin-bottom:0;">${renderCleanBiRowsHtml(propEn, propZh, bibEntries, '（本次提案未附带新中文译文）')}</div>
        </div>
      </div>
    `;
  } else {
    const enParas = splitProposalParas(propEn);
    const zhParas = splitProposalParas(propZh);
    if (enParas.length > 1) {
      const rowCount = Math.max(enParas.length, zhParas.length);
      const rows: string[] = [];
      for (let i = 0; i < rowCount; i++) {
        const ep = enParas[i] || '';
        const zp = zhParas[i] || '';
        const isUnchangedExisting = !isInsert && origEn && ep && normProposalCompare(ep) === normProposalCompare(origEn);
        const enCell = isUnchangedExisting
          ? renderAcademicText(ep, bibEntries)
          : ep
            ? `<div class="proposal-ins-block">${renderAcademicText(ep, bibEntries)}</div>`
            : '';
        const zhCell = isUnchangedExisting
          ? renderAcademicText(zp || oldZh || '', bibEntries)
          : zp
            ? `<div class="proposal-ins-block">${renderAcademicText(zp, bibEntries)}</div>`
            : `<span style="font-size:12px;color:var(--text-soft);">（此段暂无对应中文）</span>`;
        rows.push(`
          <div class="bi-row proposal-bi-row">
            <div class="bi-en">${enCell}</div>
            <div class="bi-zh">${zhCell}</div>
          </div>
        `);
      }
      diffBodyHtml = `<div class="proposal-bi-rows">${rows.join('')}</div>`;
    } else if (isInsert) {
      diffBodyHtml = `
        <div class="proposal-bi-rows">
          <div class="bi-row proposal-bi-row">
            <div class="bi-en"><div class="proposal-ins-block">${renderAcademicText(propEn, bibEntries)}</div></div>
            <div class="bi-zh">${
              propZh
                ? `<div class="proposal-ins-block">${renderAcademicText(propZh, bibEntries)}</div>`
                : `<span style="font-size:12px;color:var(--text-soft);">（未提供同步中文译文）</span>`
            }</div>
          </div>
        </div>
      `;
    } else {
      const enHtml = renderDiffTokensHtml(diffTextTokens(origEn, propEn), 'inline', { bibEntries });
      const zhHtml =
        oldZh && propZh
          ? renderDiffTokensHtml(diffTextTokens(oldZh, propZh), 'inline', { bibEntries })
          : propZh
            ? `<div class="proposal-ins-block">${renderAcademicText(propZh, bibEntries)}</div>`
            : oldZh
              ? `${renderAcademicText(oldZh, bibEntries)}<div style="font-size:11.5px;color:var(--text-soft);margin-top:4px;">（本次提案未附带新中文译文）</div>`
              : `<span style="font-size:12px;color:var(--text-soft);">（暂无中文对照）</span>`;
      diffBodyHtml = `
        <div class="proposal-bi-rows">
          <div class="bi-row proposal-bi-row">
            <div class="bi-en">${enHtml}</div>
            <div class="bi-zh">${zhHtml}</div>
          </div>
        </div>
      `;
    }
  }

  return `
        <div class="proposal-card ${isRipple ? 'ripple' : ''}${opts?.inPlace ? ' in-place' : ''}" data-proposal-hunk="${escHtml(hunk.id)}" data-batch-id="${escHtml(batch.id)}">
          <div class="proposal-head">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong>${badgeText}</strong>
              <span>${escHtml(batch.title)}</span>
              ${isRipple ? `<span class="status-pill st-ripple">跨段/术语同步</span>` : ''}
              ${hunk.reason ? `<span style="font-size:11.5px;color:var(--text-muted);">· ${escHtml(hunk.reason)}</span>` : ''}
            </div>
            <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
              <div class="proposal-mode-seg">
                ${
                  isInsert
                    ? `<button class="proposal-mode-btn ${viewMode !== 'raw' ? 'active' : ''}" data-action="set-proposal-view-hunk" data-hunk-id="${escHtml(hunk.id)}" data-mode="inline">渲染预览</button>
                       <button class="proposal-mode-btn ${viewMode === 'raw' ? 'active' : ''}" data-action="set-proposal-view-hunk" data-hunk-id="${escHtml(hunk.id)}" data-mode="raw">源码</button>`
                    : `<button class="proposal-mode-btn ${viewMode === 'inline' ? 'active' : ''}" data-action="set-proposal-view-hunk" data-hunk-id="${escHtml(hunk.id)}" data-mode="inline">行内 Diff</button>
                       <button class="proposal-mode-btn ${viewMode === 'split' ? 'active' : ''}" data-action="set-proposal-view-hunk" data-hunk-id="${escHtml(hunk.id)}" data-mode="split">前后分块</button>
                       <button class="proposal-mode-btn ${viewMode === 'raw' ? 'active' : ''}" data-action="set-proposal-view-hunk" data-hunk-id="${escHtml(hunk.id)}" data-mode="raw">源码</button>`
                }
              </div>
              <button class="mini-btn accept" data-action="accept-proposal-hunk" data-batch-id="${escHtml(batch.id)}" data-variant-id="${escHtml(variantId)}" data-hunk-id="${escHtml(hunk.id)}">${acceptLabel}</button>
              <button class="mini-btn dismiss" data-action="dismiss-proposal-hunk" data-batch-id="${escHtml(batch.id)}" data-variant-id="${escHtml(variantId)}" data-hunk-id="${escHtml(hunk.id)}">✕ 叉掉</button>
            </div>
          </div>

          ${
            batch.variants.length > 1
              ? `
            <div class="proposal-variants">
              ${batch.variants
                .map(
                  (v) => `
                <button class="var-tab ${v.id === variantId ? 'active' : ''}" data-action="select-proposal-variant" data-batch-id="${escHtml(batch.id)}" data-variant-id="${escHtml(v.id)}" title="${escHtml(v.rationale || '')}">
                  ${escHtml(v.label)}
                </button>
              `,
                )
                .join('')}
            </div>
          `
              : ''
          }

          <div class="proposal-body">
            ${diffBodyHtml}
            <div class="followup-row">
              <input class="followup-input" type="text" placeholder="不满意？可保留当前提案，输入修改意见继续让 Agent 调整..." data-proposal-iterate="${escHtml(hunk.id)}" />
              <button class="mini-btn" data-action="iterate-proposal" data-batch-id="${escHtml(batch.id)}" data-hunk-id="${escHtml(hunk.id)}" data-variants="1">🤖 继续修改</button>
              <button class="mini-btn" data-action="iterate-proposal" data-batch-id="${escHtml(batch.id)}" data-hunk-id="${escHtml(hunk.id)}" data-variants="2">生成 2 份候选</button>
            </div>
          </div>
        </div>
      `;
}

export function renderInlineProposalsForBlock(
  blockId: string,
  batches: ProposalBatch[],
  expandedProposalIds: Set<string>,
  opts?: {
    oldZh?: string;
    bibEntries?: Record<string, BibEntry>;
    filter?: 'replace' | 'insert_after' | 'all';
    defaultViewMode?: 'inline' | 'split';
    hunkViewModes?: Record<string, ProposalViewMode>;
  },
): string {
  const filter = opts?.filter || 'all';
  const matches: Array<{ batch: ProposalBatch; variantId: string; hunk: ProposalHunk }> = [];
  for (const b of batches) {
    if (b.status === 'dismissed') continue;
    const v = b.variants.find((x) => x.id === b.activeVariantId) || b.variants[0];
    if (!v) continue;
    for (const h of v.hunks) {
      if (h.operation === 'insert_in_section') continue;
      if (h.blockId !== blockId || h.status !== 'pending') continue;
      const isInsertAfter = h.operation === 'insert_after';
      if (filter === 'replace' && isInsertAfter) continue;
      if (filter === 'insert_after' && !isInsertAfter) continue;
      matches.push({ batch: b, variantId: v.id, hunk: h });
    }
  }
  if (matches.length === 0) return '';

  return matches
    .map(({ batch, variantId, hunk }) =>
      renderProposalCardHtml(batch, variantId, hunk, expandedProposalIds, {
        oldZh: opts?.oldZh,
        bibEntries: opts?.bibEntries,
        inPlace: filter === 'replace',
        defaultViewMode: opts?.defaultViewMode,
        hunkViewModes: opts?.hunkViewModes,
      }),
    )
    .join('');
}

export function renderInlineProposalsForSection(
  sectionId: string,
  batches: ProposalBatch[],
  expandedProposalIds: Set<string>,
  opts?: {
    bibEntries?: Record<string, BibEntry>;
    defaultViewMode?: 'inline' | 'split';
    hunkViewModes?: Record<string, ProposalViewMode>;
  },
): string {
  const matches: Array<{ batch: ProposalBatch; variantId: string; hunk: ProposalHunk }> = [];
  for (const b of batches) {
    if (b.status === 'dismissed') continue;
    const v = b.variants.find((x) => x.id === b.activeVariantId) || b.variants[0];
    if (!v) continue;
    for (const h of v.hunks) {
      if (h.operation === 'insert_in_section' && h.sectionId === sectionId && h.status === 'pending') {
        matches.push({ batch: b, variantId: v.id, hunk: h });
      }
    }
  }
  if (matches.length === 0) return '';

  return matches
    .map(({ batch, variantId, hunk }) =>
      renderProposalCardHtml(batch, variantId, hunk, expandedProposalIds, {
        bibEntries: opts?.bibEntries,
        defaultViewMode: opts?.defaultViewMode,
        hunkViewModes: opts?.hunkViewModes,
      }),
    )
    .join('');
}

export function renderDiffView(params: {
  pairs: DiffBlockPair[];
  diffMode: Exclude<DiffMode, 'off'>;
  viewMode: ViewMode;
  onlyChanged: boolean;
  focusChapterFile: string | null;
  baseLabel: string;
  targetLabel: string;
  bibEntries?: Record<string, BibEntry>;
}): string {
  const { pairs, diffMode, viewMode, onlyChanged, focusChapterFile, baseLabel, targetLabel, bibEntries } = params;

  const filtered = pairs.filter((p) => {
    if (onlyChanged && p.status === 'unchanged') return false;
    if (focusChapterFile && p.sourceFile && p.sourceFile !== focusChapterFile) return false;
    return true;
  });

  if (filtered.length === 0) {
    return `<div class="card" style="text-align:center;color:var(--text-soft);padding:34px;">当前筛选条件下没有检测到内容差异。</div>`;
  }

  // Group consecutively by sectionTitleEn
  let lastSec = '';
  const chunks: string[] = [];

  for (const pair of filtered) {
    if (pair.sectionTitleEn !== lastSec) {
      lastSec = pair.sectionTitleEn;
      chunks.push(`
        <div style="margin:14px 0 8px;display:flex;align-items:center;gap:8px;border-bottom:1.5px solid var(--border);padding-bottom:4px;">
          <strong style="font-size:15px;">${escHtml(pair.sectionTitleEn)}</strong>
          ${pair.sectionTitleZh && viewMode !== 'en' ? `<span style="color:var(--accent);font-size:13.5px;">${escHtml(pair.sectionTitleZh)}</span>` : ''}
          ${pair.sourceFile ? `<span class="sec-file-pill">${escHtml(pair.sourceFile)}</span>` : ''}
        </div>
      `);
    }

    const statusBadge =
      pair.status === 'modified'
        ? '<span class="status-pill st-pending">已修改</span>'
        : pair.status === 'added'
          ? '<span class="status-pill st-answered">新增</span>'
          : pair.status === 'removed'
            ? '<span class="status-pill st-err">已删除</span>'
            : '<span class="status-pill st-draft">未变</span>';

    const oldEnHtml =
      pair.status === 'unchanged'
        ? renderAcademicText(pair.oldBlock?.en || '', bibEntries)
        : pair.enTokens
          ? renderDiffTokensHtml(pair.enTokens, 'old', { bibEntries })
          : escHtml(pair.oldBlock?.en || '（无）');

    const newEnHtml =
      pair.status === 'unchanged'
        ? renderAcademicText(pair.newBlock?.en || '', bibEntries)
        : pair.enTokens
          ? renderDiffTokensHtml(pair.enTokens, 'new', { bibEntries })
          : escHtml(pair.newBlock?.en || '（已删）');

    const oldZhRaw = pair.oldBlock?.zh || pair.oldBlock?.captionZh || '';
    const newZhRaw = pair.newBlock?.zh || pair.newBlock?.captionZh || '';

    const oldZhHtml =
      pair.status === 'unchanged'
        ? oldZhRaw
          ? renderAcademicText(oldZhRaw, bibEntries)
          : '（暂无译文）'
        : pair.zhTokens && pair.zhTokens.length > 0
          ? renderDiffTokensHtml(pair.zhTokens, 'old', { bibEntries })
          : oldZhRaw
            ? renderAcademicText(oldZhRaw, bibEntries)
            : '（无历史译文）';

    const newZhHtml =
      pair.status === 'unchanged'
        ? newZhRaw
          ? renderAcademicText(newZhRaw, bibEntries)
          : '（暂无译文）'
        : pair.zhTokens && pair.zhTokens.length > 0
          ? renderDiffTokensHtml(pair.zhTokens, 'new', { bibEntries })
          : newZhRaw
            ? renderAcademicText(newZhRaw, bibEntries)
            : '（暂无译文）';

    let bodyHtml = '';

    if (diffMode === 'inline') {
      const inlineEn =
        pair.status === 'unchanged'
          ? renderAcademicText(pair.newBlock?.en || pair.oldBlock?.en || '', bibEntries)
          : renderDiffTokensHtml(pair.enTokens || [], 'inline', { bibEntries });
      const inlineZh =
        pair.status === 'unchanged'
          ? newZhRaw || oldZhRaw
            ? renderAcademicText(newZhRaw || oldZhRaw, bibEntries)
            : '（暂无译文）'
          : pair.zhTokens && pair.zhTokens.length > 0
            ? renderDiffTokensHtml(pair.zhTokens, 'inline', { bibEntries })
            : newZhRaw || oldZhRaw
              ? renderAcademicText(newZhRaw || oldZhRaw, bibEntries)
              : '（暂无译文）';

      if (viewMode === 'en') {
        bodyHtml = `<div class="bi-en">${inlineEn}</div>`;
      } else if (viewMode === 'zh') {
        bodyHtml = `<div class="bi-zh" style="border-left:none;padding-left:0;">${inlineZh}</div>`;
      } else {
        bodyHtml = `
          <div class="bi-row">
            <div class="bi-en">${inlineEn}</div>
            <div class="bi-zh">${inlineZh}</div>
          </div>
        `;
      }
    } else {
      // Side-by-side mode: 2 columns (EN or ZH) OR 4 columns [Old EN | New EN | Old ZH | New ZH]
      if (viewMode === 'en') {
        bodyHtml = `
          <div class="diff-scroll-wrap">
            <div class="diff-grid-2">
              <div class="diff-col"><div class="diff-col-label"><span>旧英文 · ${escHtml(baseLabel)}</span></div>${oldEnHtml || '<span style="color:var(--text-soft);">—</span>'}</div>
              <div class="diff-col"><div class="diff-col-label"><span>新英文 · ${escHtml(targetLabel)}</span></div>${newEnHtml || '<span style="color:var(--text-soft);">—</span>'}</div>
            </div>
          </div>
        `;
      } else if (viewMode === 'zh') {
        bodyHtml = `
          <div class="diff-scroll-wrap">
            <div class="diff-grid-2">
              <div class="diff-col"><div class="diff-col-label"><span>旧中文 · ${escHtml(baseLabel)}</span></div>${oldZhHtml}</div>
              <div class="diff-col"><div class="diff-col-label"><span>新中文 · ${escHtml(targetLabel)}</span></div>${newZhHtml}</div>
            </div>
          </div>
        `;
      } else {
        // User-confirmed 4-column order: [Old EN | New EN | Old ZH | New ZH]
        bodyHtml = `
          <div class="diff-scroll-wrap">
            <div class="diff-grid-4">
              <div class="diff-col"><div class="diff-col-label"><span>旧英文</span><span>${escHtml(baseLabel.slice(0, 14))}</span></div>${oldEnHtml || '<span style="color:var(--text-soft);">—</span>'}</div>
              <div class="diff-col"><div class="diff-col-label"><span>新英文</span><span>${escHtml(targetLabel.slice(0, 14))}</span></div>${newEnHtml || '<span style="color:var(--text-soft);">—</span>'}</div>
              <div class="diff-col col-zh-pair-start"><div class="diff-col-label"><span>旧中文</span><span>${escHtml(baseLabel.slice(0, 14))}</span></div>${oldZhHtml}</div>
              <div class="diff-col"><div class="diff-col-label"><span>新中文</span><span>${escHtml(targetLabel.slice(0, 14))}</span></div>${newZhHtml}</div>
            </div>
          </div>
        `;
      }
    }

    chunks.push(`
      <div class="diff-pair st-${pair.status}" id="blk-${escHtml(pair.newBlock?.id || pair.oldBlock?.id || pair.key)}">
        <div class="diff-pair-meta">
          <div style="display:flex;align-items:center;gap:6px;">
            ${statusBadge}
            <span>${escHtml(pair.newBlock?.id || pair.oldBlock?.id || '')}</span>
          </div>
          ${pair.newBlock?.zhStale ? `<span class="status-pill st-pending">新版译文待同步</span>` : ''}
        </div>
        ${bodyHtml}
      </div>
    `);
  }

  return chunks.join('');
}
