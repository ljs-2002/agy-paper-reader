import {
  App,
  McpUiHostContext,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import {
  BoundSkillRef,
  BuiltInCompileToolId,
  COMPILE_RECIPE_LABELS,
  CompileJobState,
  CompileRecipeId,
  ContentBlock,
  CustomCompileChain,
  CustomCompileStep,
  DEFAULT_SETTINGS,
  DEFAULT_TAGS,
  DeadlineConfig,
  DiffBlockPair,
  DiffMode,
  HighlightAnchor,
  InstalledSkillInfo,
  LintIssue,
  LlmProfilePublic,
  NoteRecord,
  PaperDocument,
  PaperReviewAiJob,
  PaperSummary,
  ProjectGlossary,
  ProposalBatch,
  ReaderSettings,
  ReportRecord,
  ReviewDisposition,
  ReviewItem,
  ReviewRunRecord,
  ReviewTemplate,
  Section,
  SkillBindingsConfig,
  TagColor,
  TagDef,
  TranslationEngineMode,
  VersionRef,
  ViewMode,
  isBlockTranslatable,
} from '../shared/types.js';
import {
  ProposalViewMode,
  formatBeijingTime,
  hasPendingReplaceProposal,
  parseDeadlineInputToUtcIso,
  renderCompileDropdownMenu,
  renderDiffView,
  renderInlineProposalsForBlock,
  renderInlineProposalsForSection,
  renderProposalStickyBar,
  renderWritingSubbar,
} from './diffAndProposals.js';
import { renderAcademicText, renderEquationBlock, renderLatexTableHtml, splitAlignedSubParagraphs } from './latexRender.js';
import { escHtml, renderMarkdown } from './markdown.js';
import {
  renderApiAndTranslationModalBody,
  renderExternalReviewLauncherModalBody,
  renderLintDrawerTab,
  renderReviewsDrawerTab,
} from './stage2Panels.js';

const app = new App({ name: 'Paper Reader', version: '0.2.0' }, {});

type WorkspaceMode = 'read' | 'write';
type ActiveTab = 'reader' | 'reports' | 'library';
type SettingsSection = 'api' | 'skills' | 'glossary' | 'tags';
type DrawerTab = 'notes' | 'reviews' | 'lint';

interface UndoSummaryItem {
  id: string;
  timestamp: string;
  summary: string;
  source: string;
  fileCount: number;
}

interface UiState {
  workspaceMode: WorkspaceMode;
  lastReadPaperId: string | null;
  lastWritePaperId: string | null;
  tab: ActiveTab;
  settingsModalOpen: boolean;
  settingsSection: SettingsSection;
  editingLlmProfileId: string | null;
  llmProfilesLoaded: boolean;
  skillsLoaded: boolean;
  viewMode: ViewMode;
  fontSizePx: number;
  tocOpen: boolean;
  drawerOpen: boolean;
  drawerTab: DrawerTab;
  backgroundAsk: boolean;
  autoClearAnsweredWrite: boolean;
  autoClearAnsweredRead: boolean;
  settings: ReaderSettings;
  library: PaperSummary[];
  activePaperId: string | null;
  paper: PaperDocument | null;
  notes: NoteRecord[];
  reports: ReportRecord[];
  proposals: ProposalBatch[];
  reviews: {
    runs: ReviewRunRecord[];
    items: ReviewItem[];
    paperReviewJobs: PaperReviewAiJob[];
  };
  paperRev: number;
  notesRev: number;
  proposalsRev: number;
  historyRev: number;
  reviewsRev: number;
  undoCount: number;
  redoCount: number;
  recentUndo: UndoSummaryItem[];
  versions: VersionRef[];
  isGitRepo: boolean;
  baseRef: string;
  targetRef: string;
  historicalTargetDoc: PaperDocument | null;
  diffMode: DiffMode;
  diffOnlyChanged: boolean;
  diffPairs: DiffBlockPair[];
  diffStats: { modified: number; added: number; removed: number; unchanged: number } | null;
  loadingDiff: boolean;
  focusChapterFile: string | null;
  editingTexBlockId: string | null;
  editingTexOriginalRaw: string;
  editingTexDraftRaw: string;
  editingTexOriginalZh: string;
  editingTexDraftZh: string;
  savingTexBlock: boolean;
  expandedProposalIds: Set<string>;
  proposalViewMode: 'inline' | 'split';
  proposalHunkViewModes: Record<string, ProposalViewMode>;
  activeProposalCycleIdx: number;
  compileState: CompileJobState | null;
  compileMenuOpen: boolean;
  filterTag: string;
  filterStatus: 'all' | 'unanswered' | 'answered';
  appendTargetNoteId: string | null;
  activeNoteId: string | null;
  collapsedMsgIds: Set<string>;
  figureCache: Record<string, string>;
  loadingFigures: Set<string>;
  canSendMessage: boolean;
  pendingActivityUntil: number;
  editingReportId: string | null;
  importingFast: boolean;
  importingLatex: boolean;
  llmProfiles: LlmProfilePublic[];
  codeReviewerSynced: boolean;
  codeReviewerConfigPath: string | null;
  venues: string[];
  reviewTemplates: ReviewTemplate[];
  collapsedReviewIds: Set<string>;
  reviewFilter: 'all' | 'pending' | 'weakness';
  lintIssues: LintIssue[];
  runningLint: boolean;
  translatingExternal: boolean;
  installedSkills: InstalledSkillInfo[];
}

const state: UiState = {
  workspaceMode: 'read',
  lastReadPaperId: null,
  lastWritePaperId: null,
  tab: 'library',
  settingsModalOpen: false,
  settingsSection: 'api',
  editingLlmProfileId: null,
  llmProfilesLoaded: false,
  skillsLoaded: false,
  viewMode: 'bilingual',
  fontSizePx: DEFAULT_SETTINGS.fontSizePx,
  tocOpen: true,
  drawerOpen: true,
  drawerTab: 'notes',
  backgroundAsk: false,
  autoClearAnsweredWrite: true,
  autoClearAnsweredRead: false,
  settings: { ...DEFAULT_SETTINGS },
  library: [],
  activePaperId: null,
  paper: null,
  notes: [],
  reports: [],
  proposals: [],
  reviews: { runs: [], items: [], paperReviewJobs: [] },
  paperRev: 0,
  notesRev: 0,
  proposalsRev: 0,
  historyRev: 0,
  reviewsRev: 0,
  undoCount: 0,
  redoCount: 0,
  recentUndo: [],
  versions: [],
  isGitRepo: false,
  baseRef: '',
  targetRef: 'working',
  historicalTargetDoc: null,
  diffMode: 'off',
  diffOnlyChanged: false,
  diffPairs: [],
  diffStats: null,
  loadingDiff: false,
  focusChapterFile: null,
  editingTexBlockId: null,
  editingTexOriginalRaw: '',
  editingTexDraftRaw: '',
  editingTexOriginalZh: '',
  editingTexDraftZh: '',
  savingTexBlock: false,
  expandedProposalIds: new Set<string>(),
  proposalViewMode: 'inline',
  proposalHunkViewModes: {},
  activeProposalCycleIdx: -1,
  compileState: null,
  compileMenuOpen: false,
  filterTag: 'all',
  filterStatus: 'all',
  appendTargetNoteId: null,
  activeNoteId: null,
  collapsedMsgIds: new Set<string>(),
  figureCache: {},
  loadingFigures: new Set<string>(),
  canSendMessage: true,
  pendingActivityUntil: 0,
  editingReportId: null,
  importingFast: false,
  importingLatex: false,
  llmProfiles: [],
  codeReviewerSynced: false,
  codeReviewerConfigPath: null,
  venues: [],
  reviewTemplates: [],
  collapsedReviewIds: new Set<string>(),
  reviewFilter: 'all',
  lintIssues: [],
  runningLint: false,
  translatingExternal: false,
  installedSkills: [],
};

let pendingSelectionRange: Range | null = null;
let activePaperSessionGen = 0;
const saveTimers = new Map<string, number>();

// Writing Skills Modal draft state (kept outside full render() so search input keeps focus)
let skillModalSearch = '';
let skillModalFilter: 'all' | 'checked' = 'all';
let skillModalAgentKeys = new Set<string>();
let skillModalExternalKeys = new Set<string>();
let skillModalRefByKey = new Map<string, BoundSkillRef>();

function normSkillPathKey(p: string): string {
  return (p || '').trim().replace(/\\/g, '/').toLowerCase();
}

function clearTexEditorState(): void {
  state.editingTexBlockId = null;
  state.editingTexOriginalRaw = '';
  state.editingTexDraftRaw = '';
  state.editingTexOriginalZh = '';
  state.editingTexDraftZh = '';
}

function isWritePaper(p: { sourceType?: string } | null | undefined): boolean {
  return p?.sourceType === 'latex';
}

function getPapersForMode(mode: WorkspaceMode): PaperSummary[] {
  return state.library.filter((p) => (mode === 'write' ? isWritePaper(p) : !isWritePaper(p)));
}

const appRoot = document.getElementById('app') as HTMLElement;
const selToolbar = document.getElementById('selToolbar') as HTMLElement;
const compileMenu = document.getElementById('compileMenu') as HTMLElement;
const citePopover = document.getElementById('citePopover') as HTMLElement;
const appendPicker = document.getElementById('appendPicker') as HTMLElement;
const appendPickerList = document.getElementById('appendPickerList') as HTMLElement;
const genericModal = document.getElementById('genericModal') as HTMLElement;
const genericModalCard = document.getElementById('genericModalCard') as HTMLElement;
const genericModalTitle = document.getElementById('genericModalTitle') as HTMLElement;
const genericModalBody = document.getElementById('genericModalBody') as HTMLElement;
const settingsModal = document.getElementById('settingsModal') as HTMLElement;
const settingsModalBody = document.getElementById('settingsModalBody') as HTMLElement;
const synthModal = document.getElementById('synthModal') as HTMLElement;
const synthModalBody = document.getElementById('synthModalBody') as HTMLElement;
const lightboxModal = document.getElementById('lightboxModal') as HTMLElement;
const lightboxImg = document.getElementById('lightboxImg') as HTMLImageElement;
const lightboxCap = document.getElementById('lightboxCap') as HTMLElement;
const toastEl = document.getElementById('toast') as HTMLElement;

let toastTimer: number | undefined;
function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2900);
}

let modalScrollLocked = false;
function syncModalScrollLock(): void {
  const anyOpen =
    settingsModal.classList.contains('open') ||
    genericModal.classList.contains('open') ||
    synthModal.classList.contains('open') ||
    lightboxModal.classList.contains('open');
  if (anyOpen === modalScrollLocked) return;
  modalScrollLocked = anyOpen;
  if (anyOpen) {
    const scrollbarWidth = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
    document.documentElement.classList.add('modal-open');
    document.body.classList.add('modal-open');
    document.body.style.paddingRight = scrollbarWidth > 0 ? `${scrollbarWidth}px` : '';
  } else {
    document.documentElement.classList.remove('modal-open');
    document.body.classList.remove('modal-open');
    document.body.style.paddingRight = '';
  }
}

function openGenericModal(title: string, bodyHtml: string, widthPx = 580): void {
  genericModalTitle.textContent = title;
  genericModalBody.innerHTML = bodyHtml;
  genericModalCard.style.width = `min(${widthPx}px, 95vw)`;
  genericModal.classList.add('open');
  syncModalScrollLock();
}

function closeGenericModal(): void {
  genericModal.classList.remove('open');
  syncModalScrollLock();
}

function closeSynthModal(): void {
  synthModal.classList.remove('open');
  syncModalScrollLock();
}

function closeLightboxModal(): void {
  lightboxModal.classList.remove('open');
  syncModalScrollLock();
}

let citeHoverTimer: number | null = null;
let citeHideTimer: number | null = null;
let citePinned = false;
let activeCiteKey: string | null = null;

function formatBibAuthors(raw?: string): string {
  if (!raw) return '';
  const list = raw
    .split(/\s+and\s+/i)
    .map((a) => a.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (list.length === 0) return '';
  if (list.length <= 6) return list.join(', ');
  return `${list.slice(0, 5).join(', ')} et al. (共 ${list.length} 位作者)`;
}

function buildBibExternalUrl(entry?: { url?: string; doi?: string }): string | null {
  if (!entry) return null;
  if (entry.url && /^https?:\/\//i.test(entry.url.trim())) return entry.url.trim();
  if (entry.doi) {
    const clean = entry.doi.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
    if (clean) return `https://doi.org/${clean}`;
  }
  return null;
}

function formatPlainCitation(entry: { key: string; author?: string; year?: string; title?: string; venue?: string; pages?: string }): string {
  const parts: string[] = [];
  if (entry.author) parts.push(formatBibAuthors(entry.author));
  if (entry.year) parts.push(`(${entry.year})`);
  if (entry.title) parts.push(`${entry.title}.`);
  if (entry.venue) parts.push(`${entry.venue}${entry.pages ? `, pp. ${entry.pages}` : ''}.`);
  return parts.join(' ') || entry.key;
}

function closeCitePopover(): void {
  if (citeHoverTimer !== null) {
    window.clearTimeout(citeHoverTimer);
    citeHoverTimer = null;
  }
  if (citeHideTimer !== null) {
    window.clearTimeout(citeHideTimer);
    citeHideTimer = null;
  }
  citePinned = false;
  activeCiteKey = null;
  citePopover.classList.remove('open', 'is-missing', 'is-ref');
}

function scheduleHideCitePopover(delayMs = 220): void {
  if (citePinned) return;
  if (citeHideTimer !== null) window.clearTimeout(citeHideTimer);
  citeHideTimer = window.setTimeout(() => {
    if (!citePinned) closeCitePopover();
  }, delayMs);
}

function positionCitePopover(anchorEl: HTMLElement): void {
  const rect = anchorEl.getBoundingClientRect();
  citePopover.classList.add('open');
  const popRect = citePopover.getBoundingClientRect();
  const popW = popRect.width || 380;
  const popH = popRect.height || 180;
  const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.left));
  const showBelow = rect.bottom + 8 + popH <= window.innerHeight - 10 || rect.top < popH + 20;
  const top = showBelow ? Math.min(window.innerHeight - popH - 10, rect.bottom + 8) : Math.max(10, rect.top - popH - 8);
  citePopover.style.left = `${left}px`;
  citePopover.style.top = `${top}px`;
}

function showCitePopover(anchorEl: HTMLElement, key: string, pin = false): void {
  if (citeHideTimer !== null) {
    window.clearTimeout(citeHideTimer);
    citeHideTimer = null;
  }
  const entry = state.paper?.bibEntries?.[key];
  citePinned = pin;
  activeCiteKey = `cite:${key}`;
  citePopover.classList.remove('is-missing', 'is-ref');

  if (!entry) {
    citePopover.classList.add('is-missing');
    citePopover.innerHTML = `
      <div class="cite-pop-head">
        <span class="cite-type-pill">未找到条目</span>
        <span class="cite-pop-key">${escHtml(key)}</span>
        ${pin ? `<button class="mini-btn" style="margin-left:auto;" data-action="close-cite-popover">✕</button>` : ''}
      </div>
      <div class="cite-pop-authors">未在当前工程已解析的 <code>.bib</code> 文件中找到键 <code>${escHtml(key)}</code>。</div>
      <div class="cite-pop-actions">
        <button class="mini-btn" data-action="copy-cite-cmd" data-cite-key="${escHtml(key)}">📋 复制 \\cite</button>
      </div>
    `;
    positionCitePopover(anchorEl);
    return;
  }

  const authors = formatBibAuthors(entry.author);
  const extUrl = buildBibExternalUrl(entry);
  const typeLabel = entry.type ? entry.type.toUpperCase() : 'REF';
  citePopover.innerHTML = `
    <div class="cite-pop-head">
      <span class="cite-type-pill">${escHtml(typeLabel)}</span>
      ${entry.year ? `<span class="cite-year-pill">${escHtml(entry.year)}</span>` : ''}
      <span class="cite-pop-key" title="${escHtml(key)}">${escHtml(key)}</span>
      ${pin ? `<button class="mini-btn" style="margin-left:auto;" data-action="close-cite-popover">✕</button>` : ''}
    </div>
    <div class="cite-pop-title">${escHtml(entry.title || key)}</div>
    ${authors ? `<div class="cite-pop-authors">👤 ${escHtml(authors)}</div>` : ''}
    ${
      entry.venue || entry.pages
        ? `<div class="cite-pop-venue">📘 ${escHtml(entry.venue || '')}${entry.pages ? `${entry.venue ? ' · ' : ''}pp. ${escHtml(entry.pages)}` : ''}</div>`
        : ''
    }
    ${entry.abstract ? `<div class="cite-pop-abs">${escHtml(entry.abstract)}</div>` : ''}
    <div class="cite-pop-actions">
      <button class="mini-btn" data-action="copy-cite-cmd" data-cite-key="${escHtml(key)}">📋 复制 \\cite</button>
      <button class="mini-btn" data-action="copy-cite-formatted" data-cite-key="${escHtml(key)}">📝 复制引文</button>
      ${
        extUrl
          ? `<a class="mini-btn" href="${escHtml(extUrl)}" data-action="open-external-url" data-url="${escHtml(extUrl)}" style="text-decoration:none;">🔗 ${entry.doi ? '打开 DOI' : '打开链接'}</a>`
          : ''
      }
    </div>
  `;
  positionCitePopover(anchorEl);
}

function showRefPopover(anchorEl: HTMLElement, label: string, pin = false): void {
  if (citeHideTimer !== null) {
    window.clearTimeout(citeHideTimer);
    citeHideTimer = null;
  }
  citePinned = pin;
  activeCiteKey = `ref:${label}`;
  citePopover.classList.remove('is-missing');
  citePopover.classList.add('is-ref');

  let targetElId = '';
  let targetTitle = label;
  let snippet = '';
  let typeLabel = '交叉引用';
  if (state.paper) {
    for (const sec of state.paper.sections) {
      if (sec.rawHeadingTex && sec.rawHeadingTex.includes(`\\label{${label}}`)) {
        targetElId = `sec-${sec.id}`;
        targetTitle = sec.titleEn;
        typeLabel = '章节引用';
        break;
      }
      for (const blk of sec.blocks) {
        const labels = Array.isArray(blk.meta?.labels) ? (blk.meta.labels as string[]) : [];
        if (labels.includes(label) || (blk.rawTex && blk.rawTex.includes(`\\label{${label}}`))) {
          targetElId = `blk-${blk.id}`;
          targetTitle = sec.titleEn;
          typeLabel =
            blk.type === 'figure'
              ? '图表引用'
              : blk.type === 'table'
                ? '表格引用'
                : blk.type === 'equation'
                  ? '公式引用'
                  : '段落引用';
          snippet = (blk.captionZh || blk.captionEn || blk.zh || blk.en || '').replace(/\s+/g, ' ').slice(0, 140);
          break;
        }
      }
      if (targetElId) break;
    }
  }

  citePopover.innerHTML = `
    <div class="cite-pop-head">
      <span class="cite-type-pill">${escHtml(typeLabel)}</span>
      <span class="cite-pop-key">${escHtml(label)}</span>
      ${pin ? `<button class="mini-btn" style="margin-left:auto;" data-action="close-cite-popover">✕</button>` : ''}
    </div>
    <div class="cite-pop-title">${escHtml(targetTitle)}</div>
    ${snippet ? `<div class="cite-pop-abs">${escHtml(snippet)}</div>` : `<div class="cite-pop-authors">${targetElId ? '点击下方按钮跳转至对应位置。' : '未在当前解析块中定位到该 \\label。'}</div>`}
    <div class="cite-pop-actions">
      ${targetElId ? `<button class="mini-btn" data-action="jump-ref-target" data-el="${escHtml(targetElId)}">↗ 跳至定义处</button>` : ''}
      <button class="mini-btn" data-action="copy-cite-cmd" data-raw-cmd="\\ref{${escHtml(label)}}">📋 复制 \\ref</button>
    </div>
  `;
  positionCitePopover(anchorEl);
}

citePopover.addEventListener('mouseenter', () => {
  if (citeHideTimer !== null) {
    window.clearTimeout(citeHideTimer);
    citeHideTimer = null;
  }
});
citePopover.addEventListener('mouseleave', () => {
  scheduleHideCitePopover(180);
});

document.addEventListener('mouseover', (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;
  const citePill = target.closest<HTMLElement>('.cite-pill');
  if (citePill?.dataset.citeKey) {
    if (citePinned && activeCiteKey === `cite:${citePill.dataset.citeKey}`) return;
    if (citeHoverTimer !== null) window.clearTimeout(citeHoverTimer);
    if (citeHideTimer !== null) window.clearTimeout(citeHideTimer);
    citeHoverTimer = window.setTimeout(() => {
      if (!citePinned) showCitePopover(citePill, citePill.dataset.citeKey!, false);
    }, 90);
    return;
  }
  const refPill = target.closest<HTMLElement>('.ref-pill');
  if (refPill?.dataset.refLabel) {
    if (citePinned && activeCiteKey === `ref:${refPill.dataset.refLabel}`) return;
    if (citeHoverTimer !== null) window.clearTimeout(citeHoverTimer);
    if (citeHideTimer !== null) window.clearTimeout(citeHideTimer);
    citeHoverTimer = window.setTimeout(() => {
      if (!citePinned) showRefPopover(refPill, refPill.dataset.refLabel!, false);
    }, 90);
  }
});

document.addEventListener('mouseout', (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;
  if (target.closest('.cite-pill') || target.closest('.ref-pill')) {
    if (citeHoverTimer !== null) {
      window.clearTimeout(citeHoverTimer);
      citeHoverTimer = null;
    }
    const rel = e.relatedTarget as HTMLElement | null;
    if (rel?.closest('#citePopover')) return;
    scheduleHideCitePopover(220);
  }
});

function closeCompileMenu(): void {
  state.compileMenuOpen = false;
  compileMenu.classList.remove('open');
}

function applyHostContext(ctx?: McpUiHostContext): void {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

async function callTool<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError) {
    const msg = res.content?.find((c) => c.type === 'text')?.text || `Tool ${name} failed`;
    throw new Error(msg);
  }
  return (res?.structuredContent || {}) as T;
}

function getTagDef(tagId: string): TagDef {
  return (
    state.settings.tags.find((t) => t.id === tagId) ||
    state.settings.tags[0] ||
    DEFAULT_TAGS[0]
  );
}

function countOpenProposalHunks(batches: ProposalBatch[]): number {
  let count = 0;
  for (const b of batches) {
    if (b.status !== 'open') continue;
    const v = b.variants.find((x) => x.id === b.activeVariantId) || b.variants[0];
    if (!v) continue;
    for (const h of v.hunks) {
      if (h.status === 'pending') count++;
    }
  }
  return count;
}

function formatGlossaryPromptBlock(paper: PaperDocument): string {
  const globalG = state.settings.globalGlossary;
  const paperG = paper.glossary;
  const allRules = [...(globalG?.rules || []), ...(paperG?.rules || [])];
  const styleParts = [globalG?.styleNotes?.trim() || '', paperG?.styleNotes?.trim() || ''].filter(Boolean);
  const lines: string[] = [];
  if (allRules.length > 0) {
    lines.push('【术语锁（全局 + 本篇，请严格遵守）】');
    for (const r of allRules) {
      lines.push(
        `- ${r.term} -> 推荐：${r.preferred}${r.avoid ? `（禁用：${r.avoid}）` : ''}${r.note ? `；说明：${r.note}` : ''}`,
      );
    }
  }
  if (styleParts.length > 0) {
    lines.push('【写作风格约束（全局 + 本篇）】');
    lines.push(styleParts.join('\n'));
  }
  return lines.length > 0 ? '\n' + lines.join('\n') : '';
}

function mergeBoundSkillRefs(primary?: BoundSkillRef[], fallback?: BoundSkillRef[]): BoundSkillRef[] {
  const out: BoundSkillRef[] = [];
  const seen = new Set<string>();
  for (const s of [...(primary || []), ...(fallback || [])]) {
    if (!s?.name || !s?.skillMdPath) continue;
    const key = normSkillPathKey(s.skillMdPath);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

function getBoundAgentSkills(paper: PaperDocument | null | undefined): BoundSkillRef[] {
  if (!paper || paper.sourceType !== 'latex') return [];
  return mergeBoundSkillRefs(state.settings.skillBindings?.agentSkills, paper.skillBindings?.agentSkills);
}

function getBoundExternalSkills(paper: PaperDocument | null | undefined): BoundSkillRef[] {
  if (!paper || paper.sourceType !== 'latex') return [];
  return mergeBoundSkillRefs(state.settings.skillBindings?.externalSkills, paper.skillBindings?.externalSkills);
}

function getGlobalAgentSkills(): BoundSkillRef[] {
  return mergeBoundSkillRefs(
    state.settings.skillBindings?.agentSkills,
    state.paper?.sourceType === 'latex' ? state.paper.skillBindings?.agentSkills : undefined,
  );
}

function getGlobalExternalSkills(): BoundSkillRef[] {
  return mergeBoundSkillRefs(
    state.settings.skillBindings?.externalSkills,
    state.paper?.sourceType === 'latex' ? state.paper.skillBindings?.externalSkills : undefined,
  );
}

function getBoundAgentSkillTagAttr(paper: PaperDocument): string {
  const skills = getBoundAgentSkills(paper);
  if (skills.length === 0) return '';
  return `required_skills=${skills.map((s) => s.name.trim().replace(/\s+/g, '_')).join(',')}`;
}

function formatBoundAgentSkillsPromptBlock(paper: PaperDocument): string {
  const skills = getBoundAgentSkills(paper);
  if (skills.length === 0) return '';
  const lines = [
    '',
    '【必须先加载并严格遵守以下写作 Skills（Mandatory）】',
    '在生成回答或提交修改提案之前，你必须先使用 read_file 依次读取下列每个 SKILL.md 文件（若本对话尚未读取过），并严格遵循其中的学术写作/润色/结构规范（仍须通过 propose_revisions 提交行内提案，绝不直接覆盖磁盘 .tex 文件）：',
    ...skills.map((s) => `- ${s.name} (${s.skillMdPath})`),
  ];
  return lines.join('\n');
}

function renderBoundAgentSkillsHint(paper: PaperDocument | null | undefined): string {
  const skills = getBoundAgentSkills(paper);
  if (skills.length === 0) return '';
  return `
    <div class="notice-banner notice-row notice-info" style="margin-bottom:10px;padding:7px 10px;font-size:12px;">
      <div style="min-width:0;flex:1;">
        🧩 本次请求将强制要求主 Agent 先读取并遵守：${skills.map((s) => `<code>${escHtml(s.name)}</code>`).join('、')}
      </div>
      <button class="mini-btn" data-action="open-skills">调整 Skills</button>
    </div>
  `;
}

function applyBodyClasses(): void {
  document.documentElement.style.setProperty('--font-size', `${state.fontSizePx}px`);
  const showSubbar =
    state.workspaceMode === 'write' &&
    state.tab === 'reader' &&
    Boolean(state.paper) &&
    isWritePaper(state.paper);
  const wideDiff = showSubbar && state.diffMode === 'side_by_side' && state.viewMode === 'bilingual';
  document.body.classList.toggle('has-subbar', showSubbar);
  document.body.classList.toggle('wide-diff', wideDiff);
  document.body.classList.toggle('toc-hidden', !state.tocOpen || state.tab !== 'reader' || !state.paper);
  document.body.classList.toggle('drawer-open', state.drawerOpen && Boolean(state.paper));
  document.body.classList.remove('mode-zh', 'mode-en');
  if (state.diffMode === 'off') {
    if (state.viewMode === 'zh') document.body.classList.add('mode-zh');
    if (state.viewMode === 'en') document.body.classList.add('mode-en');
  }
}

async function loadBootstrap(): Promise<void> {
  try {
    const res = await callTool<{ library: PaperSummary[]; settings: ReaderSettings }>('app_get_bootstrap');
    state.library = res.library || [];
    if (res.settings) {
      state.settings = res.settings;
      state.viewMode = res.settings.defaultViewMode || 'bilingual';
      state.backgroundAsk = Boolean(res.settings.defaultBackgroundAsk);
      state.fontSizePx = res.settings.fontSizePx || 15;
    }
    if (!state.activePaperId && state.library.length > 0) {
      const modeMatches = getPapersForMode(state.workspaceMode);
      const initial = modeMatches[0] || state.library[0];
      await openPaper(initial.paperId, false);
    } else if (state.activePaperId) {
      await openPaper(state.activePaperId, false);
    }
  } catch (err) {
    showToast('加载书库失败: ' + (err instanceof Error ? err.message : String(err)));
  }
  render();
}

async function loadVersionsForActivePaper(): Promise<void> {
  if (!state.activePaperId) return;
  const reqPaperId = state.activePaperId;
  const reqGen = activePaperSessionGen;
  try {
    const res = await callTool<{ versions: VersionRef[]; isGitRepo: boolean }>('app_list_versions', {
      paper_id: reqPaperId,
    });
    if (state.activePaperId !== reqPaperId || activePaperSessionGen !== reqGen) return;
    state.versions = res.versions || [];
    state.isGitRepo = Boolean(res.isGitRepo);
    if (!state.baseRef || !state.versions.some((v) => v.id === state.baseRef)) {
      const firstHist = state.versions.find((v) => v.id !== 'working');
      state.baseRef = firstHist?.id || '';
    }
    if (!state.versions.some((v) => v.id === state.targetRef)) {
      state.targetRef = 'working';
      state.historicalTargetDoc = null;
    }
    render();
  } catch {
    // ignore
  }
}

async function refreshDiffOrHistoricalView(): Promise<void> {
  if (!state.paper) return;
  const paperId = state.paper.paperId;
  const reqGen = activePaperSessionGen;

  if (state.diffMode !== 'off') {
    if (!state.baseRef) {
      const firstHist = state.versions.find((v) => v.id !== 'working');
      if (!firstHist) {
        state.diffMode = 'off';
        state.diffPairs = [];
        state.diffStats = null;
        showToast('请先点击「🏷 存版号」创建至少一个版本基线后再开启版本对比');
        render();
        return;
      }
      state.baseRef = firstHist.id;
    }
    state.loadingDiff = true;
    render();
    try {
      const res = await callTool<{
        pairs: DiffBlockPair[];
        stats: { modified: number; added: number; removed: number; unchanged: number };
      }>('app_compare_versions', {
        paper_id: paperId,
        base_ref: state.baseRef,
        target_ref: state.targetRef || 'working',
      });
      if (state.activePaperId !== paperId || activePaperSessionGen !== reqGen) return;
      state.diffPairs = res.pairs || [];
      state.diffStats = res.stats || null;
      state.historicalTargetDoc = null;
    } catch (err) {
      if (state.activePaperId !== paperId || activePaperSessionGen !== reqGen) return;
      showToast('版本对比失败: ' + (err instanceof Error ? err.message : String(err)));
      state.diffMode = 'off';
      state.diffPairs = [];
      state.diffStats = null;
    } finally {
      if (state.activePaperId === paperId && activePaperSessionGen === reqGen) {
        state.loadingDiff = false;
        render();
      }
    }
    return;
  }

  // diffMode === 'off'
  state.diffPairs = [];
  state.diffStats = null;
  if (state.targetRef && state.targetRef !== 'working') {
    state.loadingDiff = true;
    render();
    try {
      const res = await callTool<{ paper: PaperDocument }>('app_get_version_doc', {
        paper_id: paperId,
        ref_id: state.targetRef,
      });
      if (state.activePaperId !== paperId || activePaperSessionGen !== reqGen) return;
      state.historicalTargetDoc = res.paper || null;
    } catch (err) {
      if (state.activePaperId !== paperId || activePaperSessionGen !== reqGen) return;
      showToast('读取历史版本失败: ' + (err instanceof Error ? err.message : String(err)));
      state.targetRef = 'working';
      state.historicalTargetDoc = null;
    } finally {
      if (state.activePaperId === paperId && activePaperSessionGen === reqGen) {
        state.loadingDiff = false;
        render();
      }
    }
  } else {
    state.historicalTargetDoc = null;
    render();
  }
}

async function openPaper(paperId: string, switchToReader = true): Promise<void> {
  closeCompileMenu();
  const reqGen = ++activePaperSessionGen;
  clearTexEditorState();
  const res = await callTool<{
    paper: PaperDocument;
    notes: NoteRecord[];
    reports: ReportRecord[];
    proposals?: ProposalBatch[];
    editHistory?: { undoCount: number; redoCount: number; recentUndo: UndoSummaryItem[] };
    reviews?: { runs: ReviewRunRecord[]; items: ReviewItem[]; paperReviewJobs: PaperReviewAiJob[] };
    compileState?: CompileJobState | null;
    paperRev: number;
    notesRev: number;
    proposalsRev?: number;
    historyRev?: number;
    reviewsRev?: number;
  }>('app_get_paper', { paper_id: paperId });
  if (reqGen !== activePaperSessionGen) return;

  const mode: WorkspaceMode = res.paper.sourceType === 'latex' ? 'write' : 'read';
  state.workspaceMode = mode;
  if (mode === 'write') state.lastWritePaperId = paperId;
  else state.lastReadPaperId = paperId;
  if (mode === 'read') state.drawerTab = 'notes';

  state.activePaperId = paperId;
  state.paper = res.paper;
  state.notes = res.notes || [];
  state.reports = res.reports || [];
  state.proposals = res.proposals || [];
  state.reviews = res.reviews || { runs: [], items: [], paperReviewJobs: [] };
  state.undoCount = res.editHistory?.undoCount || 0;
  state.redoCount = res.editHistory?.redoCount || 0;
  state.recentUndo = res.editHistory?.recentUndo || [];
  state.compileState = res.compileState || null;
  state.paperRev = res.paperRev || 1;
  state.notesRev = res.notesRev || 1;
  state.proposalsRev = res.proposalsRev || 0;
  state.historyRev = res.historyRev || 0;
  state.reviewsRev = res.reviewsRev || 0;
  state.appendTargetNoteId = null;
  state.diffMode = 'off';
  state.targetRef = 'working';
  state.baseRef = '';
  state.historicalTargetDoc = null;
  state.diffPairs = [];
  state.diffStats = null;
  state.focusChapterFile = null;
  clearTexEditorState();
  state.activeProposalCycleIdx = -1;
  state.lintIssues = [];
  state.collapsedReviewIds.clear();
  if (switchToReader) state.tab = 'reader';
  render();
  void preloadVisibleFigures();
  if (mode === 'write') {
    void loadVersionsForActivePaper();
  } else {
    state.versions = [];
    state.isGitRepo = false;
  }
}

async function loadLlmProfilesAndTemplates(): Promise<void> {
  const res = await callTool<{
    profiles: LlmProfilePublic[];
    codeReviewerSynced: boolean;
    codeReviewerConfigPath: string | null;
    venues: string[];
    templates: ReviewTemplate[];
    settings?: ReaderSettings;
  }>('app_list_llm_profiles');
  state.llmProfiles = res.profiles || [];
  state.codeReviewerSynced = Boolean(res.codeReviewerSynced);
  state.codeReviewerConfigPath = res.codeReviewerConfigPath || null;
  state.venues = res.venues || [];
  state.reviewTemplates = res.templates || [];
  if (res.settings) state.settings = res.settings;
  state.llmProfilesLoaded = true;
}

async function preloadVisibleFigures(): Promise<void> {
  const doc = state.historicalTargetDoc || state.paper;
  if (!doc) return;
  const paperId = doc.paperId;
  for (const sec of doc.sections) {
    for (const blk of sec.blocks) {
      if (blk.type === 'figure' && blk.figureFile) {
        const key = `${paperId}:${blk.figureFile}`;
        if (state.figureCache[key] || state.loadingFigures.has(key)) continue;
        state.loadingFigures.add(key);
        callTool<{ dataUrl: string }>('app_get_figure', { paper_id: paperId, image_file: blk.figureFile })
          .then((res) => {
            if (res.dataUrl) {
              state.figureCache[key] = res.dataUrl;
              const imgEl = document.querySelector<HTMLImageElement>(
                `img[data-fig-key="${CSS.escape(key)}"]`,
              );
              if (imgEl) imgEl.src = res.dataUrl;
            }
          })
          .catch(() => {})
          .finally(() => {
            state.loadingFigures.delete(key);
          });
      }
    }
  }
}

async function sendToAgent(text: string): Promise<boolean> {
  if (!state.canSendMessage) {
    showToast('当前是从左侧全局栏打开（未绑定对话）；如需直连 Agent 对话，请从聊天窗口侧边栏「+」打开 Paper Reader，或在「⚙ API」使用外部 API');
    return false;
  }
  const params: Record<string, unknown> = {
    role: 'user',
    content: [{ type: 'text', text }],
  };
  if (state.backgroundAsk) {
    params._meta = {
      'com.google.antigravity/message': { target: 'new' },
    };
  }
  await app.sendMessage(params as Parameters<typeof app.sendMessage>[0]);
  state.pendingActivityUntil = Date.now() + 90_000;
  return true;
}

function buildSingleNotePrompt(paper: PaperDocument, note: NoteRecord, followUpText?: string): string {
  const tag = getTagDef(note.tagId);
  const reqSkillsAttr = getBoundAgentSkillTagAttr(paper);
  const lines: string[] = [
    `[paper-reader-ask: paper_id=${paper.paperId} note_id=${note.id}${reqSkillsAttr ? ` ${reqSkillsAttr}` : ''}]`,
    `论文：${paper.titleEn}${paper.titleZh ? ` (${paper.titleZh})` : ''}`,
    `位置：${note.sectionLabel || '正文'} | 标签：${tag.label}`,
  ];
  const skillsBlock = formatBoundAgentSkillsPromptBlock(paper);
  if (skillsBlock) lines.push(skillsBlock);
  if (note.highlights.length > 0) {
    lines.push('关联原文：');
    note.highlights.forEach((h, i) => {
      lines.push(`${i + 1}. [${h.sectionLabel || '正文'}] "${h.quote}"`);
    });
  }
  if (note.comment.trim()) {
    lines.push(`我的笔记/疑问：${note.comment.trim()}`);
  }
  if (followUpText && followUpText.trim()) {
    lines.push(`最新追问：${followUpText.trim()}`);
  } else if (!note.comment.trim()) {
    lines.push('请结合上下文帮我解释这段内容的核心含义与潜在疑问。');
  }
  const glossaryBlock = formatGlossaryPromptBlock(paper);
  if (glossaryBlock) lines.push(glossaryBlock);
  lines.push(
    '',
    `请在回复我之后，立即调用 reply_to_note(paper_id="${paper.paperId}", note_id="${note.id}", reply_markdown=...) 将你的回答同步回填到页面对应笔记下方。`,
  );
  return lines.join('\n');
}

function buildRevisionProposalPrompt(params: {
  paper: PaperDocument;
  note?: NoteRecord;
  blockId?: string;
  sectionId?: string;
  chapterFile?: string;
  instruction: string;
  variants?: number;
  existingBatchId?: string;
  existingHunkId?: string;
  isEmptySection?: boolean;
  autoApply?: boolean;
}): string {
  const {
    paper,
    note,
    blockId,
    sectionId,
    chapterFile,
    instruction,
    variants = 1,
    existingBatchId,
    existingHunkId,
    isEmptySection,
    autoApply,
  } = params;
  const reqSkillsAttr = getBoundAgentSkillTagAttr(paper);
  const tagParts = [`[paper-reader-revise: paper_id=${paper.paperId}`];
  if (note) tagParts.push(`note_id=${note.id}`);
  if (blockId) tagParts.push(`block_id=${blockId}`);
  if (sectionId) tagParts.push(`section_id=${sectionId}`);
  if (chapterFile) tagParts.push(`chapter_file=${chapterFile}`);
  if (existingBatchId) tagParts.push(`batch_id=${existingBatchId}`);
  if (existingHunkId) tagParts.push(`hunk_id=${existingHunkId}`);
  if (autoApply) tagParts.push('auto_apply=1');
  if (reqSkillsAttr) tagParts.push(reqSkillsAttr);
  tagParts.push(`variants=${variants}]`);

  const lines: string[] = [
    tagParts.join(' '),
    `论文：${paper.titleEn}${paper.sourceType === 'latex' ? ' (LaTeX 工程)' : ''}`,
  ];
  const skillsBlock = formatBoundAgentSkillsPromptBlock(paper);
  if (skillsBlock) lines.push(skillsBlock);
  if (chapterFile) lines.push(`目标章节文件：${chapterFile}`);
  if (sectionId) lines.push(`目标章节 section_id：${sectionId}`);
  if (blockId) lines.push(`目标段落 block_id：${blockId}`);
  if (note?.highlights?.length) {
    lines.push('关联高亮原文：');
    note.highlights.forEach((h, i) => lines.push(`${i + 1}. [block=${h.blockId}] "${h.quote}"`));
  }
  lines.push(`修改要求：${instruction.trim() || '请润色并提升学术表达严谨度'}`);
  if (variants > 1) {
    lines.push(`请生成 ${variants} 份不同风格/取向的候选修改方案（variants 数组包含 ${variants} 个选项）。`);
  }
  const glossaryBlock = formatGlossaryPromptBlock(paper);
  if (glossaryBlock) lines.push(glossaryBlock);
  lines.push(
    '',
    autoApply
      ? `请先按需调用 get_paper_context(paper_id="${paper.paperId}", ...) 读取完整原始 LaTeX 上下文，然后直接调用 propose_revisions(paper_id="${paper.paperId}",${note ? ` note_id="${note.id}",` : ''} auto_apply=true, ...) 直接写入 .tex 并同步中文（跳过内联确认卡片，保留 Ctrl+Z 撤销）。`
      : `请先按需调用 get_paper_context(paper_id="${paper.paperId}", ...) 读取完整原始 LaTeX 上下文，然后直接调用 propose_revisions(paper_id="${paper.paperId}",${note ? ` note_id="${note.id}",` : ''} ...) 提交结构化修改提案（不要直接覆盖写盘）。`,
    ...(isEmptySection && sectionId
      ? [`该章节目前为空，请在 hunk 中设置 operation="insert_in_section" 与 section_id="${sectionId}" 插入新起草段落。`]
      : []),
    `注意：每个 hunk 必须提供完整的 proposed_tex，并同步提供准确自然的中文译文 proposed_zh（务必原样保留 \\cite{...}、\\ref{...}、\\eqref{...} 与 $...$ 公式，以便中文侧也能渲染文献引用卡片）；如修改涉及跨段/跨章术语或表述一致性，请一并附带 role="ripple" 的关联 hunk。`,
  );
  return lines.join('\n');
}

async function askAgentForNote(noteId: string, followUpText?: string): Promise<void> {
  if (!state.paper) return;
  const note = state.notes.find((n) => n.id === noteId);
  if (!note) return;

  const trimmedFollow = followUpText?.trim();
  const prevStatus = note.status;
  const prevLen = note.messages.length;
  const now = new Date().toISOString();

  if (trimmedFollow) {
    note.messages.push({
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      source: 'user',
      content: trimmedFollow,
      createdAt: now,
    });
  } else if (note.messages.length === 0 && note.comment.trim()) {
    note.messages.push({
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      source: 'user',
      content: note.comment.trim(),
      createdAt: now,
    });
  }

  note.status = 'pending_agent';
  note.updatedAt = now;
  render();

  try {
    const prompt = buildSingleNotePrompt(state.paper, note, trimmedFollow);
    const sent = await sendToAgent(prompt);
    if (!sent) {
      note.status = prevStatus;
      note.messages.length = prevLen;
      render();
      return;
    }
    const res = await callTool<{ notesRev: number; notes: NoteRecord[] }>('app_save_note', {
      paper_id: state.paper.paperId,
      note,
    });
    state.notesRev = res.notesRev;
    showToast(state.backgroundAsk ? '已发往后台新对话，回答将自动回填' : '已发给当前 Agent，回答后将自动回填到页面');
  } catch (err) {
    note.status = prevStatus;
    note.messages.length = prevLen;
    render();
    showToast('发送失败: ' + (err instanceof Error ? err.message : String(err)));
  }
}

function isAutoClearAnsweredEnabled(): boolean {
  return state.workspaceMode === 'write' ? state.autoClearAnsweredWrite : state.autoClearAnsweredRead;
}

function getBatchDraftTargets(): NoteRecord[] {
  return state.notes.filter((n) => {
    if (n.status !== 'draft') return false;
    if (state.filterTag !== 'all' && n.tagId !== state.filterTag) return false;
    return n.comment.trim().length > 0 || n.highlights.length > 0;
  });
}

async function clearAnsweredNotesAfterBatchSend(): Promise<number> {
  if (!state.paper || !isAutoClearAnsweredEnabled()) return 0;
  const answeredIds = state.notes.filter((n) => n.status === 'answered').map((n) => n.id);
  if (answeredIds.length === 0) return 0;
  if (state.appendTargetNoteId && answeredIds.includes(state.appendTargetNoteId)) {
    state.appendTargetNoteId = null;
  }
  const res = await callTool<{ notesRev: number; notes: NoteRecord[]; deletedIds: string[] }>('app_delete_notes', {
    paper_id: state.paper.paperId,
    note_ids: answeredIds,
  });
  state.notesRev = res.notesRev;
  state.notes = res.notes || [];
  return (res.deletedIds || []).length;
}

async function askAgentReviseFromNote(noteId: string, variants = 1): Promise<void> {
  if (!state.paper) return;
  const note = state.notes.find((n) => n.id === noteId);
  if (!note) return;
  const prevStatus = note.status;
  const prevLen = note.messages.length;
  const now = new Date().toISOString();

  if (note.messages.length === 0 && note.comment.trim()) {
    note.messages.push({
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      source: 'user',
      content: note.comment.trim(),
      createdAt: now,
    });
  }
  note.status = 'pending_agent';
  note.updatedAt = now;
  render();

  try {
    const blockId = note.highlights[0]?.blockId || (note.targetKind === 'block' || note.targetKind === 'figure' ? note.targetId : undefined);
    const prompt = buildRevisionProposalPrompt({
      paper: state.paper,
      note,
      blockId,
      sectionId: note.sectionId || undefined,
      instruction: note.comment.trim() || '请针对标注位置提出学术改写修改提案',
      variants,
    });
    const ok = await sendToAgent(prompt);
    if (!ok) {
      note.status = prevStatus;
      note.messages.length = prevLen;
      render();
      return;
    }
    const res = await callTool<{ notesRev: number; notes: NoteRecord[] }>('app_save_note', {
      paper_id: state.paper.paperId,
      note,
    });
    state.notesRev = res.notesRev;
    showToast(`已请求 Agent 生成 ${variants} 份修改提案，接受写回后将自动清除此批注`);
  } catch (err) {
    note.status = prevStatus;
    note.messages.length = prevLen;
    render();
    showToast('发送失败: ' + (err instanceof Error ? err.message : String(err)));
  }
}

async function askAgentBatchUnanswered(): Promise<void> {
  if (!state.paper) return;
  const targets = getBatchDraftTargets();
  if (targets.length === 0) {
    showToast('当前没有待发送的新批注（等待中与已答记录不会重复发送）');
    return;
  }

  const now = new Date().toISOString();
  const isWrite = state.workspaceMode === 'write' && state.paper.sourceType === 'latex';
  const reqSkillsAttr = getBoundAgentSkillTagAttr(state.paper);
  const skillsBlock = formatBoundAgentSkillsPromptBlock(state.paper);
  const glossaryBlock = isWrite ? formatGlossaryPromptBlock(state.paper) : '';
  const lines = [
    `[paper-reader-ask-batch: paper_id=${state.paper.paperId} count=${targets.length} mode=${isWrite ? 'write' : 'read'}${reqSkillsAttr ? ` ${reqSkillsAttr}` : ''}]`,
    `论文：${state.paper.titleEn}`,
    ...(skillsBlock ? [skillsBlock] : []),
    ...(glossaryBlock ? [glossaryBlock] : []),
    `以下共有 ${targets.length} 条新批注/疑问，请逐条处理并调用 reply_to_notes_batch(paper_id="${state.paper.paperId}", replies=[...]) 将每条回答写回对应卡片：`,
    ...(isWrite
      ? [`提示：如其中有明确要求修改正文的条目（尤其是「待修改」），可直接同时调用 propose_revisions(paper_id="${state.paper.paperId}", note_ids=[...], ...) 提交内联修改提案（每个 hunk 可填对应的 note_id，不要直接覆盖 .tex）。`]
      : []),
    '',
  ];

  targets.forEach((n, idx) => {
    const tag = getTagDef(n.tagId);
    const blockId = n.highlights[0]?.blockId || (n.targetKind === 'block' || n.targetKind === 'figure' ? n.targetId : '');
    lines.push(
      `${idx + 1}. note_id="${n.id}" [${tag.label}] [${n.sectionLabel || '正文'}]${n.sectionId ? ` section_id="${n.sectionId}"` : ''}${blockId ? ` block_id="${blockId}"` : ''}`,
    );
    if (n.highlights.length > 0) {
      lines.push(`   引文：${n.highlights.map((h) => `"${h.quote}"`).join(' ; ')}`);
    }
    lines.push(`   问题/批注：${n.comment.trim() || '请解释这段内容'}`);
  });

  const sent = await sendToAgent(lines.join('\n'));
  if (!sent) return;

  for (const n of targets) {
    n.status = 'pending_agent';
    n.updatedAt = now;
    if (n.messages.length === 0 && n.comment.trim()) {
      n.messages.push({
        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'user',
        source: 'user',
        content: n.comment.trim(),
        createdAt: now,
      });
    }
  }
  const saved = await callTool<{ notesRev: number; notes: NoteRecord[] }>('app_save_notes_batch', {
    paper_id: state.paper.paperId,
    notes: targets,
  });
  state.notesRev = saved.notesRev;
  state.notes = saved.notes || state.notes;
  const clearedCount = await clearAnsweredNotesAfterBatchSend();
  render();
  showToast(
    `已一次性发送 ${targets.length} 条新疑问给 Agent${clearedCount > 0 ? `（并已自动清除 ${clearedCount} 条上一轮已答记录）` : ''}`,
  );
}

async function askAgentBatchRevise(): Promise<void> {
  if (!state.paper) return;
  const targets = getBatchDraftTargets();
  if (targets.length === 0) {
    showToast('当前没有待修改的新批注（等待中与已答记录不会重复发送）');
    return;
  }

  const now = new Date().toISOString();
  const noteIds = targets.map((n) => n.id);
  const reqSkillsAttr = getBoundAgentSkillTagAttr(state.paper);
  const skillsBlock = formatBoundAgentSkillsPromptBlock(state.paper);
  const glossaryBlock = formatGlossaryPromptBlock(state.paper);
  const lines = [
    `[paper-reader-revise-batch: paper_id=${state.paper.paperId} note_ids=${noteIds.join(',')}${reqSkillsAttr ? ` ${reqSkillsAttr}` : ''} variants=1]`,
    `论文：${state.paper.titleEn} (LaTeX 工程)`,
    ...(skillsBlock ? [skillsBlock] : []),
    ...(glossaryBlock ? [glossaryBlock] : []),
    `请根据以下 ${targets.length} 条新批注，先按需调用 get_paper_context(paper_id="${state.paper.paperId}", include_raw_tex=true, ...) 读取完整原始 LaTeX，再调用 propose_revisions(paper_id="${state.paper.paperId}", note_ids=${JSON.stringify(noteIds)}, ...) 一次性提交结构化内联修改提案（不要直接覆盖 .tex 写盘）：`,
    `- 每个 hunk 请尽可能填写对应的 note_id，并务必提供完整的 proposed_tex 与同步中文译文 proposed_zh（原样保留 \\cite{...}、\\ref{...}、\\eqref{...} 与 $...$ 公式）。`,
    `- 若某条批注只是纯疑问且无需改文，请另外调用 reply_to_notes_batch(paper_id="${state.paper.paperId}", replies=[...]) 回复。`,
    '',
  ];

  targets.forEach((n, idx) => {
    const tag = getTagDef(n.tagId);
    const blockId = n.highlights[0]?.blockId || (n.targetKind === 'block' || n.targetKind === 'figure' ? n.targetId : '');
    lines.push(
      `${idx + 1}. note_id="${n.id}" [${tag.label}] [${n.sectionLabel || '正文'}]${n.sectionId ? ` section_id="${n.sectionId}"` : ''}${blockId ? ` block_id="${blockId}"` : ''}`,
    );
    if (n.highlights.length > 0) {
      lines.push(`   引文：${n.highlights.map((h) => `"${h.quote}"`).join(' ; ')}`);
    }
    lines.push(`   修改要求：${n.comment.trim() || '请润色并提升学术表达严谨度'}`);
  });

  const sent = await sendToAgent(lines.join('\n'));
  if (!sent) return;

  for (const n of targets) {
    n.status = 'pending_agent';
    n.updatedAt = now;
    if (n.messages.length === 0 && n.comment.trim()) {
      n.messages.push({
        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'user',
        source: 'user',
        content: n.comment.trim(),
        createdAt: now,
      });
    }
  }
  const saved = await callTool<{ notesRev: number; notes: NoteRecord[] }>('app_save_notes_batch', {
    paper_id: state.paper.paperId,
    notes: targets,
  });
  state.notesRev = saved.notesRev;
  state.notes = saved.notes || state.notes;
  const clearedCount = await clearAnsweredNotesAfterBatchSend();
  render();
  showToast(
    `已一次性发送 ${targets.length} 条批注生成修改提案${clearedCount > 0 ? `（并已自动清除 ${clearedCount} 条上一轮已答记录）` : ''}`,
  );
}

async function requestTranslation(scope: { sectionId?: string; blockIds?: string[]; label: string; force?: boolean }): Promise<void> {
  if (!state.paper) return;
  const engine = state.settings.translationEngine || 'agent_flash';
  const isForce = Boolean(scope.force || (scope.blockIds && scope.blockIds.length > 0));

  if (engine === 'external_api') {
    if (state.translatingExternal) {
      showToast('正在执行外部轻量 API 翻译，请稍候...');
      return;
    }
    const reqPaperId = state.paper.paperId;
    const reqGen = activePaperSessionGen;
    state.translatingExternal = true;
    state.pendingActivityUntil = Date.now() + 90_000;
    showToast(`⚡ 正在通过外部轻量 API ${isForce ? '重译' : '翻译'}「${scope.label}」...`);
    try {
      const res = await callTool<{
        translatedCount: number;
        failedChunks: number;
        model: string;
        paper?: PaperDocument;
        paperRev?: number;
      }>('app_run_external_translate', {
        paper_id: reqPaperId,
        section_id: scope.sectionId || undefined,
        block_ids: scope.blockIds?.length ? scope.blockIds : undefined,
        only_untranslated_or_stale: scope.force ? false : !(scope.blockIds && scope.blockIds.length > 0),
      });
      if (state.activePaperId === reqPaperId && activePaperSessionGen === reqGen) {
        if (res.paper) state.paper = res.paper;
        if (typeof res.paperRev === 'number') state.paperRev = res.paperRev;
        render();
      }
      showToast(
        `✅ 外部翻译完成（更新 ${res.translatedCount} 处 · ${res.model}）${res.failedChunks ? `，${res.failedChunks} 块失败` : ''}`,
      );
    } catch (err) {
      showToast('外部翻译失败: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      state.translatingExternal = false;
    }
    return;
  }

  const parts = [`[paper-reader-translate: paper_id=${state.paper.paperId} engine=${engine}`];
  if (scope.sectionId) parts.push(`section_id=${scope.sectionId}`);
  if (scope.blockIds && scope.blockIds.length) parts.push(`block_ids=${scope.blockIds.join(',')}`);
  if (isForce) parts.push('force=1');
  parts.push(']');

  const actionVerb = isForce ? '重新翻译并覆盖' : '翻译';
  const msg = [
    parts.join(' '),
    engine === 'agent_flash'
      ? `请按 paper-reader 规则优先派发轻量 Flash 子智能体${actionVerb}《${state.paper.titleEn}》中的「${scope.label}」（自动跳过公式块、代码块与 skipTranslation=true 的非正文块；务必原样保留 \\cite{...}、\\ref{...}、\\eqref{...} 与 $...$ 公式），并调用 update_translations(paper_id="${state.paper.paperId}", ...) 回填中文对照。`
      : `请帮我${actionVerb}论文《${state.paper.titleEn}》中的「${scope.label}」（自动跳过公式块、代码块与 skipTranslation=true 的非正文块；务必原样保留 \\cite{...}、\\ref{...}、\\eqref{...} 与 $...$ 公式），并调用 update_translations(paper_id="${state.paper.paperId}", ...) 将中文翻译写入对应位置。`,
  ].join('\n');

  const ok = await sendToAgent(msg);
  if (ok) showToast(`已请求${isForce ? '重译' : '翻译'}「${scope.label}」（${engine === 'agent_flash' ? 'Flash 轻量通道' : '主对话通道'}），完成后自动更新中文`);
}

async function requestSynthesisReport(kind: 'review' | 'reading_notes'): Promise<void> {
  if (!state.paper) return;
  closeSynthModal();
  const label = kind === 'review' ? '完整同行审稿意见（Peer Review）' : '结构化精读笔记总结';
  const reqSkillsAttr = getBoundAgentSkillTagAttr(state.paper);
  const skillsBlock = formatBoundAgentSkillsPromptBlock(state.paper);
  const msg = [
    `[paper-reader-report: paper_id=${state.paper.paperId} kind=${kind}${reqSkillsAttr ? ` ${reqSkillsAttr}` : ''}]`,
    ...(skillsBlock ? [skillsBlock] : []),
    `请调用 list_paper_notes(paper_id="${state.paper.paperId}") 和 get_paper_context(paper_id="${state.paper.paperId}") 读取我的全部高亮、笔记和已有问答记录，为《${state.paper.titleEn}》生成一份「${label}」。`,
    `生成后请立即调用 save_paper_report(paper_id="${state.paper.paperId}", kind="${kind}", title=..., content_markdown=...) 将报告持久化保存到「总结与审稿意见」标签页。`,
  ].join('\n');

  const ok = await sendToAgent(msg);
  if (ok) showToast(`已请求生成${kind === 'review' ? '审稿意见' : '精读笔记'}，完成后可在「总结与意见」查看`);
}

function scheduleSaveNote(note: NoteRecord): void {
  if (!state.paper) return;
  const paperId = state.paper.paperId;
  const existingTimer = saveTimers.get(note.id);
  if (existingTimer) window.clearTimeout(existingTimer);
  const t = window.setTimeout(async () => {
    saveTimers.delete(note.id);
    try {
      const res = await callTool<{ notesRev: number }>('app_save_note', {
        paper_id: paperId,
        note,
      });
      state.notesRev = res.notesRev;
    } catch (err) {
      showToast('保存笔记失败: ' + (err instanceof Error ? err.message : String(err)));
    }
  }, 320);
  saveTimers.set(note.id, t);
}

async function saveNoteImmediate(note: NoteRecord): Promise<void> {
  if (!state.paper) return;
  const existingTimer = saveTimers.get(note.id);
  if (existingTimer) {
    window.clearTimeout(existingTimer);
    saveTimers.delete(note.id);
  }
  const res = await callTool<{ notesRev: number; notes: NoteRecord[] }>('app_save_note', {
    paper_id: state.paper.paperId,
    note,
  });
  state.notesRev = res.notesRev;
  if (res.notes) state.notes = res.notes;
}

async function createDirectNote(
  targetKind: NoteRecord['targetKind'],
  targetId: string,
  sectionId: string,
  sectionLabel: string,
  defaultTagId?: string,
): Promise<void> {
  if (!state.paper) return;
  const now = new Date().toISOString();
  const tagId =
    (defaultTagId && state.settings.tags.some((t) => t.id === defaultTagId) && defaultTagId) ||
    state.settings.tags.find((t) => t.id === 'question')?.id ||
    state.settings.tags[0].id;

  const note: NoteRecord = {
    id: `n_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: targetKind === 'general' ? 'general' : 'section',
    targetKind,
    targetId,
    sectionId,
    sectionLabel,
    tagId,
    highlights: [],
    comment: '',
    messages: [],
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  };
  state.notes.unshift(note);
  state.drawerOpen = true;
  state.drawerTab = 'notes';
  state.activeNoteId = note.id;
  state.filterTag = 'all';
  state.filterStatus = 'all';
  render();
  await saveNoteImmediate(note);
  focusNoteTextarea(note.id);
}

function focusNoteTextarea(noteId: string): void {
  window.setTimeout(() => {
    const card = document.querySelector<HTMLElement>(
      `.notes-drawer .note-card[data-note-id="${CSS.escape(noteId)}"]`,
    );
    card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const ta = card?.querySelector<HTMLTextAreaElement>('textarea.note-textarea');
    ta?.focus();
  }, 30);
}

// =========================================================================
// Highlight Anchoring & Restoration
// =========================================================================

function getOffsetWithinScope(scopeEl: Element, container: Node, offset: number): number {
  const r = document.createRange();
  r.selectNodeContents(scopeEl);
  r.setEnd(container, offset);
  return r.toString().length;
}

function findSectionInfoForBlock(blockId: string): { sectionId: string; sectionLabel: string; isFigure: boolean } {
  if (!state.paper) return { sectionId: '', sectionLabel: '正文', isFigure: false };
  if (blockId === 'abstract') return { sectionId: 'abstract', sectionLabel: 'Abstract / 摘要', isFigure: false };
  for (const sec of state.paper.sections) {
    for (const blk of sec.blocks) {
      if (blk.id === blockId) {
        return {
          sectionId: sec.id,
          sectionLabel: sec.titleEn || sec.id,
          isFigure: blk.type === 'figure',
        };
      }
    }
  }
  return { sectionId: '', sectionLabel: '正文', isFigure: false };
}

function extractAnchorFromRange(range: Range): HighlightAnchor | null {
  const raw = range.toString();
  const quote = raw.trim();
  if (!quote) return null;

  const startEl = range.startContainer.nodeType === 1 ? (range.startContainer as Element) : range.startContainer.parentElement;
  const endEl = range.endContainer.nodeType === 1 ? (range.endContainer as Element) : range.endContainer.parentElement;
  const startScope = startEl?.closest('[data-hl-block][data-hl-lang]');
  const endScope = endEl?.closest('[data-hl-block][data-hl-lang]');
  if (!startScope || startScope !== endScope) {
    return null;
  }

  const blockId = startScope.getAttribute('data-hl-block') || '';
  const lang = (startScope.getAttribute('data-hl-lang') || 'en') as HighlightAnchor['lang'];
  const fullText = startScope.textContent || '';
  const startPos = getOffsetWithinScope(startScope, range.startContainer, range.startOffset);
  const lead = raw.length - raw.trimStart().length;
  const qStart = startPos + lead;
  const qEnd = qStart + quote.length;

  const info = findSectionInfoForBlock(blockId);
  return {
    hlId: `hl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    blockId,
    lang,
    prefix: fullText.slice(Math.max(0, qStart - 24), qStart),
    quote,
    suffix: fullText.slice(qEnd, Math.min(fullText.length, qEnd + 24)),
    sectionId: info.sectionId,
    sectionLabel: info.sectionLabel,
  };
}

function wrapScopeOffsets(
  scopeEl: Element,
  startChar: number,
  endChar: number,
  hlId: string,
  noteId: string,
  color: TagColor,
): void {
  const walker = document.createTreeWalker(scopeEl, NodeFilter.SHOW_TEXT);
  const segments: { node: Text; start: number; end: number }[] = [];
  let pos = 0;
  let curr = walker.nextNode() as Text | null;
  while (curr) {
    const len = curr.nodeValue?.length || 0;
    const nodeStart = pos;
    const nodeEnd = pos + len;
    if (nodeEnd > startChar && nodeStart < endChar) {
      segments.push({
        node: curr,
        start: Math.max(0, startChar - nodeStart),
        end: Math.min(len, endChar - nodeStart),
      });
    }
    pos = nodeEnd;
    if (pos >= endChar) break;
    curr = walker.nextNode() as Text | null;
  }

  for (const seg of segments) {
    if (seg.start >= seg.end) continue;
    let target = seg.node;
    if (seg.end < (target.nodeValue?.length || 0)) target.splitText(seg.end);
    if (seg.start > 0) target = target.splitText(seg.start);
    const mark = document.createElement('mark');
    mark.className = `hl hl-${color}`;
    mark.dataset.hlId = hlId;
    mark.dataset.noteId = noteId;
    target.parentNode?.insertBefore(mark, target);
    mark.appendChild(target);
  }
}

function applyHighlightsToDom(): void {
  if (state.tab !== 'reader' || !state.paper || state.diffMode !== 'off' || state.historicalTargetDoc) return;
  for (const note of state.notes) {
    const tag = getTagDef(note.tagId);
    for (const h of note.highlights || []) {
      const scopeEls = Array.from(
        document.querySelectorAll(
          `[data-hl-block="${CSS.escape(h.blockId)}"][data-hl-lang="${CSS.escape(h.lang)}"]`,
        ),
      );
      if (scopeEls.length === 0) continue;
      for (const scopeEl of scopeEls) {
        const fullText = scopeEl.textContent || '';
        let idx = -1;
        if (h.prefix || h.suffix) {
          const pattern = `${h.prefix || ''}${h.quote}${h.suffix || ''}`;
          const pIdx = fullText.indexOf(pattern);
          if (pIdx !== -1) idx = pIdx + (h.prefix?.length || 0);
        }
        if (idx === -1) idx = fullText.indexOf(h.quote);
        if (idx !== -1) {
          wrapScopeOffsets(scopeEl, idx, idx + h.quote.length, h.hlId, note.id, tag.color);
          break;
        }
      }
    }
  }
}

async function createNoteFromSelection(tagId: string): Promise<void> {
  if (!pendingSelectionRange || !state.paper) return;
  const anchor = extractAnchorFromRange(pendingSelectionRange);
  window.getSelection()?.removeAllRanges();
  selToolbar.classList.remove('show');
  appendPicker.classList.remove('show');
  pendingSelectionRange = null;
  if (!anchor) {
    showToast('请在同一段落或图注内划词高亮');
    return;
  }
  const info = findSectionInfoForBlock(anchor.blockId);
  const now = new Date().toISOString();
  const note: NoteRecord = {
    id: `n_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: 'highlight',
    targetKind: info.isFigure ? 'figure' : 'block',
    targetId: anchor.blockId,
    sectionId: anchor.sectionId,
    sectionLabel: anchor.sectionLabel,
    tagId,
    highlights: [anchor],
    comment: '',
    messages: [],
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  };
  state.notes.unshift(note);
  state.drawerOpen = true;
  state.drawerTab = 'notes';
  state.activeNoteId = note.id;
  state.filterTag = 'all';
  state.filterStatus = 'all';
  render();
  await saveNoteImmediate(note);
  focusNoteTextarea(note.id);
}

async function appendSelectionToNote(noteId: string, range: Range): Promise<void> {
  const note = state.notes.find((n) => n.id === noteId);
  if (!note) return;
  const anchor = extractAnchorFromRange(range);
  window.getSelection()?.removeAllRanges();
  selToolbar.classList.remove('show');
  appendPicker.classList.remove('show');
  pendingSelectionRange = null;
  if (!anchor) {
    showToast('请在同一段落或图注内划词高亮');
    return;
  }
  note.highlights.push(anchor);
  note.updatedAt = new Date().toISOString();
  state.drawerOpen = true;
  state.drawerTab = 'notes';
  state.activeNoteId = note.id;
  render();
  await saveNoteImmediate(note);
  showToast(`已追加到笔记（共 ${note.highlights.length} 处引文）`);
}

function jumpToHighlight(hlId?: string, fallbackElementId?: string): void {
  if (state.tab !== 'reader' || state.diffMode !== 'off') {
    state.tab = 'reader';
    state.diffMode = 'off';
    state.historicalTargetDoc = null;
    state.targetRef = 'working';
    render();
  }
  if (hlId) {
    const mark = document.querySelector<HTMLElement>(`mark.hl[data-hl-id="${CSS.escape(hlId)}"]`);
    if (mark) {
      mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
      mark.classList.remove('hl-flash');
      void mark.offsetWidth;
      mark.classList.add('hl-flash');
      return;
    }
  }
  if (fallbackElementId) {
    const el =
      document.getElementById(`blk-${fallbackElementId}`) ||
      document.getElementById(`sec-${fallbackElementId}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

// =========================================================================
// Modals (Create Version, Deadlines, Glossary, Custom Compile, Compile Log)
// =========================================================================

function openCreateVersionModal(): void {
  if (!state.paper) return;
  const isLatex = state.paper.sourceType === 'latex';
  const defaultTag = `v${new Date().toISOString().slice(5, 10).replace('-', '')}-${String(state.versions.length).padStart(2, '0')}`;
  const modeNote =
    isLatex && state.isGitRepo
      ? 'Git 优先模式：仅暂存并提交本论文的 .tex / .bib 文件（无改动则跳过 commit），打上 Git Tag，并静默保存中文译文缓存到插件目录（绝不污染你的 Git 仓库）。'
      : '本地快照模式：保存当前完整文档与中文译文快照到插件数据目录。';

  openGenericModal(
    '🏷 存版号 / 创建版本存档',
    `
      <div class="notice-banner notice-info" style="margin-bottom:12px;">${escHtml(modeNote)}</div>
      <div class="form-row">
        <label>版本号 / 标签名（如 v1.0-pre-submit、camera-ready-r1）</label>
        <input id="verTagInput" class="followup-input" type="text" value="${escHtml(defaultTag)}" placeholder="输入版本号..." />
      </div>
      <div class="form-row">
        <label>版本备注（可选）</label>
        <input id="verMsgInput" class="followup-input" type="text" placeholder="例如：重写了 Method 第 3.2 节与实验分析" />
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
        <button class="icon-btn" data-action="close-generic-modal">取消</button>
        <button class="icon-btn primary" data-action="submit-create-version">保存此版号</button>
      </div>
    `,
    480,
  );
}

function openDeadlinesModal(): void {
  if (!state.paper) return;
  const dl = state.paper.deadlines || {};
  const abs = dl.abstractDeadline;
  const full = dl.fullPaperDeadline;

  openGenericModal(
    '⏱ 投稿截止时间倒计时（支持 AoE / 北京时间）',
    `
      <div style="font-size:12px;color:var(--text-soft);margin-bottom:10px;">
        支持输入 <code>YYYY-MM-DD</code> 或 <code>YYYY-MM-DD HH:mm</code>；若选 AoE (UTC-12)，系统将自动换算为北京时间（UTC+8）并在顶部实时倒计时。
      </div>
      <div class="form-row">
        <label>会议 / 期刊简称（可选，如 WWW 2026、NeurIPS 2026）</label>
        <input id="dlVenueInput" class="followup-input" type="text" value="${escHtml(dl.venueName || '')}" placeholder="例如：WWW 2026" />
      </div>
      <div class="form-row">
        <label>摘要截止时间（Abstract Deadline，留空不显示）</label>
        <div style="display:flex;gap:6px;">
          <input id="dlAbsInput" class="followup-input" type="text" value="${escHtml(abs?.rawInput || '')}" placeholder="例如：2026-10-08 23:59" />
          <select id="dlAbsMode" class="ver-select" style="max-width:130px;">
            <option value="aoe" ${(abs?.inputMode || 'aoe') === 'aoe' ? 'selected' : ''}>AoE (UTC-12)</option>
            <option value="beijing" ${abs?.inputMode === 'beijing' ? 'selected' : ''}>北京时间 (UTC+8)</option>
          </select>
        </div>
        ${abs?.isoUtc ? `<div style="font-size:11.5px;color:var(--accent);">当前换算：${escHtml(formatBeijingTime(abs.isoUtc))}</div>` : ''}
      </div>
      <div class="form-row">
        <label>全文截止时间（Full Paper Deadline，留空不显示）</label>
        <div style="display:flex;gap:6px;">
          <input id="dlFullInput" class="followup-input" type="text" value="${escHtml(full?.rawInput || '')}" placeholder="例如：2026-10-15 23:59" />
          <select id="dlFullMode" class="ver-select" style="max-width:130px;">
            <option value="aoe" ${(full?.inputMode || 'aoe') === 'aoe' ? 'selected' : ''}>AoE (UTC-12)</option>
            <option value="beijing" ${full?.inputMode === 'beijing' ? 'selected' : ''}>北京时间 (UTC+8)</option>
          </select>
        </div>
        ${full?.isoUtc ? `<div style="font-size:11.5px;color:var(--accent);">当前换算：${escHtml(formatBeijingTime(full.isoUtc))}</div>` : ''}
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
        <button class="icon-btn" data-action="close-generic-modal">取消</button>
        <button class="icon-btn primary" data-action="submit-deadlines">保存倒计时</button>
      </div>
    `,
    520,
  );
}

function parseGlossaryTextInput(termsRaw: string, rulesRaw: string): ProjectGlossary {
  const rules = termsRaw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line, idx) => {
      const parts = line.split('|').map((s) => s.trim());
      return {
        id: `gl_${idx + 1}_${Date.now().toString(36)}`,
        term: parts[0] || '',
        preferred: parts[1] || parts[0] || '',
        avoid: parts[2] || undefined,
        note: parts[3] || undefined,
      };
    })
    .filter((x) => x.term.length > 0);
  return { rules, styleNotes: rulesRaw.trim() };
}

function formatGlossaryRulesText(g?: ProjectGlossary): string {
  return (g?.rules || [])
    .map((r) => [r.term, r.preferred, r.avoid || '', r.note || ''].filter((x, i) => i < 2 || Boolean(x)).join(' | '))
    .join('\n');
}

interface SkillPickerRowItem {
  key: string;
  name: string;
  description: string;
  skillMdPath: string;
  scope: 'workspace' | 'global' | 'plugin' | 'missing';
  sourceLabel: string;
}

function collectMergedModalSkills(): SkillPickerRowItem[] {
  const items: SkillPickerRowItem[] = [];
  const seenKeys = new Set<string>();

  for (const s of state.installedSkills) {
    const key = normSkillPathKey(s.skillMdPath);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    skillModalRefByKey.set(key, { name: s.name, skillMdPath: s.skillMdPath });
    items.push({
      key,
      name: s.name,
      description: s.description,
      skillMdPath: s.skillMdPath,
      scope: s.scope,
      sourceLabel: s.sourceLabel,
    });
  }

  // Keep any previously bound skills whose files were moved/removed so user can inspect or uncheck them
  const extraCheckedKeys = new Set<string>([...skillModalAgentKeys, ...skillModalExternalKeys]);
  for (const key of extraCheckedKeys) {
    if (seenKeys.has(key)) continue;
    const ref = skillModalRefByKey.get(key);
    if (!ref) continue;
    seenKeys.add(key);
    items.push({
      key,
      name: ref.name,
      description: '未在当前扫描路径中检测到该 SKILL.md（可能已移动或卸载），可直接取消勾选清除。',
      skillMdPath: ref.skillMdPath,
      scope: 'missing',
      sourceLabel: '已失效路径',
    });
  }
  return items;
}

function renderSkillPickerRowsHtml(): { html: string; total: number; checkedTotal: number } {
  const allItems = collectMergedModalSkills();
  const checkedTotal = allItems.filter(
    (it) => skillModalAgentKeys.has(it.key) || skillModalExternalKeys.has(it.key),
  ).length;
  const q = skillModalSearch.trim().toLowerCase();

  const filtered = allItems.filter((it) => {
    const isBound = skillModalAgentKeys.has(it.key) || skillModalExternalKeys.has(it.key);
    if (skillModalFilter === 'checked' && !isBound) return false;
    if (!q) return true;
    const hay = `${it.name} ${it.description} ${it.sourceLabel} ${it.skillMdPath}`.toLowerCase();
    return q.split(/\s+/).every((tok) => hay.includes(tok));
  });

  if (allItems.length === 0) {
    return {
      total: 0,
      checkedTotal: 0,
      html: `
        <div style="text-align:center;color:var(--text-soft);font-size:12.5px;padding:28px 14px;line-height:1.7;">
          暂未扫描到本地安装的 Antigravity Skills。<br/>
          已自动扫描：项目 <code>.agents/skills/*/SKILL.md</code>、全局 <code>~/.gemini/config/skills/*/SKILL.md</code> 与已安装插件 <code>skills/</code> 目录。<br/>
          安装写作相关 Skill 后，点击上方「🔄 重新扫描」即可勾选绑定。
        </div>
      `,
    };
  }

  if (filtered.length === 0) {
    return {
      total: allItems.length,
      checkedTotal,
      html: `
        <div style="text-align:center;color:var(--text-soft);font-size:12.5px;padding:26px 14px;">
          ${
            q
              ? `没有匹配「<strong>${escHtml(skillModalSearch)}</strong>」的 Skill。`
              : '当前没有已勾选的 Skill。'
          }
          <div style="margin-top:8px;">
            <button class="mini-btn" data-action="clear-skill-search">显示全部 Skill</button>
          </div>
        </div>
      `,
    };
  }

  const scopeBadgeCls: Record<SkillPickerRowItem['scope'], string> = {
    workspace: 'st-answered',
    global: 'st-pending',
    plugin: 'st-ripple',
    missing: 'st-err',
  };

  const rows = filtered
    .map((it) => {
      const agentChecked = skillModalAgentKeys.has(it.key);
      const extChecked = skillModalExternalKeys.has(it.key);
      const isBound = agentChecked || extChecked;
      return `
        <div class="skill-picker-row ${isBound ? 'is-bound' : ''}" data-skill-row="${escHtml(it.key)}">
          <div class="skill-meta">
            <div class="skill-title-line">
              <strong style="font-size:13px;">${escHtml(it.name)}</strong>
              <span class="status-pill ${scopeBadgeCls[it.scope]}">${escHtml(it.sourceLabel)}</span>
            </div>
            <div class="skill-desc">${escHtml(it.description || '（SKILL.md 未填写 description）')}</div>
            <div class="skill-path-hint" title="${escHtml(it.skillMdPath)}">${escHtml(it.skillMdPath)}</div>
          </div>
          <label class="skill-chk-cell" title="勾选后：发给主对话 Agent 的改写/批注/转交指令都会强制要求先读取并遵守该 SKILL.md">
            <input type="checkbox" data-skill-chk="agent" data-skill-key="${escHtml(it.key)}" ${agentChecked ? 'checked' : ''} />
            <span>主 Agent</span>
          </label>
          <label class="skill-chk-cell" title="勾选后：调用外部模型审稿 API 时会把该 SKILL.md 正文附加为评审规范">
            <input type="checkbox" data-skill-chk="external" data-skill-key="${escHtml(it.key)}" ${extChecked ? 'checked' : ''} />
            <span>外部模型</span>
          </label>
        </div>
      `;
    })
    .join('');

  return { total: allItems.length, checkedTotal, html: rows };
}

function refreshSkillPickerListDom(): void {
  const listEl = document.getElementById('skillPickerList');
  if (!listEl) return;
  const { html, total, checkedTotal } = renderSkillPickerRowsHtml();
  listEl.innerHTML = html;

  const summaryEl = document.getElementById('skillModalSummary');
  if (summaryEl) {
    summaryEl.innerHTML = `主 Agent 已选 <strong>${skillModalAgentKeys.size}</strong> · 外部模型已选 <strong>${skillModalExternalKeys.size}</strong>`;
  }
  const allBtn = document.getElementById('skillFilterAllBtn');
  const chkBtn = document.getElementById('skillFilterCheckedBtn');
  if (allBtn) {
    allBtn.textContent = `全部 (${total})`;
    allBtn.classList.toggle('active', skillModalFilter === 'all');
  }
  if (chkBtn) {
    chkBtn.textContent = `仅看已选 (${checkedTotal})`;
    chkBtn.classList.toggle('active', skillModalFilter === 'checked');
  }
}

async function loadLocalSkillsForSettings(preserveDraft = false): Promise<void> {
  const res = await callTool<{
    skills: InstalledSkillInfo[];
    bindings: SkillBindingsConfig;
    settings?: ReaderSettings;
  }>('app_list_local_skills', {
    paper_id: state.paper?.paperId,
  });
  state.installedSkills = res.skills || [];
  if (res.settings) state.settings = res.settings;
  state.skillsLoaded = true;

  if (!preserveDraft) {
    skillModalSearch = '';
    skillModalFilter = 'all';
    skillModalAgentKeys = new Set<string>();
    skillModalExternalKeys = new Set<string>();
    skillModalRefByKey = new Map<string, BoundSkillRef>();

    const bindings = res.bindings || state.settings.skillBindings || { agentSkills: [], externalSkills: [] };
    for (const s of bindings.agentSkills || []) {
      const k = normSkillPathKey(s.skillMdPath);
      if (!k) continue;
      skillModalAgentKeys.add(k);
      skillModalRefByKey.set(k, { name: s.name, skillMdPath: s.skillMdPath });
    }
    for (const s of bindings.externalSkills || []) {
      const k = normSkillPathKey(s.skillMdPath);
      if (!k) continue;
      skillModalExternalKeys.add(k);
      skillModalRefByKey.set(k, { name: s.name, skillMdPath: s.skillMdPath });
    }
  }
}

function syncSettingsBtnActive(): void {
  const btn = appRoot.querySelector<HTMLElement>('[data-action="open-settings"]');
  if (btn) btn.classList.toggle('active', state.settingsModalOpen);
}

function closeSettingsModal(): void {
  if (!state.settingsModalOpen) return;
  state.settingsModalOpen = false;
  settingsModal.classList.remove('open');
  syncSettingsBtnActive();
  syncModalScrollLock();
}

async function openSettingsModal(section?: SettingsSection): Promise<void> {
  closeGenericModal();
  closeCompileMenu();
  closeSynthModal();
  if (section) {
    state.settingsSection = section;
  }
  state.settingsModalOpen = true;
  state.editingLlmProfileId = null;
  renderSettingsModal();
  settingsModal.classList.add('open');
  syncSettingsBtnActive();
  syncModalScrollLock();
  settingsModal.focus({ preventScroll: true });

  const targetSec = state.settingsSection;
  try {
    if (targetSec === 'api') {
      await loadLlmProfilesAndTemplates();
      if (state.settingsModalOpen && state.settingsSection === 'api') {
        renderSettingsModal();
      }
    } else if (targetSec === 'skills') {
      await loadLocalSkillsForSettings(false);
      if (state.settingsModalOpen && state.settingsSection === 'skills') {
        renderSettingsModal();
        window.setTimeout(() => {
          (document.getElementById('skillSearchInput') as HTMLInputElement | null)?.focus();
        }, 20);
      }
    }
  } catch (err) {
    showToast('加载设置数据失败: ' + (err instanceof Error ? err.message : String(err)));
  }
}

function renderSettingsModal(): void {
  const sec = state.settingsSection;
  const aCnt = getGlobalAgentSkills().length;
  const eCnt = getGlobalExternalSkills().length;
  const globalG = state.settings.globalGlossary || { rules: [], styleNotes: '' };
  const globalRuleCnt = (globalG.rules?.length || 0) + (globalG.styleNotes?.trim() ? 1 : 0);
  const colors: TagColor[] = ['red', 'green', 'amber', 'blue', 'purple', 'teal', 'pink', 'slate'];

  let panelHtml = '';
  if (sec === 'api') {
    const editing = state.editingLlmProfileId
      ? state.llmProfiles.find((p) => p.id === state.editingLlmProfileId) || null
      : null;
    panelHtml = `
      <h2 class="settings-section-title">🔌 外部 API、Code Reviewer 同步与翻译通道</h2>
      <div class="settings-section-sub">全局配置：所有读论文与写论文项目共用这些 API Profile 与翻译引擎分工。</div>
      ${renderApiAndTranslationModalBody({
        profiles: state.llmProfiles,
        codeReviewerSynced: state.codeReviewerSynced,
        codeReviewerConfigPath: state.codeReviewerConfigPath,
        settings: state.settings,
        editingProfile: editing,
      })}
    `;
  } else if (sec === 'skills') {
    const { html, total, checkedTotal } = renderSkillPickerRowsHtml();
    panelHtml = `
      <h2 class="settings-section-title">🧩 写作 Skills 绑定（全局生效 · 主 Agent / 外部模型分开勾选）</h2>
      <div class="settings-section-sub">全局一次勾选，跨所有 LaTeX 写论文项目自动生效（也会同时扫描当前已打开项目的 <code>.agents/skills</code> 目录）。</div>
      <div class="notice-banner notice-info" style="margin-bottom:10px;font-size:12px;">
        <div><strong>🤖 主 Agent（必注入）</strong>：勾选后，写论文模式下所有改写、批注与审稿转交消息都会在顶部强制附带 <code>SKILL.md</code> 路径并触发全局必读规则，确保主 Agent 先读取再动笔。</div>
        <div style="margin-top:4px;"><strong>🌐 外部模型（按需注入）</strong>：勾选后，调用外部审稿 API 时会将该 <code>SKILL.md</code> 正文附加为评审标准（带长度上限保护，未勾选则不注入）。</div>
      </div>
      <div class="skill-picker-toolbar">
        <input id="skillSearchInput" class="followup-input" type="search" value="${escHtml(skillModalSearch)}" placeholder="🔍 搜索 Skill 名称、描述、来源或路径..." autocomplete="off" />
        <div class="seg">
          <button id="skillFilterAllBtn" class="${skillModalFilter === 'all' ? 'active' : ''}" data-action="set-skill-filter" data-filter="all">全部 (${total})</button>
          <button id="skillFilterCheckedBtn" class="${skillModalFilter === 'checked' ? 'active' : ''}" data-action="set-skill-filter" data-filter="checked">仅看已选 (${checkedTotal})</button>
        </div>
        <button class="icon-btn" data-action="rescan-skills" title="重新扫描本地项目、全局与插件 Skills">🔄 重新扫描</button>
      </div>
      <div class="skill-picker-head">
        <span>本地已发现 Skills（按项目 → 全局 → 插件排序）</span>
        <span class="skill-col-center">🤖 主 Agent</span>
        <span class="skill-col-center">🌐 外部模型</span>
      </div>
      <div class="skill-picker-list" id="skillPickerList" style="max-height:min(340px, 40vh);">${html}</div>
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-top:12px;">
        <span id="skillModalSummary" style="font-size:12px;color:var(--text-muted);">主 Agent 已选 <strong>${skillModalAgentKeys.size}</strong> · 外部模型已选 <strong>${skillModalExternalKeys.size}</strong></span>
        <div style="display:flex;gap:8px;">
          <button class="icon-btn" data-action="clear-skill-draft">清空勾选</button>
          <button class="icon-btn primary" data-action="submit-skill-bindings">💾 保存全局 Skills 绑定</button>
        </div>
      </div>
    `;
  } else if (sec === 'glossary') {
    const globalTermsText = formatGlossaryRulesText(globalG);
    const globalStyleText = globalG.styleNotes || '';
    const hasWritePaper = Boolean(state.paper && isWritePaper(state.paper));
    const paperG: ProjectGlossary = state.paper?.glossary || { rules: [], styleNotes: '' };
    const paperTermsText = formatGlossaryRulesText(paperG);
    const paperStyleText = paperG.styleNotes || '';

    panelHtml = `
      <h2 class="settings-section-title">📖 术语锁与写作风格约束</h2>
      <div class="settings-section-sub">通用写作规范（如美式英语、禁用 AI 套话、统一缩写）放在全局一次配好，所有论文自动继承；单篇论文独有的方法名或缩写可在下方按需补充。</div>

      <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:var(--surface-subtle);">
        <div style="font-weight:700;font-size:13.5px;margin-bottom:6px;">🌐 全局通用术语与写作风格（所有论文自动生效）</div>
        <div class="form-row">
          <label>全局通用术语锁（每行一条：<code>术语 | 推荐写法 | 禁用写法(可选) | 说明(可选)</code>）</label>
          <textarea id="globalGlossaryTermsTa" class="note-textarea" style="min-height:88px;" placeholder="例如：\n图引用 | Fig. | Figure | 全文统一缩写\n表引用 | Tab. | Table | 全文统一缩写">${escHtml(globalTermsText)}</textarea>
        </div>
        <div class="form-row">
          <label>全局写作风格约束（多行规则，自动注入 Agent 改写与外部模型审稿）</label>
          <textarea id="globalGlossaryRulesTa" class="note-textarea" style="min-height:92px;" placeholder="例如：\n全文使用美式英语（modeling, optimize）\n禁止使用 delve, tapestry, leverage, comprehensive 等空洞 AI 套话\n保持第一人称复数 we 叙述">${escHtml(globalStyleText)}</textarea>
        </div>
        <div style="display:flex;justify-content:flex-end;">
          <button class="icon-btn primary" data-action="submit-global-glossary">💾 保存全局术语与风格</button>
        </div>
      </div>

      ${
        hasWritePaper && state.paper
          ? `
        <hr class="settings-divider" />
        <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;">
          <div style="font-weight:700;font-size:13.5px;margin-bottom:4px;">📝 当前论文专属补充（仅对《${escHtml(state.paper.titleEn)}》生效，可选）</div>
          <div style="font-size:12px;color:var(--text-soft);margin-bottom:10px;">用于锁定本篇论文特有的方法名、数据集简称或符号约定；执行改写与审稿时会自动与上方「全局规则」合并生效。</div>
          <div class="form-row">
            <label>本篇专属术语（每行一条：<code>术语 | 推荐写法 | 禁用写法(可选) | 说明(可选)</code>）</label>
            <textarea id="glossaryTermsTa" class="note-textarea" style="min-height:78px;" placeholder="例如：\n方法名 | Speculative Decoding | draft decoding | 保持首字母大写">${escHtml(paperTermsText)}</textarea>
          </div>
          <div class="form-row">
            <label>本篇额外风格说明（可选）</label>
            <textarea id="glossaryRulesTa" class="note-textarea" style="min-height:66px;" placeholder="例如：目标投稿 WWW 2026，摘要控制在 200 词以内">${escHtml(paperStyleText)}</textarea>
          </div>
          <div style="display:flex;justify-content:flex-end;">
            <button class="icon-btn primary" data-action="submit-glossary">💾 保存本篇专属术语</button>
          </div>
        </div>
      `
          : `
        <div class="notice-banner notice-info" style="margin-top:12px;font-size:12px;">
          提示：如需为某篇具体论文补充专属方法名或符号锁，在「✍ 写论文」模式打开该 LaTeX 项目后再打开设置弹窗即可看到「当前论文专属补充」区。
        </div>
      `
      }
    `;
  } else {
    panelHtml = `
      <h2 class="settings-section-title">🏷 全局高亮标签管理</h2>
      <div class="settings-section-sub">自定义划词高亮标签的名称与颜色（全局保存，同时适用于读论文批注与写论文修改标注）。</div>
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
        ${state.settings.tags
          .map(
            (t, idx) => `
          <div style="display:flex;align-items:center;gap:8px;" data-tag-row="${idx}">
            <span class="dot dot-${escHtml(t.color)}" style="flex-shrink:0;"></span>
            <input class="followup-input" type="text" value="${escHtml(t.label)}" data-tag-edit-label="${idx}" />
            <select class="mini-btn" data-tag-edit-color="${idx}">
              ${colors.map((c) => `<option value="${c}" ${c === t.color ? 'selected' : ''}>${c}</option>`).join('')}
            </select>
            <button class="mini-btn" data-tag-del="${idx}" ${state.settings.tags.length <= 1 ? 'disabled' : ''}>删除</button>
          </div>
        `,
          )
          .join('')}
      </div>
      <div style="border-top:1px solid var(--border);padding-top:12px;display:flex;gap:8px;align-items:center;">
        <input id="newTagLabel" class="followup-input" type="text" placeholder="新增标签名（如：实验漏洞 / 润色重点）" />
        <select id="newTagColor" class="mini-btn">
          ${colors.map((c) => `<option value="${c}">${c}</option>`).join('')}
        </select>
        <button class="icon-btn primary" id="addTagSubmitBtn">+ 添加标签</button>
      </div>
    `;
  }

  settingsModalBody.innerHTML = `
    <nav class="settings-modal-nav">
      <button class="settings-nav-item ${sec === 'api' ? 'active' : ''}" data-action="set-settings-section" data-section="api">
        <span>🔌 API 与翻译<span class="settings-nav-sub">外部审稿 / Code Reviewer</span></span>
        ${state.llmProfilesLoaded ? `<span class="badge">${state.llmProfiles.length}</span>` : ''}
      </button>
      <button class="settings-nav-item ${sec === 'skills' ? 'active' : ''}" data-action="set-settings-section" data-section="skills">
        <span>🧩 写作 Skills<span class="settings-nav-sub">主 Agent / 外部模型</span></span>
        ${aCnt + eCnt > 0 ? `<span class="badge">${aCnt}/${eCnt}</span>` : ''}
      </button>
      <button class="settings-nav-item ${sec === 'glossary' ? 'active' : ''}" data-action="set-settings-section" data-section="glossary">
        <span>📖 术语与风格<span class="settings-nav-sub">全局规范 + 单篇补充</span></span>
        ${globalRuleCnt > 0 ? `<span class="badge">${globalRuleCnt}</span>` : ''}
      </button>
      <button class="settings-nav-item ${sec === 'tags' ? 'active' : ''}" data-action="set-settings-section" data-section="tags">
        <span>🏷 高亮标签<span class="settings-nav-sub">划词颜色与分类</span></span>
        <span class="badge">${state.settings.tags.length}</span>
      </button>
    </nav>
    <section class="settings-modal-panel">
      ${panelHtml}
    </section>
  `;
}

let chainEditorState: { id: string | null; name: string; steps: CustomCompileStep[] } = {
  id: null,
  name: '',
  steps: [],
};

const COMPILE_TOOL_OPTIONS: Array<{ id: BuiltInCompileToolId; label: string }> = [
  { id: 'lualatex', label: 'lualatex' },
  { id: 'pdflatex', label: 'pdflatex' },
  { id: 'xelatex', label: 'xelatex' },
  { id: 'bibtex', label: 'bibtex' },
  { id: 'biber', label: 'biber' },
  { id: 'latexmk', label: 'latexmk' },
  { id: 'shell', label: '自定义命令' },
];

const CHAIN_PRESETS: Array<{ id: string; label: string; name: string; steps: CustomCompileStep[] }> = [
  {
    id: 'acmart_lua',
    label: 'acmart LuaLaTeX×3 + BibTeX',
    name: 'acmart LuaLaTeX 完整编译',
    steps: [{ tool: 'lualatex' }, { tool: 'bibtex' }, { tool: 'lualatex' }, { tool: 'lualatex' }],
  },
  {
    id: 'xe_biber',
    label: 'XeLaTeX×3 + Biber',
    name: 'XeLaTeX + Biber',
    steps: [{ tool: 'xelatex' }, { tool: 'biber' }, { tool: 'xelatex' }, { tool: 'xelatex' }],
  },
  {
    id: 'pdf_shell_escape',
    label: 'PDFLaTeX (-shell-escape) + BibTeX',
    name: 'PDFLaTeX (-shell-escape)',
    steps: [
      { tool: 'pdflatex', args: '-shell-escape' },
      { tool: 'bibtex' },
      { tool: 'pdflatex', args: '-shell-escape' },
      { tool: 'pdflatex', args: '-shell-escape' },
    ],
  },
];

function syncChainEditorFromDom(): void {
  const nameInp = document.getElementById('customChainName') as HTMLInputElement | null;
  if (nameInp) chainEditorState.name = nameInp.value;
  const rows = Array.from(document.querySelectorAll<HTMLElement>('.chain-step-row'));
  if (rows.length > 0) {
    chainEditorState.steps = rows.map((row) => {
      const toolSel = row.querySelector<HTMLSelectElement>('select[data-chain-step-tool]');
      const argsInp = row.querySelector<HTMLInputElement>('input[data-chain-step-args]');
      const tool = ((toolSel?.value || 'lualatex') as BuiltInCompileToolId);
      const args = argsInp?.value ?? '';
      return { tool, ...(args ? { args } : {}) };
    });
  }
}

function renderCustomCompileModalBody(): string {
  const saved = state.settings.customCompileChains || [];
  const savedHtml =
    saved.length === 0
      ? `<div style="font-size:12px;color:var(--text-soft);padding:8px 10px;border:1px dashed var(--border);border-radius:8px;margin-bottom:12px;">暂无已保存的自定义编译链。可在下方自由编排步骤并保存，跨所有 LaTeX 项目全局复用。</div>`
      : `
        <div class="chain-saved-list">
          ${saved
            .map((c) => {
              const summary = c.steps.map((s) => (s.args ? `${s.tool} ${s.args}` : s.tool)).join(' → ');
              const isEditing = chainEditorState.id === c.id;
              return `
                <div class="chain-saved-item ${isEditing ? 'editing' : ''}">
                  <div class="chain-saved-meta">
                    <div class="chain-saved-title">${escHtml(c.name)}</div>
                    <div class="chain-saved-steps" title="${escHtml(summary)}">${escHtml(summary)}</div>
                  </div>
                  <div style="display:flex;gap:4px;flex-shrink:0;">
                    <button class="mini-btn" data-action="custom-chain-run" data-chain-id="${escHtml(c.id)}">▶ 编译</button>
                    <button class="mini-btn" data-action="custom-chain-edit" data-chain-id="${escHtml(c.id)}">✎ 编辑</button>
                    <button class="mini-btn dismiss" data-action="custom-chain-delete" data-chain-id="${escHtml(c.id)}">🗑 删除</button>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;

  const stepsHtml =
    chainEditorState.steps.length === 0
      ? `<div style="font-size:12px;color:var(--text-soft);padding:10px;border:1px dashed var(--border);border-radius:8px;text-align:center;">点击下方按钮添加编译步骤</div>`
      : `
        <div class="chain-step-list">
          ${chainEditorState.steps
            .map((s, idx) => {
              const isShell = s.tool === 'shell';
              const placeholder = isShell
                ? '完整命令，可用 {main_base} / {main_noext} / {dir}'
                : s.tool === 'bibtex' || s.tool === 'biber'
                  ? '可选附加参数（默认自动传主文件基名）'
                  : '可选附加参数，如 -shell-escape';
              return `
                <div class="chain-step-row">
                  <span class="chain-step-num">${idx + 1}</span>
                  <select class="ver-select" style="max-width:none;width:100%;" data-chain-step-tool="${idx}">
                    ${COMPILE_TOOL_OPTIONS.map((t) => `<option value="${t.id}" ${s.tool === t.id ? 'selected' : ''}>${escHtml(t.label)}</option>`).join('')}
                  </select>
                  <input class="followup-input" style="font-family:monospace;font-size:12px;" type="text" data-chain-step-args="${idx}" value="${escHtml(s.args || '')}" placeholder="${escHtml(placeholder)}" />
                  <div style="display:flex;gap:3px;">
                    <button class="mini-btn" data-action="custom-chain-move-step" data-idx="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} title="上移">↑</button>
                    <button class="mini-btn" data-action="custom-chain-move-step" data-idx="${idx}" data-dir="1" ${idx === chainEditorState.steps.length - 1 ? 'disabled' : ''} title="下移">↓</button>
                    <button class="mini-btn dismiss" data-action="custom-chain-remove-step" data-idx="${idx}" title="移除此步">✕</button>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;

  return `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
      <strong style="font-size:12.5px;">已保存的自定义编译链（全局复用 · ${saved.length}）</strong>
      <button class="mini-btn" data-action="custom-chain-new">+ 新建空白链</button>
    </div>
    ${savedHtml}

    <div style="border-top:1px solid var(--border);padding-top:12px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
        <strong style="font-size:12.5px;">${chainEditorState.id ? '✎ 编辑编译链' : '＋ 新建编译链'}</strong>
        <div style="display:flex;gap:5px;flex-wrap:wrap;">
          ${CHAIN_PRESETS.map((p) => `<button class="mini-btn" data-action="custom-chain-apply-preset" data-preset="${p.id}">模板: ${escHtml(p.label)}</button>`).join('')}
        </div>
      </div>

      <div class="form-row">
        <label>编译链名称</label>
        <input id="customChainName" class="followup-input" type="text" value="${escHtml(chainEditorState.name)}" placeholder="例如：WWW acmart LuaLaTeX" />
      </div>

      <div style="font-size:12px;font-weight:600;color:var(--text-muted);margin-top:8px;">执行步骤（按顺序运行）</div>
      ${stepsHtml}

      <div style="display:flex;gap:5px;flex-wrap:wrap;margin:8px 0 10px;">
        ${COMPILE_TOOL_OPTIONS.map((t) => `<button class="mini-btn" data-action="custom-chain-add-step" data-tool="${t.id}">+ ${escHtml(t.label)}</button>`).join('')}
      </div>

      <div style="font-size:11.5px;color:var(--text-soft);margin-bottom:10px;">
        内置工具会自动附加 <code>-interaction=nonstopmode -file-line-error -synctex=1</code> 与主文件。可用占位符：<code>{main_base}</code>（如 <code>sigconf.tex</code>）、<code>{main_noext}</code>（如 <code>sigconf</code>）、<code>{main_rel}</code>、<code>{dir}</code>。
      </div>

      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button class="icon-btn" data-action="close-generic-modal">取消</button>
        <button class="icon-btn" data-action="submit-custom-chain" data-run="0">仅保存编译链</button>
        <button class="icon-btn primary" data-action="submit-custom-chain" data-run="1">保存并立即编译</button>
      </div>
    </div>
  `;
}

function rerenderCustomCompileModal(): void {
  genericModalTitle.textContent = '⚙ 自定义 LaTeX 编译链';
  genericModalBody.innerHTML = renderCustomCompileModalBody();
}

function openCustomCompileModal(editChainId?: string): void {
  if (!state.paper) return;
  const saved = state.settings.customCompileChains || [];
  const targetId = editChainId ?? (state.paper.latex?.compile?.recipe === 'custom_chain' ? state.paper.latex.compile.customChainId : undefined);
  const existing = targetId ? saved.find((c) => c.id === targetId) : undefined;
  if (existing) {
    chainEditorState = {
      id: existing.id,
      name: existing.name,
      steps: existing.steps.map((s) => ({ ...s })),
    };
  } else {
    chainEditorState = {
      id: null,
      name: '',
      steps: [{ tool: 'lualatex' }, { tool: 'bibtex' }, { tool: 'lualatex' }, { tool: 'lualatex' }],
    };
  }
  openGenericModal('⚙ 自定义 LaTeX 编译链', renderCustomCompileModalBody(), 680);
}

function openCompileLogModal(): void {
  const cs = state.compileState;
  if (!cs) {
    showToast('尚未执行过编译');
    return;
  }
  const errors = cs.issues.filter((i) => i.severity === 'error');
  const warnings = cs.issues.filter((i) => i.severity === 'warning');
  openGenericModal(
    `🛠 LaTeX 编译日志 · ${cs.recipeLabel || COMPILE_RECIPE_LABELS[cs.recipe]}`,
    `
      <div class="notice-banner notice-row ${cs.ok ? 'notice-ok' : 'notice-err'}" style="margin-bottom:10px;">
        <span>
          ${cs.running ? '⏳ 正在编译...' : cs.ok ? '✅ 编译成功' : cs.currentStep.includes('终止') ? '⏹ 已手动终止' : '❌ 编译失败'}
          ${cs.pageCount ? ` · 共 <strong>${cs.pageCount}</strong> 页` : ''}
          · ${errors.length} 错误 / ${warnings.length} 警告
        </span>
        ${cs.pdfPath ? `<button class="mini-btn" data-action="open-compiled-pdf">📄 打开 PDF</button>` : ''}
      </div>
      ${
        cs.issues.length > 0
          ? `
        <div style="margin-bottom:12px;">
          <strong style="font-size:12.5px;">解析到的错误与警告 (${cs.issues.length})</strong>
          <div style="display:flex;flex-direction:column;gap:5px;margin-top:6px;max-height:210px;overflow-y:auto;">
            ${cs.issues
              .map(
                (i) => `
              <div style="padding:6px 8px;border-radius:6px;font-size:12px;border:1px solid var(--border);background:${i.severity === 'error' ? 'rgba(239,68,68,0.08)' : 'rgba(245,158,11,0.08)'};">
                <span class="status-pill ${i.severity === 'error' ? 'st-err' : 'st-pending'}">${i.severity === 'error' ? 'ERROR' : 'WARN'}</span>
                ${i.file ? `<code>${escHtml(i.file)}${i.line ? `:${i.line}` : ''}</code> ` : ''}
                <span>${escHtml(i.message)}</span>
              </div>
            `,
              )
              .join('')}
          </div>
        </div>
      `
          : ''
      }
      <details ${cs.issues.length === 0 ? 'open' : ''}>
        <summary style="cursor:pointer;font-size:12.5px;font-weight:600;margin-bottom:6px;">查看完整编译终端输出</summary>
        <pre style="background:#0f172a;color:#e2e8f0;padding:10px;border-radius:8px;font-size:11.5px;max-height:280px;overflow:auto;white-space:pre-wrap;word-break:break-all;">${escHtml(cs.logTail || '（无日志输出）')}</pre>
      </details>
    `,
    680,
  );
}

// =========================================================================
// Rendering Helpers
// =========================================================================

function toPlainPreview(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/[#>*_`~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
}

function renderThreadMessages(note: NoteRecord): string {
  if (!note.messages.length) return '';
  return `
    <div class="thread-list">
      ${note.messages
        .map((m) => {
          const isAssistant = m.role === 'assistant';
          const isCollapsed = isAssistant && state.collapsedMsgIds.has(m.id);
          const timeStr = new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          if (!isAssistant) {
            return `
              <div class="msg-bubble msg-user">
                <div class="msg-head">
                  <span>🧑 我</span>
                  <span>${timeStr}</span>
                </div>
                <div class="md-body">${renderMarkdown(m.content)}</div>
              </div>
            `;
          }
          const preview = toPlainPreview(m.content);
          return `
            <div class="msg-bubble msg-assistant ${isCollapsed ? 'collapsed' : ''}">
              <div class="msg-head msg-toggle" data-action="toggle-msg-collapse" data-msg-id="${escHtml(m.id)}" title="点击折叠/展开此条回答">
                <span>🤖 Agent</span>
                <span>${timeStr}<span class="msg-toggle-btn">${isCollapsed ? '展开 ▼' : '收起 ▲'}</span></span>
              </div>
              <div class="msg-collapsed-preview">${escHtml(preview || '（空回答）')}</div>
              <div class="md-body">${renderMarkdown(m.content)}</div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderTexInlineEditor(blk: ContentBlock): string {
  if (state.editingTexBlockId !== blk.id) return '';
  return `
    <div class="tex-editor-box">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;font-size:12px;">
        <strong></> 编辑原始 LaTeX · <code>${escHtml(blk.sourceSpan?.fileRelPath || '')}${blk.sourceSpan ? `:${blk.sourceSpan.startLine}-${blk.sourceSpan.endLine}` : ''}</code></strong>
        <span style="color:var(--text-soft);">保存后自动原子写回 .tex 并记入持久化撤销栈</span>
      </div>
      <textarea class="tex-editor-ta" id="texEditorRaw">${escHtml(state.editingTexDraftRaw)}</textarea>
      <div style="margin-top:6px;">
        <input id="texEditorZh" class="followup-input" style="width:100%;" type="text" value="${escHtml(state.editingTexDraftZh)}" placeholder="可选：同步更新此段中文译文（留空或未改动则自动标记旧译文待同步）" />
      </div>
      <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:8px;">
        <button class="mini-btn" data-action="cancel-edit-tex">取消</button>
        <button class="mini-btn accept" data-action="save-edit-tex" data-block-id="${escHtml(blk.id)}" ${state.savingTexBlock ? 'disabled' : ''}>
          ${state.savingTexBlock ? '正在写回...' : '💾 保存写回 .tex'}
        </button>
      </div>
    </div>
  `;
}

function renderBlock(blk: ContentBlock, sec: Section, doc: PaperDocument, readOnly: boolean): string {
  const isLatex = doc.sourceType === 'latex';
  const canEditTex = isLatex && !readOnly && Boolean(blk.sourceSpan && blk.rawTex !== undefined);

  if (blk.type === 'figure') {
    const key = blk.figureFile ? `${doc.paperId}:${blk.figureFile}` : '';
    const cachedSrc = key ? state.figureCache[key] : '';
    const capEnHtml = isLatex ? renderAcademicText(blk.captionEn || blk.en, doc.bibEntries) : escHtml(blk.captionEn || blk.en);
    return `
      <div class="fig-box" id="blk-${escHtml(blk.id)}">
        ${
          blk.figureFile
            ? `<div class="fig-img-wrap" data-action="zoom-fig" data-fig-key="${escHtml(key)}" data-cap="${escHtml(blk.captionZh || blk.captionEn || blk.en)}">
                ${
                  cachedSrc
                    ? `<img data-fig-key="${escHtml(key)}" src="${cachedSrc}" alt="${escHtml(blk.captionEn || blk.en)}" />`
                    : `<img data-fig-key="${escHtml(key)}" src="" alt="加载原图中..." style="min-height:60px;" />`
                }
              </div>`
            : `<div style="padding:14px;text-align:center;color:var(--text-soft);border:1px dashed var(--border);border-radius:7px;font-size:12.5px;">🖼 LaTeX 图表块（未在本地找到图片文件：<code>${escHtml(String(blk.meta?.graphicsArg || blk.id))}</code>）</div>`
        }
        <div class="fig-cap">
          <div class="cap-en" data-hl-block="${escHtml(blk.id)}" data-hl-lang="caption">${capEnHtml}</div>
          <div class="cap-zh">${
            blk.captionZh
              ? `${blk.zhStale ? `<div class="stale-banner"><span>图注英文已修改，译文待同步</span><button class="mini-btn" data-action="translate-block" data-sec-id="${escHtml(sec.id)}" data-block-id="${escHtml(blk.id)}">🔄 重译</button></div>` : ''}${renderAcademicText(blk.captionZh, doc.bibEntries)}`
              : `<div class="untranslated-box"><span>尚未翻译图注</span><button class="mini-btn" data-action="translate-block" data-sec-id="${escHtml(sec.id)}" data-block-id="${escHtml(blk.id)}">🌐 译此图注</button></div>`
          }</div>
        </div>
        ${
          !readOnly
            ? `<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">
                <button class="mini-btn" data-action="add-direct-note" data-kind="figure" data-target-id="${escHtml(blk.id)}" data-sec-id="${escHtml(sec.id)}" data-label="${escHtml((blk.captionEn || blk.en).slice(0, 42))}">✎ 对此图做笔记</button>
                ${canEditTex ? `<button class="mini-btn" data-action="toggle-edit-tex" data-block-id="${escHtml(blk.id)}">&lt;/&gt; 源码/微调</button>` : ''}
                ${blk.captionZh ? `<button class="mini-btn" data-action="translate-block" data-sec-id="${escHtml(sec.id)}" data-block-id="${escHtml(blk.id)}" data-force="1" title="重新翻译此图注（原样保留 \\cite / \\ref / 公式）">🔄 重译图注</button>` : ''}
              </div>`
            : ''
        }
        ${!readOnly ? renderTexInlineEditor(blk) : ''}
        ${!readOnly ? renderInlineProposalsForBlock(blk.id, state.proposals, state.expandedProposalIds, { oldZh: blk.captionZh, bibEntries: doc.bibEntries, defaultViewMode: state.proposalViewMode, hunkViewModes: state.proposalHunkViewModes }) : ''}
      </div>
    `;
  }

  if (blk.type === 'table') {
    const capEn = (blk.captionEn || '').trim();
    const capEnText = capEn ? `**Table:** ${capEn}` : blk.en;
    const capEnHtml = isLatex ? renderAcademicText(capEnText, doc.bibEntries) : escHtml(capEnText);
    const tableSource = String(blk.meta?.expandedTableTex || blk.rawTex || '');
    const tableHtml = isLatex ? renderLatexTableHtml(tableSource, doc.bibEntries) : null;
    const hasCapZh = Boolean(blk.captionZh && blk.captionZh.trim());
    return `
      <div class="table-box" id="blk-${escHtml(blk.id)}">
        ${
          canEditTex
            ? `
          <div class="block-toolbar">
            <span style="font-size:10.5px;color:var(--text-soft);margin-right:auto;font-family:monospace;">${escHtml(blk.id)}${blk.sourceSpan ? ` · L${blk.sourceSpan.startLine}` : ''}</span>
            ${hasCapZh ? `<button class="mini-btn" data-action="translate-block" data-sec-id="${escHtml(sec.id)}" data-block-id="${escHtml(blk.id)}" data-force="1" title="重新翻译此表注（原样保留 \\cite / \\ref / 公式）">🔄 重译表注</button>` : ''}
            <button class="mini-btn" data-action="toggle-edit-tex" data-block-id="${escHtml(blk.id)}">${state.editingTexBlockId === blk.id ? '收起源码' : '&lt;/&gt; 源码/微调'}</button>
            <button class="mini-btn" data-action="quick-revise-block" data-block-id="${escHtml(blk.id)}" data-sec-id="${escHtml(sec.id)}">✨ 请 Agent 改此表</button>
            <button class="mini-btn" data-action="add-direct-note" data-kind="block" data-target-id="${escHtml(blk.id)}" data-sec-id="${escHtml(sec.id)}" data-label="${escHtml((capEn || 'Table').slice(0, 42))}">✎ 批注</button>
          </div>
        `
            : ''
        }
        <div class="table-cap bi-row">
          <div class="bi-en" data-hl-block="${escHtml(blk.id)}" data-hl-lang="en">${capEnHtml}</div>
          <div class="bi-zh" ${hasCapZh ? `data-hl-block="${escHtml(blk.id)}" data-hl-lang="zh"` : ''}>
            ${
              hasCapZh
                ? `${blk.zhStale && !readOnly ? `<div class="stale-banner"><span>表注英文已改动，译文待同步</span><button class="mini-btn" data-action="translate-block" data-sec-id="${escHtml(sec.id)}" data-block-id="${escHtml(blk.id)}">🔄 同步译文</button></div>` : ''}${renderAcademicText(blk.captionZh!, doc.bibEntries)}`
                : `<div class="untranslated-box"><span>暂无表注翻译</span>${!readOnly ? `<button class="mini-btn" data-action="translate-block" data-sec-id="${escHtml(sec.id)}" data-block-id="${escHtml(blk.id)}">🌐 译表注</button>` : ''}</div>`
            }
          </div>
        </div>
        ${
          tableHtml
            ? tableHtml
            : `<div class="tex-table-fallback">该表格使用了自定义宏或外部文件，暂无法直接解析为网格预览；可点击上方「&lt;/&gt; 源码/微调」查看原始 LaTeX。</div>`
        }
        ${!readOnly ? renderTexInlineEditor(blk) : ''}
        ${!readOnly ? renderInlineProposalsForBlock(blk.id, state.proposals, state.expandedProposalIds, { oldZh: blk.captionZh, bibEntries: doc.bibEntries, defaultViewMode: state.proposalViewMode, hunkViewModes: state.proposalHunkViewModes }) : ''}
      </div>
    `;
  }

  const enHtml =
    blk.type === 'equation'
      ? renderEquationBlock(blk.rawTex || blk.en)
      : blk.meta?.isCode
        ? `<pre class="tex-code-block"><code>${escHtml(blk.en)}</code></pre>`
        : isLatex
          ? renderAcademicText(blk.en, doc.bibEntries)
          : escHtml(blk.en);

  const hasInPlaceReplace = !readOnly && hasPendingReplaceProposal(blk.id, state.proposals);

  return `
    <div class="bi-block-wrap" id="blk-${escHtml(blk.id)}">
      ${
        canEditTex
          ? `
        <div class="block-toolbar">
          <span style="font-size:10.5px;color:var(--text-soft);margin-right:auto;font-family:monospace;">${escHtml(blk.id)}${blk.sourceSpan ? ` · L${blk.sourceSpan.startLine}` : ''}</span>
          ${blk.zh && isBlockTranslatable(blk) ? `<button class="mini-btn" data-action="translate-block" data-sec-id="${escHtml(sec.id)}" data-block-id="${escHtml(blk.id)}" data-force="1" title="重新翻译此段（原样保留 \\cite / \\ref / 公式）">🔄 重译</button>` : ''}
          <button class="mini-btn" data-action="toggle-edit-tex" data-block-id="${escHtml(blk.id)}">${state.editingTexBlockId === blk.id ? '收起源码' : '&lt;/&gt; 源码/微调'}</button>
          <button class="mini-btn" data-action="quick-revise-block" data-block-id="${escHtml(blk.id)}" data-sec-id="${escHtml(sec.id)}">✨ 请 Agent 改此段</button>
          <button class="mini-btn" data-action="add-direct-note" data-kind="block" data-target-id="${escHtml(blk.id)}" data-sec-id="${escHtml(sec.id)}" data-label="${escHtml(sec.titleEn)}">✎ 批注</button>
        </div>
      `
          : ''
      }
      ${
        hasInPlaceReplace
          ? renderInlineProposalsForBlock(blk.id, state.proposals, state.expandedProposalIds, {
              oldZh: blk.zh,
              bibEntries: doc.bibEntries,
              filter: 'replace',
              defaultViewMode: state.proposalViewMode,
              hunkViewModes: state.proposalHunkViewModes,
            })
          : (() => {
              const staleBanner =
                blk.zhStale && !readOnly
                  ? `<div class="stale-banner"><span>英文已改动，中文译文待同步</span><button class="mini-btn" data-action="translate-block" data-sec-id="${escHtml(sec.id)}" data-block-id="${escHtml(blk.id)}">🔄 同步译文</button></div>`
                  : '';
              if (blk.type !== 'equation' && !blk.meta?.isCode && blk.zh) {
                const enParts = splitAlignedSubParagraphs(blk.en);
                const zhParts = splitAlignedSubParagraphs(blk.zh);
                if (enParts.length > 1 && enParts.length === zhParts.length) {
                  return enParts
                    .map(
                      (ep, idx) => `
      <div class="bi-row bi-subrow">
        <div class="bi-en" data-hl-block="${escHtml(blk.id)}" data-hl-lang="en">${isLatex ? renderAcademicText(ep, doc.bibEntries) : escHtml(ep)}</div>
        <div class="bi-zh" data-hl-block="${escHtml(blk.id)}" data-hl-lang="zh">${idx === 0 ? staleBanner : ''}${renderAcademicText(zhParts[idx], doc.bibEntries)}</div>
      </div>`,
                    )
                    .join('');
                }
              }
              return `
      <div class="bi-row">
        <div class="bi-en" data-hl-block="${escHtml(blk.id)}" data-hl-lang="en">${enHtml}</div>
        <div class="bi-zh" ${blk.zh ? `data-hl-block="${escHtml(blk.id)}" data-hl-lang="zh"` : ''}>
          ${
            blk.zh
              ? `${staleBanner}${renderAcademicText(blk.zh, doc.bibEntries)}`
              : !isBlockTranslatable(blk)
                ? `<div style="font-size:12px;color:var(--text-soft);font-style:italic;">${
                    blk.type === 'equation'
                      ? '（公式块 — 如需文字解读可点击批注或划词提问）'
                      : '（代码 / LaTeX 元数据块 — 补全中文时将自动跳过）'
                  }</div>`
                : `<div class="untranslated-box"><span>暂无中文对照</span>${!readOnly ? `<button class="mini-btn" data-action="translate-block" data-sec-id="${escHtml(sec.id)}" data-block-id="${escHtml(blk.id)}">🌐 译此段</button>` : ''}</div>`
          }
        </div>
      </div>`;
            })()
      }
      ${!readOnly ? renderTexInlineEditor(blk) : ''}
      ${!readOnly ? renderInlineProposalsForBlock(blk.id, state.proposals, state.expandedProposalIds, { oldZh: blk.zh, bibEntries: doc.bibEntries, filter: 'insert_after', defaultViewMode: state.proposalViewMode, hunkViewModes: state.proposalHunkViewModes }) : ''}
    </div>
  `;
}

function renderReaderTab(): string {
  const livePaper = state.paper;
  if (!livePaper) {
    return renderLibraryTab();
  }

  // Diff mode view (Writing mode only)
  if (state.workspaceMode === 'write' && state.diffMode !== 'off') {
    const baseVer = state.versions.find((v) => v.id === state.baseRef);
    const targetVer = state.versions.find((v) => v.id === state.targetRef);
    return `
      <div class="container">
        ${
          state.focusChapterFile
            ? `<div class="notice-banner notice-row notice-info"><span>📂 当前仅对比章节文件：<code>${escHtml(state.focusChapterFile)}</code></span><button class="mini-btn" data-action="focus-chapter" data-chapter="">查看整篇对比</button></div>`
            : ''
        }
        ${
          state.loadingDiff
            ? `<div class="card" style="text-align:center;color:var(--text-soft);padding:34px;">⏳ 正在计算版本差异...</div>`
            : renderDiffView({
                pairs: state.diffPairs,
                diffMode: state.diffMode,
                viewMode: state.viewMode,
                onlyChanged: state.diffOnlyChanged,
                focusChapterFile: state.focusChapterFile,
                baseLabel: baseVer?.label || state.baseRef,
                targetLabel: targetVer?.label || state.targetRef,
                bibEntries: livePaper.bibEntries,
              })
        }
      </div>
    `;
  }

  const readOnly = Boolean(state.historicalTargetDoc);
  const doc = state.historicalTargetDoc || livePaper;
  const isLatex = doc.sourceType === 'latex';

  const hasAbstractSection = doc.sections.some(
    (s) => s.id === 'sec_abstract' || s.titleEn.trim().toLowerCase() === 'abstract',
  );
  const visibleSections = state.focusChapterFile
    ? doc.sections
        .map((s) => {
          const blocks = s.blocks.filter(
            (b) => (b.sourceSpan?.fileRelPath || s.sourceFile) === state.focusChapterFile,
          );
          return s.sourceFile === state.focusChapterFile || blocks.length > 0 ? { ...s, blocks } : null;
        })
        .filter((s): s is Section => s !== null)
    : doc.sections;

  const untranslatedAll = visibleSections.some((s) =>
    s.blocks.some((b) => isBlockTranslatable(b) && (b.type === 'figure' ? !b.captionZh : !b.zh || b.zhStale)),
  );
  const targetVer = state.versions.find((v) => v.id === state.targetRef);

  return `
    <div class="container">
      ${
        readOnly
          ? `
        <div class="notice-banner notice-row notice-warn">
          <span>🕰 正在只读预览历史版本：<strong>${escHtml(targetVer?.label || state.targetRef)}</strong></span>
          <div style="display:flex;gap:6px;">
            <button class="mini-btn" data-action="set-diff-mode" data-diff-mode="inline">切到行内 Diff</button>
            <button class="mini-btn active" data-action="back-to-working">↩ 回到当前工作区</button>
          </div>
        </div>
      `
          : ''
      }
      ${
        state.focusChapterFile
          ? `
        <div class="notice-banner notice-row notice-info">
          <span>📂 分章专注模式：<code>${escHtml(state.focusChapterFile)}</code></span>
          <div style="display:flex;gap:6px;">
            ${
              !readOnly && isLatex
                ? `<button class="mini-btn" data-action="quick-revise-chapter" data-chapter="${escHtml(state.focusChapterFile)}">✨ 请 Agent 修改本章</button>`
                : ''
            }
            <button class="mini-btn" data-action="focus-chapter" data-chapter="">显示整篇论文</button>
          </div>
        </div>
      `
          : ''
      }
      ${
        doc.promptInjectionNotice
          ? `<div class="notice-banner notice-warn">🛡 ${escHtml(doc.promptInjectionNotice)}</div>`
          : ''
      }
      ${!readOnly && isLatex ? renderProposalStickyBar(state.proposals, state.proposalViewMode) : ''}

      <div class="card">
        <h1 class="paper-title-en">${escHtml(doc.titleEn)}</h1>
        ${doc.titleZh ? `<div class="paper-title-zh">${renderAcademicText(doc.titleZh, doc.bibEntries)}</div>` : ''}
        ${doc.authors ? `<div class="paper-authors">👤 ${escHtml(doc.authors)}</div>` : ''}
        ${
          doc.keywords?.length
            ? `<div class="paper-tags-row"><span class="paper-tags-label">Keywords</span>${doc.keywords.map((k) => `<span class="meta-chip">${escHtml(k)}</span>`).join('')}</div>`
            : ''
        }
        ${
          doc.ccsConcepts?.length
            ? `<div class="paper-tags-row"><span class="paper-tags-label">ACM CCS</span>${doc.ccsConcepts.map((c) => `<span class="meta-chip meta-chip-ccs">${escHtml(c.desc)}${c.significance ? ` <em>(${escHtml(c.significance)})</em>` : ''}</span>`).join('')}</div>`
            : ''
        }
        <div class="paper-meta">
          <span class="status-pill ${isLatex ? 'st-answered' : 'st-draft'}">${isLatex ? 'LaTeX 分章工程' : 'PDF 阅读'}</span>
          <span>ID: <code>${escHtml(doc.paperId)}</code></span>
          ${isLatex && doc.latex ? `<span>主文件: <code>${escHtml(doc.latex.mainTexRelPath)}</code> (${doc.latex.chapterFiles.length} 个 .tex)</span>` : ''}
          ${
            !readOnly && untranslatedAll
              ? `<button class="mini-btn" data-action="translate-section" data-sec-id="" data-label="整篇未译/过期内容">🌐 补全中文对照</button>`
              : ''
          }
          ${
            !readOnly
              ? `<button class="mini-btn" data-action="add-direct-note" data-kind="general" data-target-id="paper" data-sec-id="" data-label="总体评价">✎ 添加总体笔记</button>`
              : ''
          }
        </div>
      </div>

      ${
        doc.abstractEn && !hasAbstractSection && !state.focusChapterFile
          ? `
        <div class="card" id="sec-abstract">
          <div class="sec-head">
            <div>
              <h2 class="sec-en">Abstract</h2>
              ${
                !readOnly
                  ? `<div class="sec-tools">
                      <button class="mini-btn" data-action="add-direct-note" data-kind="section" data-target-id="abstract" data-sec-id="abstract" data-label="Abstract">✎ 记笔记</button>
                      ${!doc.abstractZh ? `<button class="mini-btn" data-action="translate-block" data-sec-id="abstract" data-block-id="abstract">🌐 译摘要</button>` : ''}
                    </div>`
                  : ''
              }
            </div>
            <h2 class="sec-zh">摘要</h2>
          </div>
          <div class="bi-row">
            <div class="bi-en" data-hl-block="abstract" data-hl-lang="en">${isLatex ? renderAcademicText(doc.abstractEn, doc.bibEntries) : escHtml(doc.abstractEn)}</div>
            <div class="bi-zh" ${doc.abstractZh ? 'data-hl-block="abstract" data-hl-lang="zh"' : ''}>
              ${
                doc.abstractZh
                  ? renderAcademicText(doc.abstractZh, doc.bibEntries)
                  : `<div class="untranslated-box"><span>暂无摘要翻译</span>${!readOnly ? `<button class="mini-btn" data-action="translate-block" data-sec-id="abstract" data-block-id="abstract">🌐 译摘要</button>` : ''}</div>`
              }
            </div>
          </div>
        </div>
      `
          : ''
      }

      ${visibleSections
        .map((sec) => {
          const hasUntranslated = sec.blocks.some(
            (b) => isBlockTranslatable(b) && (b.type === 'figure' ? !b.captionZh : !b.zh || b.zhStale),
          );
          const headingTag = sec.level === 2 ? 'h3' : 'h2';
          return `
            <div class="card" id="sec-${escHtml(sec.id)}">
              <div class="sec-head ${sec.level === 2 ? 'sub' : ''}">
                <div>
                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                    <${headingTag} class="sec-en">${escHtml(sec.titleEn)}</${headingTag}>
                    ${sec.sourceFile ? `<span class="sec-file-pill">${escHtml(sec.sourceFile)}</span>` : ''}
                  </div>
                  ${
                    !readOnly
                      ? `<div class="sec-tools">
                          <button class="mini-btn" data-action="add-direct-note" data-kind="section" data-target-id="${escHtml(sec.id)}" data-sec-id="${escHtml(sec.id)}" data-label="${escHtml(sec.titleEn)}">✎ 本节记笔记</button>
                          ${
                            isLatex
                              ? `<button class="mini-btn" data-action="quick-revise-section" data-sec-id="${escHtml(sec.id)}" data-label="${escHtml(sec.titleEn)}" ${sec.blocks.length === 0 ? 'data-is-empty="1"' : ''}>${sec.blocks.length === 0 ? '✨ 请 Agent 起草本节' : '✨ 请 Agent 改本节'}</button>`
                              : ''
                          }
                          ${
                            hasUntranslated
                              ? `<button class="mini-btn" data-action="translate-section" data-sec-id="${escHtml(sec.id)}" data-label="${escHtml(sec.titleEn)}">🌐 译本节</button>`
                              : sec.blocks.some((b) => isBlockTranslatable(b))
                                ? `<button class="mini-btn" data-action="translate-section" data-sec-id="${escHtml(sec.id)}" data-label="${escHtml(sec.titleEn)}" data-force="1" title="按最新规则重新翻译本节全部段落">🔄 重译本节</button>`
                                : ''
                          }
                        </div>`
                      : ''
                  }
                </div>
                <${headingTag} class="sec-zh">${renderAcademicText(sec.titleZh || sec.titleEn, doc.bibEntries)}</${headingTag}>
              </div>
              ${sec.blocks.map((blk) => renderBlock(blk, sec, doc, readOnly)).join('')}
              ${(() => {
                const secProps = !readOnly
                  ? renderInlineProposalsForSection(sec.id, state.proposals, state.expandedProposalIds, { bibEntries: doc.bibEntries, defaultViewMode: state.proposalViewMode, hunkViewModes: state.proposalHunkViewModes })
                  : '';
                if (secProps) return secProps;
                if (isLatex && sec.blocks.length === 0 && !readOnly) {
                  return `<div style="font-size:12px;color:var(--text-soft);padding:6px 2px;">（本节暂无正文 — 可点击「✨ 请 Agent 起草本节」或直接在对话栏要求 Agent 撰写并提交内联预览卡片）</div>`;
                }
                return '';
              })()}
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderReportsTab(): string {
  if (!state.paper) return renderLibraryTab();
  const isWrite = state.workspaceMode === 'write' && isWritePaper(state.paper);
  const kindMeta: Record<ReportRecord['kind'], { label: string; cls: string }> = {
    review: { label: '审稿意见', cls: 'st-pending' },
    reading_notes: { label: '精读笔记', cls: 'st-answered' },
    rebuttal: { label: 'Rebuttal', cls: 'st-ripple' },
    changelog: { label: '版本修订日志', cls: 'st-draft' },
  };

  return `
    <div class="container">
      <div class="card">
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
          <div>
            <h2 style="margin:0 0 4px;font-size:17px;">${isWrite ? '📝 审稿、Rebuttal 与版本修订日志' : '📝 精读笔记与审稿意见'}</h2>
            <div style="font-size:12.5px;color:var(--text-soft);">针对《${escHtml(state.paper.titleEn)}》持久化保存的报告与草稿</div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            <button class="icon-btn primary" data-action="synth-kind" data-kind="review">⚖️ 一键生成审稿意见</button>
            ${
              isWrite
                ? `
              ${state.reviews.items.length > 0 ? `<button class="icon-btn" data-action="generate-rebuttal">📝 导 Rebuttal</button>` : ''}
              ${state.baseRef ? `<button class="icon-btn" data-action="generate-changelog">📜 导修订日志</button>` : ''}
            `
                : `<button class="icon-btn" data-action="synth-kind" data-kind="reading_notes">📖 一键生成精读笔记</button>`
            }
            <button class="icon-btn" data-action="new-manual-report">+ 手动新建</button>
          </div>
        </div>
      </div>

      ${
        state.reports.length === 0
          ? `<div class="card" style="text-align:center;color:var(--text-soft);padding:36px;">暂无保存的报告。点击上方按钮，让 Agent 结合你的全部高亮与问答自动生成！</div>`
          : state.reports
              .map((rep) => {
                const isEditing = state.editingReportId === rep.id;
                const km = kindMeta[rep.kind] || kindMeta.review;
                return `
                  <div class="card" data-report-id="${escHtml(rep.id)}">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;border-bottom:1px solid var(--border-soft);padding-bottom:8px;">
                      <div>
                        <span class="status-pill ${km.cls}">${km.label}</span>
                        <strong style="margin-left:6px;">${escHtml(rep.title)}</strong>
                        <span style="margin-left:8px;font-size:11.5px;color:var(--text-soft);">${new Date(rep.updatedAt).toLocaleString()}</span>
                      </div>
                      <div style="display:flex;gap:5px;">
                        <button class="mini-btn" data-action="copy-report" data-report-id="${escHtml(rep.id)}">📋 复制</button>
                        <button class="mini-btn" data-action="toggle-edit-report" data-report-id="${escHtml(rep.id)}">${isEditing ? '取消编辑' : '✏ 编辑'}</button>
                        <button class="mini-btn" data-action="delete-report" data-report-id="${escHtml(rep.id)}">🗑 删除</button>
                      </div>
                    </div>
                    ${
                      isEditing
                        ? `
                          <input type="text" class="followup-input" style="width:100%;margin-bottom:8px;" data-rep-title="${escHtml(rep.id)}" value="${escHtml(rep.title)}" />
                          <textarea class="note-textarea" style="min-height:240px;" data-rep-body="${escHtml(rep.id)}">${escHtml(rep.contentMarkdown)}</textarea>
                          <div style="margin-top:8px;display:flex;justify-content:flex-end;">
                            <button class="icon-btn primary" data-action="save-edit-report" data-report-id="${escHtml(rep.id)}">保存修改</button>
                          </div>
                        `
                        : `<div class="md-body">${renderMarkdown(rep.contentMarkdown)}</div>`
                    }
                  </div>
                `;
              })
              .join('')
      }
    </div>
  `;
}

function renderLibraryTab(): string {
  const isWrite = state.workspaceMode === 'write';
  const modePapers = getPapersForMode(state.workspaceMode);
  const otherMode: WorkspaceMode = isWrite ? 'read' : 'write';
  const otherCount = getPapersForMode(otherMode).length;

  return `
    <div class="container">
      ${
        isWrite
          ? `
        <div class="card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <h2 style="margin:0;font-size:17px;">✍ 导入分章 LaTeX 写作工程</h2>
            <button class="mini-btn" data-action="set-workspace-mode" data-mode="read">切到 📖 读论文模式${otherCount > 0 ? ` (${otherCount} 篇)` : ''}</button>
          </div>
          <div style="font-size:12.5px;color:var(--text-soft);margin-bottom:8px;">
            自动展开 <code>\\input</code> / <code>\\include</code> 分章 <code>.tex</code>、<code>.bib</code> 参考文献与本地图表；支持 Git 版本对比、四栏中英 Diff、内联 AI 修改提案、一键编译与模拟顶会审稿。
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <input id="importLatexDir" class="followup-input" type="text" placeholder="输入本地 LaTeX 工程根目录绝对路径，例如 D:\\papers\\my-www2026" />
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <input id="importLatexMain" class="followup-input" style="flex:1;min-width:180px;" type="text" placeholder="可选：主 .tex 相对路径（留空自动识别 main.tex）" />
              <input id="importLatexTitle" class="followup-input" style="flex:1;min-width:180px;" type="text" placeholder="可选：自定义论文标题（留空读取 \\title{}）" />
            </div>
            <div>
              <button class="icon-btn primary" data-action="import-latex" ${state.importingLatex ? 'disabled' : ''}>
                ${state.importingLatex ? '⏳ 正在解析 LaTeX 工程...' : '⚡ 导入分章 LaTeX 工程'}
              </button>
            </div>
          </div>
        </div>
      `
          : `
        <div class="card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <h2 style="margin:0;font-size:17px;">📖 导入阅读 / 审稿 PDF</h2>
            <button class="mini-btn" data-action="set-workspace-mode" data-mode="write">切到 ✍ 写论文模式${otherCount > 0 ? ` (${otherCount} 项)` : ''}</button>
          </div>
          <div style="font-size:12.5px;color:var(--text-soft);margin-bottom:8px;">
            专注精读与论文审稿：支持中英对照、划词多高亮批注、问答与一键生成精读笔记 / 审稿意见，界面清爽无写作/Diff 干扰。
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <input id="importPdfPath" class="followup-input" type="text" placeholder="输入本地 PDF 绝对路径，例如 D:\\papers\\example.pdf" />
            <input id="importPdfTitle" class="followup-input" type="text" placeholder="可选：自定义论文英文标题（留空则自动从 PDF 首页识别）" />
            <div style="display:flex;flex-wrap:wrap;gap:8px;">
              <button class="icon-btn primary" data-action="import-fast" ${state.importingFast ? 'disabled' : ''}>
                ${state.importingFast ? '⏳ 正在解析 PDF...' : '⚡ 快速导入（秒级解析英文+原图，按需翻译）'}
              </button>
              <button class="icon-btn" data-action="import-bilingual">🌐 交由 Agent 完整中英对照导入</button>
            </div>
          </div>
        </div>
      `
      }

      <div class="card">
        <h2 style="margin:0 0 12px;font-size:17px;">${isWrite ? `📂 我的 LaTeX 写作工程 (${modePapers.length})` : `📚 我的阅读 / 审稿书库 (${modePapers.length})`}</h2>
        ${
          modePapers.length === 0
            ? `<div style="color:var(--text-soft);padding:20px 0;">${isWrite ? '暂无 LaTeX 写作工程。上方输入本地工程目录即可开始写作与版本对比。' : '书库暂无 PDF 论文。上方输入本地 PDF 路径即可开始精读与审稿。'}</div>`
            : modePapers
                .map(
                  (p) => `
                <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;border-bottom:1px solid var(--border-soft);">
                  <div style="min-width:220px;flex:1;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <span class="status-pill ${p.sourceType === 'latex' ? 'st-answered' : 'st-draft'}">${p.sourceType === 'latex' ? 'LaTeX' : 'PDF'}</span>
                      <span style="font-weight:700;">${escHtml(p.titleEn)}</span>
                      ${isWrite && p.pendingProposalCount ? `<span class="badge">${p.pendingProposalCount} 待审修改</span>` : ''}
                      ${isWrite && p.compiledPageCount ? `<span class="page-pill">📄 ${p.compiledPageCount} 页</span>` : ''}
                    </div>
                    ${p.titleZh ? `<div style="font-size:12.5px;color:var(--accent);">${escHtml(p.titleZh)}</div>` : ''}
                    <div style="font-size:12px;color:var(--text-soft);margin-top:2px;">
                      ${p.sectionCount} 节 · ${p.figureCount} 图 · ${p.noteCount} 条笔记 (${p.unansweredCount} 未答) · ${p.reportCount} 份报告
                    </div>
                  </div>
                  <div style="display:flex;gap:6px;">
                    <button class="icon-btn primary" data-action="open-paper" data-paper-id="${escHtml(p.paperId)}">${isWrite ? '打开写作' : '打开阅读'}</button>
                    <button class="icon-btn" data-action="export-paper-md" data-paper-id="${escHtml(p.paperId)}">⬇ 导出 MD</button>
                    <button class="icon-btn" data-action="delete-paper" data-paper-id="${escHtml(p.paperId)}">删除</button>
                  </div>
                </div>
              `,
                )
                .join('')
        }
      </div>
    </div>
  `;
}

function renderNotesDrawer(): string {
  if (!state.paper) return '<aside class="notes-drawer"></aside>';

  const filtered = state.notes.filter((n) => {
    if (state.filterTag !== 'all' && n.tagId !== state.filterTag) return false;
    if (state.filterStatus === 'unanswered' && n.status === 'answered') return false;
    if (state.filterStatus === 'answered' && n.status !== 'answered') return false;
    return true;
  });

  const appendNote = state.appendTargetNoteId
    ? state.notes.find((n) => n.id === state.appendTargetNoteId)
    : null;
  const assistantMsgIds = state.notes.flatMap((n) =>
    n.messages.filter((m) => m.role === 'assistant').map((m) => m.id),
  );
  const anyExpandedReply = assistantMsgIds.some((id) => !state.collapsedMsgIds.has(id));
  const isLatex = state.workspaceMode === 'write' && state.paper.sourceType === 'latex';
  const activeDrawerTab: DrawerTab = isLatex ? state.drawerTab : 'notes';
  const draftTargets = getBatchDraftTargets();
  const answeredCount = state.notes.filter((n) => n.status === 'answered').length;

  return `
    <aside class="notes-drawer" aria-label="${isLatex ? '右侧协作面板' : '右侧笔记与问答面板'}">
      ${
        isLatex
          ? `
        <div class="drawer-tabs">
          <button class="drawer-tab ${activeDrawerTab === 'notes' ? 'active' : ''}" data-action="set-drawer-tab" data-drawer-tab="notes">✎ 批注 (${state.notes.length})</button>
          <button class="drawer-tab ${activeDrawerTab === 'reviews' ? 'active' : ''}" data-action="set-drawer-tab" data-drawer-tab="reviews">⚖ 模拟审稿 (${state.reviews.items.length})</button>
          <button class="drawer-tab ${activeDrawerTab === 'lint' ? 'active' : ''}" data-action="set-drawer-tab" data-drawer-tab="lint">🩺 体检${state.lintIssues.length ? ` (${state.lintIssues.length})` : ''}</button>
        </div>
      `
          : ''
      }

      ${
        activeDrawerTab === 'notes'
          ? `
        <div class="drawer-head">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <strong style="font-size:13px;">${isLatex ? '批注与问答' : `笔记与问答 (${state.notes.length})`}</strong>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <label style="font-size:11px;display:inline-flex;align-items:center;gap:3px;cursor:pointer;color:var(--text-muted);" title="发送新一轮批量问题/修改时，自动清除上一轮已回答且未继续追问的记录">
                <input type="checkbox" id="autoClearAnsweredToggle" ${isAutoClearAnsweredEnabled() ? 'checked' : ''} /> 问新批清已答
              </label>
              ${
                state.canSendMessage
                  ? `<label style="font-size:11px;display:inline-flex;align-items:center;gap:3px;cursor:pointer;color:var(--text-muted);" title="开启后点击发给 Agent 将在后台新对话执行，不占用当前窗口">
                      <input type="checkbox" id="bgAskToggle" ${state.backgroundAsk ? 'checked' : ''} /> 后台静默问
                    </label>`
                  : ''
              }
            </div>
          </div>
          <div class="drawer-actions">
            <button class="mini-btn" data-action="add-direct-note" data-kind="general" data-target-id="paper" data-sec-id="" data-label="总体评价">+ 总体笔记</button>
            <button class="mini-btn" style="${draftTargets.length > 0 ? 'border-color:var(--accent);color:var(--accent);font-weight:600;' : 'opacity:0.55;'}" data-action="batch-ask" title="将右侧栏所有未发送的新批注一次性发给 Agent（已发/已答不会重复发送）">🤖 一键一起问 (${draftTargets.length})</button>
            ${
              isLatex
                ? `<button class="mini-btn" style="${draftTargets.length > 0 ? 'border-color:var(--tag-purple-fg);color:var(--tag-purple-fg);font-weight:600;' : 'opacity:0.55;'}" data-action="batch-revise" title="将右侧栏未发送的新批注一次性发给 Agent 生成内联修改提案（接受写回后自动清除对应批注）">✨ 一键批量改 (${draftTargets.length})</button>`
                : ''
            }
            ${
              answeredCount > 0
                ? `<button class="mini-btn" data-action="clear-answered-notes" title="清除所有已回答且无需追问的记录">🧹 清空已答 (${answeredCount})</button>`
                : ''
            }
            ${
              assistantMsgIds.length > 0
                ? `<button class="mini-btn" data-action="toggle-all-replies">${anyExpandedReply ? '↕ 折叠回答' : '↕ 展开回答'}</button>`
                : ''
            }
            <button class="mini-btn" data-action="open-synth">✨ 一键总结</button>
            <button class="mini-btn" data-action="copy-all-md">📋 复制 MD</button>
            <button class="mini-btn" data-action="refresh-poll">🔄 同步</button>
          </div>
        </div>

        <div class="drawer-filters">
          <button class="chip ${state.filterTag === 'all' ? 'active' : ''}" data-action="filter-tag" data-tag-id="all">全部标签</button>
          ${state.settings.tags
            .map(
              (t) => `<button class="chip ${state.filterTag === t.id ? 'active' : ''}" data-action="filter-tag" data-tag-id="${escHtml(t.id)}"><span class="dot dot-${escHtml(t.color)}"></span>${escHtml(t.label)}</button>`,
            )
            .join('')}
          <button class="chip ${state.filterStatus === 'unanswered' ? 'active' : ''}" data-action="filter-status" data-status="unanswered">待答</button>
          <button class="chip ${state.filterStatus === 'answered' ? 'active' : ''}" data-action="filter-status" data-status="answered">已答</button>
        </div>

        ${
          appendNote
            ? `
          <div class="notice-banner notice-row notice-info" style="margin:6px 10px 0;padding:6px 10px;border-radius:7px;">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">📌 划词自动追加到「${escHtml(appendNote.comment.slice(0, 16) || appendNote.sectionLabel)}」</span>
            <button class="mini-btn" data-action="exit-append-mode">完成</button>
          </div>
        `
            : ''
        }

        <div class="drawer-list">
          ${
            filtered.length === 0
              ? `<div style="text-align:center;color:var(--text-soft);font-size:12.5px;padding:30px 10px;">暂无符合条件的笔记。<br/>可在正文划词高亮，或点击每节标题下的「✎ 记笔记」。</div>`
              : filtered
                  .map((n) => {
                    const tag = getTagDef(n.tagId);
                    const isLock = state.appendTargetNoteId === n.id;
                    const statusBadge =
                      n.status === 'pending_agent'
                        ? '<span class="status-pill st-pending">等待 Agent</span>'
                        : n.status === 'answered'
                          ? '<span class="status-pill st-answered">已回答</span>'
                          : '<span class="status-pill st-draft">待发送</span>';
                    return `
                      <div class="note-card ${state.activeNoteId === n.id ? 'active-card' : ''}" data-note-id="${escHtml(n.id)}" style="border-left-color:var(--tag-${escHtml(tag.color)}-fg);">
                        <div class="note-card-top">
                          <span class="note-sec-link" data-action="jump-note" data-note-id="${escHtml(n.id)}">§ ${escHtml(n.sectionLabel || '总体')}</span>
                          <div style="display:flex;align-items:center;gap:4px;">
                            ${statusBadge}
                            <select class="mini-btn" data-action="change-note-tag" data-note-id="${escHtml(n.id)}">
                              ${state.settings.tags
                                .map(
                                  (t) => `<option value="${escHtml(t.id)}" ${t.id === n.tagId ? 'selected' : ''}>${escHtml(t.label)}</option>`,
                                )
                                .join('')}
                            </select>
                            <button class="mini-btn" data-action="delete-note" data-note-id="${escHtml(n.id)}" title="删除">✕</button>
                          </div>
                        </div>

                        ${
                          n.highlights.length > 0
                            ? `<div class="note-quotes">${n.highlights
                                .map(
                                  (h, idx) => `
                                <div class="note-quote" data-action="jump-hl" data-hl-id="${escHtml(h.hlId)}" data-target-id="${escHtml(n.targetId)}">
                                  ${n.highlights.length > 1 ? `<div style="font-size:10.5px;color:var(--text-soft);">引文 ${idx + 1} · ${escHtml(h.sectionLabel)}</div>` : ''}
                                  <div>“${escHtml(h.quote)}”</div>
                                  <button class="note-quote-rm" data-action="remove-hl" data-note-id="${escHtml(n.id)}" data-hl-id="${escHtml(h.hlId)}" title="仅移除此高亮">✕</button>
                                </div>
                              `,
                                )
                                .join('')}</div>`
                            : ''
                        }

                        <textarea class="note-textarea" data-note-comment="${escHtml(n.id)}" placeholder="输入批注、修改要求或审稿意见（自动保存）...">${escHtml(n.comment)}</textarea>

                        <div class="note-card-actions">
                          <button class="mini-btn ${isLock ? 'active' : ''}" data-action="toggle-append-mode" data-note-id="${escHtml(n.id)}">
                            ${isLock ? '📌 结束追加' : '+ 追加高亮'}
                          </button>
                          <div style="display:flex;gap:4px;flex-wrap:wrap;">
                            ${
                              isLatex
                                ? `<button class="mini-btn" data-action="revise-from-note" data-note-id="${escHtml(n.id)}" data-variants="1" title="让 Agent 结合此批注直接提交行内修改提案">✨ 提修改</button>
                                   <button class="mini-btn" data-action="revise-from-note" data-note-id="${escHtml(n.id)}" data-variants="2" title="让 Agent 生成 2 份候选修改方案">✨×2</button>`
                                : ''
                            }
                            <button class="mini-btn" style="border-color:var(--accent);color:var(--accent);" data-action="ask-note" data-note-id="${escHtml(n.id)}">
                              🤖 ${n.messages.length ? '重问' : '问答'}
                            </button>
                          </div>
                        </div>

                        ${renderThreadMessages(n)}
                        ${
                          n.messages.length > 0
                            ? `<div class="followup-row">
                                <input class="followup-input" type="text" placeholder="继续追问..." data-drawer-followup="${escHtml(n.id)}" />
                                <button class="mini-btn" data-action="send-drawer-followup" data-note-id="${escHtml(n.id)}">发送</button>
                                ${
                                  n.status === 'answered'
                                    ? `<button class="mini-btn accept" data-action="resolve-clear-note" data-note-id="${escHtml(n.id)}" title="无需后续追问，标记完成并清除">✓ 完成并清除</button>`
                                    : ''
                                }
                              </div>`
                            : ''
                        }
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>
      `
          : activeDrawerTab === 'reviews'
            ? renderReviewsDrawerTab({
                paper: state.paper,
                runs: state.reviews.runs,
                items: state.reviews.items,
                jobs: state.reviews.paperReviewJobs,
                collapsedReviewIds: state.collapsedReviewIds,
                reviewFilter: state.reviewFilter,
                baseRef: state.baseRef,
              })
            : renderLintDrawerTab(state.lintIssues, state.runningLint)
      }
    </aside>
  `;
}

function renderToc(): string {
  if (state.tab !== 'reader' || !state.paper) return '';
  const doc = state.historicalTargetDoc || state.paper;
  const figs = doc.sections.flatMap((s) => s.blocks.filter((b) => b.type === 'figure'));
  const chapterFiles = doc.latex?.chapterFiles || [];

  const pendingByFile = new Map<string, number>();
  for (const b of state.proposals) {
    if (b.status !== 'open') continue;
    const v = b.variants.find((x) => x.id === b.activeVariantId) || b.variants[0];
    for (const h of v?.hunks || []) {
      if (h.status === 'pending' && h.fileRelPath) {
        pendingByFile.set(h.fileRelPath, (pendingByFile.get(h.fileRelPath) || 0) + 1);
      }
    }
  }

  return `
    <aside class="toc-pane">
      ${
        chapterFiles.length > 1
          ? `
        <div class="toc-group">分章文件 (.tex)</div>
        <a class="toc-link ${!state.focusChapterFile ? 'active' : ''}" data-action="focus-chapter" data-chapter="">
          <span>📚 整篇论文</span>
          <span style="font-size:11px;color:var(--text-soft);">${chapterFiles.length}</span>
        </a>
        ${chapterFiles
          .map((f) => {
            const pCount = pendingByFile.get(f) || 0;
            return `
              <a class="toc-link ${state.focusChapterFile === f ? 'active' : ''}" data-action="focus-chapter" data-chapter="${escHtml(f)}" title="${escHtml(f)}">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(f.split('/').pop() || f)}</span>
                ${pCount > 0 ? `<span class="badge">${pCount}</span>` : ''}
              </a>
            `;
          })
          .join('')}
      `
          : ''
      }
      ${
        figs.length > 0
          ? `
        <div class="toc-group">图表快捷跳转</div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;padding:0 6px 8px;">
          ${figs
            .map(
              (f, idx) => `<button class="mini-btn" data-action="scroll-to" data-el="blk-${escHtml(f.id)}">Fig ${idx + 1}</button>`,
            )
            .join('')}
        </div>
      `
          : ''
      }
      <div class="toc-group">论文章节</div>
      ${doc.abstractEn && !doc.sections.some((s) => s.id === 'sec_abstract') ? `<a class="toc-link" data-action="scroll-to" data-el="sec-abstract">Abstract / 摘要</a>` : ''}
      ${doc.sections
        .filter(
          (s) =>
            !state.focusChapterFile ||
            s.sourceFile === state.focusChapterFile ||
            s.blocks.some((b) => (b.sourceSpan?.fileRelPath || s.sourceFile) === state.focusChapterFile),
        )
        .map(
          (s) => `<a class="toc-link ${s.level === 2 ? 'sub' : ''}" data-action="scroll-to" data-el="sec-${escHtml(s.id)}"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(s.titleEn)}</span></a>`,
        )
        .join('')}
    </aside>
  `;
}

function render(): void {
  applyBodyClasses();

  const activeEl = document.activeElement as HTMLElement | null;
  const activeNoteAttr = activeEl?.getAttribute('data-note-comment');
  const activeTexEditorId =
    activeEl?.id === 'texEditorRaw' || activeEl?.id === 'texEditorZh' ? activeEl.id : null;
  const selStart = (activeEl as HTMLTextAreaElement | HTMLInputElement | null)?.selectionStart;
  const selEnd = (activeEl as HTMLTextAreaElement | HTMLInputElement | null)?.selectionEnd;

  const openProposals = countOpenProposalHunks(state.proposals);
  const isWriteMode = state.workspaceMode === 'write';
  const modePapers = getPapersForMode(state.workspaceMode);

  const topbar = `
    <header class="topbar">
      <div class="topbar-left">
        ${state.tab === 'reader' && state.paper ? `<button class="icon-btn" data-action="toggle-toc" title="${isWriteMode ? '目录与分章列表' : '论文目录与图表'}">☰</button>` : ''}
        <div class="seg mode-switch" title="切换工作模式：读论文与审稿 / LaTeX 论文写作">
          <button class="${!isWriteMode ? 'active' : ''}" data-action="set-workspace-mode" data-mode="read">📖 读论文</button>
          <button class="${isWriteMode ? 'active' : ''}" data-action="set-workspace-mode" data-mode="write">✍ 写论文</button>
        </div>
        <select class="paper-select" id="paperSelect" title="${isWriteMode ? '切换当前 LaTeX 写作工程' : '切换当前阅读论文'}">
          ${
            modePapers.length === 0
              ? `<option value="">${isWriteMode ? '暂无 LaTeX 写作工程' : '暂无阅读 PDF 论文'}</option>`
              : modePapers
                  .map(
                    (p) => `<option value="${escHtml(p.paperId)}" ${p.paperId === state.activePaperId ? 'selected' : ''}>${isWriteMode ? '📝 ' : '📄 '}${escHtml(p.titleEn)}</option>`,
                  )
                  .join('')
          }
        </select>
        <div class="seg">
          <button class="${state.tab === 'reader' ? 'active' : ''}" data-action="set-tab" data-tab="reader">${isWriteMode ? '写作' : '阅读'}</button>
          <button class="${state.tab === 'reports' ? 'active' : ''}" data-action="set-tab" data-tab="reports">报告 (${state.reports.length})</button>
          <button class="${state.tab === 'library' ? 'active' : ''}" data-action="set-tab" data-tab="library">${isWriteMode ? '项目/导入' : '书库/导入'}</button>
        </div>
      </div>
      <div class="topbar-right">
        ${
          state.tab === 'reader' && state.paper
            ? `
          <div class="seg" title="${isWriteMode ? '语言视图（与双栏对比组合可自动展开 4 栏：[旧英|新英|旧中|新中]）' : '切换中英对照 / 纯中文 / 纯英文'}">
            <button class="${state.viewMode === 'bilingual' ? 'active' : ''}" data-action="set-view" data-view="bilingual">中英</button>
            <button class="${state.viewMode === 'zh' ? 'active' : ''}" data-action="set-view" data-view="zh">中</button>
            <button class="${state.viewMode === 'en' ? 'active' : ''}" data-action="set-view" data-view="en">英</button>
          </div>
          <button class="icon-btn" data-action="font-dec">A-</button>
          <button class="icon-btn" data-action="font-inc">A+</button>
        `
            : ''
        }
        <button class="icon-btn ${state.settingsModalOpen ? 'active' : ''}" data-action="open-settings" title="全局设置：API 与翻译、写作 Skills、术语风格、高亮标签">⚙ 设置</button>
        ${
          state.paper
            ? `<button class="icon-btn ${state.drawerOpen ? 'active' : ''}" data-action="toggle-drawer">
                ${isWriteMode ? '✎ 协作' : '✎ 笔记'} <span class="badge">${state.notes.length}</span>
                ${isWriteMode && openProposals > 0 ? `<span class="badge badge-amber" title="待审修改提案">${openProposals}改</span>` : ''}
              </button>`
            : ''
        }
      </div>
    </header>
  `;

  const subbar =
    isWriteMode && state.tab === 'reader' && state.paper && isWritePaper(state.paper)
      ? renderWritingSubbar({
          paper: state.paper,
          versions: state.versions,
          baseRef: state.baseRef,
          targetRef: state.targetRef,
          diffMode: state.diffMode,
          diffOnlyChanged: state.diffOnlyChanged,
          diffStats: state.diffStats,
          undoCount: state.undoCount,
          redoCount: state.redoCount,
          compileState: state.compileState,
          customCompileChains: state.settings.customCompileChains,
        })
      : '';

  const mainHtml =
    state.tab === 'reader'
      ? renderReaderTab()
      : state.tab === 'reports'
        ? renderReportsTab()
        : renderLibraryTab();

  appRoot.innerHTML = `
    ${topbar}
    ${subbar}
    <div class="shell">
      ${renderToc()}
      <main class="main-pane">${mainHtml}</main>
      ${renderNotesDrawer()}
    </div>
  `;

  if (state.paper && state.compileMenuOpen) {
    compileMenu.innerHTML = renderCompileDropdownMenu(
      state.paper,
      state.compileState,
      state.settings.customCompileChains,
    );
  }

  applyHighlightsToDom();
  renderSelToolbar();

  if (activeNoteAttr) {
    const ta = document.querySelector<HTMLTextAreaElement>(
      `textarea[data-note-comment="${CSS.escape(activeNoteAttr)}"]`,
    );
    if (ta) {
      ta.focus();
      if (typeof selStart === 'number' && typeof selEnd === 'number') {
        ta.setSelectionRange(selStart, selEnd);
      }
    }
  } else if (activeTexEditorId) {
    const el = document.getElementById(activeTexEditorId) as HTMLTextAreaElement | HTMLInputElement | null;
    if (el) {
      el.focus();
      if (typeof selStart === 'number' && typeof selEnd === 'number') {
        el.setSelectionRange(selStart, selEnd);
      }
    }
  }
}

function renderSelToolbar(): void {
  selToolbar.innerHTML = `
    ${state.settings.tags
      .map(
        (t) => `<button data-sel-tag="${escHtml(t.id)}"><span class="dot dot-${escHtml(t.color)}"></span>${escHtml(t.label)}</button>`,
      )
      .join('')}
    <span style="width:1px;height:14px;background:rgba(255,255,255,0.22);margin:0 2px;"></span>
    <button data-sel-action="append">＋追加到笔记</button>
    ${state.paper?.sourceType === 'latex' ? `<button data-sel-action="revise">✨ 改写此句</button>` : ''}
    <button data-sel-action="translate">🌐 译此段</button>
  `;
}

function renderSynthModal(): void {
  synthModalBody.innerHTML = `
    <div style="font-size:13px;color:var(--text-muted);margin-bottom:12px;">
      基于当前论文的 <strong>${state.notes.length}</strong> 条高亮笔记与问答记录，由 Agent 自动整理并保存到「报告」标签页：
    </div>
    <div style="display:flex;flex-direction:column;gap:8px;">
      <button class="icon-btn primary" style="justify-content:center;height:38px;" data-action="synth-kind" data-kind="review">
        ⚖️ 生成完整审稿意见（Peer Review）
      </button>
      <button class="icon-btn" style="justify-content:center;height:38px;" data-action="synth-kind" data-kind="reading_notes">
        📖 生成精读笔记总结（Reading Notes）
      </button>
    </div>
  `;
  synthModal.classList.add('open');
  syncModalScrollLock();
}

// =========================================================================
// Undo / Redo Actions
// =========================================================================

async function performUndo(): Promise<void> {
  if (!state.paper || state.undoCount === 0) return;
  try {
    const res = await callTool<{
      paper?: PaperDocument;
      paperRev?: number;
      proposals?: ProposalBatch[];
      proposalsRev?: number;
      historyRev: number;
      undoCount: number;
      redoCount: number;
      undoneSummary?: string;
    }>('app_undo_edit', { paper_id: state.paper.paperId });
    if (res.paper) state.paper = res.paper;
    if (typeof res.paperRev === 'number') state.paperRev = res.paperRev;
    if (res.proposals) state.proposals = res.proposals;
    if (typeof res.proposalsRev === 'number') state.proposalsRev = res.proposalsRev;
    state.historyRev = res.historyRev;
    state.undoCount = res.undoCount;
    state.redoCount = res.redoCount;
    showToast(`已撤销：${res.undoneSummary || '上次修改'}`);
    if (state.diffMode !== 'off') void refreshDiffOrHistoricalView();
    else render();
  } catch (err) {
    showToast('撤销失败: ' + (err instanceof Error ? err.message : String(err)));
  }
}

async function performRedo(): Promise<void> {
  if (!state.paper || state.redoCount === 0) return;
  try {
    const res = await callTool<{
      paper?: PaperDocument;
      paperRev?: number;
      proposals?: ProposalBatch[];
      proposalsRev?: number;
      historyRev: number;
      undoCount: number;
      redoCount: number;
      redoneSummary?: string;
    }>('app_redo_edit', { paper_id: state.paper.paperId });
    if (res.paper) state.paper = res.paper;
    if (typeof res.paperRev === 'number') state.paperRev = res.paperRev;
    if (res.proposals) state.proposals = res.proposals;
    if (typeof res.proposalsRev === 'number') state.proposalsRev = res.proposalsRev;
    state.historyRev = res.historyRev;
    state.undoCount = res.undoCount;
    state.redoCount = res.redoCount;
    showToast(`已重做：${res.redoneSummary || '修改'}`);
    if (state.diffMode !== 'off') void refreshDiffOrHistoricalView();
    else render();
  } catch (err) {
    showToast('重做失败: ' + (err instanceof Error ? err.message : String(err)));
  }
}

// =========================================================================
// Event Delegation
// =========================================================================

document.addEventListener('click', async (e) => {
  const target = e.target as HTMLElement;

  // Close compile dropdown if clicking outside it and outside trigger
  if (state.compileMenuOpen && !target.closest('#compileMenu') && !target.closest('[data-action="toggle-compile-menu"]')) {
    closeCompileMenu();
  }

  // Click citation / ref pill -> pin rich floating popover card
  const clickedCite = target.closest<HTMLElement>('.cite-pill');
  if (clickedCite?.dataset.citeKey) {
    e.stopPropagation();
    showCitePopover(clickedCite, clickedCite.dataset.citeKey, true);
    return;
  }
  const clickedRef = target.closest<HTMLElement>('.ref-pill');
  if (clickedRef?.dataset.refLabel) {
    e.stopPropagation();
    showRefPopover(clickedRef, clickedRef.dataset.refLabel, true);
    return;
  }
  if (!target.closest('#citePopover')) {
    closeCitePopover();
  }

  // Click highlight mark -> jump to drawer card
  const mark = target.closest<HTMLElement>('mark.hl');
  if (mark) {
    const noteId = mark.dataset.noteId;
    if (noteId) {
      state.drawerOpen = true;
      state.drawerTab = 'notes';
      state.activeNoteId = noteId;
      state.filterTag = 'all';
      state.filterStatus = 'all';
      render();
      focusNoteTextarea(noteId);
    }
    return;
  }

  // Selection toolbar button
  const selBtn = target.closest<HTMLElement>('#selToolbar button');
  if (selBtn) {
    const tagId = selBtn.dataset.selTag;
    const selAct = selBtn.dataset.selAction;
    if (tagId) {
      await createNoteFromSelection(tagId);
      return;
    }
    if (selAct === 'revise' && pendingSelectionRange && state.paper) {
      const anchor = extractAnchorFromRange(pendingSelectionRange);
      window.getSelection()?.removeAllRanges();
      selToolbar.classList.remove('show');
      pendingSelectionRange = null;
      if (anchor) {
        const prompt = buildRevisionProposalPrompt({
          paper: state.paper,
          blockId: anchor.blockId,
          sectionId: anchor.sectionId,
          instruction: `请重点改写并润色这段话中的选中内容：“${anchor.quote}”，保持周围上下文衔接自然。`,
          variants: 2,
        });
        const ok = await sendToAgent(prompt);
        if (ok) showToast('已发给 Agent 生成 2 份候选改写提案');
      }
      return;
    }
    if (selAct === 'translate' && pendingSelectionRange) {
      const anchor = extractAnchorFromRange(pendingSelectionRange);
      window.getSelection()?.removeAllRanges();
      selToolbar.classList.remove('show');
      pendingSelectionRange = null;
      if (anchor) {
        await requestTranslation({
          sectionId: anchor.sectionId,
          blockIds: [anchor.blockId],
          label: anchor.sectionLabel,
        });
      }
      return;
    }
    if (selAct === 'append' && pendingSelectionRange) {
      if (!state.notes.length) {
        showToast('暂无已有笔记，请先选择标签新建一条');
        return;
      }
      appendPickerList.innerHTML = state.notes
        .map((n) => {
          const t = getTagDef(n.tagId);
          const preview = n.comment.trim() || n.highlights[0]?.quote || '（暂无文字）';
          return `
            <button class="mini-btn" style="justify-content:space-between;width:100%;padding:6px 8px;" data-pick-append="${escHtml(n.id)}">
              <span style="display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                <span class="dot dot-${escHtml(t.color)}"></span>
                <span>§ ${escHtml(n.sectionLabel)} · ${escHtml(preview.slice(0, 22))}</span>
              </span>
              <span style="color:var(--text-soft);">${n.highlights.length}处</span>
            </button>
          `;
        })
        .join('');
      const tbRect = selToolbar.getBoundingClientRect();
      appendPicker.style.top = `${Math.min(window.innerHeight - 280, tbRect.bottom + 6)}px`;
      appendPicker.style.left = `${Math.min(window.innerWidth - 310, Math.max(10, tbRect.left))}px`;
      appendPicker.classList.add('show');
      return;
    }
  }

  const pickAppend = target.closest<HTMLElement>('[data-pick-append]');
  if (pickAppend && pendingSelectionRange) {
    const noteId = pickAppend.dataset.pickAppend!;
    await appendSelectionToNote(noteId, pendingSelectionRange);
    return;
  }

  // Tag manager actions (inside Settings Modal -> Tags)
  if (target.id === 'addTagSubmitBtn') {
    const labelInput = document.getElementById('newTagLabel') as HTMLInputElement;
    const colorSel = document.getElementById('newTagColor') as HTMLSelectElement;
    const label = labelInput.value.trim();
    if (!label) return;
    const newTag: TagDef = {
      id: `tag_${Date.now().toString(36)}`,
      label,
      color: colorSel.value as TagColor,
    };
    const nextTags = [...state.settings.tags, newTag];
    const res = await callTool<{ settings: ReaderSettings }>('app_save_settings', {
      settings: { tags: nextTags },
    });
    state.settings = res.settings;
    renderSettingsModal();
    render();
    showToast(`已添加标签「${label}」`);
    return;
  }
  const delTagBtn = target.closest<HTMLElement>('[data-tag-del]');
  if (delTagBtn) {
    const idx = Number(delTagBtn.dataset.tagDel);
    if (state.settings.tags.length <= 1) return;
    const nextTags = state.settings.tags.filter((_, i) => i !== idx);
    const res = await callTool<{ settings: ReaderSettings }>('app_save_settings', {
      settings: { tags: nextTags },
    });
    state.settings = res.settings;
    renderSettingsModal();
    render();
    showToast('已删除标签');
    return;
  }

  const actEl = target.closest<HTMLElement>('[data-action]');
  if (!actEl) return;
  const action = actEl.dataset.action;

  switch (action) {
    case 'close-generic-modal':
      closeGenericModal();
      break;
    case 'toggle-toc':
      if (window.innerWidth <= 900) document.body.classList.toggle('toc-mobile-open');
      else {
        state.tocOpen = !state.tocOpen;
        applyBodyClasses();
      }
      break;
    case 'toggle-drawer':
      state.drawerOpen = !state.drawerOpen;
      applyBodyClasses();
      break;
    case 'set-drawer-tab':
      state.drawerTab = (actEl.dataset.drawerTab as DrawerTab) || 'notes';
      render();
      break;
    case 'set-workspace-mode': {
      const nextMode = (actEl.dataset.mode as WorkspaceMode) || 'read';
      if (nextMode === state.workspaceMode) break;
      state.workspaceMode = nextMode;
      closeCompileMenu();
      clearTexEditorState();
      if (nextMode === 'read') state.drawerTab = 'notes';

      const modePapers = getPapersForMode(nextMode);
      const preferredId = nextMode === 'write' ? state.lastWritePaperId : state.lastReadPaperId;
      const targetId =
        (preferredId && modePapers.some((p) => p.paperId === preferredId) ? preferredId : null) ||
        modePapers[0]?.paperId ||
        null;

      if (targetId) {
        await openPaper(targetId, true);
      } else {
        activePaperSessionGen++;
        state.activePaperId = null;
        state.paper = null;
        state.notes = [];
        state.reports = [];
        state.proposals = [];
        state.reviews = { runs: [], items: [], paperReviewJobs: [] };
        state.versions = [];
        state.isGitRepo = false;
        state.diffMode = 'off';
        state.targetRef = 'working';
        state.baseRef = '';
        state.historicalTargetDoc = null;
        state.diffPairs = [];
        state.diffStats = null;
        state.compileState = null;
        state.focusChapterFile = null;
        state.tab = 'library';
        render();
      }
      break;
    }
    case 'close-cite-popover':
      closeCitePopover();
      break;
    case 'copy-cite-cmd': {
      const cmd = actEl.dataset.rawCmd || `\\cite{${actEl.dataset.citeKey || ''}}`;
      await copyText(cmd);
      showToast(`已复制 ${cmd}`);
      break;
    }
    case 'copy-cite-formatted': {
      const key = actEl.dataset.citeKey || '';
      const entry = state.paper?.bibEntries?.[key];
      if (!entry) break;
      const formatted = formatPlainCitation(entry);
      await copyText(formatted);
      showToast('已复制格式化引文');
      break;
    }
    case 'jump-ref-target': {
      const elId = actEl.dataset.el;
      closeCitePopover();
      if (elId) {
        const el = document.getElementById(elId);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.classList.remove('hl-flash');
          void el.offsetWidth;
          el.classList.add('hl-flash');
        }
      }
      break;
    }
    case 'open-external-url': {
      e.preventDefault();
      const url = actEl.dataset.url || (actEl as HTMLAnchorElement).href;
      if (!url) break;
      try {
        await app.openLink({ url });
      } catch {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
      break;
    }
    case 'copy-review-item': {
      const iid = actEl.dataset.itemId!;
      const it = state.reviews.items.find((x) => x.id === iid);
      if (it) {
        await copyText(`### [${it.category.toUpperCase()}] ${it.title}\n\n${it.content}`);
        showToast('已复制此条审稿意见');
      }
      break;
    }
    case 'set-tab':
      state.tab = (actEl.dataset.tab as ActiveTab) || 'reader';
      closeCompileMenu();
      render();
      if (state.tab === 'reader') void preloadVisibleFigures();
      break;
    case 'set-view':
      state.viewMode = (actEl.dataset.view as ViewMode) || 'bilingual';
      applyBodyClasses();
      void callTool('app_save_settings', { settings: { defaultViewMode: state.viewMode } }).catch(() => {});
      render();
      break;
    case 'font-inc':
      state.fontSizePx = Math.min(22, state.fontSizePx + 1);
      applyBodyClasses();
      void callTool('app_save_settings', { settings: { fontSizePx: state.fontSizePx } }).catch(() => {});
      break;
    case 'font-dec':
      state.fontSizePx = Math.max(12, state.fontSizePx - 1);
      applyBodyClasses();
      void callTool('app_save_settings', { settings: { fontSizePx: state.fontSizePx } }).catch(() => {});
      break;
    case 'focus-chapter':
      state.focusChapterFile = actEl.dataset.chapter || null;
      render();
      break;
    case 'scroll-to': {
      const elId = actEl.dataset.el;
      if (elId) document.getElementById(elId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      document.body.classList.remove('toc-mobile-open');
      break;
    }

    // ---- Version & Diff Actions ----
    case 'set-diff-mode':
      clearTexEditorState();
      state.diffMode = (actEl.dataset.diffMode as DiffMode) || 'off';
      await refreshDiffOrHistoricalView();
      break;
    case 'toggle-diff-only':
      state.diffOnlyChanged = !state.diffOnlyChanged;
      render();
      break;
    case 'back-to-working':
      clearTexEditorState();
      state.targetRef = 'working';
      state.historicalTargetDoc = null;
      state.diffMode = 'off';
      render();
      break;
    case 'open-create-version':
      openCreateVersionModal();
      break;
    case 'submit-create-version': {
      if (!state.paper) break;
      const tagInp = document.getElementById('verTagInput') as HTMLInputElement | null;
      const msgInp = document.getElementById('verMsgInput') as HTMLInputElement | null;
      const tagName = tagInp?.value.trim() || '';
      if (!tagName) {
        showToast('请输入版本号名称');
        return;
      }
      try {
        const res = await callTool<{
          mode: 'git' | 'snapshot';
          version: VersionRef;
          committedFiles: string[];
          versions: VersionRef[];
          isGitRepo: boolean;
        }>('app_create_version', {
          paper_id: state.paper.paperId,
          tag_name: tagName,
          message: msgInp?.value.trim() || undefined,
        });
        state.versions = res.versions || [];
        state.isGitRepo = Boolean(res.isGitRepo);
        state.baseRef = res.version.id;
        closeGenericModal();
        showToast(
          res.mode === 'git'
            ? `已创建 Git 版号「${tagName}」${res.committedFiles?.length ? `（已提交 ${res.committedFiles.length} 个 .tex/.bib）` : '（工作区干净，直接打标签）'} 并缓存译文`
            : `已保存本地版本快照「${tagName}」`,
        );
        render();
      } catch (err) {
        showToast('存版号失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'export-revised-tex': {
      if (!state.paper || !state.baseRef) break;
      try {
        const res = await callTool<{ exportDir: string; mainTexPath: string; filesWritten: string[]; changedFiles: string[] }>('app_export_revised_latex', {
          paper_id: state.paper.paperId,
          base_ref: state.baseRef,
          target_ref: state.targetRef || 'working',
        });
        openGenericModal(
          '⬇ 已导出标色修订版 .tex',
          `
            <div class="notice-banner notice-ok">已生成带新增标蓝（<code>\\pradd</code>）与删除标红线（<code>\\prdel</code>）的独立修订目录，不覆盖原文件：</div>
            <div class="form-row">
              <label>输出目录</label>
              <div style="display:flex;gap:6px;">
                <input class="followup-input" readonly value="${escHtml(res.exportDir)}" />
                <button class="mini-btn" data-action="copy-text" data-text="${escHtml(res.exportDir)}">📋 复制路径</button>
              </div>
            </div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:8px;">
              共写入 ${res.filesWritten.length} 个文件（其中 ${res.changedFiles.length} 个有变更）：<code>${escHtml(res.changedFiles.join(', ') || res.filesWritten.join(', '))}</code>
            </div>
          `,
          540,
        );
      } catch (err) {
        showToast('导出修订版 .tex 失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }

    // ---- LaTeX Compile Actions ----
    case 'run-compile': {
      if (!state.paper) break;
      closeCompileMenu();
      try {
        const res = await callTool<{ compileState: CompileJobState }>('app_start_compile', {
          paper_id: state.paper.paperId,
        });
        state.compileState = res.compileState;
        state.pendingActivityUntil = Date.now() + 120_000;
        render();
        showToast(`开始编译 (${res.compileState.recipeLabel || COMPILE_RECIPE_LABELS[res.compileState.recipe]})...`);
      } catch (err) {
        showToast('启动编译失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'toggle-compile-menu': {
      if (!state.paper) break;
      state.compileMenuOpen = !state.compileMenuOpen;
      if (state.compileMenuOpen) {
        compileMenu.innerHTML = renderCompileDropdownMenu(
          state.paper,
          state.compileState,
          state.settings.customCompileChains,
        );
        const rect = actEl.getBoundingClientRect();
        compileMenu.style.top = `${rect.bottom + 4}px`;
        compileMenu.style.left = `${Math.max(10, Math.min(window.innerWidth - 335, rect.right - 315))}px`;
        compileMenu.classList.add('open');
      } else {
        compileMenu.classList.remove('open');
      }
      break;
    }
    case 'pick-compile-recipe': {
      if (!state.paper) break;
      const recipe = actEl.dataset.recipe as CompileRecipeId;
      const chainId = actEl.dataset.chainId;
      closeCompileMenu();
      try {
        const res = await callTool<{ compileState: CompileJobState }>('app_start_compile', {
          paper_id: state.paper.paperId,
          recipe,
          ...(recipe === 'custom_chain' && chainId ? { custom_chain_id: chainId } : {}),
        });
        state.compileState = res.compileState;
        if (state.paper.latex) {
          state.paper.latex.compile = {
            ...(state.paper.latex.compile || { recipe }),
            recipe,
            customChainId: recipe === 'custom_chain' ? chainId : undefined,
          };
        }
        state.pendingActivityUntil = Date.now() + 120_000;
        render();
        showToast(`已切换配方并开始编译：${res.compileState.recipeLabel || COMPILE_RECIPE_LABELS[recipe]}`);
      } catch (err) {
        showToast('编译启动失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'open-custom-compile':
      closeCompileMenu();
      openCustomCompileModal();
      break;
    case 'custom-chain-new':
      chainEditorState = { id: null, name: '', steps: [{ tool: 'lualatex' }, { tool: 'bibtex' }, { tool: 'lualatex' }, { tool: 'lualatex' }] };
      rerenderCustomCompileModal();
      break;
    case 'custom-chain-edit': {
      const cid = actEl.dataset.chainId;
      const found = (state.settings.customCompileChains || []).find((c) => c.id === cid);
      if (found) {
        chainEditorState = { id: found.id, name: found.name, steps: found.steps.map((s) => ({ ...s })) };
        rerenderCustomCompileModal();
      }
      break;
    }
    case 'custom-chain-run': {
      if (!state.paper) break;
      const cid = actEl.dataset.chainId;
      if (!cid) break;
      closeGenericModal();
      try {
        const res = await callTool<{ compileState: CompileJobState }>('app_start_compile', {
          paper_id: state.paper.paperId,
          recipe: 'custom_chain',
          custom_chain_id: cid,
        });
        state.compileState = res.compileState;
        if (state.paper.latex) {
          state.paper.latex.compile = {
            ...(state.paper.latex.compile || { recipe: 'custom_chain' }),
            recipe: 'custom_chain',
            customChainId: cid,
          };
        }
        state.pendingActivityUntil = Date.now() + 120_000;
        render();
        showToast(`已切换编译链并开始编译：${res.compileState.recipeLabel}`);
      } catch (err) {
        showToast('编译链启动失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'custom-chain-delete': {
      const cid = actEl.dataset.chainId;
      if (!cid) break;
      const nextChains = (state.settings.customCompileChains || []).filter((c) => c.id !== cid);
      try {
        const saved = await callTool<{ settings: ReaderSettings }>('app_save_settings', {
          settings: { customCompileChains: nextChains },
        });
        state.settings = saved.settings;
        if (chainEditorState.id === cid) {
          chainEditorState = { id: null, name: '', steps: [{ tool: 'lualatex' }, { tool: 'bibtex' }, { tool: 'lualatex' }, { tool: 'lualatex' }] };
        }
        rerenderCustomCompileModal();
        render();
        showToast('已删除自定义编译链');
      } catch (err) {
        showToast('删除失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'custom-chain-apply-preset': {
      const pid = actEl.dataset.preset;
      const preset = CHAIN_PRESETS.find((p) => p.id === pid);
      if (preset) {
        syncChainEditorFromDom();
        if (!chainEditorState.name.trim()) chainEditorState.name = preset.name;
        chainEditorState.steps = preset.steps.map((s) => ({ ...s }));
        rerenderCustomCompileModal();
      }
      break;
    }
    case 'custom-chain-add-step': {
      syncChainEditorFromDom();
      const tool = (actEl.dataset.tool || 'lualatex') as BuiltInCompileToolId;
      chainEditorState.steps.push({ tool });
      rerenderCustomCompileModal();
      break;
    }
    case 'custom-chain-move-step': {
      syncChainEditorFromDom();
      const idx = Number(actEl.dataset.idx);
      const dir = Number(actEl.dataset.dir);
      const target = idx + dir;
      if (idx >= 0 && idx < chainEditorState.steps.length && target >= 0 && target < chainEditorState.steps.length) {
        const [item] = chainEditorState.steps.splice(idx, 1);
        chainEditorState.steps.splice(target, 0, item);
        rerenderCustomCompileModal();
      }
      break;
    }
    case 'custom-chain-remove-step': {
      syncChainEditorFromDom();
      const idx = Number(actEl.dataset.idx);
      if (idx >= 0 && idx < chainEditorState.steps.length) {
        chainEditorState.steps.splice(idx, 1);
        rerenderCustomCompileModal();
      }
      break;
    }
    case 'submit-custom-chain': {
      syncChainEditorFromDom();
      const name = chainEditorState.name.trim();
      if (!name) {
        showToast('请填写编译链名称');
        return;
      }
      const cleanedSteps: CustomCompileStep[] = chainEditorState.steps
        .map((s) => ({
          tool: s.tool,
          ...(s.args && s.args.trim() ? { args: s.args.trim() } : {}),
        }))
        .filter((s) => s.tool !== 'shell' || Boolean(s.args));
      if (cleanedSteps.length === 0) {
        showToast('请至少添加一个有效编译步骤（自定义命令不可为空）');
        return;
      }
      const chainId = chainEditorState.id || `chain_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const nextChain: CustomCompileChain = { id: chainId, name, steps: cleanedSteps };
      const existingList = state.settings.customCompileChains || [];
      const nextList = existingList.some((c) => c.id === chainId)
        ? existingList.map((c) => (c.id === chainId ? nextChain : c))
        : [...existingList, nextChain];
      const shouldRun = actEl.dataset.run === '1';
      try {
        const saved = await callTool<{ settings: ReaderSettings }>('app_save_settings', {
          settings: { customCompileChains: nextList },
        });
        state.settings = saved.settings;
        chainEditorState.id = chainId;
        if (shouldRun && state.paper) {
          closeGenericModal();
          const res = await callTool<{ compileState: CompileJobState }>('app_start_compile', {
            paper_id: state.paper.paperId,
            recipe: 'custom_chain',
            custom_chain_id: chainId,
          });
          state.compileState = res.compileState;
          if (state.paper.latex) {
            state.paper.latex.compile = {
              ...(state.paper.latex.compile || { recipe: 'custom_chain' }),
              recipe: 'custom_chain',
              customChainId: chainId,
            };
          }
          state.pendingActivityUntil = Date.now() + 120_000;
          render();
          showToast(`已保存并开始编译：${res.compileState.recipeLabel}`);
        } else {
          rerenderCustomCompileModal();
          render();
          showToast(`已保存自定义编译链「${name}」`);
        }
      } catch (err) {
        showToast('保存自定义编译链失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'cancel-compile': {
      if (!state.paper) break;
      closeCompileMenu();
      try {
        await callTool('app_cancel_compile', { paper_id: state.paper.paperId });
        const st = await callTool<{ compileState: CompileJobState | null }>('app_get_compile_status', {
          paper_id: state.paper.paperId,
        });
        state.compileState = st.compileState;
        render();
        showToast('已终止 LaTeX 编译进程');
      } catch (err) {
        showToast('终止失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'clean-aux': {
      if (!state.paper) break;
      closeCompileMenu();
      try {
        const res = await callTool<{ removed: string[] }>('app_clean_aux', { paper_id: state.paper.paperId });
        showToast(`已清理 ${(res.removed || []).length} 个 LaTeX 辅助文件`);
      } catch (err) {
        showToast('清理失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'open-compiled-pdf': {
      if (!state.paper) break;
      closeCompileMenu();
      try {
        const res = await callTool<{ opened: boolean; pdfPath: string }>('app_open_compiled_pdf', {
          paper_id: state.paper.paperId,
        });
        if (!res.opened) showToast('未找到已编译 PDF，请先点击编译');
        else showToast('已在系统默认 PDF 阅读器中打开');
      } catch (err) {
        showToast('打开 PDF 失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'open-compile-log':
      openCompileLogModal();
      break;
    case 'reload-latex': {
      if (!state.paper) break;
      closeCompileMenu();
      try {
        const res = await callTool<{ paper: PaperDocument; paperRev: number }>('app_reload_latex', {
          paper_id: state.paper.paperId,
        });
        state.paper = res.paper;
        state.paperRev = res.paperRev;
        render();
        void preloadVisibleFigures();
        showToast('已重新从磁盘解析 .tex 工程');
      } catch (err) {
        showToast('重载失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }

    // ---- Undo / Redo & Inline .tex Edit ----
    case 'undo-edit':
      await performUndo();
      break;
    case 'redo-edit':
      await performRedo();
      break;
    case 'toggle-edit-tex': {
      if (!state.paper || state.historicalTargetDoc) break;
      const bid = actEl.dataset.blockId!;
      if (state.editingTexBlockId === bid) {
        clearTexEditorState();
      } else {
        let targetBlk: ContentBlock | null = null;
        for (const s of state.paper.sections) {
          const found = s.blocks.find((b) => b.id === bid);
          if (found) {
            targetBlk = found;
            break;
          }
        }
        if (!targetBlk) break;
        state.editingTexBlockId = bid;
        state.editingTexOriginalRaw = targetBlk.rawTex ?? targetBlk.en;
        state.editingTexDraftRaw = state.editingTexOriginalRaw;
        state.editingTexOriginalZh =
          targetBlk.type === 'figure' ? targetBlk.captionZh || '' : targetBlk.zh || '';
        state.editingTexDraftZh = state.editingTexOriginalZh;
      }
      render();
      break;
    }
    case 'cancel-edit-tex':
      clearTexEditorState();
      render();
      break;
    case 'save-edit-tex': {
      if (!state.paper || state.historicalTargetDoc) break;
      const bid = actEl.dataset.blockId!;
      const rawTa = document.getElementById('texEditorRaw') as HTMLTextAreaElement | null;
      const zhInp = document.getElementById('texEditorZh') as HTMLInputElement | null;
      if (!rawTa) break;
      state.editingTexDraftRaw = rawTa.value;
      state.editingTexDraftZh = zhInp?.value || '';
      const trimmedZh = state.editingTexDraftZh.trim();
      const zhChanged = trimmedZh !== state.editingTexOriginalZh.trim();
      state.savingTexBlock = true;
      render();
      try {
        const res = await callTool<{
          paper: PaperDocument;
          paperRev: number;
          historyRev: number;
          undoCount: number;
          redoCount: number;
        }>('app_edit_block_tex', {
          paper_id: state.paper.paperId,
          block_id: bid,
          new_raw_tex: state.editingTexDraftRaw,
          expected_before_raw_tex: state.editingTexOriginalRaw,
          new_zh: zhChanged && trimmedZh ? trimmedZh : undefined,
        });
        state.paper = res.paper;
        state.paperRev = res.paperRev;
        state.historyRev = res.historyRev;
        state.undoCount = res.undoCount;
        state.redoCount = res.redoCount;
        clearTexEditorState();
        showToast('已原子写回 .tex 文件（可随时 Ctrl+Z 撤销）');
      } catch (err) {
        showToast('写回失败: ' + (err instanceof Error ? err.message : String(err)));
      } finally {
        state.savingTexBlock = false;
        render();
      }
      break;
    }

    // ---- Proposals Actions ----
    case 'select-proposal-variant': {
      if (!state.paper) break;
      const res = await callTool<{ proposals: ProposalBatch[]; proposalsRev: number }>('app_select_proposal_variant', {
        paper_id: state.paper.paperId,
        batch_id: actEl.dataset.batchId!,
        variant_id: actEl.dataset.variantId!,
      });
      state.proposals = res.proposals || [];
      state.proposalsRev = res.proposalsRev;
      render();
      break;
    }
    case 'set-proposal-view-all': {
      state.proposalViewMode = actEl.dataset.mode === 'split' ? 'split' : 'inline';
      state.proposalHunkViewModes = {};
      for (const k of Array.from(state.expandedProposalIds)) {
        if (k.startsWith('raw:')) state.expandedProposalIds.delete(k);
      }
      render();
      break;
    }
    case 'set-proposal-view-hunk': {
      const hunkId = actEl.dataset.hunkId!;
      const mode = (actEl.dataset.mode as ProposalViewMode) || 'inline';
      state.proposalHunkViewModes[hunkId] = mode;
      if (mode === 'raw') state.expandedProposalIds.add(`raw:${hunkId}`);
      else state.expandedProposalIds.delete(`raw:${hunkId}`);
      render();
      break;
    }
    case 'toggle-proposal-before': {
      const key = `hide-before:${actEl.dataset.hunkId!}`;
      if (state.expandedProposalIds.has(key)) state.expandedProposalIds.delete(key);
      else state.expandedProposalIds.add(key);
      render();
      break;
    }
    case 'toggle-proposal-raw': {
      const key = `raw:${actEl.dataset.hunkId!}`;
      if (state.expandedProposalIds.has(key)) state.expandedProposalIds.delete(key);
      else state.expandedProposalIds.add(key);
      render();
      break;
    }
    case 'accept-proposal-hunk': {
      if (!state.paper) break;
      try {
        const res = await callTool<{
          paper: PaperDocument;
          paperRev: number;
          proposals: ProposalBatch[];
          proposalsRev: number;
          historyRev: number;
          undoCount: number;
          redoCount: number;
          notes?: NoteRecord[];
          notesRev?: number;
          clearedNoteIds?: string[];
        }>('app_accept_proposal_hunk', {
          paper_id: state.paper.paperId,
          batch_id: actEl.dataset.batchId!,
          variant_id: actEl.dataset.variantId!,
          hunk_id: actEl.dataset.hunkId!,
        });
        state.paper = res.paper;
        state.paperRev = res.paperRev;
        state.proposals = res.proposals || [];
        state.proposalsRev = res.proposalsRev;
        state.historyRev = res.historyRev;
        state.undoCount = res.undoCount;
        state.redoCount = res.redoCount;
        if (res.notes && typeof res.notesRev === 'number') {
          state.notes = res.notes;
          state.notesRev = res.notesRev;
          if (state.appendTargetNoteId && res.clearedNoteIds?.includes(state.appendTargetNoteId)) {
            state.appendTargetNoteId = null;
          }
        }
        const clearedHint = res.clearedNoteIds?.length
          ? `（已自动清除 ${res.clearedNoteIds.length} 条已完成批注）`
          : '';
        showToast(`✓ 已接受并写回（译文已同步，Ctrl+Z 可撤销）${clearedHint}`);
        render();
      } catch (err) {
        showToast('接受失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'accept-proposal-batch': {
      if (!state.paper) break;
      try {
        const res = await callTool<{
          paper: PaperDocument;
          paperRev: number;
          proposals: ProposalBatch[];
          proposalsRev: number;
          historyRev: number;
          undoCount: number;
          redoCount: number;
          notes?: NoteRecord[];
          notesRev?: number;
          clearedNoteIds?: string[];
        }>('app_accept_proposal_batch', {
          paper_id: state.paper.paperId,
          batch_id: actEl.dataset.batchId!,
        });
        state.paper = res.paper;
        state.paperRev = res.paperRev;
        state.proposals = res.proposals || [];
        state.proposalsRev = res.proposalsRev;
        state.historyRev = res.historyRev;
        state.undoCount = res.undoCount;
        state.redoCount = res.redoCount;
        if (res.notes && typeof res.notesRev === 'number') {
          state.notes = res.notes;
          state.notesRev = res.notesRev;
          if (state.appendTargetNoteId && res.clearedNoteIds?.includes(state.appendTargetNoteId)) {
            state.appendTargetNoteId = null;
          }
        }
        const clearedHint = res.clearedNoteIds?.length
          ? `（已自动清除 ${res.clearedNoteIds.length} 条已完成批注）`
          : '';
        showToast(`✓ 已原子写回该批次全部提案（1 步 Ctrl+Z 可整体撤销）${clearedHint}`);
        render();
      } catch (err) {
        showToast('批量接受失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'dismiss-proposal-hunk': {
      if (!state.paper) break;
      const res = await callTool<{ proposals: ProposalBatch[]; proposalsRev: number }>('app_dismiss_proposal_hunk', {
        paper_id: state.paper.paperId,
        batch_id: actEl.dataset.batchId!,
        variant_id: actEl.dataset.variantId!,
        hunk_id: actEl.dataset.hunkId!,
      });
      state.proposals = res.proposals || [];
      state.proposalsRev = res.proposalsRev;
      render();
      break;
    }
    case 'dismiss-proposal-batch': {
      if (!state.paper) break;
      const res = await callTool<{ proposals: ProposalBatch[]; proposalsRev: number }>('app_dismiss_proposal_batch', {
        paper_id: state.paper.paperId,
        batch_id: actEl.dataset.batchId!,
      });
      state.proposals = res.proposals || [];
      state.proposalsRev = res.proposalsRev;
      render();
      break;
    }
    case 'jump-proposal-hunk': {
      const cards = Array.from(document.querySelectorAll<HTMLElement>('.proposal-card[data-proposal-hunk]'));
      if (cards.length === 0) break;
      const dir = actEl.dataset.dir === 'prev' ? -1 : 1;
      state.activeProposalCycleIdx = (state.activeProposalCycleIdx + dir + cards.length) % cards.length;
      const el = cards[state.activeProposalCycleIdx];
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.style.boxShadow = '0 0 0 3px var(--accent)';
      window.setTimeout(() => (el.style.boxShadow = ''), 1200);
      break;
    }
    case 'iterate-proposal': {
      if (!state.paper) break;
      const batchId = actEl.dataset.batchId!;
      const hunkId = actEl.dataset.hunkId!;
      const variants = Number(actEl.dataset.variants || '1');
      const inp = document.querySelector<HTMLInputElement>(`input[data-proposal-iterate="${CSS.escape(hunkId)}"]`);
      const feedback = inp?.value.trim() || (variants > 1 ? '请重新生成风格差异更明显的候选方案' : '请按学术顶会标准进一步优化');
      const batch = state.proposals.find((b) => b.id === batchId);
      const activeVar = batch?.variants.find((v) => v.id === batch.activeVariantId) || batch?.variants[0];
      const hunk = activeVar?.hunks.find((h) => h.id === hunkId);
      if (inp) inp.value = '';
      const prompt = buildRevisionProposalPrompt({
        paper: state.paper,
        blockId: hunk?.blockId,
        sectionId: hunk?.sectionId,
        existingBatchId: batchId,
        existingHunkId: hunkId,
        instruction: `基于当前保留的提案（原提议：“${(hunk?.proposedEn || '').slice(0, 140)}...”），请继续修改：${feedback}`,
        variants,
      });
      const ok = await sendToAgent(prompt);
      if (ok) showToast(`已发给 Agent 继续调整（请求 ${variants} 份候选）`);
      break;
    }
    case 'quick-revise-block': {
      if (!state.paper) break;
      const bid = actEl.dataset.blockId!;
      const sid = actEl.dataset.secId || '';
      openGenericModal(
        `✨ 请 Agent 修改段落 (${bid})`,
        `
          ${renderBoundAgentSkillsHint(state.paper)}
          <div class="form-row">
            <label>修改要求（留空则默认按顶会标准学术润色）</label>
            <textarea id="quickReviseText" class="note-textarea" style="min-height:90px;" placeholder="例如：把这段逻辑压缩 20%，增强与 Method 章节的过渡衔接..."></textarea>
          </div>
          <div class="form-row">
            <label>生成候选方案数</label>
            <select id="quickReviseVariants" class="ver-select">
              <option value="1">1 份推荐方案</option>
              <option value="2" selected>2 份对比候选（方案 A / B）</option>
              <option value="3">3 份对比候选（方案 A / B / C）</option>
            </select>
          </div>
          <div class="form-row">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:500;">
              <input type="checkbox" id="quickReviseAutoApply" />
              <span>直接写入 .tex（跳过确认卡片，自动同步中文，支持 Ctrl+Z 撤销）</span>
            </label>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
            <button class="icon-btn" data-action="close-generic-modal">取消</button>
            <button class="icon-btn primary" data-action="submit-quick-revise" data-block-id="${escHtml(bid)}" data-sec-id="${escHtml(sid)}">发送给 Agent</button>
          </div>
        `,
        480,
      );
      break;
    }
    case 'quick-revise-section': {
      if (!state.paper) break;
      const sid = actEl.dataset.secId!;
      const label = actEl.dataset.label || sid;
      const isEmpty = actEl.dataset.isEmpty === '1';
      openGenericModal(
        isEmpty ? `✨ 请 Agent 起草空章节「${label}」` : `✨ 请 Agent 修改章节「${label}」`,
        `
          ${renderBoundAgentSkillsHint(state.paper)}
          <div class="form-row">
            <label>${isEmpty ? '本节起草要求 / 要点' : '本节修改目标'}</label>
            <textarea id="quickReviseText" class="note-textarea" style="min-height:90px;" placeholder="${
              isEmpty
                ? '例如：根据论文动机和实验设置起草 2 段 Method 初稿，并同步附带中文译文作为内联新增提案...'
                : '例如：检查本节所有段落的论证严谨度，消除重复句式并提交逐段修改提案...'
            }"></textarea>
          </div>
          <div class="form-row">
            <label>生成候选方案数</label>
            <select id="quickReviseVariants" class="ver-select">
              <option value="1" selected>1 份推荐方案</option>
              <option value="2">2 份对比候选</option>
            </select>
          </div>
          <div class="form-row">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:500;">
              <input type="checkbox" id="quickReviseAutoApply" ${isEmpty ? 'checked' : ''} />
              <span>直接写入 .tex（跳过确认卡片，自动同步中文，支持 Ctrl+Z 撤销）</span>
            </label>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
            <button class="icon-btn" data-action="close-generic-modal">取消</button>
            <button class="icon-btn primary" data-action="submit-quick-revise" data-sec-id="${escHtml(sid)}" ${isEmpty ? 'data-is-empty="1"' : ''}>发送给 Agent</button>
          </div>
        `,
        480,
      );
      break;
    }
    case 'quick-revise-chapter': {
      if (!state.paper) break;
      const ch = actEl.dataset.chapter!;
      openGenericModal(
        `✨ 请 Agent 修改整章文件 (${ch})`,
        `
          ${renderBoundAgentSkillsHint(state.paper)}
          <div class="form-row">
            <label>整章修改目标</label>
            <textarea id="quickReviseText" class="note-textarea" style="min-height:90px;" placeholder="例如：全面润色本章并统一符号表述，若影响其他章节请一并给出关联 ripple 提案..."></textarea>
          </div>
          <div class="form-row">
            <label>生成候选方案数</label>
            <select id="quickReviseVariants" class="ver-select">
              <option value="1" selected>1 份推荐方案</option>
              <option value="2">2 份对比候选</option>
            </select>
          </div>
          <div class="form-row">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:500;">
              <input type="checkbox" id="quickReviseAutoApply" />
              <span>直接写入 .tex（跳过确认卡片，自动同步中文，支持 Ctrl+Z 撤销）</span>
            </label>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
            <button class="icon-btn" data-action="close-generic-modal">取消</button>
            <button class="icon-btn primary" data-action="submit-quick-revise" data-chapter="${escHtml(ch)}">发送给 Agent</button>
          </div>
        `,
        480,
      );
      break;
    }
    case 'submit-quick-revise': {
      if (!state.paper) break;
      const ta = document.getElementById('quickReviseText') as HTMLTextAreaElement | null;
      const varSel = document.getElementById('quickReviseVariants') as HTMLSelectElement | null;
      const autoApply = Boolean((document.getElementById('quickReviseAutoApply') as HTMLInputElement | null)?.checked);
      const isEmptySection = actEl.dataset.isEmpty === '1';
      const prompt = buildRevisionProposalPrompt({
        paper: state.paper,
        blockId: actEl.dataset.blockId || undefined,
        sectionId: actEl.dataset.secId || undefined,
        chapterFile: actEl.dataset.chapter || undefined,
        instruction:
          ta?.value.trim() ||
          (isEmptySection
            ? autoApply
              ? '请按顶会学术标准直接起草本节初稿并写入 .tex（同步附带中文译文）'
              : '请按顶会学术标准起草本节初稿并提交内联新增提案'
            : '请按顶会学术标准润色并提升表达严谨度'),
        variants: autoApply ? 1 : Number(varSel?.value || '1'),
        isEmptySection,
        autoApply,
      });
      closeGenericModal();
      const ok = await sendToAgent(prompt);
      if (ok) {
        showToast(
          autoApply
            ? '已请求 Agent 直接起草/写入 .tex 并同步中文（完成后自动刷新，可 Ctrl+Z 撤销）'
            : '已发给 Agent，提案生成后将在对应段落内联显示',
        );
      }
      break;
    }
    case 'revise-from-note':
      await askAgentReviseFromNote(actEl.dataset.noteId!, Number(actEl.dataset.variants || '1'));
      break;

    // ---- Deadlines & Glossary ----
    case 'open-deadlines':
      openDeadlinesModal();
      break;
    case 'submit-deadlines': {
      if (!state.paper) break;
      const venue = (document.getElementById('dlVenueInput') as HTMLInputElement | null)?.value.trim() || undefined;
      const absRaw = (document.getElementById('dlAbsInput') as HTMLInputElement | null)?.value.trim() || '';
      const absMode = ((document.getElementById('dlAbsMode') as HTMLSelectElement | null)?.value || 'aoe') as 'aoe' | 'beijing';
      const fullRaw = (document.getElementById('dlFullInput') as HTMLInputElement | null)?.value.trim() || '';
      const fullMode = ((document.getElementById('dlFullMode') as HTMLSelectElement | null)?.value || 'aoe') as 'aoe' | 'beijing';

      const deadlines: DeadlineConfig = { venueName: venue };
      if (absRaw) {
        const iso = parseDeadlineInputToUtcIso(absRaw, absMode);
        if (!iso) {
          showToast('摘要截止时间格式无法解析，请使用 YYYY-MM-DD 或 YYYY-MM-DD HH:mm');
          return;
        }
        deadlines.abstractDeadline = { label: 'Abstract', rawInput: absRaw, inputMode: absMode, isoUtc: iso };
      }
      if (fullRaw) {
        const iso = parseDeadlineInputToUtcIso(fullRaw, fullMode);
        if (!iso) {
          showToast('全文截止时间格式无法解析，请使用 YYYY-MM-DD 或 YYYY-MM-DD HH:mm');
          return;
        }
        deadlines.fullPaperDeadline = { label: 'Full Paper', rawInput: fullRaw, inputMode: fullMode, isoUtc: iso };
      }

      const res = await callTool<{ paper: PaperDocument; paperRev: number }>('app_save_deadlines', {
        paper_id: state.paper.paperId,
        deadlines,
      });
      state.paper = res.paper;
      state.paperRev = res.paperRev;
      closeGenericModal();
      render();
      showToast('已保存投稿倒计时');
      break;
    }
    case 'open-settings':
      if (state.settingsModalOpen) {
        closeSettingsModal();
      } else {
        await openSettingsModal(state.settingsSection);
      }
      break;
    case 'close-settings':
      closeSettingsModal();
      break;
    case 'set-settings-section': {
      const nextSec = (actEl.dataset.section as SettingsSection) || 'api';
      await openSettingsModal(nextSec);
      break;
    }
    case 'open-glossary':
      await openSettingsModal('glossary');
      break;
    case 'submit-global-glossary': {
      const termsRaw = (document.getElementById('globalGlossaryTermsTa') as HTMLTextAreaElement | null)?.value || '';
      const rulesRaw = (document.getElementById('globalGlossaryRulesTa') as HTMLTextAreaElement | null)?.value || '';
      const globalGlossary = parseGlossaryTextInput(termsRaw, rulesRaw);
      try {
        const res = await callTool<{ settings: ReaderSettings }>('app_save_settings', {
          settings: { globalGlossary },
        });
        state.settings = res.settings;
        renderSettingsModal();
        showToast('✅ 已保存全局通用术语与写作风格（所有论文自动生效）');
      } catch (err) {
        showToast('保存全局术语失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'submit-glossary': {
      if (!state.paper) break;
      const termsRaw = (document.getElementById('glossaryTermsTa') as HTMLTextAreaElement | null)?.value || '';
      const rulesRaw = (document.getElementById('glossaryRulesTa') as HTMLTextAreaElement | null)?.value || '';
      const glossary = parseGlossaryTextInput(termsRaw, rulesRaw);
      const res = await callTool<{ paper: PaperDocument; paperRev: number }>('app_save_glossary', {
        paper_id: state.paper.paperId,
        glossary,
      });
      state.paper = res.paper;
      state.paperRev = res.paperRev;
      renderSettingsModal();
      showToast('✅ 已保存当前论文专属补充术语');
      break;
    }
    case 'open-skills':
      await openSettingsModal('skills');
      break;
    case 'rescan-skills':
      try {
        await loadLocalSkillsForSettings(true);
        renderSettingsModal();
        showToast(`🔄 已重新扫描本地 Skills（共发现 ${state.installedSkills.length} 个）`);
      } catch (err) {
        showToast('扫描本地 Skills 失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    case 'set-skill-filter':
      skillModalFilter = actEl.dataset.filter === 'checked' ? 'checked' : 'all';
      refreshSkillPickerListDom();
      break;
    case 'clear-skill-search': {
      skillModalSearch = '';
      skillModalFilter = 'all';
      const inp = document.getElementById('skillSearchInput') as HTMLInputElement | null;
      if (inp) inp.value = '';
      refreshSkillPickerListDom();
      break;
    }
    case 'clear-skill-draft':
      skillModalAgentKeys.clear();
      skillModalExternalKeys.clear();
      refreshSkillPickerListDom();
      break;
    case 'submit-skill-bindings': {
      const toRefs = (keys: Set<string>): BoundSkillRef[] => {
        const out: BoundSkillRef[] = [];
        for (const k of keys) {
          const ref = skillModalRefByKey.get(k);
          if (ref) out.push({ name: ref.name, skillMdPath: ref.skillMdPath });
        }
        return out;
      };
      const bindings: SkillBindingsConfig = {
        agentSkills: toRefs(skillModalAgentKeys),
        externalSkills: toRefs(skillModalExternalKeys),
      };
      try {
        const res = await callTool<{
          settings: ReaderSettings;
          bindings: SkillBindingsConfig;
          paper?: PaperDocument;
          paperRev?: number;
        }>('app_save_skill_bindings', {
          paper_id: state.paper?.paperId,
          skill_bindings: bindings,
        });
        if (res.settings) state.settings = res.settings;
        if (res.paper) state.paper = res.paper;
        if (typeof res.paperRev === 'number') state.paperRev = res.paperRev;
        renderSettingsModal();
        showToast(
          `✅ 已保存全局写作 Skills 绑定（主 Agent ${bindings.agentSkills.length} 个 · 外部模型 ${bindings.externalSkills.length} 个）`,
        );
      } catch (err) {
        showToast('保存 Skills 绑定失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }

    // ---- Stage 2: External LLM Profiles, Peer Review, PaperReview.ai, Handoff, Rebuttal & Lint ----
    case 'open-api-settings':
      await openSettingsModal('api');
      break;
    case 'save-engine-settings': {
      const engine = ((document.getElementById('cfgTransEngine') as HTMLSelectElement | null)?.value ||
        'agent_flash') as TranslationEngineMode;
      const reviewProfileId = (document.getElementById('cfgReviewProfile') as HTMLSelectElement | null)?.value || null;
      const translationProfileId =
        (document.getElementById('cfgTransProfile') as HTMLSelectElement | null)?.value || null;
      try {
        const res = await callTool<{ settings: ReaderSettings }>('app_save_settings', {
          settings: {
            translationEngine: engine,
            reviewProfileId,
            translationProfileId,
          },
        });
        state.settings = res.settings;
        renderSettingsModal();
        showToast('已保存审稿与翻译分工配置');
      } catch (err) {
        showToast('保存失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'submit-llm-profile': {
      const id = (document.getElementById('profId') as HTMLInputElement | null)?.value.trim() || undefined;
      const name = (document.getElementById('profName') as HTMLInputElement | null)?.value.trim() || '';
      const protocol = (document.getElementById('profProtocol') as HTMLSelectElement | null)?.value || 'openai_chat';
      const base_url = (document.getElementById('profBaseUrl') as HTMLInputElement | null)?.value.trim() || '';
      const api_key = (document.getElementById('profApiKey') as HTMLInputElement | null)?.value.trim() || undefined;
      const model = (document.getElementById('profModel') as HTMLInputElement | null)?.value.trim() || '';
      const reasoning_effort = (document.getElementById('profReasoning') as HTMLSelectElement | null)?.value || 'default';
      const proxy_mode = (document.getElementById('profProxyMode') as HTMLSelectElement | null)?.value || 'system';
      const proxy_url = (document.getElementById('profProxyUrl') as HTMLInputElement | null)?.value.trim() || undefined;

      if (!name || !base_url || !model) {
        showToast('请填写 Profile 名称、Base URL 与模型名称');
        return;
      }
      try {
        const res = await callTool<{
          profiles: LlmProfilePublic[];
          codeReviewerSynced: boolean;
          codeReviewerConfigPath: string | null;
        }>('app_save_llm_profile', {
          profile: { id, name, protocol, base_url, api_key, model, reasoning_effort, proxy_mode, proxy_url },
        });
        state.llmProfiles = res.profiles || [];
        state.codeReviewerSynced = Boolean(res.codeReviewerSynced);
        state.codeReviewerConfigPath = res.codeReviewerConfigPath || null;
        state.editingLlmProfileId = null;
        renderSettingsModal();
        showToast(`已保存 Profile「${name}」`);
      } catch (err) {
        showToast('保存 Profile 失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'edit-llm-profile': {
      const pid = actEl.dataset.profileId!;
      state.editingLlmProfileId = pid;
      renderSettingsModal();
      break;
    }
    case 'delete-llm-profile': {
      const pid = actEl.dataset.profileId!;
      try {
        const res = await callTool<{
          profiles: LlmProfilePublic[];
          codeReviewerSynced: boolean;
          codeReviewerConfigPath: string | null;
        }>('app_delete_llm_profile', { profile_id: pid });
        state.llmProfiles = res.profiles || [];
        state.codeReviewerSynced = Boolean(res.codeReviewerSynced);
        if (state.editingLlmProfileId === pid) state.editingLlmProfileId = null;
        renderSettingsModal();
        showToast('已删除独立 Profile');
      } catch (err) {
        showToast('删除失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'test-llm-profile': {
      const pid = actEl.dataset.profileId!;
      showToast('🔌 正在测试 API 连通性...');
      try {
        const res = await callTool<{ ok: boolean; latencyMs: number; message: string }>('app_test_llm_profile', {
          profile_id: pid,
        });
        showToast(res.ok ? `✅ 连通成功 (${res.latencyMs}ms): ${res.message}` : `❌ 连通失败: ${res.message}`);
      } catch (err) {
        showToast('测连通失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'open-review-launcher': {
      if (!state.paper) break;
      try {
        await loadLlmProfilesAndTemplates();
        openGenericModal(
          '⚖ 发起外部模型模拟审稿',
          renderExternalReviewLauncherModalBody({
            paper: state.paper,
            settings: state.settings,
            profiles: state.llmProfiles,
            venues: state.venues,
            templates: state.reviewTemplates,
            defaultProfileId: state.settings.reviewProfileId,
            focusChapterFile: state.focusChapterFile,
          }),
          600,
        );
      } catch (err) {
        showToast('打开审稿配置失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'save-review-template': {
      if (!state.paper) break;
      const name = (document.getElementById('tplNameInp') as HTMLInputElement | null)?.value.trim() || '';
      const style = (document.getElementById('tplStyleInp') as HTMLInputElement | null)?.value.trim() || 'Custom';
      const systemPrompt = (document.getElementById('tplPromptTa') as HTMLTextAreaElement | null)?.value.trim() || '';
      const venue = (document.getElementById('revVenueSel') as HTMLSelectElement | null)?.value || 'Custom Venue';
      if (!name || !systemPrompt) {
        showToast('请填写自定义模板名称和提示词');
        return;
      }
      try {
        const res = await callTool<{ settings: ReaderSettings; templates: ReviewTemplate[] }>('app_save_review_template', {
          action: 'save',
          template: { name, venue, style, systemPrompt },
        });
        state.settings = res.settings;
        state.reviewTemplates = res.templates || [];
        openGenericModal(
          '⚖ 发起外部模型模拟审稿',
          renderExternalReviewLauncherModalBody({
            paper: state.paper,
            settings: state.settings,
            profiles: state.llmProfiles,
            venues: state.venues,
            templates: state.reviewTemplates,
            defaultProfileId: state.settings.reviewProfileId,
            focusChapterFile: state.focusChapterFile,
          }),
          600,
        );
        showToast(`✅ 已保存自定义审稿模板「${name}」`);
      } catch (err) {
        showToast('保存模板失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'delete-review-template': {
      if (!state.paper) break;
      const tid = actEl.dataset.templateId!;
      try {
        const res = await callTool<{ settings: ReaderSettings; templates: ReviewTemplate[] }>('app_save_review_template', {
          action: 'delete',
          template_id: tid,
        });
        state.settings = res.settings;
        state.reviewTemplates = res.templates || [];
        openGenericModal(
          '⚖ 发起外部模型模拟审稿',
          renderExternalReviewLauncherModalBody({
            paper: state.paper,
            settings: state.settings,
            profiles: state.llmProfiles,
            venues: state.venues,
            templates: state.reviewTemplates,
            defaultProfileId: state.settings.reviewProfileId,
            focusChapterFile: state.focusChapterFile,
          }),
          600,
        );
        showToast('已删除自定义模板');
      } catch (err) {
        showToast('删除模板失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'submit-external-review': {
      if (!state.paper) break;
      const profileId = (document.getElementById('revProfileSel') as HTMLSelectElement | null)?.value || undefined;
      const venueSel = (document.getElementById('revVenueSel') as HTMLSelectElement | null)?.value || 'WWW (The Web Conference)';
      const customVenue = (document.getElementById('revCustomVenue') as HTMLInputElement | null)?.value.trim() || '';
      const venue = customVenue || venueSel;
      const templateId = (document.getElementById('revTemplateSel') as HTMLSelectElement | null)?.value || undefined;
      const scope = ((document.getElementById('revScopeSel') as HTMLSelectElement | null)?.value || 'whole_paper') as
        | 'whole_paper'
        | 'chapter'
        | 'section';
      const targetVal = (document.getElementById('revTargetSel') as HTMLSelectElement | null)?.value || '';
      const extraInstructions = (document.getElementById('revExtraInstr') as HTMLTextAreaElement | null)?.value.trim() || undefined;
      const includeProposals = Boolean((document.getElementById('revIncludeProposals') as HTMLInputElement | null)?.checked);

      let chapterFile: string | undefined;
      let sectionId: string | undefined;
      if (scope === 'chapter') {
        chapterFile = targetVal.startsWith('ch:') ? targetVal.slice(3) : state.paper.latex?.chapterFiles?.[0];
      } else if (scope === 'section') {
        sectionId = targetVal.startsWith('sec:') ? targetVal.slice(4) : state.paper.sections[0]?.id;
      }

      try {
        const res = await callTool<{
          run: ReviewRunRecord;
          reviews: { runs: ReviewRunRecord[]; items: ReviewItem[]; paperReviewJobs: PaperReviewAiJob[] };
          reviewsRev: number;
        }>('app_run_external_review', {
          paper_id: state.paper.paperId,
          profile_id: profileId,
          venue,
          template_id: templateId,
          scope,
          chapter_file: chapterFile,
          section_id: sectionId,
          extra_instructions: extraInstructions,
          include_proposals: includeProposals,
        });
        state.reviews = res.reviews;
        state.reviewsRev = res.reviewsRev;
        state.drawerOpen = true;
        state.drawerTab = 'reviews';
        state.pendingActivityUntil = Date.now() + 180_000;
        closeGenericModal();
        render();
        showToast(`🚀 已启动外部模型审稿（${venue}），结果将自动写入右侧审稿面板`);
      } catch (err) {
        showToast('启动外部审稿失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'open-paperreview-modal': {
      if (!state.paper) break;
      openGenericModal(
        '🌐 PaperReview.ai 自动轮询导入',
        `
          <div class="notice-banner notice-info" style="margin-bottom:10px;font-size:12px;">
            免费在线审稿服务 <a href="https://paperreview.ai" data-action="open-external-url" data-url="https://paperreview.ai" style="color:var(--accent);font-weight:600;">paperreview.ai</a> 生成审稿需要数分钟。上传 PDF 后复制页面给你的 <strong>Access Token 或结果链接</strong> 贴入下方，插件会在后台自动低频轮询并在重启后继续，完成后自动解析为可折叠审稿卡片！
          </div>
          <div class="form-row">
            <label>PaperReview.ai Token 或结果 URL</label>
            <input id="prTokenInput" class="followup-input" placeholder="例如：abc123xyz 或 https://paperreview.ai/review/abc123xyz" />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
            <button class="icon-btn" data-action="close-generic-modal">取消</button>
            <button class="icon-btn primary" data-action="submit-paperreview-token">开始后台轮询</button>
          </div>
        `,
        520,
      );
      break;
    }
    case 'submit-paperreview-token': {
      if (!state.paper) break;
      const raw = (document.getElementById('prTokenInput') as HTMLInputElement | null)?.value.trim() || '';
      if (!raw) {
        showToast('请输入 Token 或链接');
        return;
      }
      try {
        const res = await callTool<{
          reviews: { runs: ReviewRunRecord[]; items: ReviewItem[]; paperReviewJobs: PaperReviewAiJob[] };
          reviewsRev: number;
        }>('app_add_paperreview_token', {
          paper_id: state.paper.paperId,
          token_or_url: raw,
        });
        state.reviews = res.reviews;
        state.reviewsRev = res.reviewsRev;
        state.drawerOpen = true;
        state.drawerTab = 'reviews';
        state.pendingActivityUntil = Date.now() + 180_000;
        closeGenericModal();
        render();
        showToast('🌐 已开始后台轮询 PaperReview.ai（每 30 秒自动检查）');
      } catch (err) {
        showToast('添加轮询任务失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'check-paperreview-now': {
      if (!state.paper) break;
      const jobId = actEl.dataset.jobId!;
      try {
        const res = await callTool<{
          job: PaperReviewAiJob | null;
          reviews: { runs: ReviewRunRecord[]; items: ReviewItem[]; paperReviewJobs: PaperReviewAiJob[] };
          reviewsRev: number;
        }>('app_check_paperreview_now', {
          paper_id: state.paper.paperId,
          job_id: jobId,
        });
        state.reviews = res.reviews;
        state.reviewsRev = res.reviewsRev;
        render();
        if (res.job?.status === 'done') showToast('✅ PaperReview.ai 审稿结果已拉取完成！');
        else if (res.job?.status === 'failed') showToast(`⚠ 拉取失败：${res.job.error || '请改用粘贴审稿导入'}`);
        else showToast('⏳ PaperReview.ai 仍在审稿中，稍后自动重试');
      } catch (err) {
        showToast('检查失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'open-paste-review-modal': {
      if (!state.paper) break;
      openGenericModal(
        '📋 粘贴外部审稿意见导入（OpenReview / EasyChair / HotCRP / 导师批注）',
        `
          <div class="form-row">
            <label>来源标题</label>
            <input id="pasteRevTitle" class="followup-input" value="Reviewer #1 (OpenReview)" />
          </div>
          <div class="form-row">
            <label>会议 / 来源（可选）</label>
            <input id="pasteRevVenue" class="followup-input" placeholder="如：WWW 2026 / 导师意见" />
          </div>
          <div class="form-row">
            <label>审稿意见原文（自动按 Summary / Strengths / Weaknesses / Questions 拆分为可折叠追踪卡片）</label>
            <textarea id="pasteRevBody" class="note-textarea" style="min-height:190px;" placeholder="直接粘贴整段审稿文本或 Markdown..."></textarea>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
            <button class="icon-btn" data-action="close-generic-modal">取消</button>
            <button class="icon-btn primary" data-action="submit-paste-review">解析并导入</button>
          </div>
        `,
        580,
      );
      break;
    }
    case 'submit-paste-review': {
      if (!state.paper) break;
      const title = (document.getElementById('pasteRevTitle') as HTMLInputElement | null)?.value.trim() || '外部审稿意见';
      const venue = (document.getElementById('pasteRevVenue') as HTMLInputElement | null)?.value.trim() || undefined;
      const rawText = (document.getElementById('pasteRevBody') as HTMLTextAreaElement | null)?.value.trim() || '';
      if (!rawText) {
        showToast('请粘贴审稿意见文本');
        return;
      }
      try {
        const res = await callTool<{
          reviews: { runs: ReviewRunRecord[]; items: ReviewItem[]; paperReviewJobs: PaperReviewAiJob[] };
          reviewsRev: number;
        }>('app_import_pasted_review', {
          paper_id: state.paper.paperId,
          title,
          venue,
          raw_text: rawText,
        });
        state.reviews = res.reviews;
        state.reviewsRev = res.reviewsRev;
        state.drawerOpen = true;
        state.drawerTab = 'reviews';
        closeGenericModal();
        render();
        showToast(`✅ 已导入并拆分为结构化审稿卡片`);
      } catch (err) {
        showToast('导入审稿意见失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'toggle-review-card': {
      const id = actEl.dataset.itemId!;
      if (state.collapsedReviewIds.has(id)) state.collapsedReviewIds.delete(id);
      else state.collapsedReviewIds.add(id);
      render();
      break;
    }
    case 'toggle-all-review-cards': {
      const ids = state.reviews.items.map((i) => i.id);
      const anyExpanded = ids.some((id) => !state.collapsedReviewIds.has(id));
      if (anyExpanded) ids.forEach((id) => state.collapsedReviewIds.add(id));
      else ids.forEach((id) => state.collapsedReviewIds.delete(id));
      render();
      break;
    }
    case 'set-review-filter': {
      state.reviewFilter = (actEl.dataset.filter as UiState['reviewFilter']) || 'all';
      render();
      break;
    }
    case 'delete-review-run': {
      if (!state.paper) break;
      const runId = actEl.dataset.runId!;
      const res = await callTool<{
        reviews: { runs: ReviewRunRecord[]; items: ReviewItem[]; paperReviewJobs: PaperReviewAiJob[] };
        reviewsRev: number;
      }>('app_delete_review_run', {
        paper_id: state.paper.paperId,
        run_id: runId,
      });
      state.reviews = res.reviews;
      state.reviewsRev = res.reviewsRev;
      render();
      showToast('已删除该次审稿记录');
      break;
    }
    case 'open-handoff-review': {
      if (!state.paper) break;
      const item = state.reviews.items.find((i) => i.id === actEl.dataset.itemId);
      if (!item) break;
      openGenericModal(
        '💡 附思路转交主对话 Agent 修改',
        `
          ${renderBoundAgentSkillsHint(state.paper)}
          <div style="border:1px solid var(--border);border-radius:8px;padding:8px 10px;background:var(--surface-subtle);margin-bottom:10px;font-size:12.3px;max-height:150px;overflow-y:auto;">
            <div style="font-weight:700;margin-bottom:4px;">[${escHtml(item.sourceLabel)}] ${escHtml(item.title)}</div>
            <div>${escHtml(item.content)}</div>
          </div>
          <div class="form-row">
            <label>我的修改思路 / 侧重点（强烈建议补充你的想法，再交给主对话生成精准提案）</label>
            <textarea id="handoffIdeaTa" class="note-textarea" style="min-height:95px;" placeholder="例如：这里我们其实在附录表 2 里已经做过消融，请在正文中补一句交叉引用并补充解释为什么不需要额外训练成本；不要删掉原来的复杂度公式..."></textarea>
          </div>
          <div class="form-row">
            <label>生成候选修改提案份数</label>
            <select id="handoffVariantsSel" class="ver-select">
              <option value="1">1 份推荐提案</option>
              <option value="2" selected>2 份对比候选（方案 A / B）</option>
            </select>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
            <button class="icon-btn" data-action="close-generic-modal">取消</button>
            <button class="icon-btn primary" data-action="submit-handoff-review" data-item-id="${escHtml(item.id)}">🤖 发给主对话生成修改提案</button>
          </div>
        `,
        580,
      );
      break;
    }
    case 'submit-handoff-review': {
      if (!state.paper) break;
      const item = state.reviews.items.find((i) => i.id === actEl.dataset.itemId);
      if (!item) break;
      const idea = (document.getElementById('handoffIdeaTa') as HTMLTextAreaElement | null)?.value.trim() || '';
      const variants = Number((document.getElementById('handoffVariantsSel') as HTMLSelectElement | null)?.value || '2');
      const reqSkillsAttr = getBoundAgentSkillTagAttr(state.paper);
      const skillsBlock = formatBoundAgentSkillsPromptBlock(state.paper);

      const tagParts = [
        `[paper-reader-revise-from-review: paper_id=${state.paper.paperId} review_item_id=${item.id}`,
      ];
      if (item.blockId) tagParts.push(`block_id=${item.blockId}`);
      if (item.sectionId) tagParts.push(`section_id=${item.sectionId}`);
      if (reqSkillsAttr) tagParts.push(reqSkillsAttr);
      tagParts.push(`variants=${variants}]`);

      const lines = [
        tagParts.join(' '),
        `论文：${state.paper.titleEn}`,
        skillsBlock,
        `【审稿人批评/建议】（${item.sourceLabel} · ${item.category}${item.severity ? ` · ${item.severity}` : ''}）`,
        `标题：${item.title}`,
        `内容：${item.content}`,
        idea ? `【我的修改思路】\n${idea}` : '【我的修改思路】请结合论文上下文提出严谨且最小侵入的修改方案。',
        formatGlossaryPromptBlock(state.paper),
        '',
        `请先按需调用 get_paper_context(paper_id="${state.paper.paperId}", ...) 读取相关原始 LaTeX，再调用 propose_revisions(paper_id="${state.paper.paperId}", review_item_id="${item.id}", ...) 提交 ${variants} 份内联修改提案（含完整 proposed_tex 与同步 proposed_zh，跨段影响请附带 role="ripple"）。`,
      ].filter(Boolean);

      closeGenericModal();
      const ok = await sendToAgent(lines.join('\n'));
      if (ok) showToast('🤖 已附带你的修改思路发给主对话 Agent，提案将自动关联此审稿意见');
      break;
    }
    case 'generate-rebuttal': {
      if (!state.paper) break;
      try {
        const res = await callTool<{ reports: ReportRecord[]; notesRev: number }>('app_generate_rebuttal', {
          paper_id: state.paper.paperId,
        });
        state.reports = res.reports || [];
        state.notesRev = res.notesRev;
        state.tab = 'reports';
        render();
        showToast('📝 已一键生成 Rebuttal 草稿并保存到「报告」页');
      } catch (err) {
        showToast('生成 Rebuttal 失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'generate-changelog': {
      if (!state.paper || !state.baseRef) {
        showToast('请先在顶部选择一个对比基线版本');
        break;
      }
      try {
        const res = await callTool<{ reports: ReportRecord[]; notesRev: number }>('app_generate_changelog', {
          paper_id: state.paper.paperId,
          base_ref: state.baseRef,
          target_ref: state.targetRef || 'working',
        });
        state.reports = res.reports || [];
        state.notesRev = res.notesRev;
        state.tab = 'reports';
        render();
        showToast('📜 已生成版本修订日志并保存到「报告」页');
      } catch (err) {
        showToast('生成修订日志失败: ' + (err instanceof Error ? err.message : String(err)));
      }
      break;
    }
    case 'run-lint': {
      if (!state.paper) break;
      state.runningLint = true;
      render();
      try {
        const res = await callTool<{ issues: LintIssue[]; count: number }>('app_run_lint', {
          paper_id: state.paper.paperId,
        });
        state.lintIssues = res.issues || [];
        showToast(
          res.count === 0 ? '✅ LaTeX 静态体检通过，未发现明显硬伤！' : `🩺 扫描完成：发现 ${res.count} 条需关注项`,
        );
      } catch (err) {
        showToast('体检扫描失败: ' + (err instanceof Error ? err.message : String(err)));
      } finally {
        state.runningLint = false;
        render();
      }
      break;
    }

    // ---- Existing Reader / Notes / Reports / Library Actions ----
    case 'copy-text': {
      await copyText(actEl.dataset.text || '');
      showToast('已复制到剪贴板');
      break;
    }
    case 'zoom-fig': {
      const key = actEl.dataset.figKey || '';
      const src = state.figureCache[key];
      if (src) {
        lightboxImg.src = src;
        lightboxCap.textContent = actEl.dataset.cap || '';
        lightboxModal.classList.add('open');
        syncModalScrollLock();
      }
      break;
    }
    case 'add-direct-note': {
      const kind = (actEl.dataset.kind as NoteRecord['targetKind']) || 'section';
      const targetId = actEl.dataset.targetId || '';
      const secId = actEl.dataset.secId || '';
      const label = actEl.dataset.label || '正文';
      await createDirectNote(kind, targetId, secId, label);
      break;
    }
    case 'toggle-msg-collapse': {
      const msgId = actEl.dataset.msgId!;
      if (state.collapsedMsgIds.has(msgId)) state.collapsedMsgIds.delete(msgId);
      else state.collapsedMsgIds.add(msgId);
      render();
      break;
    }
    case 'toggle-all-replies': {
      const ids = state.notes.flatMap((n) =>
        n.messages.filter((m) => m.role === 'assistant').map((m) => m.id),
      );
      const anyExpanded = ids.some((id) => !state.collapsedMsgIds.has(id));
      if (anyExpanded) ids.forEach((id) => state.collapsedMsgIds.add(id));
      else ids.forEach((id) => state.collapsedMsgIds.delete(id));
      render();
      break;
    }
    case 'focus-drawer-note': {
      const noteId = actEl.dataset.noteId!;
      state.drawerOpen = true;
      state.drawerTab = 'notes';
      state.activeNoteId = noteId;
      render();
      focusNoteTextarea(noteId);
      break;
    }
    case 'jump-hl':
      jumpToHighlight(actEl.dataset.hlId, actEl.dataset.targetId);
      break;
    case 'jump-note': {
      const note = state.notes.find((n) => n.id === actEl.dataset.noteId);
      if (note) jumpToHighlight(note.highlights[0]?.hlId, note.targetId || note.sectionId);
      break;
    }
    case 'delete-note': {
      const noteId = actEl.dataset.noteId!;
      if (!state.paper) break;
      if (state.appendTargetNoteId === noteId) state.appendTargetNoteId = null;
      const res = await callTool<{ notesRev: number; notes: NoteRecord[] }>('app_delete_note', {
        paper_id: state.paper.paperId,
        note_id: noteId,
      });
      state.notesRev = res.notesRev;
      state.notes = res.notes || [];
      render();
      break;
    }
    case 'remove-hl': {
      const noteId = actEl.dataset.noteId!;
      const hlId = actEl.dataset.hlId!;
      if (!state.paper) break;
      const res = await callTool<{ notesRev: number; notes: NoteRecord[] }>('app_delete_highlight', {
        paper_id: state.paper.paperId,
        note_id: noteId,
        hl_id: hlId,
      });
      state.notesRev = res.notesRev;
      state.notes = res.notes || [];
      render();
      break;
    }
    case 'toggle-append-mode': {
      const noteId = actEl.dataset.noteId!;
      state.appendTargetNoteId = state.appendTargetNoteId === noteId ? null : noteId;
      render();
      if (state.appendTargetNoteId) showToast('已开启追加模式：在正文划词将自动加入该笔记');
      break;
    }
    case 'exit-append-mode':
      state.appendTargetNoteId = null;
      render();
      break;
    case 'filter-tag':
      state.filterTag = actEl.dataset.tagId || 'all';
      render();
      break;
    case 'filter-status': {
      const next = (actEl.dataset.status as UiState['filterStatus']) || 'all';
      state.filterStatus = state.filterStatus === next ? 'all' : next;
      render();
      break;
    }
    case 'ask-note':
      await askAgentForNote(actEl.dataset.noteId!);
      break;
    case 'send-drawer-followup': {
      const noteId = actEl.dataset.noteId!;
      const inp = document.querySelector<HTMLInputElement>(`input[data-drawer-followup="${CSS.escape(noteId)}"]`);
      const text = inp?.value.trim() || '';
      if (!text) {
        showToast('请输入追问内容');
        return;
      }
      if (inp) inp.value = '';
      await askAgentForNote(noteId, text);
      break;
    }
    case 'batch-ask':
      await askAgentBatchUnanswered();
      break;
    case 'batch-revise':
      await askAgentBatchRevise();
      break;
    case 'clear-answered-notes': {
      if (!state.paper) break;
      const answeredIds = state.notes.filter((n) => n.status === 'answered').map((n) => n.id);
      if (answeredIds.length === 0) break;
      if (state.appendTargetNoteId && answeredIds.includes(state.appendTargetNoteId)) {
        state.appendTargetNoteId = null;
      }
      const res = await callTool<{ notesRev: number; notes: NoteRecord[]; deletedIds: string[] }>('app_delete_notes', {
        paper_id: state.paper.paperId,
        note_ids: answeredIds,
      });
      state.notesRev = res.notesRev;
      state.notes = res.notes || [];
      render();
      showToast(`已清除 ${(res.deletedIds || []).length} 条已回答记录`);
      break;
    }
    case 'resolve-clear-note': {
      const noteId = actEl.dataset.noteId!;
      if (!state.paper) break;
      if (state.appendTargetNoteId === noteId) state.appendTargetNoteId = null;
      const res = await callTool<{ notesRev: number; notes: NoteRecord[] }>('app_delete_note', {
        paper_id: state.paper.paperId,
        note_id: noteId,
      });
      state.notesRev = res.notesRev;
      state.notes = res.notes || [];
      render();
      showToast('已标记完成并清除该条记录');
      break;
    }
    case 'translate-block':
      await requestTranslation({
        sectionId: actEl.dataset.secId,
        blockIds: actEl.dataset.blockId ? [actEl.dataset.blockId] : undefined,
        label: actEl.dataset.blockId || '当前段落',
        force: actEl.dataset.force === '1',
      });
      break;
    case 'translate-section':
      await requestTranslation({
        sectionId: actEl.dataset.secId || undefined,
        label: actEl.dataset.label || '当前章节',
        force: actEl.dataset.force === '1',
      });
      break;
    case 'open-synth':
      renderSynthModal();
      break;
    case 'synth-kind':
      await requestSynthesisReport((actEl.dataset.kind as 'review' | 'reading_notes') || 'review');
      break;
    case 'open-tags':
      await openSettingsModal('tags');
      break;
    case 'copy-all-md': {
      if (!state.paper) break;
      const res = await callTool<{ markdown: string }>('app_export_markdown', {
        paper_id: state.paper.paperId,
        include_replies: true,
      });
      await copyText(res.markdown || '');
      showToast('已复制完整 Markdown 笔记与问答');
      break;
    }
    case 'refresh-poll':
      await pollOnce(true);
      if (state.workspaceMode === 'write' && isWritePaper(state.paper)) {
        await loadVersionsForActivePaper();
      }
      showToast('已同步最新数据');
      break;
    case 'open-paper':
      await openPaper(actEl.dataset.paperId!, true);
      break;
    case 'export-paper-md': {
      const pid = actEl.dataset.paperId!;
      const res = await callTool<{ markdown: string }>('app_export_markdown', {
        paper_id: pid,
        include_replies: true,
      });
      downloadText(`${pid}_notes.md`, res.markdown || '');
      break;
    }
    case 'delete-paper': {
      const pid = actEl.dataset.paperId!;
      const res = await callTool<{ library: PaperSummary[] }>('app_delete_paper', { paper_id: pid });
      state.library = res.library || [];
      if (state.activePaperId === pid) {
        activePaperSessionGen++;
        clearTexEditorState();
        const remaining = getPapersForMode(state.workspaceMode);
        const nextId = remaining[0]?.paperId || null;
        state.activePaperId = nextId;
        state.paper = null;
        state.notes = [];
        state.reports = [];
        state.proposals = [];
        state.reviews = { runs: [], items: [], paperReviewJobs: [] };
        state.versions = [];
        state.compileState = null;
        if (nextId) {
          await openPaper(nextId, false);
        } else {
          state.tab = 'library';
        }
      }
      render();
      break;
    }
    case 'import-latex': {
      const dirInp = document.getElementById('importLatexDir') as HTMLInputElement | null;
      const mainInp = document.getElementById('importLatexMain') as HTMLInputElement | null;
      const titleInp = document.getElementById('importLatexTitle') as HTMLInputElement | null;
      const projectDir = dirInp?.value.trim() || '';
      if (!projectDir) {
        showToast('请先输入本地 LaTeX 工程目录路径');
        return;
      }
      state.importingLatex = true;
      render();
      try {
        const res = await callTool<{ paper: PaperDocument; chapterFiles: string[]; library: PaperSummary[] }>(
          'app_import_latex_project',
          {
            project_dir: projectDir,
            main_tex: mainInp?.value.trim() || undefined,
            title_en: titleInp?.value.trim() || undefined,
          },
        );
        state.library = res.library || [];
        await openPaper(res.paper.paperId, true);
        showToast(`已导入 LaTeX 工程（共 ${res.chapterFiles.length} 个 .tex 文件）`);
      } catch (err) {
        showToast('导入 LaTeX 工程失败: ' + (err instanceof Error ? err.message : String(err)));
      } finally {
        state.importingLatex = false;
        render();
      }
      break;
    }
    case 'import-fast': {
      const pathInp = document.getElementById('importPdfPath') as HTMLInputElement | null;
      const titleInp = document.getElementById('importPdfTitle') as HTMLInputElement | null;
      const pdfPath = pathInp?.value.trim() || '';
      if (!pdfPath) {
        showToast('请先输入本地 PDF 路径');
        return;
      }
      state.importingFast = true;
      render();
      try {
        const res = await callTool<{ paper: PaperDocument; library: PaperSummary[] }>('app_import_pdf_fast', {
          pdf_path: pdfPath,
          title_en: titleInp?.value.trim() || undefined,
        });
        state.library = res.library || [];
        await openPaper(res.paper.paperId, true);
        showToast('快速导入成功！可立即阅读并按需翻译');
      } catch (err) {
        showToast('导入失败: ' + (err instanceof Error ? err.message : String(err)));
      } finally {
        state.importingFast = false;
        render();
      }
      break;
    }
    case 'import-bilingual': {
      const pathInp = document.getElementById('importPdfPath') as HTMLInputElement | null;
      const titleInp = document.getElementById('importPdfTitle') as HTMLInputElement | null;
      const pdfPath = pathInp?.value.trim() || '';
      if (!pdfPath) {
        showToast('请先输入本地 PDF 路径');
        return;
      }
      const titlePart = titleInp?.value.trim() ? `（标题：${titleInp.value.trim()}）` : '';
      const ok = await sendToAgent(
        `[paper-reader-import: mode=bilingual pdf_path="${pdfPath}"]\n请按 paper-reader 技能流程将本地 PDF「${pdfPath}」${titlePart}以完整中英对照模式导入 Paper Reader。`,
      );
      if (ok) showToast('已交由 Agent 执行完整中英对照导入');
      break;
    }
    case 'copy-report': {
      const rep = state.reports.find((r) => r.id === actEl.dataset.reportId);
      if (rep) {
        await copyText(rep.contentMarkdown);
        showToast('已复制报告正文');
      }
      break;
    }
    case 'toggle-edit-report': {
      const rid = actEl.dataset.reportId!;
      state.editingReportId = state.editingReportId === rid ? null : rid;
      render();
      break;
    }
    case 'save-edit-report': {
      if (!state.paper) break;
      const rid = actEl.dataset.reportId!;
      const rep = state.reports.find((r) => r.id === rid);
      const tInp = document.querySelector<HTMLInputElement>(`input[data-rep-title="${CSS.escape(rid)}"]`);
      const bInp = document.querySelector<HTMLTextAreaElement>(`textarea[data-rep-body="${CSS.escape(rid)}"]`);
      const res = await callTool<{ notesRev: number; reports: ReportRecord[] }>('app_save_report', {
        paper_id: state.paper.paperId,
        report: {
          id: rid,
          kind: rep?.kind || 'review',
          title: tInp?.value.trim() || rep?.title || '报告',
          contentMarkdown: bInp?.value || '',
        },
      });
      state.notesRev = res.notesRev;
      state.reports = res.reports || [];
      state.editingReportId = null;
      render();
      showToast('已保存报告修改');
      break;
    }
    case 'delete-report': {
      if (!state.paper) break;
      const res = await callTool<{ notesRev: number; reports: ReportRecord[] }>('app_delete_report', {
        paper_id: state.paper.paperId,
        report_id: actEl.dataset.reportId!,
      });
      state.notesRev = res.notesRev;
      state.reports = res.reports || [];
      render();
      break;
    }
    case 'new-manual-report': {
      if (!state.paper) break;
      const res = await callTool<{ notesRev: number; reports: ReportRecord[]; report: ReportRecord }>(
        'app_save_report',
        {
          paper_id: state.paper.paperId,
          report: {
            kind: 'review',
            title: '审稿意见草稿',
            contentMarkdown: '## Summary\n\n## Strengths\n\n## Weaknesses\n\n## Questions',
          },
        },
      );
      state.notesRev = res.notesRev;
      state.reports = res.reports || [];
      state.editingReportId = res.report.id;
      render();
      break;
    }
  }
});

document.addEventListener('change', async (e) => {
  const target = e.target as HTMLElement;
  if (target.matches('select[data-chain-step-tool]')) {
    syncChainEditorFromDom();
    const idx = Number(target.getAttribute('data-chain-step-tool'));
    const tool = (target as HTMLSelectElement).value as BuiltInCompileToolId;
    const argsInp = document.querySelector<HTMLInputElement>(`input[data-chain-step-args="${idx}"]`);
    if (argsInp) {
      argsInp.placeholder =
        tool === 'shell'
          ? '完整命令，可用 {main_base} / {main_noext} / {dir}'
          : tool === 'bibtex' || tool === 'biber'
            ? '可选附加参数（默认自动传主文件基名）'
            : '可选附加参数，如 -shell-escape';
    }
    return;
  }
  if (target.id === 'paperSelect') {
    const pid = (target as HTMLSelectElement).value;
    if (pid) await openPaper(pid, true);
    return;
  }
  if (target.id === 'baseVersionSelect') {
    clearTexEditorState();
    state.baseRef = (target as HTMLSelectElement).value;
    if (state.baseRef && state.diffMode === 'off') {
      state.diffMode = 'inline';
    }
    await refreshDiffOrHistoricalView();
    return;
  }
  if (target.id === 'targetVersionSelect') {
    clearTexEditorState();
    state.targetRef = (target as HTMLSelectElement).value || 'working';
    await refreshDiffOrHistoricalView();
    return;
  }
  if (target.id === 'bgAskToggle') {
    state.backgroundAsk = (target as HTMLInputElement).checked;
    void callTool('app_save_settings', { settings: { defaultBackgroundAsk: state.backgroundAsk } }).catch(() => {});
    return;
  }
  if (target.id === 'autoClearAnsweredToggle') {
    const checked = (target as HTMLInputElement).checked;
    if (state.workspaceMode === 'write') state.autoClearAnsweredWrite = checked;
    else state.autoClearAnsweredRead = checked;
    return;
  }
  const tagEditLabel = target.getAttribute('data-tag-edit-label');
  const tagEditColor = target.getAttribute('data-tag-edit-color');
  if (tagEditLabel !== null || tagEditColor !== null) {
    const idx = Number(tagEditLabel ?? tagEditColor);
    const nextTags = state.settings.tags.map((t, i) => {
      if (i !== idx) return t;
      const lblEl = document.querySelector<HTMLInputElement>(`input[data-tag-edit-label="${idx}"]`);
      const colEl = document.querySelector<HTMLSelectElement>(`select[data-tag-edit-color="${idx}"]`);
      return {
        ...t,
        label: lblEl?.value.trim() || t.label,
        color: (colEl?.value as TagColor) || t.color,
      };
    });
    const res = await callTool<{ settings: ReaderSettings }>('app_save_settings', {
      settings: { tags: nextTags },
    });
    state.settings = res.settings;
    renderSettingsModal();
    render();
    return;
  }

  const skillChk = target.getAttribute('data-skill-chk');
  if (skillChk) {
    const key = target.getAttribute('data-skill-key') || '';
    const checked = (target as HTMLInputElement).checked;
    if (key) {
      if (skillChk === 'agent') {
        if (checked) skillModalAgentKeys.add(key);
        else skillModalAgentKeys.delete(key);
      } else if (skillChk === 'external') {
        if (checked) skillModalExternalKeys.add(key);
        else skillModalExternalKeys.delete(key);
      }
      if (skillModalFilter === 'checked' && !skillModalAgentKeys.has(key) && !skillModalExternalKeys.has(key)) {
        refreshSkillPickerListDom();
      } else {
        const row = target.closest<HTMLElement>('.skill-picker-row');
        if (row) {
          row.classList.toggle('is-bound', skillModalAgentKeys.has(key) || skillModalExternalKeys.has(key));
        }
        const summaryEl = document.getElementById('skillModalSummary');
        if (summaryEl) {
          summaryEl.innerHTML = `主 Agent 已选 <strong>${skillModalAgentKeys.size}</strong> · 外部模型已选 <strong>${skillModalExternalKeys.size}</strong>`;
        }
        const chkBtn = document.getElementById('skillFilterCheckedBtn');
        if (chkBtn) {
          const allBound = new Set<string>([...skillModalAgentKeys, ...skillModalExternalKeys]).size;
          chkBtn.textContent = `仅看已选 (${allBound})`;
        }
      }
    }
    return;
  }

  const action = target.getAttribute('data-action');
  if (action === 'change-note-tag') {
    const noteId = target.getAttribute('data-note-id')!;
    const note = state.notes.find((n) => n.id === noteId);
    if (note) {
      note.tagId = (target as HTMLSelectElement).value;
      note.updatedAt = new Date().toISOString();
      render();
      await saveNoteImmediate(note);
    }
    return;
  }
  if (action === 'change-review-disposition' && state.paper) {
    const itemId = target.getAttribute('data-item-id')!;
    const disposition = (target as HTMLSelectElement).value as ReviewDisposition;
    try {
      const res = await callTool<{
        reviews: { runs: ReviewRunRecord[]; items: ReviewItem[]; paperReviewJobs: PaperReviewAiJob[] };
        reviewsRev: number;
      }>('app_update_review_disposition', {
        paper_id: state.paper.paperId,
        item_id: itemId,
        disposition,
      });
      state.reviews = res.reviews;
      state.reviewsRev = res.reviewsRev;
      render();
      showToast('已更新审稿条目处理状态');
    } catch (err) {
      showToast('更新状态失败: ' + (err instanceof Error ? err.message : String(err)));
    }
  }
});

document.addEventListener('input', (e) => {
  const target = e.target as HTMLElement;
  if (target.id === 'skillSearchInput') {
    skillModalSearch = (target as HTMLInputElement).value;
    refreshSkillPickerListDom();
    return;
  }
  if (target.id === 'texEditorRaw') {
    state.editingTexDraftRaw = (target as HTMLTextAreaElement).value;
    return;
  }
  if (target.id === 'texEditorZh') {
    state.editingTexDraftZh = (target as HTMLInputElement).value;
    return;
  }
  const noteId = target.getAttribute('data-note-comment');
  if (noteId) {
    const note = state.notes.find((n) => n.id === noteId);
    if (note) {
      note.comment = (target as HTMLTextAreaElement).value;
      note.updatedAt = new Date().toISOString();
      scheduleSaveNote(note);
    }
  }
});

document.addEventListener('mouseup', (e) => {
  const target = e.target as HTMLElement;
  if (target.closest('#selToolbar, #appendPicker, #compileMenu, .notes-drawer, .topbar, .subbar, .modal-backdrop, .tex-editor-box, .proposal-card')) {
    return;
  }
  window.setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      selToolbar.classList.remove('show');
      pendingSelectionRange = null;
      return;
    }
    const range = sel.getRangeAt(0);
    const text = sel.toString().trim();
    if (!text) {
      selToolbar.classList.remove('show');
      pendingSelectionRange = null;
      return;
    }
    const anchor = extractAnchorFromRange(range);
    if (!anchor) {
      selToolbar.classList.remove('show');
      pendingSelectionRange = null;
      return;
    }
    if (state.appendTargetNoteId) {
      void appendSelectionToNote(state.appendTargetNoteId, range.cloneRange());
      return;
    }
    pendingSelectionRange = range.cloneRange();
    const rect = range.getBoundingClientRect();
    const top = Math.max(96, rect.top - 42);
    const left = Math.min(window.innerWidth - 380, Math.max(10, rect.left + rect.width / 2 - 170));
    selToolbar.style.top = `${top}px`;
    selToolbar.style.left = `${left}px`;
    selToolbar.classList.add('show');
  }, 10);
});

document.addEventListener('mousedown', (e) => {
  const target = e.target as HTMLElement;
  if (!target.closest('#selToolbar') && !target.closest('#appendPicker')) {
    selToolbar.classList.remove('show');
    appendPicker.classList.remove('show');
  }
});

document.getElementById('closeAppendPicker')?.addEventListener('click', () => appendPicker.classList.remove('show'));
document.getElementById('closeGenericModal')?.addEventListener('click', () => closeGenericModal());
document.getElementById('closeSettingsModal')?.addEventListener('click', () => closeSettingsModal());
let settingsBackdropMouseDown = false;
settingsModal.addEventListener('mousedown', (e) => {
  settingsBackdropMouseDown = e.target === settingsModal;
});
settingsModal.addEventListener('click', (e) => {
  if (settingsBackdropMouseDown && e.target === settingsModal) closeSettingsModal();
  settingsBackdropMouseDown = false;
});
document.getElementById('closeSynthModal')?.addEventListener('click', () => closeSynthModal());
lightboxModal.addEventListener('click', () => closeLightboxModal());

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    selToolbar.classList.remove('show');
    appendPicker.classList.remove('show');
    closeCompileMenu();
    closeCitePopover();
    closeGenericModal();
    closeSettingsModal();
    closeSynthModal();
    closeLightboxModal();
    if (state.appendTargetNoteId) {
      state.appendTargetNoteId = null;
      render();
    }
    return;
  }

  // Global persistent Undo / Redo for LaTeX write-backs (never hijack text inputs!)
  const active = document.activeElement as HTMLElement | null;
  const inEditable =
    active &&
    (active.tagName === 'INPUT' ||
      active.tagName === 'TEXTAREA' ||
      active.tagName === 'SELECT' ||
      active.isContentEditable);
  if (!inEditable && state.paper?.sourceType === 'latex' && (e.ctrlKey || e.metaKey) && !e.altKey) {
    const key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) {
      if (state.undoCount > 0) {
        e.preventDefault();
        void performUndo();
      }
    } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
      if (state.redoCount > 0) {
        e.preventDefault();
        void performRedo();
      }
    }
  }
});

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }
}

function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// =========================================================================
// Live Polling for Agent Write-Backs, Proposals, File Watcher & Compilation
// =========================================================================

async function pollOnce(force = false): Promise<void> {
  if (!state.activePaperId) return;
  if (!force && document.hidden) return;
  if (!force && saveTimers.size > 0) return;

  const reqPaperId = state.activePaperId;
  const reqGen = activePaperSessionGen;

  try {
    const res = await callTool<{
      paperChanged: boolean;
      notesChanged: boolean;
      proposalsChanged: boolean;
      historyChanged: boolean;
      reviewsChanged: boolean;
      paperRev: number;
      notesRev: number;
      proposalsRev: number;
      historyRev: number;
      reviewsRev: number;
      paper?: PaperDocument;
      notes?: NoteRecord[];
      reports?: ReportRecord[];
      proposals?: ProposalBatch[];
      editHistory?: { undoCount: number; redoCount: number; recentUndo: UndoSummaryItem[] };
      reviews?: { runs: ReviewRunRecord[]; items: ReviewItem[]; paperReviewJobs: PaperReviewAiJob[] };
      compileState?: CompileJobState | null;
    }>('app_poll_updates', {
      paper_id: reqPaperId,
      known_paper_rev: state.paperRev,
      known_notes_rev: state.notesRev,
      known_proposals_rev: state.proposalsRev,
      known_history_rev: state.historyRev,
      known_reviews_rev: state.reviewsRev,
    });

    if (state.activePaperId !== reqPaperId || activePaperSessionGen !== reqGen) {
      return;
    }

    let changed = false;
    if (res.paperChanged && res.paper) {
      state.paper = res.paper;
      state.paperRev = res.paperRev;
      changed = true;
    }
    if (res.notesChanged && res.notes) {
      state.notes = res.notes;
      state.reports = res.reports || [];
      state.notesRev = res.notesRev;
      changed = true;
    }
    if (res.proposalsChanged && res.proposals) {
      state.proposals = res.proposals;
      state.proposalsRev = res.proposalsRev;
      changed = true;
    }
    if (res.historyChanged && res.editHistory) {
      state.undoCount = res.editHistory.undoCount;
      state.redoCount = res.editHistory.redoCount;
      state.recentUndo = res.editHistory.recentUndo || [];
      state.historyRev = res.historyRev;
      changed = true;
    }
    if (res.reviewsChanged && res.reviews) {
      const prevRunningIds = new Set(state.reviews.runs.filter((r) => r.status === 'running').map((r) => r.id));
      state.reviews = res.reviews;
      state.reviewsRev = res.reviewsRev;
      changed = true;
      for (const r of res.reviews.runs) {
        if (prevRunningIds.has(r.id) && r.status === 'done') {
          showToast(`✅ 外部审稿完成：${r.title}${r.overallScore ? ` (${r.overallScore})` : ''}`);
        } else if (prevRunningIds.has(r.id) && r.status === 'failed') {
          showToast(`❌ 外部审稿失败：${r.error || r.title}`);
        }
      }
    }

    const prevCompile = state.compileState;
    const nextCompile = res.compileState || null;
    if (
      (prevCompile?.running !== nextCompile?.running) ||
      (prevCompile?.currentStep !== nextCompile?.currentStep) ||
      (prevCompile?.finishedAt !== nextCompile?.finishedAt)
    ) {
      state.compileState = nextCompile;
      changed = true;
      if (prevCompile?.running && nextCompile && !nextCompile.running) {
        if (nextCompile.ok) {
          showToast(`✅ LaTeX 编译完成${nextCompile.pageCount ? `（共 ${nextCompile.pageCount} 页）` : ''}`);
        } else if (!nextCompile.currentStep.includes('终止')) {
          showToast(`❌ LaTeX 编译出错（点击「⚠ 错误」查看日志）`);
        }
      }
    }

    if (changed) {
      if (res.paperChanged && state.diffMode !== 'off' && (state.baseRef === 'working' || state.targetRef === 'working')) {
        void refreshDiffOrHistoricalView();
      } else {
        render();
      }
      if (res.paperChanged) void preloadVisibleFigures();
    }
  } catch {
    // ignore transient poll failures
  }
}

window.setInterval(() => {
  const hasPending =
    Boolean(state.compileState?.running) ||
    state.notes.some((n) => n.status === 'pending_agent') ||
    state.reviews.runs.some((r) => r.status === 'running') ||
    state.reviews.paperReviewJobs.some((j) => j.status === 'polling') ||
    Date.now() < state.pendingActivityUntil;
  if (hasPending) void pollOnce(false);
}, 1300);

window.setInterval(() => {
  void pollOnce(false);
}, 6000);

// Refresh countdown pill once per minute when idle
window.setInterval(() => {
  if (state.tab === 'reader' && state.paper?.deadlines && !state.editingTexBlockId && saveTimers.size === 0) {
    const active = document.activeElement as HTMLElement | null;
    if (!active || (active.tagName !== 'INPUT' && active.tagName !== 'TEXTAREA')) {
      render();
    }
  }
}, 60_000);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void pollOnce(true);
});

// =========================================================================
// Boot & MCP App Handshake (register handlers BEFORE connect!)
// =========================================================================

async function boot(): Promise<void> {
  app.ontoolinput = () => {
    render();
  };
  app.ontoolresult = (result) => {
    const sc = (result?.structuredContent || {}) as {
      activePaperId?: string | null;
      tab?: ActiveTab;
      library?: PaperSummary[];
      settings?: ReaderSettings;
    };
    if (sc.library) state.library = sc.library;
    if (sc.settings) state.settings = sc.settings;
    if (sc.tab) state.tab = sc.tab;
    if (sc.activePaperId) {
      void openPaper(sc.activePaperId, sc.tab !== 'reports' && sc.tab !== 'library');
    } else {
      render();
    }
  };
  app.onhostcontextchanged = (ctx) => {
    applyHostContext(ctx);
  };

  render();
  try {
    await app.connect();
    applyHostContext(app.getHostContext());
    state.canSendMessage = Boolean(app.getHostCapabilities()?.message);
  } catch {
    // Standalone preview fallback
  }
  await loadBootstrap();
}

void boot();
