import {
  App,
  McpUiHostContext,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import {
  ContentBlock,
  DEFAULT_SETTINGS,
  DEFAULT_TAGS,
  HighlightAnchor,
  NoteRecord,
  PaperDocument,
  PaperSummary,
  ReaderSettings,
  ReportRecord,
  Section,
  TagColor,
  TagDef,
} from '../shared/types.js';
import { escHtml, renderMarkdown } from './markdown.js';

const app = new App({ name: 'Paper Reader', version: '0.1.0' }, {});

type ActiveTab = 'reader' | 'reports' | 'library';
type ViewMode = 'bilingual' | 'zh' | 'en';

interface UiState {
  tab: ActiveTab;
  viewMode: ViewMode;
  fontSizePx: number;
  tocOpen: boolean;
  drawerOpen: boolean;
  backgroundAsk: boolean;
  settings: ReaderSettings;
  library: PaperSummary[];
  activePaperId: string | null;
  paper: PaperDocument | null;
  notes: NoteRecord[];
  reports: ReportRecord[];
  paperRev: number;
  notesRev: number;
  filterTag: string;
  filterStatus: 'all' | 'unanswered' | 'answered';
  appendTargetNoteId: string | null;
  activeNoteId: string | null;
  expandedInlineIds: Set<string>;
  collapsedMsgIds: Set<string>;
  figureCache: Record<string, string>;
  loadingFigures: Set<string>;
  canSendMessage: boolean;
  pendingActivityUntil: number;
  editingReportId: string | null;
  importingFast: boolean;
}

const state: UiState = {
  tab: 'library',
  viewMode: 'bilingual',
  fontSizePx: DEFAULT_SETTINGS.fontSizePx,
  tocOpen: true,
  drawerOpen: true,
  backgroundAsk: false,
  settings: { ...DEFAULT_SETTINGS },
  library: [],
  activePaperId: null,
  paper: null,
  notes: [],
  reports: [],
  paperRev: 0,
  notesRev: 0,
  filterTag: 'all',
  filterStatus: 'all',
  appendTargetNoteId: null,
  activeNoteId: null,
  expandedInlineIds: new Set<string>(),
  collapsedMsgIds: new Set<string>(),
  figureCache: {},
  loadingFigures: new Set<string>(),
  canSendMessage: true,
  pendingActivityUntil: 0,
  editingReportId: null,
  importingFast: false,
};

let pendingSelectionRange: Range | null = null;
const saveTimers = new Map<string, number>();

const appRoot = document.getElementById('app') as HTMLElement;
const selToolbar = document.getElementById('selToolbar') as HTMLElement;
const appendPicker = document.getElementById('appendPicker') as HTMLElement;
const appendPickerList = document.getElementById('appendPickerList') as HTMLElement;
const tagModal = document.getElementById('tagModal') as HTMLElement;
const tagModalBody = document.getElementById('tagModalBody') as HTMLElement;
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
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2600);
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

function applyBodyClasses(): void {
  document.documentElement.style.setProperty('--font-size', `${state.fontSizePx}px`);
  document.body.classList.toggle('toc-hidden', !state.tocOpen || state.tab !== 'reader');
  document.body.classList.toggle('drawer-open', state.drawerOpen && Boolean(state.paper));
  document.body.classList.remove('mode-zh', 'mode-en');
  if (state.viewMode === 'zh') document.body.classList.add('mode-zh');
  if (state.viewMode === 'en') document.body.classList.add('mode-en');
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
      await openPaper(state.library[0].paperId, false);
    } else if (state.activePaperId) {
      await openPaper(state.activePaperId, false);
    }
  } catch (err) {
    showToast('加载书库失败: ' + (err instanceof Error ? err.message : String(err)));
  }
  render();
}

async function openPaper(paperId: string, switchToReader = true): Promise<void> {
  const res = await callTool<{
    paper: PaperDocument;
    notes: NoteRecord[];
    reports: ReportRecord[];
    paperRev: number;
    notesRev: number;
  }>('app_get_paper', { paper_id: paperId });
  state.activePaperId = paperId;
  state.paper = res.paper;
  state.notes = res.notes || [];
  state.reports = res.reports || [];
  state.paperRev = res.paperRev || 1;
  state.notesRev = res.notesRev || 1;
  state.appendTargetNoteId = null;
  if (switchToReader) state.tab = 'reader';
  render();
  void preloadVisibleFigures();
}

async function preloadVisibleFigures(): Promise<void> {
  if (!state.paper) return;
  const paperId = state.paper.paperId;
  for (const sec of state.paper.sections) {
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
    showToast('当前全屏视图不支持直接发消息，请从侧边栏「+」打开 Paper Reader 使用直连问答');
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
  const lines: string[] = [
    `[paper-reader-ask: paper_id=${paper.paperId} note_id=${note.id}]`,
    `论文：${paper.titleEn}${paper.titleZh ? ` (${paper.titleZh})` : ''}`,
    `位置：${note.sectionLabel || '正文'} | 标签：${tag.label}`,
  ];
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
  lines.push(
    '',
    `请在回复我之后，立即调用 reply_to_note(paper_id="${paper.paperId}", note_id="${note.id}", reply_markdown=...) 将你的回答同步回填到页面对应笔记下方。`,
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
  state.expandedInlineIds.add(note.id);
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

async function askAgentBatchUnanswered(): Promise<void> {
  if (!state.paper) return;
  const targets = state.notes.filter(
    (n) => n.status !== 'answered' && (n.comment.trim().length > 0 || n.highlights.length > 0),
  );
  if (targets.length === 0) {
    showToast('当前没有待回答的笔记或疑问');
    return;
  }

  const now = new Date().toISOString();
  const lines = [
    `[paper-reader-ask-batch: paper_id=${state.paper.paperId} count=${targets.length}]`,
    `论文：${state.paper.titleEn}`,
    `以下共有 ${targets.length} 条未回答笔记/疑问，请逐条解答，并调用 reply_to_notes_batch(paper_id="${state.paper.paperId}", replies=[...]) 将每条回答写回对应卡片：`,
    '',
  ];

  targets.forEach((n, idx) => {
    lines.push(`${idx + 1}. note_id="${n.id}" [${n.sectionLabel || '正文'}]`);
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
    const res = await callTool<{ notesRev: number }>('app_save_note', {
      paper_id: state.paper.paperId,
      note: n,
    });
    state.notesRev = res.notesRev;
  }
  render();
  showToast(`已批量发送 ${targets.length} 条疑问给 Agent`);
}

async function requestTranslation(scope: { sectionId?: string; blockIds?: string[]; label: string }): Promise<void> {
  if (!state.paper) return;
  const parts = [`[paper-reader-translate: paper_id=${state.paper.paperId}`];
  if (scope.sectionId) parts.push(`section_id=${scope.sectionId}`);
  if (scope.blockIds && scope.blockIds.length) parts.push(`block_ids=${scope.blockIds.join(',')}`);
  parts.push(']');

  const msg = [
    parts.join(' '),
    `请帮我翻译论文《${state.paper.titleEn}》中的「${scope.label}」，并调用 update_translations(paper_id="${state.paper.paperId}", ...) 将中文翻译写入对应位置。`,
  ].join('\n');

  const ok = await sendToAgent(msg);
  if (ok) showToast(`已请求翻译「${scope.label}」，完成后将自动显示中文`);
}

async function requestSynthesisReport(kind: 'review' | 'reading_notes'): Promise<void> {
  if (!state.paper) return;
  synthModal.classList.remove('open');
  const label = kind === 'review' ? '完整同行审稿意见（Peer Review）' : '结构化精读笔记总结';
  const msg = [
    `[paper-reader-report: paper_id=${state.paper.paperId} kind=${kind}]`,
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
  state.activeNoteId = note.id;
  state.expandedInlineIds.add(note.id);
  state.filterTag = 'all';
  state.filterStatus = 'all';
  render();
  await saveNoteImmediate(note);
  focusNoteTextarea(note.id);
}

function focusNoteTextarea(noteId: string): void {
  window.setTimeout(() => {
    const ta = document.querySelector<HTMLTextAreaElement>(
      `.notes-drawer .note-card[data-note-id="${CSS.escape(noteId)}"] textarea.note-textarea`,
    );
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
  if (state.tab !== 'reader' || !state.paper) return;
  for (const note of state.notes) {
    const tag = getTagDef(note.tagId);
    for (const h of note.highlights || []) {
      const scopeEl = document.querySelector(
        `[data-hl-block="${CSS.escape(h.blockId)}"][data-hl-lang="${CSS.escape(h.lang)}"]`,
      );
      if (!scopeEl) continue;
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
  state.activeNoteId = note.id;
  state.expandedInlineIds.add(note.id);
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
  state.activeNoteId = note.id;
  render();
  await saveNoteImmediate(note);
  showToast(`已追加到笔记（共 ${note.highlights.length} 处引文）`);
}

function jumpToHighlight(hlId?: string, fallbackElementId?: string): void {
  if (state.tab !== 'reader') {
    state.tab = 'reader';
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
// Rendering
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

function renderInlineCardsForTarget(targetKind: NoteRecord['targetKind'], targetId: string): string {
  const matched = state.notes.filter((n) => n.targetKind === targetKind && n.targetId === targetId);
  if (!matched.length) return '';

  return `
    <div class="inline-qa-wrap">
      ${matched
        .map((n) => {
          const tag = getTagDef(n.tagId);
          const expanded = state.expandedInlineIds.has(n.id);
          const replyCount = n.messages.filter((m) => m.role === 'assistant').length;
          const lastReply = [...n.messages].reverse().find((m) => m.role === 'assistant');
          const summaryText = n.comment.trim()
            ? n.comment.trim()
            : lastReply
              ? lastReply.content.slice(0, 80)
              : n.highlights[0]?.quote || '无文本笔记';
          const statusLabel =
            n.status === 'pending_agent'
              ? '<span class="status-pill st-pending">等待回复</span>'
              : replyCount > 0
                ? `<span class="status-pill st-answered">${replyCount} 条回复</span>`
                : '<span class="status-pill st-draft">未发问</span>';

          return `
            <div class="inline-qa-card ${expanded ? 'expanded' : ''}" data-inline-note="${escHtml(n.id)}">
              <div class="inline-qa-bar" data-action="toggle-inline" data-note-id="${escHtml(n.id)}">
                <div class="inline-qa-bar-left">
                  <span class="dot dot-${escHtml(tag.color)}"></span>
                  <strong>${escHtml(tag.label)}</strong>
                  ${statusLabel}
                  <span class="inline-qa-summary">${escHtml(summaryText)}</span>
                </div>
                <span style="font-size:11.5px;color:var(--text-soft);">${expanded ? '收起 ▲' : '展开 ▼'}</span>
              </div>
              <div class="inline-qa-body">
                ${
                  n.highlights.length > 0
                    ? `<div class="note-quotes">${n.highlights
                        .map(
                          (h) => `<div class="note-quote" data-action="jump-hl" data-hl-id="${escHtml(h.hlId)}" data-target-id="${escHtml(n.targetId)}">“${escHtml(h.quote)}”</div>`,
                        )
                        .join('')}</div>`
                    : ''
                }
                ${n.comment.trim() ? `<div style="margin-bottom:6px;"><strong>我的笔记：</strong>${escHtml(n.comment)}</div>` : ''}
                ${renderThreadMessages(n)}
                <div class="followup-row">
                  <input class="followup-input" type="text" placeholder="${n.messages.length ? '输入追问并发送给 Agent...' : '输入问题直接发给 Agent...'}" data-inline-followup="${escHtml(n.id)}" />
                  <button class="mini-btn" data-action="send-inline-followup" data-note-id="${escHtml(n.id)}">🤖 ${n.messages.length ? '追问' : '发给 Agent'}</button>
                  <button class="mini-btn" data-action="focus-drawer-note" data-note-id="${escHtml(n.id)}">在右侧编辑</button>
                </div>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderBlock(blk: ContentBlock, sec: Section): string {
  if (blk.type === 'figure') {
    const key = state.paper && blk.figureFile ? `${state.paper.paperId}:${blk.figureFile}` : '';
    const cachedSrc = key ? state.figureCache[key] : '';
    return `
      <div class="fig-box" id="blk-${escHtml(blk.id)}">
        <div class="fig-img-wrap" data-action="zoom-fig" data-fig-key="${escHtml(key)}" data-cap="${escHtml(blk.captionZh || blk.captionEn || blk.en)}">
          ${
            cachedSrc
              ? `<img data-fig-key="${escHtml(key)}" src="${cachedSrc}" alt="${escHtml(blk.captionEn || blk.en)}" />`
              : `<img data-fig-key="${escHtml(key)}" src="" alt="加载原图中..." style="min-height:60px;" />`
          }
        </div>
        <div class="fig-cap">
          <div class="cap-en" data-hl-block="${escHtml(blk.id)}" data-hl-lang="caption">${escHtml(blk.captionEn || blk.en)}</div>
          <div class="cap-zh">${
            blk.captionZh
              ? escHtml(blk.captionZh)
              : `<div class="untranslated-box"><span>尚未翻译图注</span><button class="mini-btn" data-action="translate-block" data-sec-id="${escHtml(sec.id)}" data-block-id="${escHtml(blk.id)}">🌐 译此图注</button></div>`
          }</div>
        </div>
        <div style="margin-top:8px;display:flex;gap:6px;">
          <button class="mini-btn" data-action="add-direct-note" data-kind="figure" data-target-id="${escHtml(blk.id)}" data-sec-id="${escHtml(sec.id)}" data-label="${escHtml((blk.captionEn || blk.en).slice(0, 42))}">✎ 对此图做笔记</button>
        </div>
        ${renderInlineCardsForTarget('figure', blk.id)}
      </div>
    `;
  }

  return `
    <div class="bi-block-wrap" id="blk-${escHtml(blk.id)}">
      <div class="bi-row">
        <div class="bi-en" data-hl-block="${escHtml(blk.id)}" data-hl-lang="en">${escHtml(blk.en)}</div>
        <div class="bi-zh" ${blk.zh ? `data-hl-block="${escHtml(blk.id)}" data-hl-lang="zh"` : ''}>
          ${
            blk.zh
              ? escHtml(blk.zh)
              : `<div class="untranslated-box"><span>暂无中文对照</span><button class="mini-btn" data-action="translate-block" data-sec-id="${escHtml(sec.id)}" data-block-id="${escHtml(blk.id)}">🌐 译此段</button></div>`
          }
        </div>
      </div>
      ${renderInlineCardsForTarget('block', blk.id)}
    </div>
  `;
}

function renderReaderTab(): string {
  const paper = state.paper;
  if (!paper) {
    return renderLibraryTab();
  }

  const untranslatedAll = paper.sections.some((s) =>
    s.blocks.some((b) => (b.type === 'figure' ? !b.captionZh : !b.zh)),
  );

  return `
    <div class="container">
      ${
        !state.canSendMessage
          ? `<div class="notice-banner notice-info">当前处于全局独立视图（无对话上下文）。如需点击「🤖 发给 Agent」直接对话并自动回填，请从侧边栏 <strong>+</strong> 打开 Paper Reader 面板。</div>`
          : ''
      }
      ${
        paper.promptInjectionNotice
          ? `<div class="notice-banner notice-warn"><span>🛡 ${escHtml(paper.promptInjectionNotice)}</span></div>`
          : ''
      }

      <div class="card">
        <h1 class="paper-title-en">${escHtml(paper.titleEn)}</h1>
        ${paper.titleZh ? `<div class="paper-title-zh">${escHtml(paper.titleZh)}</div>` : ''}
        <div class="paper-meta">
          <span>ID: <code>${escHtml(paper.paperId)}</code></span>
          <span>模式: ${paper.importMode === 'bilingual' ? '完整中英对照' : '快速英文 + 按需翻译'}</span>
          ${
            untranslatedAll
              ? `<button class="mini-btn" data-action="translate-section" data-sec-id="" data-label="整篇未译内容">🌐 补全中文对照</button>`
              : ''
          }
          <button class="mini-btn" data-action="add-direct-note" data-kind="general" data-target-id="paper" data-sec-id="" data-label="总体评价">✎ 添加总体笔记</button>
        </div>
      </div>

      ${
        paper.abstractEn
          ? `
        <div class="card" id="sec-abstract">
          <div class="sec-head">
            <div>
              <h2 class="sec-en">Abstract</h2>
              <div class="sec-tools">
                <button class="mini-btn" data-action="add-direct-note" data-kind="section" data-target-id="abstract" data-sec-id="abstract" data-label="Abstract">✎ 记笔记</button>
                ${!paper.abstractZh ? `<button class="mini-btn" data-action="translate-block" data-sec-id="abstract" data-block-id="abstract">🌐 译摘要</button>` : ''}
              </div>
            </div>
            <h2 class="sec-zh">摘要</h2>
          </div>
          <div class="bi-row">
            <div class="bi-en" data-hl-block="abstract" data-hl-lang="en">${escHtml(paper.abstractEn)}</div>
            <div class="bi-zh" ${paper.abstractZh ? 'data-hl-block="abstract" data-hl-lang="zh"' : ''}>
              ${
                paper.abstractZh
                  ? escHtml(paper.abstractZh)
                  : `<div class="untranslated-box"><span>暂无摘要翻译</span><button class="mini-btn" data-action="translate-block" data-sec-id="abstract" data-block-id="abstract">🌐 译摘要</button></div>`
              }
            </div>
          </div>
          ${renderInlineCardsForTarget('section', 'abstract')}
        </div>
      `
          : ''
      }

      ${paper.sections
        .map((sec) => {
          const hasUntranslated = sec.blocks.some((b) => (b.type === 'figure' ? !b.captionZh : !b.zh));
          const headingTag = sec.level === 2 ? 'h3' : 'h2';
          return `
            <div class="card" id="sec-${escHtml(sec.id)}">
              <div class="sec-head ${sec.level === 2 ? 'sub' : ''}">
                <div>
                  <${headingTag} class="sec-en">${escHtml(sec.titleEn)}</${headingTag}>
                  <div class="sec-tools">
                    <button class="mini-btn" data-action="add-direct-note" data-kind="section" data-target-id="${escHtml(sec.id)}" data-sec-id="${escHtml(sec.id)}" data-label="${escHtml(sec.titleEn)}">✎ 本节记笔记</button>
                    ${
                      hasUntranslated
                        ? `<button class="mini-btn" data-action="translate-section" data-sec-id="${escHtml(sec.id)}" data-label="${escHtml(sec.titleEn)}">🌐 译本节</button>`
                        : ''
                    }
                  </div>
                </div>
                <${headingTag} class="sec-zh">${escHtml(sec.titleZh || sec.titleEn)}</${headingTag}>
              </div>
              ${renderInlineCardsForTarget('section', sec.id)}
              ${sec.blocks.map((blk) => renderBlock(blk, sec)).join('')}
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderReportsTab(): string {
  if (!state.paper) return renderLibraryTab();
  return `
    <div class="container">
      <div class="card">
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
          <div>
            <h2 style="margin:0 0 4px;font-size:17px;">📝 总结与审稿意见</h2>
            <div style="font-size:12.5px;color:var(--text-soft);">针对《${escHtml(state.paper.titleEn)}》持久化保存的最终报告</div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            <button class="icon-btn primary" data-action="synth-kind" data-kind="review">⚖️ 一键生成审稿意见</button>
            <button class="icon-btn" data-action="synth-kind" data-kind="reading_notes">📖 一键生成精读笔记</button>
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
                return `
                  <div class="card" data-report-id="${escHtml(rep.id)}">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;border-bottom:1px solid var(--border-soft);padding-bottom:8px;">
                      <div>
                        <span class="status-pill ${rep.kind === 'review' ? 'st-pending' : 'st-answered'}">${rep.kind === 'review' ? '审稿意见' : '精读笔记'}</span>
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
  return `
    <div class="container">
      <div class="card">
        <h2 style="margin:0 0 8px;font-size:17px;">📥 导入新 PDF 到 Paper Reader</h2>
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

      <div class="card">
        <h2 style="margin:0 0 12px;font-size:17px;">📚 我的论文书库 (${state.library.length})</h2>
        ${
          state.library.length === 0
            ? `<div style="color:var(--text-soft);padding:20px 0;">书库暂无文章。上方输入本地 PDF 路径即可开始使用，或在对话里把 PDF 路径发给 Agent。</div>`
            : state.library
                .map(
                  (p) => `
                <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;border-bottom:1px solid var(--border-soft);">
                  <div style="min-width:220px;flex:1;">
                    <div style="font-weight:700;">${escHtml(p.titleEn)}</div>
                    ${p.titleZh ? `<div style="font-size:12.5px;color:var(--accent);">${escHtml(p.titleZh)}</div>` : ''}
                    <div style="font-size:12px;color:var(--text-soft);margin-top:2px;">
                      ${p.sectionCount} 节 · ${p.figureCount} 图 · ${p.noteCount} 条笔记 (${p.unansweredCount} 未答) · ${p.reportCount} 份报告
                    </div>
                  </div>
                  <div style="display:flex;gap:6px;">
                    <button class="icon-btn primary" data-action="open-paper" data-paper-id="${escHtml(p.paperId)}">打开阅读</button>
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

  return `
    <aside class="notes-drawer" aria-label="笔记与问答面板">
      <div class="drawer-head">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <strong style="font-size:13.5px;">✎ 笔记与问答 (${state.notes.length})</strong>
          <label style="font-size:11.5px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:var(--text-muted);" title="开启后点击发给 Agent 将在后台新对话执行，不占用当前窗口">
            <input type="checkbox" id="bgAskToggle" ${state.backgroundAsk ? 'checked' : ''} /> 后台静默问
          </label>
        </div>
        <div class="drawer-actions">
          <button class="mini-btn" data-action="add-direct-note" data-kind="general" data-target-id="paper" data-sec-id="" data-label="总体评价">+ 总体笔记</button>
          <button class="mini-btn" data-action="batch-ask">🤖 批量发未答</button>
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
        <div class="notice-banner notice-info" style="margin:6px 10px 0;padding:6px 10px;border-radius:7px;">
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
                        : '';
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

                      <textarea class="note-textarea" data-note-comment="${escHtml(n.id)}" placeholder="输入批注、问题或审稿意见（自动保存）...">${escHtml(n.comment)}</textarea>

                      <div class="note-card-actions">
                        <button class="mini-btn ${isLock ? 'active' : ''}" data-action="toggle-append-mode" data-note-id="${escHtml(n.id)}">
                          ${isLock ? '📌 结束追加' : '+ 追加高亮'}
                        </button>
                        <button class="mini-btn" style="border-color:var(--accent);color:var(--accent);" data-action="ask-note" data-note-id="${escHtml(n.id)}">
                          🤖 ${n.messages.length ? '重新提问' : '发给 Agent'}
                        </button>
                      </div>

                      ${renderThreadMessages(n)}
                      ${
                        n.messages.length > 0
                          ? `<div class="followup-row">
                              <input class="followup-input" type="text" placeholder="继续追问..." data-drawer-followup="${escHtml(n.id)}" />
                              <button class="mini-btn" data-action="send-drawer-followup" data-note-id="${escHtml(n.id)}">发送</button>
                            </div>`
                          : ''
                      }
                    </div>
                  `;
                })
                .join('')
        }
      </div>
    </aside>
  `;
}

function renderToc(): string {
  if (state.tab !== 'reader' || !state.paper) return '';
  const figs = state.paper.sections.flatMap((s) => s.blocks.filter((b) => b.type === 'figure'));
  return `
    <aside class="toc-pane">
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
      ${state.paper.abstractEn ? `<a class="toc-link" data-action="scroll-to" data-el="sec-abstract">Abstract / 摘要</a>` : ''}
      ${state.paper.sections
        .map(
          (s) => `<a class="toc-link ${s.level === 2 ? 'sub' : ''}" data-action="scroll-to" data-el="sec-${escHtml(s.id)}">${escHtml(s.titleEn)}</a>`,
        )
        .join('')}
    </aside>
  `;
}

function render(): void {
  applyBodyClasses();

  // Preserve active input/textarea focus if re-rendering inside notes drawer
  const activeEl = document.activeElement as HTMLElement | null;
  const activeNoteAttr = activeEl?.getAttribute('data-note-comment');
  const selStart = (activeEl as HTMLTextAreaElement | null)?.selectionStart;
  const selEnd = (activeEl as HTMLTextAreaElement | null)?.selectionEnd;

  const topbar = `
    <header class="topbar">
      <div class="topbar-left">
        ${state.tab === 'reader' && state.paper ? `<button class="icon-btn" data-action="toggle-toc" title="目录">☰</button>` : ''}
        <select class="paper-select" id="paperSelect" title="切换当前论文">
          ${
            state.library.length === 0
              ? '<option value="">暂无已导入论文</option>'
              : state.library
                  .map(
                    (p) => `<option value="${escHtml(p.paperId)}" ${p.paperId === state.activePaperId ? 'selected' : ''}>${escHtml(p.titleEn)}</option>`,
                  )
                  .join('')
          }
        </select>
        <div class="seg">
          <button class="${state.tab === 'reader' ? 'active' : ''}" data-action="set-tab" data-tab="reader">阅读</button>
          <button class="${state.tab === 'reports' ? 'active' : ''}" data-action="set-tab" data-tab="reports">总结 (${state.reports.length})</button>
          <button class="${state.tab === 'library' ? 'active' : ''}" data-action="set-tab" data-tab="library">书库/导入</button>
        </div>
      </div>
      <div class="topbar-right">
        ${
          state.tab === 'reader'
            ? `
          <div class="seg">
            <button class="${state.viewMode === 'bilingual' ? 'active' : ''}" data-action="set-view" data-view="bilingual">中英</button>
            <button class="${state.viewMode === 'zh' ? 'active' : ''}" data-action="set-view" data-view="zh">中</button>
            <button class="${state.viewMode === 'en' ? 'active' : ''}" data-action="set-view" data-view="en">英</button>
          </div>
          <button class="icon-btn" data-action="font-dec">A-</button>
          <button class="icon-btn" data-action="font-inc">A+</button>
        `
            : ''
        }
        <button class="icon-btn" data-action="open-tags">🏷 标签</button>
        ${
          state.paper
            ? `<button class="icon-btn ${state.drawerOpen ? 'active' : ''}" data-action="toggle-drawer">✎ 笔记 <span class="badge">${state.notes.length}</span></button>`
            : ''
        }
      </div>
    </header>
  `;

  const mainHtml =
    state.tab === 'reader'
      ? renderReaderTab()
      : state.tab === 'reports'
        ? renderReportsTab()
        : renderLibraryTab();

  appRoot.innerHTML = `
    ${topbar}
    <div class="shell">
      ${renderToc()}
      <main class="main-pane">${mainHtml}</main>
      ${renderNotesDrawer()}
    </div>
  `;

  // Restore text highlights in reader DOM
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
    <button data-sel-action="translate">🌐 译此段</button>
  `;
}

function renderTagManagerModal(): void {
  const colors: TagColor[] = ['red', 'green', 'amber', 'blue', 'purple', 'teal', 'pink', 'slate'];
  tagModalBody.innerHTML = `
    <div style="font-size:12.5px;color:var(--text-soft);margin-bottom:10px;">自定义高亮标签名称与颜色（会同步保存至本地配置，适用于阅读与审稿）。</div>
    <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
      ${state.settings.tags
        .map(
          (t, idx) => `
        <div style="display:flex;align-items:center;gap:6px;" data-tag-row="${idx}">
          <span class="dot dot-${escHtml(t.color)}"></span>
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
    <div style="border-top:1px solid var(--border);padding-top:10px;display:flex;gap:6px;align-items:center;">
      <input id="newTagLabel" class="followup-input" type="text" placeholder="新增标签名（如：实验漏洞 / 复现思路）" />
      <select id="newTagColor" class="mini-btn">
        ${colors.map((c) => `<option value="${c}">${c}</option>`).join('')}
      </select>
      <button class="icon-btn primary" id="addTagSubmitBtn">+ 添加</button>
    </div>
  `;
  tagModal.classList.add('open');
}

function renderSynthModal(): void {
  synthModalBody.innerHTML = `
    <div style="font-size:13px;color:var(--text-muted);margin-bottom:12px;">
      基于当前论文的 <strong>${state.notes.length}</strong> 条高亮笔记与问答记录，由 Agent 自动整理并保存到「总结与审稿意见」标签页：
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
}

// =========================================================================
// Event Delegation
// =========================================================================

document.addEventListener('click', async (e) => {
  const target = e.target as HTMLElement;

  // Click highlight mark -> jump to drawer card
  const mark = target.closest<HTMLElement>('mark.hl');
  if (mark) {
    const noteId = mark.dataset.noteId;
    if (noteId) {
      state.drawerOpen = true;
      state.activeNoteId = noteId;
      state.expandedInlineIds.add(noteId);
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

  // Tag manager modal actions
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
    renderTagManagerModal();
    render();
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
    renderTagManagerModal();
    render();
    return;
  }

  const actEl = target.closest<HTMLElement>('[data-action]');
  if (!actEl) return;
  const action = actEl.dataset.action;

  switch (action) {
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
    case 'set-tab':
      state.tab = (actEl.dataset.tab as ActiveTab) || 'reader';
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
    case 'scroll-to': {
      const elId = actEl.dataset.el;
      if (elId) document.getElementById(elId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      document.body.classList.remove('toc-mobile-open');
      break;
    }
    case 'zoom-fig': {
      const key = actEl.dataset.figKey || '';
      const src = state.figureCache[key];
      if (src) {
        lightboxImg.src = src;
        lightboxCap.textContent = actEl.dataset.cap || '';
        lightboxModal.classList.add('open');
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
    case 'toggle-inline': {
      const noteId = actEl.dataset.noteId!;
      if (state.expandedInlineIds.has(noteId)) state.expandedInlineIds.delete(noteId);
      else state.expandedInlineIds.add(noteId);
      render();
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
      if (anyExpanded) {
        ids.forEach((id) => state.collapsedMsgIds.add(id));
      } else {
        ids.forEach((id) => state.collapsedMsgIds.delete(id));
      }
      render();
      break;
    }
    case 'focus-drawer-note': {
      const noteId = actEl.dataset.noteId!;
      state.drawerOpen = true;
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
    case 'send-inline-followup': {
      const noteId = actEl.dataset.noteId!;
      const inp = document.querySelector<HTMLInputElement>(`input[data-inline-followup="${CSS.escape(noteId)}"]`);
      const text = inp?.value.trim() || '';
      if (inp) inp.value = '';
      await askAgentForNote(noteId, text || undefined);
      break;
    }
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
    case 'translate-block':
      await requestTranslation({
        sectionId: actEl.dataset.secId,
        blockIds: actEl.dataset.blockId ? [actEl.dataset.blockId] : undefined,
        label: actEl.dataset.blockId || '当前段落',
      });
      break;
    case 'translate-section':
      await requestTranslation({
        sectionId: actEl.dataset.secId || undefined,
        label: actEl.dataset.label || '当前章节',
      });
      break;
    case 'open-synth':
      renderSynthModal();
      break;
    case 'synth-kind':
      await requestSynthesisReport((actEl.dataset.kind as 'review' | 'reading_notes') || 'review');
      break;
    case 'open-tags':
      renderTagManagerModal();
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
        state.activePaperId = state.library[0]?.paperId || null;
        state.paper = null;
        state.notes = [];
        state.reports = [];
        if (state.activePaperId) await openPaper(state.activePaperId, false);
      }
      render();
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
  if (target.id === 'paperSelect') {
    const pid = (target as HTMLSelectElement).value;
    if (pid) await openPaper(pid, true);
    return;
  }
  if (target.id === 'bgAskToggle') {
    state.backgroundAsk = (target as HTMLInputElement).checked;
    void callTool('app_save_settings', { settings: { defaultBackgroundAsk: state.backgroundAsk } }).catch(() => {});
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
    render();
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
  }
});

document.addEventListener('input', (e) => {
  const target = e.target as HTMLElement;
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
  if (target.closest('#selToolbar, #appendPicker, .notes-drawer, .topbar, .modal-backdrop')) return;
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
    const top = Math.max(56, rect.top - 42);
    const left = Math.min(window.innerWidth - 360, Math.max(10, rect.left + rect.width / 2 - 160));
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
document.getElementById('closeTagModal')?.addEventListener('click', () => tagModal.classList.remove('open'));
document.getElementById('closeSynthModal')?.addEventListener('click', () => synthModal.classList.remove('open'));
lightboxModal.addEventListener('click', () => lightboxModal.classList.remove('open'));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    selToolbar.classList.remove('show');
    appendPicker.classList.remove('show');
    tagModal.classList.remove('open');
    synthModal.classList.remove('open');
    lightboxModal.classList.remove('open');
    if (state.appendTargetNoteId) {
      state.appendTargetNoteId = null;
      render();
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
// Live Polling for Agent Write-Backs (replies, translations, reports)
// =========================================================================

async function pollOnce(force = false): Promise<void> {
  if (!state.activePaperId) return;
  if (!force && document.hidden) return;
  // Skip polling while user has unsaved debounced comment edits
  if (!force && saveTimers.size > 0) return;

  try {
    const res = await callTool<{
      paperChanged: boolean;
      notesChanged: boolean;
      paperRev: number;
      notesRev: number;
      paper?: PaperDocument;
      notes?: NoteRecord[];
      reports?: ReportRecord[];
    }>('app_poll_updates', {
      paper_id: state.activePaperId,
      known_paper_rev: state.paperRev,
      known_notes_rev: state.notesRev,
    });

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
    if (changed) {
      render();
      if (res.paperChanged) void preloadVisibleFigures();
    }
  } catch {
    // ignore transient poll failures
  }
}

window.setInterval(() => {
  const hasPending =
    state.notes.some((n) => n.status === 'pending_agent') || Date.now() < state.pendingActivityUntil;
  if (hasPending) void pollOnce(false);
}, 1500);

window.setInterval(() => {
  void pollOnce(false);
}, 6000);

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
