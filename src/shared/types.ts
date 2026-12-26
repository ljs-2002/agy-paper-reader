export type TagColor = 'red' | 'green' | 'amber' | 'blue' | 'purple' | 'teal' | 'pink' | 'slate';

export interface TagDef {
  id: string;
  label: string;
  color: TagColor;
  description?: string;
}

export type PaperSourceType = 'pdf' | 'latex';
export type ViewMode = 'bilingual' | 'zh' | 'en';
export type DiffMode = 'off' | 'inline' | 'side_by_side';
export type TranslationEngineMode = 'agent_flash' | 'external_api' | 'agent_main';

export type CompileRecipeId =
  | 'pdflatex_bibtex'
  | 'lualatex_bibtex'
  | 'xelatex_bibtex'
  | 'pdflatex_biber'
  | 'pdflatex'
  | 'lualatex'
  | 'xelatex'
  | 'bibtex'
  | 'latexmk'
  | 'custom_chain'
  | 'custom';

export type BuiltInCompileToolId =
  | 'pdflatex'
  | 'xelatex'
  | 'lualatex'
  | 'bibtex'
  | 'biber'
  | 'latexmk'
  | 'shell';

export interface CustomCompileStep {
  tool: BuiltInCompileToolId;
  /** Optional extra CLI flags for built-in tools (e.g. "-shell-escape"), or full command string when tool === 'shell' */
  args?: string;
  /** Optional custom step label */
  label?: string;
}

export interface CustomCompileChain {
  id: string;
  name: string;
  steps: CustomCompileStep[];
}

export type ApiProtocol = 'openai_chat' | 'openai_responses' | 'anthropic_messages';
export type ProxyMode = 'system' | 'direct' | 'custom';
export type ReasoningEffort = 'default' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface LlmProfileStored {
  id: string;
  name: string;
  protocol: ApiProtocol;
  base_url: string;
  api_key: string;
  model: string;
  reasoning_effort: ReasoningEffort;
  thinking_budget_tokens?: number | null;
  proxy_mode: ProxyMode;
  proxy_url?: string;
  max_tokens?: number;
  timeout_ms?: number;
  custom_headers?: Record<string, string>;
  created_at: string;
  updated_at: string;
}

export interface LlmProfilePublic {
  id: string;
  name: string;
  origin: 'paper-reader' | 'code-reviewer';
  protocol: ApiProtocol;
  base_url: string;
  api_key_masked: string;
  has_api_key: boolean;
  model: string;
  reasoning_effort: ReasoningEffort;
  thinking_budget_tokens?: number | null;
  proxy_mode: ProxyMode;
  proxy_url?: string;
  max_tokens: number;
  timeout_ms: number;
  created_at: string;
  updated_at: string;
}

export interface ReviewTemplate {
  id: string;
  name: string;
  venue: string;
  style: string;
  systemPrompt: string;
  builtIn?: boolean;
}

export interface ReaderSettings {
  tags: TagDef[];
  defaultViewMode: ViewMode;
  defaultBackgroundAsk: boolean;
  fontSizePx: number;
  translationEngine: TranslationEngineMode;
  reviewProfileId?: string | null;
  translationProfileId?: string | null;
  customReviewTemplates: ReviewTemplate[];
  customCompileChains: CustomCompileChain[];
  globalGlossary: ProjectGlossary;
  skillBindings: SkillBindingsConfig;
}

export interface DeadlineEntry {
  label: string;
  isoUtc: string;
  inputMode: 'aoe' | 'beijing';
  rawInput: string;
}

export interface DeadlineConfig {
  venueName?: string;
  abstractDeadline?: DeadlineEntry | null;
  fullPaperDeadline?: DeadlineEntry | null;
}

export interface GlossaryRule {
  id: string;
  term: string;
  preferred: string;
  avoid?: string;
  note?: string;
}

export interface ProjectGlossary {
  rules: GlossaryRule[];
  styleNotes: string;
}

export interface InstalledSkillInfo {
  id: string;
  name: string;
  description: string;
  skillMdPath: string;
  scope: 'workspace' | 'global' | 'plugin';
  sourceLabel: string;
}

export interface BoundSkillRef {
  name: string;
  skillMdPath: string;
}

export interface SkillBindingsConfig {
  agentSkills: BoundSkillRef[];
  externalSkills: BoundSkillRef[];
}

export interface BibEntry {
  key: string;
  type?: string;
  title?: string;
  author?: string;
  year?: string;
  venue?: string;
  doi?: string;
  url?: string;
  pages?: string;
  abstract?: string;
}

export interface LatexCompileConfig {
  recipe: CompileRecipeId;
  customChainId?: string;
  customCommand?: string;
  outputPdfRelPath?: string;
  lastCompiledAt?: string;
  lastCompileOk?: boolean;
  lastPageCount?: number | null;
}

export interface LatexProjectMeta {
  projectDir: string;
  mainTexRelPath: string;
  chapterFiles: string[];
  bibFiles: string[];
  compile: LatexCompileConfig;
  isGitRepo?: boolean;
}

export interface BlockSourceSpan {
  fileRelPath: string;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  rawHash: string;
}

export interface PaperSummary {
  paperId: string;
  sourceType: PaperSourceType;
  titleEn: string;
  titleZh: string;
  authors?: string;
  venue?: string;
  sourcePdfPath?: string;
  projectDir?: string;
  importMode: 'fast' | 'bilingual';
  sectionCount: number;
  blockCount: number;
  figureCount: number;
  noteCount: number;
  unansweredCount: number;
  reportCount: number;
  pendingProposalCount: number;
  pendingReviewCount: number;
  compiledPageCount?: number | null;
  deadlines?: DeadlineConfig;
  createdAt: string;
  updatedAt: string;
}

export interface ContentBlock {
  id: string;
  type: 'paragraph' | 'figure' | 'table' | 'equation' | 'algorithm' | 'callout';
  en: string;
  zh?: string;
  rawTex?: string;
  sourceSpan?: BlockSourceSpan;
  enHash?: string;
  zhForEnHash?: string;
  zhStale?: boolean;
  figureFile?: string;
  figureRelPath?: string;
  captionEn?: string;
  captionZh?: string;
  meta?: Record<string, unknown>;
}

export interface Section {
  id: string;
  level: 1 | 2;
  titleEn: string;
  titleZh?: string;
  sourceFile?: string;
  rawHeadingTex?: string;
  blocks: ContentBlock[];
}

export interface CcsConcept {
  significance?: string;
  desc: string;
}

export interface PaperDocument {
  paperId: string;
  sourceType?: PaperSourceType;
  titleEn: string;
  titleZh?: string;
  authors?: string;
  venue?: string;
  keywords?: string[];
  ccsConcepts?: CcsConcept[];
  abstractEn?: string;
  abstractZh?: string;
  sourcePdfPath?: string;
  latex?: LatexProjectMeta;
  bibEntries?: Record<string, BibEntry>;
  deadlines?: DeadlineConfig;
  glossary?: ProjectGlossary;
  skillBindings?: SkillBindingsConfig;
  compiledPageCount?: number | null;
  importMode: 'fast' | 'bilingual';
  promptInjectionNotice?: string;
  sections: Section[];
  paperRev: number;
  createdAt: string;
  updatedAt: string;
}

export interface HighlightAnchor {
  hlId: string;
  blockId: string;
  lang: 'en' | 'zh' | 'caption';
  prefix: string;
  quote: string;
  suffix: string;
  sectionId: string;
  sectionLabel: string;
}

export interface ThreadMessage {
  id: string;
  role: 'user' | 'assistant';
  source: 'user' | 'agent' | 'llm';
  content: string;
  createdAt: string;
}

export interface NoteRecord {
  id: string;
  type: 'highlight' | 'section' | 'general';
  targetKind: 'block' | 'section' | 'figure' | 'general';
  targetId: string;
  sectionId: string;
  sectionLabel: string;
  tagId: string;
  highlights: HighlightAnchor[];
  comment: string;
  messages: ThreadMessage[];
  status: 'draft' | 'pending_agent' | 'answered';
  createdAt: string;
  updatedAt: string;
}

export interface ReportRecord {
  id: string;
  kind: 'review' | 'reading_notes' | 'rebuttal' | 'changelog';
  title: string;
  contentMarkdown: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaperNotesFile {
  paperId: string;
  notesRev: number;
  notes: NoteRecord[];
  reports: ReportRecord[];
  updatedAt: string;
}

// ---------- Proposals ----------

export type ProposalOperation = 'replace' | 'insert_after' | 'insert_in_section';

export interface ProposalHunk {
  id: string;
  operation?: ProposalOperation;
  blockId: string;
  sectionId?: string;
  noteId?: string;
  fileRelPath?: string;
  role: 'primary' | 'ripple';
  reason?: string;
  originalTex: string;
  proposedTex: string;
  originalEn?: string;
  proposedEn?: string;
  proposedZh?: string;
  status: 'pending' | 'accepted' | 'dismissed';
}

export interface ProposalVariant {
  id: string;
  label: string;
  rationale?: string;
  hunks: ProposalHunk[];
}

export interface ProposalBatch {
  id: string;
  title: string;
  source: 'agent' | 'llm';
  noteId?: string;
  noteIds?: string[];
  reviewItemId?: string;
  scopeLabel?: string;
  activeVariantId: string;
  variants: ProposalVariant[];
  status: 'open' | 'resolved' | 'dismissed';
  createdAt: string;
  updatedAt: string;
}

export interface PaperProposalsFile {
  paperId: string;
  proposalsRev: number;
  batches: ProposalBatch[];
  updatedAt: string;
}

// ---------- Persistent Undo / Redo ----------

export interface EditUnitRecord {
  fileRelPath: string;
  blockId?: string;
  beforeRawTex: string;
  afterRawTex: string;
  beforeZh?: string;
  afterZh?: string;
  prefixContext?: string;
  suffixContext?: string;
  originalOffset?: number;
}

export interface EditHistoryEntry {
  id: string;
  timestamp: string;
  summary: string;
  source: 'proposal' | 'manual';
  proposalBatchId?: string;
  proposalVariantId?: string;
  proposalHunkIds?: string[];
  hunkId?: string;
  edits: EditUnitRecord[];
}

export interface EditHistoryFile {
  paperId: string;
  historyRev: number;
  undoStack: EditHistoryEntry[];
  redoStack: EditHistoryEntry[];
  updatedAt: string;
}

// ---------- Versioning & Diff ----------

export interface VersionRef {
  id: string;
  kind: 'working' | 'git_tag' | 'git_commit' | 'snapshot';
  label: string;
  ref?: string;
  message?: string;
  createdAt: string;
  hasZhCache?: boolean;
}

export interface ZhCacheFile {
  refId: string;
  byBlockId: Record<string, string>;
  byEnHash: Record<string, string>;
  sectionTitles: Record<string, string>;
  titleZh?: string;
  abstractZh?: string;
  savedAt: string;
}

export interface LocalSnapshotRecord {
  id: string;
  tag: string;
  message?: string;
  createdAt: string;
  files: Record<string, string>; // relPath -> raw file content
  document: PaperDocument;
}

export interface DiffToken {
  op: 'eq' | 'del' | 'ins';
  text: string;
}

export interface DiffBlockPair {
  key: string;
  sectionId: string;
  sectionTitleEn: string;
  sectionTitleZh?: string;
  sourceFile?: string;
  status: 'unchanged' | 'modified' | 'added' | 'removed';
  oldBlock?: ContentBlock | null;
  newBlock?: ContentBlock | null;
  enTokens?: DiffToken[];
  zhTokens?: DiffToken[];
}

// ---------- Compile ----------

export interface CompileLogIssue {
  severity: 'error' | 'warning';
  file?: string;
  line?: number;
  message: string;
}

export interface CompileJobState {
  running: boolean;
  recipe: CompileRecipeId;
  customChainId?: string;
  recipeLabel: string;
  stepIndex: number;
  stepTotal: number;
  currentStep: string;
  startedAt?: string;
  finishedAt?: string;
  ok?: boolean;
  exitCode?: number | null;
  pageCount?: number | null;
  pdfPath?: string;
  issues: CompileLogIssue[];
  logTail: string;
}

// ---------- External Reviews, PaperReview.ai & Linter ----------

export type ReviewDisposition = 'pending' | 'proposal_linked' | 'resolved' | 'wont_fix';

export interface ReviewItem {
  id: string;
  runId: string;
  source: 'external_llm' | 'paperreview_ai' | 'imported';
  sourceLabel: string;
  category: 'summary' | 'strength' | 'weakness' | 'question' | 'suggestion' | 'score';
  severity?: 'major' | 'minor' | 'note';
  title: string;
  content: string;
  sectionId?: string;
  blockId?: string;
  disposition: ReviewDisposition;
  dispositionNote?: string;
  linkedProposalIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ReviewRunRecord {
  id: string;
  source: 'external_llm' | 'paperreview_ai' | 'imported';
  title: string;
  venue?: string;
  style?: string;
  scopeLabel?: string;
  modelLabel?: string;
  status: 'running' | 'done' | 'failed';
  error?: string;
  rawMarkdown?: string;
  overallScore?: string;
  createdAt: string;
  finishedAt?: string;
}

export interface PaperReviewAiJob {
  id: string;
  token: string;
  status: 'polling' | 'done' | 'failed';
  lastCheckedAt?: string;
  attempts: number;
  error?: string;
  runId?: string;
  createdAt: string;
}

export interface PaperReviewsFile {
  paperId: string;
  reviewsRev: number;
  runs: ReviewRunRecord[];
  items: ReviewItem[];
  paperReviewJobs: PaperReviewAiJob[];
  updatedAt: string;
}

export interface LintIssue {
  id: string;
  rule: 'broken_ref' | 'broken_cite' | 'inconsistent_abbrev' | 'todo_marker' | 'red_draft';
  severity: 'error' | 'warning';
  message: string;
  fileRelPath?: string;
  sectionId?: string;
  blockId?: string;
  line?: number;
  snippet?: string;
}

export const DEFAULT_TAGS: TagDef[] = [
  { id: 'weakness', label: '问题 / 缺点', color: 'red', description: 'Methodological flaws, missing baselines, or unclear claims' },
  { id: 'strength', label: '亮点 / 优点', color: 'green', description: 'Novelty, strong evaluations, or key insights' },
  { id: 'question', label: '疑问', color: 'amber', description: 'Questions to ask the Agent or authors' },
  { id: 'note', label: '灵感 / 批注', color: 'blue', description: 'General notes, ideas, or cross-references' },
  { id: 'revise', label: '待修改', color: 'purple', description: 'Passages to rewrite, polish, or tighten' },
];

export const DEFAULT_SETTINGS: ReaderSettings = {
  tags: DEFAULT_TAGS,
  defaultViewMode: 'bilingual',
  defaultBackgroundAsk: false,
  fontSizePx: 15,
  translationEngine: 'agent_flash',
  reviewProfileId: null,
  translationProfileId: null,
  customReviewTemplates: [],
  customCompileChains: [],
  globalGlossary: { rules: [], styleNotes: '' },
  skillBindings: { agentSkills: [], externalSkills: [] },
};

export function isBlockTranslatable(
  blk: Pick<ContentBlock, 'type' | 'en' | 'captionEn' | 'meta'>,
): boolean {
  if (blk.type === 'equation') return false;
  if (Boolean(blk.meta?.nonTranslatable) || Boolean(blk.meta?.isCode)) return false;
  if (blk.type !== 'figure') {
    const trimmed = (blk.en || '').trim();
    if (
      /^\\(?:begin\{CCSXML\}|ccsdesc\b|keywords\b|title\b|subtitle\b|author\b|affiliation\b|renewcommand\b|newcommand\b|providecommand\b|settopmatter\b|acmConference\b|copyrightyear\b|setcopyright\b|received\b)/.test(
        trimmed,
      ) ||
      /^<ccs2012>/i.test(trimmed)
    ) {
      return false;
    }
  }
  return true;
}

export const COMPILE_RECIPE_LABELS: Record<CompileRecipeId, string> = {
  pdflatex_bibtex: 'pdflatex → bibtex → pdflatex×2 (完整英文编译)',
  lualatex_bibtex: 'lualatex → bibtex → lualatex×2 (acmart / 无障碍推荐)',
  xelatex_bibtex: 'xelatex → bibtex → xelatex×2 (完整 XeLaTeX 编译)',
  pdflatex_biber: 'pdflatex → biber → pdflatex×2 (biblatex 完整编译)',
  pdflatex: 'PDFLaTeX (单次快编)',
  lualatex: 'LuaLaTeX (单次快编)',
  xelatex: 'XeLaTeX (单次快编)',
  bibtex: 'BibTeX (仅编译参考文献)',
  latexmk: 'LaTeXmk (增量编译)',
  custom_chain: '自定义编译链',
  custom: '自定义编译命令',
};
