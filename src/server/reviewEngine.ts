import {
  BoundSkillRef,
  ContentBlock,
  PaperDocument,
  PaperReviewAiJob,
  PaperReviewsFile,
  ProjectGlossary,
  ProposalBatch,
  ProposalHunk,
  ReviewItem,
  ReviewRunRecord,
  ReviewTemplate,
  isBlockTranslatable,
} from '../shared/types.js';
import { PaperReaderStore, hashNormalizedText } from '../shared/store.js';
import { cleanLatexToReadable } from './latexParser.js';
import { callLlmText, extractJsonFromText, sendHttpRequest } from './llmClient.js';
import { LlmProfileManager, redactSecrets } from './llmProfiles.js';
import { loadExternalSkillsPromptBlock } from './skillDiscovery.js';
import { VersionManager } from './versionManager.js';

export function maskPaperReviewToken(token: string): string {
  const clean = (token || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return `${clean.slice(0, 2)}****`;
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

export function sanitizePaperReviewJob(job: PaperReviewAiJob): PaperReviewAiJob {
  return { ...job, token: maskPaperReviewToken(job.token) };
}

export function sanitizeReviewsForPublic(file: PaperReviewsFile): {
  runs: ReviewRunRecord[];
  items: ReviewItem[];
  paperReviewJobs: PaperReviewAiJob[];
} {
  return {
    runs: file.runs,
    items: file.items,
    paperReviewJobs: (file.paperReviewJobs || []).map(sanitizePaperReviewJob),
  };
}

export const BUILTIN_VENUES = [
  'WWW (The Web Conference)',
  'NeurIPS',
  'ICLR',
  'ACL / EMNLP',
  'IEEE S&P / CCS / USENIX Security',
  'CVPR / ICCV / ECCV',
  'KDD / SIGIR',
  'Custom Venue',
] as const;

export const BUILTIN_REVIEW_TEMPLATES: ReviewTemplate[] = [
  {
    id: 'tpl_strict_r2',
    name: '严厉 Reviewer #2（挑刺找漏洞）',
    venue: 'WWW (The Web Conference)',
    style: 'Strict Reviewer #2',
    builtIn: true,
    systemPrompt:
      'You are a rigorous, critical top-tier conference Reviewer #2. Focus sharply on methodological flaws, unsupported claims, missing ablations/baselines, threat-model or assumption gaps, evaluation leakage, and unclear notation. Be concrete, cite exact block_ids whenever possible, and avoid generic praise.',
  },
  {
    id: 'tpl_constructive_ac',
    name: '建设性 Area Chair / 导师视角',
    venue: 'NeurIPS',
    style: 'Constructive AC',
    builtIn: true,
    systemPrompt:
      'You are an experienced Area Chair mentoring authors prior to submission. Evaluate novelty, significance, narrative flow, clarity of contributions, and experimental sufficiency. Provide prioritized, actionable improvements that maximize acceptance probability.',
  },
  {
    id: 'tpl_theory_rigor',
    name: '方法论与理论严谨性审查',
    venue: 'ICLR',
    style: 'Methodology & Theory Rigor',
    builtIn: true,
    systemPrompt:
      'You are a specialist reviewer auditing mathematical definitions, theorem assumptions, algorithmic complexity, symbol consistency, and alignment between theoretical claims and empirical setups. Flag every ambiguity, unstated assumption, or notation mismatch.',
  },
  {
    id: 'tpl_writing_polish',
    name: '顶会英文表达与叙事逻辑打磨',
    venue: 'ACL / EMNLP',
    style: 'Academic Writing & Polish',
    builtIn: true,
    systemPrompt:
      'You are a senior academic editor for top-tier CS venues. Critique clarity, conciseness, paragraph transitions, claim precision, figure/table caption self-containment, and non-idiomatic phrasing.',
  },
];

export interface RunExternalReviewParams {
  paperId: string;
  profileId?: string;
  venue: string;
  style?: string;
  templateId?: string;
  extraInstructions?: string;
  scope: 'whole_paper' | 'chapter' | 'section' | 'blocks';
  chapterFile?: string;
  sectionId?: string;
  blockIds?: string[];
  includeProposals?: boolean;
}

export interface ExternalTranslateParams {
  paperId: string;
  profileId?: string;
  sectionId?: string;
  blockIds?: string[];
  onlyUntranslatedOrStale?: boolean;
}

function formatGlossaryForPrompt(paper: PaperDocument, globalGlossary?: ProjectGlossary): string {
  const allRules = [...(globalGlossary?.rules || []), ...(paper.glossary?.rules || [])];
  const styleParts = [globalGlossary?.styleNotes?.trim() || '', paper.glossary?.styleNotes?.trim() || ''].filter(Boolean);
  const lines: string[] = [];
  if (allRules.length > 0) {
    lines.push('Terminology Lock (MUST RESPECT):');
    for (const r of allRules) {
      lines.push(
        `- ${r.term} => preferred: "${r.preferred}"${r.avoid ? `, avoid: "${r.avoid}"` : ''}${r.note ? ` (${r.note})` : ''}`,
      );
    }
  }
  if (styleParts.length > 0) {
    lines.push('Writing Style Constraints:');
    lines.push(styleParts.join('\n'));
  }
  return lines.join('\n');
}

function mergeExternalSkillRefs(globalList?: BoundSkillRef[], legacyPaperList?: BoundSkillRef[]): BoundSkillRef[] {
  const out: BoundSkillRef[] = [];
  const seen = new Set<string>();
  for (const ref of [...(globalList || []), ...(legacyPaperList || [])]) {
    if (!ref?.name || !ref?.skillMdPath) continue;
    const key = ref.skillMdPath.trim().replace(/\\/g, '/').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

function buildScopedPaperContext(
  paper: PaperDocument,
  params: Pick<RunExternalReviewParams, 'scope' | 'chapterFile' | 'sectionId' | 'blockIds'>,
): { scopeLabel: string; text: string; blockMap: Map<string, { sectionId: string; block: ContentBlock }> } {
  const blockMap = new Map<string, { sectionId: string; block: ContentBlock }>();
  const lines: string[] = [
    `Paper Title: ${paper.titleEn}`,
    paper.abstractEn ? `Abstract: ${paper.abstractEn}` : '',
  ].filter(Boolean);

  let scopeLabel = '整篇论文';
  let sections = paper.sections;
  if (params.scope === 'chapter' && params.chapterFile) {
    const norm = params.chapterFile.replace(/\\/g, '/');
    sections = paper.sections
      .map((s) => ({
        ...s,
        blocks: s.blocks.filter((b) => (b.sourceSpan?.fileRelPath || s.sourceFile) === norm),
      }))
      .filter((s) => s.blocks.length > 0);
    scopeLabel = `章节文件 ${norm}`;
  } else if (params.scope === 'section' && params.sectionId) {
    sections = paper.sections.filter((s) => s.id === params.sectionId);
    scopeLabel = `章节 ${sections[0]?.titleEn || params.sectionId}`;
  } else if (params.scope === 'blocks' && params.blockIds?.length) {
    const set = new Set(params.blockIds);
    sections = paper.sections
      .map((s) => ({ ...s, blocks: s.blocks.filter((b) => set.has(b.id)) }))
      .filter((s) => s.blocks.length > 0);
    scopeLabel = `选定段落 (${params.blockIds.length} 处)`;
  }

  for (const sec of sections) {
    lines.push(`\n## [section_id=${sec.id}] ${sec.titleEn}${sec.sourceFile ? ` (${sec.sourceFile})` : ''}`);
    for (const blk of sec.blocks) {
      blockMap.set(blk.id, { sectionId: sec.id, block: blk });
      const body = blk.rawTex || blk.en;
      lines.push(`[block_id=${blk.id} type=${blk.type}]\n${body}`);
    }
  }

  if (params.scope !== 'whole_paper' && blockMap.size === 0) {
    throw new Error(`未在选定范围（${scopeLabel}）中找到可审稿的内容段落`);
  }

  const fullText = lines.join('\n\n');
  // Soft cap at ~120k chars to keep API calls reliable
  const trimmedText =
    fullText.length > 120_000
      ? fullText.slice(0, 120_000) + '\n\n[... truncated due to context length ...]'
      : fullText;

  return { scopeLabel, text: trimmedText, blockMap };
}

function normalizeReviewCategory(raw: unknown): ReviewItem['category'] {
  const s = String(raw || '').toLowerCase();
  if (s.includes('sum')) return 'summary';
  if (s.includes('str')) return 'strength';
  if (s.includes('weak') || s.includes('flaw') || s.includes('issue') || s.includes('limitation')) return 'weakness';
  if (s.includes('quest')) return 'question';
  if (s.includes('score') || s.includes('rating')) return 'score';
  return 'suggestion';
}

function normalizeSeverity(raw: unknown, cat: ReviewItem['category']): ReviewItem['severity'] {
  const s = String(raw || '').toLowerCase();
  if (s === 'major' || s === 'high' || s === 'critical') return 'major';
  if (s === 'minor' || s === 'medium' || s === 'low') return 'minor';
  if (s === 'note' || s === 'info') return 'note';
  return cat === 'weakness' ? 'major' : cat === 'suggestion' || cat === 'question' ? 'minor' : 'note';
}

export function parseFreeformReviewMarkdown(
  rawText: string,
  runId: string,
  source: ReviewItem['source'],
  sourceLabel: string,
): { overallScore?: string; items: ReviewItem[] } {
  const now = new Date().toISOString();
  const items: ReviewItem[] = [];
  let overallScore: string | undefined;

  const scoreMatch = /(?:overall\s*(?:score|rating)|rating|recommendation)\s*[:：]\s*([^\n]{1,60})/i.exec(rawText);
  if (scoreMatch) {
    overallScore = scoreMatch[1].trim();
  }

  const lines = rawText.split(/\r?\n/);
  let currentCat: ReviewItem['category'] = 'summary';
  let currentTitle = '总体评价 / Summary';
  let buf: string[] = [];

  const flush = () => {
    const content = buf.join('\n').trim();
    buf = [];
    if (!content) return;
    // Split numbered or bullet points into individual collapsible items when under weakness/strength/question/suggestion
    if (['strength', 'weakness', 'question', 'suggestion'].includes(currentCat)) {
      const bullets = content
        .split(/\n(?=(?:[-*•]\s+|\d+[.)]\s+|(?:\*\*)?[WSQ]\d+[:.)]))/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (bullets.length > 1) {
        bullets.forEach((b, idx) => {
          const firstLine = b.split('\n')[0].replace(/^[-*•\d.)\s*]+/, '').trim();
          const title = firstLine.slice(0, 72) || `${currentTitle} #${idx + 1}`;
          items.push({
            id: `ri_${Date.now()}_${items.length + 1}_${Math.random().toString(36).slice(2, 5)}`,
            runId,
            source,
            sourceLabel,
            category: currentCat,
            severity: normalizeSeverity(undefined, currentCat),
            title,
            content: b,
            disposition: 'pending',
            linkedProposalIds: [],
            createdAt: now,
            updatedAt: now,
          });
        });
        return;
      }
    }
    items.push({
      id: `ri_${Date.now()}_${items.length + 1}_${Math.random().toString(36).slice(2, 5)}`,
      runId,
      source,
      sourceLabel,
      category: currentCat,
      severity: normalizeSeverity(undefined, currentCat),
      title: currentTitle,
      content,
      disposition: 'pending',
      linkedProposalIds: [],
      createdAt: now,
      updatedAt: now,
    });
  };

  for (const line of lines) {
    const heading =
      /^#{1,4}\s+(.+)$/.exec(line) ||
      /^\*\*(Summary|Strengths?|Weaknesses?|Questions?|Suggestions?|Limitations?|Soundness|Rating|Score|Comments?[^*]*)\*\*:?\s*$/i.exec(
        line.trim(),
      ) ||
      /^(Summary|Strengths?|Weaknesses?|Questions?|Suggestions?|Limitations?|Overall\s+Assessment)\s*[:：]\s*$/i.exec(
        line.trim(),
      );
    if (heading) {
      flush();
      const label = heading[1].replace(/\*+/g, '').trim();
      currentTitle = label;
      currentCat = normalizeReviewCategory(label);
    } else {
      buf.push(line);
    }
  }
  flush();

  if (items.length === 0 && rawText.trim()) {
    items.push({
      id: `ri_${Date.now()}_1`,
      runId,
      source,
      sourceLabel,
      category: 'summary',
      severity: 'note',
      title: '审稿意见全文',
      content: rawText.trim(),
      disposition: 'pending',
      linkedProposalIds: [],
      createdAt: now,
      updatedAt: now,
    });
  }

  return { overallScore, items };
}

export function extractPaperReviewToken(rawInput: string): string {
  const clean = (rawInput || '').trim();
  if (!clean) return '';
  const urlMatch = /paperreview\.ai\/(?:api\/)?review\/([A-Za-z0-9_-]+)/i.exec(clean);
  if (urlMatch) return urlMatch[1];
  const tokenMatch = /^([A-Za-z0-9_-]{4,128})$/.exec(clean);
  return tokenMatch ? tokenMatch[1] : clean.replace(/^\/+|\/+$/g, '');
}

export class ReviewAndTranslationEngine {
  private readonly store: PaperReaderStore;
  private readonly profileManager: LlmProfileManager;
  private readonly versionManager: VersionManager;
  private readonly pollTimers = new Map<string, { paperId: string; timer: NodeJS.Timeout }>();
  private readonly inFlightPaperReview = new Map<string, Promise<PaperReviewAiJob>>();
  private readonly deletedPapers = new Set<string>();

  constructor(store: PaperReaderStore, profileManager: LlmProfileManager, versionManager: VersionManager) {
    this.store = store;
    this.profileManager = profileManager;
    this.versionManager = versionManager;
  }

  cancelPaperJobs(paperId: string): void {
    this.deletedPapers.add(paperId);
    for (const [jobId, entry] of Array.from(this.pollTimers.entries())) {
      if (entry.paperId === paperId) {
        clearTimeout(entry.timer);
        this.pollTimers.delete(jobId);
      }
    }
  }

  private isPaperAlive(paperId: string): boolean {
    return !this.deletedPapers.has(paperId) && this.store.getPaper(paperId) !== null;
  }

  getAllTemplates(): ReviewTemplate[] {
    const settings = this.store.getSettings();
    return [...BUILTIN_REVIEW_TEMPLATES, ...(settings.customReviewTemplates || [])];
  }

  startExternalReview(params: RunExternalReviewParams): ReviewRunRecord {
    const paper = this.store.getPaper(params.paperId);
    if (!paper) throw new Error(`Paper not found: ${params.paperId}`);
    this.deletedPapers.delete(params.paperId);

    const settings = this.store.getSettings();
    const targetProfileId = params.profileId || settings.reviewProfileId || null;
    const resolved = this.profileManager.resolveProfileById(targetProfileId);
    if (!resolved) {
      throw new Error('未找到可用的外部 LLM Profile，请先在「⚙ API/翻译设置」中配置或确认 Code Reviewer 配置');
    }

    const templates = this.getAllTemplates();
    const tpl = params.templateId ? templates.find((t) => t.id === params.templateId) : undefined;
    const styleLabel = params.style || tpl?.style || 'Strict Reviewer #2';
    const venueLabel = params.venue || tpl?.venue || 'Top-Tier CS Venue';
    const { scopeLabel, text, blockMap } = buildScopedPaperContext(paper, params);

    const now = new Date().toISOString();
    const run: ReviewRunRecord = {
      id: `revrun_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      source: 'external_llm',
      title: `${venueLabel} · ${styleLabel}`,
      venue: venueLabel,
      style: styleLabel,
      scopeLabel,
      modelLabel: `${resolved.profile.name} (${resolved.profile.model})`,
      status: 'running',
      createdAt: now,
    };
    this.store.upsertReviewRun(params.paperId, run);

    void this.executeReviewJob(params, paper, run, resolved.profile, tpl?.systemPrompt, text, blockMap);
    return run;
  }

  private async executeReviewJob(
    params: RunExternalReviewParams,
    paper: PaperDocument,
    run: ReviewRunRecord,
    profile: NonNullable<ReturnType<LlmProfileManager['resolveProfileById']>>['profile'],
    templateSystemPrompt: string | undefined,
    scopedText: string,
    blockMap: Map<string, { sectionId: string; block: ContentBlock }>,
  ): Promise<void> {
    try {
      const settings = this.store.getSettings();
      const glossaryBlock = formatGlossaryForPrompt(paper, settings.globalGlossary);
      const effectiveExternalSkills = mergeExternalSkillRefs(
        settings.skillBindings?.externalSkills,
        paper.skillBindings?.externalSkills,
      );
      const externalSkillsBlock = loadExternalSkillsPromptBlock(
        effectiveExternalSkills,
        paper.latex?.projectDir,
      );
      const includeProp = Boolean(params.includeProposals);

      const systemPrompt = [
        templateSystemPrompt || BUILTIN_REVIEW_TEMPLATES[0].systemPrompt,
        `Target Venue: ${run.venue}.`,
        glossaryBlock,
        externalSkillsBlock,
        'Return ONLY a valid JSON object matching this schema:',
        '{',
        '  "overallScore": "e.g. 6/10 (Borderline Accept)",',
        '  "items": [',
        '    {',
        '      "category": "summary | strength | weakness | question | suggestion | score",',
        '      "severity": "major | minor | note",',
        '      "title": "Concise bilingual or Chinese heading (<= 45 chars)",',
        '      "content": "Detailed actionable critique in Chinese (preserving English paper terms/quotes)",',
        '      "sectionId": "optional section_id from input",',
        '      "blockId": "optional exact block_id from input"',
        '    }',
        '  ]' +
          (includeProp
            ? ',\n  "proposals": [\n    {\n      "blockId": "exact block_id from input",\n      "reason": "short rationale",\n      "proposedTex": "full revised raw LaTeX for that block",\n      "proposedZh": "synchronized Chinese translation for the revised block"\n    }\n  ]'
            : ''),
        '}',
      ]
        .filter(Boolean)
        .join('\n\n');

      const userPrompt = [
        `Scope: ${run.scopeLabel}`,
        params.extraInstructions?.trim() ? `Author's extra focus instructions:\n${params.extraInstructions.trim()}` : '',
        includeProp
          ? 'The author ALSO requested concrete inline LaTeX revision proposals in the "proposals" array for the top highest-impact weaknesses.'
          : 'Do NOT output a proposals array; focus strictly on thorough peer review critiques.',
        '--- PAPER CONTENT ---',
        scopedText,
      ]
        .filter(Boolean)
        .join('\n\n');

      const result = await callLlmText(profile, {
        systemPrompt,
        userPrompt,
        maxTokens: Math.max(profile.max_tokens || 4096, 4096),
        temperature: 0.3,
        jsonMode: profile.protocol !== 'anthropic_messages',
      });

      const parsed = extractJsonFromText<{
        overallScore?: string;
        items?: Array<Record<string, unknown>>;
        proposals?: Array<Record<string, unknown>>;
      }>(result.text);

      const now = new Date().toISOString();
      let reviewItems: ReviewItem[] = [];
      let overallScore = parsed?.overallScore ? String(parsed.overallScore) : undefined;

      if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
        reviewItems = parsed.items.map((raw, idx) => {
          const cat = normalizeReviewCategory(raw.category);
          const blockId = typeof raw.blockId === 'string' && blockMap.has(raw.blockId) ? raw.blockId : undefined;
          const sectionId =
            (blockId ? blockMap.get(blockId)?.sectionId : undefined) ||
            (typeof raw.sectionId === 'string' ? raw.sectionId : undefined);
          return {
            id: `ri_${Date.now()}_${idx + 1}_${Math.random().toString(36).slice(2, 5)}`,
            runId: run.id,
            source: 'external_llm',
            sourceLabel: `${run.venue} · ${profile.model}`,
            category: cat,
            severity: normalizeSeverity(raw.severity, cat),
            title: String(raw.title || `${cat} #${idx + 1}`).slice(0, 96),
            content: String(raw.content || '').trim(),
            sectionId,
            blockId,
            disposition: 'pending',
            linkedProposalIds: [],
            createdAt: now,
            updatedAt: now,
          };
        });
      } else {
        const fallback = parseFreeformReviewMarkdown(
          result.text,
          run.id,
          'external_llm',
          `${run.venue} · ${profile.model}`,
        );
        overallScore = overallScore || fallback.overallScore;
        reviewItems = fallback.items;
      }

      if (!this.isPaperAlive(params.paperId)) return;

      // Optional inline proposals from external reviewer
      if (includeProp && parsed && Array.isArray(parsed.proposals) && parsed.proposals.length > 0) {
        const hunks: ProposalHunk[] = [];
        for (const p of parsed.proposals) {
          const blockId = typeof p.blockId === 'string' ? p.blockId : '';
          const proposedTex = typeof p.proposedTex === 'string' ? p.proposedTex.trim() : '';
          if (!blockId || !proposedTex) continue;
          const loc = blockMap.get(blockId);
          if (!loc) continue;
          const origTex = loc.block.rawTex ?? loc.block.en;
          hunks.push({
            id: `hunk_llm_${hunks.length + 1}_${Math.random().toString(36).slice(2, 5)}`,
            blockId,
            sectionId: loc.sectionId,
            fileRelPath: loc.block.sourceSpan?.fileRelPath,
            role: 'primary',
            reason: typeof p.reason === 'string' ? p.reason : `来自 ${run.title}`,
            originalTex: origTex,
            proposedTex,
            originalEn: loc.block.en,
            proposedEn: cleanLatexToReadable(proposedTex),
            proposedZh: typeof p.proposedZh === 'string' ? p.proposedZh.trim() : undefined,
            status: 'pending',
          });
        }

        if (hunks.length > 0) {
          const batchId = `prop_llm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
          const batch: ProposalBatch = {
            id: batchId,
            title: `外部审稿修改建议 (${run.venue})`,
            source: 'llm',
            scopeLabel: run.scopeLabel,
            activeVariantId: 'var_llm_1',
            variants: [{ id: 'var_llm_1', label: `审稿建议 (${profile.model})`, hunks }],
            status: 'open',
            createdAt: now,
            updatedAt: now,
          };
          this.store.saveProposalBatch(params.paperId, batch);
          for (const item of reviewItems) {
            if (item.blockId && hunks.some((h) => h.blockId === item.blockId)) {
              item.linkedProposalIds.push(batchId);
              item.disposition = 'proposal_linked';
            }
          }
        }
      }

      if (!this.isPaperAlive(params.paperId)) return;
      this.store.upsertReviewRun(
        params.paperId,
        {
          ...run,
          status: 'done',
          overallScore,
          rawMarkdown: result.text,
          finishedAt: new Date().toISOString(),
        },
        reviewItems,
      );
    } catch (err) {
      if (!this.isPaperAlive(params.paperId)) return;
      this.store.upsertReviewRun(params.paperId, {
        ...run,
        status: 'failed',
        error: err instanceof Error ? err.message : String(err),
        finishedAt: new Date().toISOString(),
      });
    }
  }

  /**
   * Dedicated external fast translation channel (chunked JSON by blockId, progressive write-back).
   */
  async runExternalTranslation(params: ExternalTranslateParams): Promise<{
    translatedCount: number;
    failedChunks: number;
    model: string;
  }> {
    const paper = this.store.getPaper(params.paperId);
    if (!paper) throw new Error(`Paper not found: ${params.paperId}`);

    const settings = this.store.getSettings();
    const profileId = params.profileId || settings.translationProfileId || settings.reviewProfileId || null;
    const resolved = this.profileManager.resolveProfileById(profileId);
    if (!resolved) {
      throw new Error('未配置外部翻译 API Profile，请先在「⚙ API/翻译设置」中选择轻量翻译模型');
    }

    const onlyNeeded = params.onlyUntranslatedOrStale !== false;
    const blockSet = params.blockIds?.length ? new Set(params.blockIds) : null;
    const targets: Array<{ id: string; text: string; expectedHash: string; isFigure: boolean }> = [];
    const secTitlesToTranslate: Array<{ id: string; titleEn: string }> = [];

    const hasAbstractSection = paper.sections.some(
      (s) => s.id === 'sec_abstract' || s.titleEn.trim().toLowerCase() === 'abstract',
    );
    if (
      paper.abstractEn &&
      !hasAbstractSection &&
      (blockSet?.has('abstract') ||
        params.sectionId === 'abstract' ||
        (!params.sectionId && !blockSet && (!onlyNeeded || !paper.abstractZh)))
    ) {
      targets.push({
        id: '__abstract__',
        text: paper.abstractEn,
        expectedHash: hashNormalizedText(paper.abstractEn),
        isFigure: false,
      });
    }
    if (!params.sectionId && !blockSet && paper.titleEn && !paper.titleZh) {
      targets.push({
        id: '__title__',
        text: paper.titleEn,
        expectedHash: hashNormalizedText(paper.titleEn),
        isFigure: false,
      });
    }

    for (const sec of paper.sections) {
      if (params.sectionId && params.sectionId !== 'abstract' && sec.id !== params.sectionId) continue;
      if (params.sectionId === 'abstract') continue;
      if (!sec.titleZh && !blockSet) {
        secTitlesToTranslate.push({ id: sec.id, titleEn: sec.titleEn });
      }
      for (const blk of sec.blocks) {
        if (!isBlockTranslatable(blk)) continue;
        if (blockSet && !blockSet.has(blk.id)) continue;
        const isFig = blk.type === 'figure';
        const curZh = isFig ? blk.captionZh : blk.zh;
        if (onlyNeeded && !blockSet && curZh && !blk.zhStale) continue;
        const text = isFig ? blk.captionEn || blk.en : blk.en;
        if (text.trim()) {
          targets.push({
            id: blk.id,
            text,
            expectedHash: blk.enHash || hashNormalizedText(text),
            isFigure: isFig,
          });
        }
      }
    }

    if (targets.length === 0 && secTitlesToTranslate.length === 0) {
      return { translatedCount: 0, failedChunks: 0, model: resolved.profile.model };
    }

    const glossary = formatGlossaryForPrompt(paper);
    const chunkSize = 8;
    const chunks: Array<typeof targets> = [];
    for (let i = 0; i < targets.length; i += chunkSize) {
      chunks.push(targets.slice(i, i + chunkSize));
    }
    if (chunks.length === 0 && secTitlesToTranslate.length > 0) {
      chunks.push([]);
    }

    let translatedCount = 0;
    let failedChunks = 0;

    const systemPrompt = [
      'You are a fast, accurate academic translator (English -> Simplified Chinese).',
      'Preserve technical terms, math formulas ($...$), and rigorous academic tone.',
      'ALWAYS keep exact LaTeX \\cite{...}, \\ref{...}, \\eqref{...}, and math ($...$) commands verbatim in the Chinese output so interactive citation pills render identically on the Chinese side.',
      glossary,
      'Return ONLY a valid JSON object: { "translations": { "<blockId>": "<Chinese>" }, "sectionTitles": { "<sectionId>": "<Chinese>" } }',
    ]
      .filter(Boolean)
      .join('\n\n');

    const processChunk = async (chunkIdx: number) => {
      const items = chunks[chunkIdx];
      const payload: Record<string, unknown> = {
        blocks: Object.fromEntries(items.map((x) => [x.id, x.text])),
      };
      if (chunkIdx === 0 && secTitlesToTranslate.length > 0) {
        payload.sectionTitles = Object.fromEntries(secTitlesToTranslate.map((s) => [s.id, s.titleEn]));
      }

      try {
        const res = await callLlmText(resolved.profile, {
          systemPrompt,
          userPrompt: `Translate every entry to accurate academic Chinese and keep exact keys:\n${JSON.stringify(payload, null, 2)}`,
          maxTokens: Math.max(resolved.profile.max_tokens || 4096, 4096),
          temperature: 0.2,
          jsonMode: resolved.profile.protocol !== 'anthropic_messages',
        });

        const parsed = extractJsonFromText<{
          translations?: Record<string, string>;
          sectionTitles?: Record<string, string>;
        }>(res.text);

        if (!parsed) {
          failedChunks++;
          return;
        }

        // Verify paper still exists and discard stale block translations if English changed mid-flight
        if (this.deletedPapers.has(params.paperId)) return;
        const latestPaper = this.store.getPaper(params.paperId);
        if (!latestPaper) return;
        const latestHashByBlock = new Map<string, string>();
        for (const sec of latestPaper.sections) {
          for (const blk of sec.blocks) {
            const latestText = blk.type === 'figure' ? blk.captionEn || blk.en : blk.en;
            latestHashByBlock.set(blk.id, blk.enHash || hashNormalizedText(latestText));
          }
        }

        const paragraphs: Record<string, string> = {};
        const figureCaptions: Record<string, string> = {};
        let abstractZh: string | undefined;
        let titleZh: string | undefined;
        const trMap = parsed.translations || {};
        for (const it of items) {
          const zh = trMap[it.id];
          if (typeof zh === 'string' && zh.trim()) {
            if (it.id === '__abstract__') {
              if (latestPaper.abstractEn && hashNormalizedText(latestPaper.abstractEn) === it.expectedHash) {
                abstractZh = zh.trim();
              }
            } else if (it.id === '__title__') {
              if (latestPaper.titleEn && hashNormalizedText(latestPaper.titleEn) === it.expectedHash) {
                titleZh = zh.trim();
              }
            } else if (latestHashByBlock.get(it.id) === it.expectedHash) {
              if (it.isFigure) figureCaptions[it.id] = zh.trim();
              else paragraphs[it.id] = zh.trim();
            }
          }
        }

        const hasSectionTitles = parsed.sectionTitles && Object.keys(parsed.sectionTitles).length > 0;
        if (
          !titleZh &&
          !abstractZh &&
          Object.keys(paragraphs).length === 0 &&
          Object.keys(figureCaptions).length === 0 &&
          !hasSectionTitles
        ) {
          return;
        }

        const updated = this.store.updateTranslations(params.paperId, {
          titleZh,
          abstractZh,
          paragraphs: Object.keys(paragraphs).length ? paragraphs : undefined,
          figureCaptions: Object.keys(figureCaptions).length ? figureCaptions : undefined,
          sectionTitles: hasSectionTitles ? parsed.sectionTitles : undefined,
        });
        translatedCount += updated.updatedCount;
      } catch {
        failedChunks++;
      }
    };

    // Concurrency = 2 to stay fast yet gentle on rate limits
    let cursor = 0;
    const worker = async () => {
      while (cursor < chunks.length) {
        const idx = cursor++;
        await processChunk(idx);
      }
    };
    await Promise.all([worker(), worker()]);

    return { translatedCount, failedChunks, model: resolved.profile.model };
  }

  importPastedReview(paperId: string, title: string, rawText: string, venue?: string): ReviewRunRecord {
    const paper = this.store.getPaper(paperId);
    if (!paper) throw new Error(`Paper not found: ${paperId}`);
    const now = new Date().toISOString();
    const runId = `revimp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const parsed = parseFreeformReviewMarkdown(rawText, runId, 'imported', title || '手动导入审稿意见');
    const run: ReviewRunRecord = {
      id: runId,
      source: 'imported',
      title: title.trim() || '外部审稿意见导入',
      venue: venue?.trim() || undefined,
      status: 'done',
      overallScore: parsed.overallScore,
      rawMarkdown: rawText,
      createdAt: now,
      finishedAt: now,
    };
    this.store.upsertReviewRun(paperId, run, parsed.items);
    return run;
  }

  // ---------- PaperReview.ai Persistent Polling ----------

  addPaperReviewToken(paperId: string, tokenOrUrl: string): PaperReviewAiJob {
    const paper = this.store.getPaper(paperId);
    if (!paper) throw new Error(`Paper not found: ${paperId}`);
    this.deletedPapers.delete(paperId);
    const token = extractPaperReviewToken(tokenOrUrl);
    if (!token) throw new Error('请输入有效的 PaperReview.ai Access Token 或链接');

    const now = new Date().toISOString();
    const job: PaperReviewAiJob = {
      id: `prai_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      token,
      status: 'polling',
      attempts: 0,
      createdAt: now,
    };
    this.store.upsertPaperReviewAiJob(paperId, job);
    void this.checkPaperReviewJobNow(paperId, job.id).catch(() => {});
    return job;
  }

  checkPaperReviewJobNow(paperId: string, jobId: string): Promise<PaperReviewAiJob> {
    const inFlight = this.inFlightPaperReview.get(jobId);
    if (inFlight) return inFlight;

    const promise = this.pollPaperReviewJobOnce(paperId, jobId).finally(() => {
      if (this.inFlightPaperReview.get(jobId) === promise) {
        this.inFlightPaperReview.delete(jobId);
      }
    });
    this.inFlightPaperReview.set(jobId, promise);
    return promise;
  }

  private async pollPaperReviewJobOnce(paperId: string, jobId: string): Promise<PaperReviewAiJob> {
    if (!this.isPaperAlive(paperId)) {
      throw new Error(`Paper not found: ${paperId}`);
    }
    const file = this.store.getReviewsFile(paperId);
    const job = file.paperReviewJobs.find((j) => j.id === jobId);
    if (!job) throw new Error(`PaperReview.ai job not found: ${jobId}`);
    if (job.status === 'done') return job;

    const existingTimer = this.pollTimers.get(job.id);
    if (existingTimer) {
      clearTimeout(existingTimer.timer);
      this.pollTimers.delete(job.id);
    }

    const baseUrl = (process.env.PAPER_READER_PAPERREVIEW_BASE_URL || 'https://paperreview.ai').replace(/\/+$/, '');
    const url = `${baseUrl}/api/review/${encodeURIComponent(job.token)}`;
    const resolved = this.profileManager.resolveProfileById(this.store.getSettings().reviewProfileId || null);
    const proxyMode = resolved?.profile.proxy_mode || 'system';
    const proxyUrl = resolved?.profile.proxy_url;

    const nextAttempts = (job.attempts || 0) + 1;
    const now = new Date().toISOString();

    try {
      const res = await sendHttpRequest({
        url,
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Antigravity-PaperReader/0.2.0',
        },
        timeoutMs: 25_000,
        proxyMode,
        proxyUrl,
      });

      if (!this.isPaperAlive(paperId)) return job;

      if (res.statusCode === 202) {
        const updated: PaperReviewAiJob = {
          ...job,
          status: 'polling',
          attempts: nextAttempts,
          lastCheckedAt: now,
          error: undefined,
        };
        this.store.upsertPaperReviewAiJob(paperId, updated);
        this.scheduleNextPaperReviewPoll(paperId, updated);
        return updated;
      }

      if (res.statusCode >= 200 && res.statusCode < 300) {
        let payload: unknown;
        try {
          payload = JSON.parse(res.bodyText);
        } catch {
          const failed: PaperReviewAiJob = {
            ...job,
            status: 'failed',
            attempts: nextAttempts,
            lastCheckedAt: now,
            error: 'PaperReview.ai 返回了非 JSON 页面（可能需要网页验证），请在浏览器打开后复制审稿正文使用「手动粘贴导入」。',
          };
          this.store.upsertPaperReviewAiJob(paperId, failed);
          return failed;
        }

        const runId = `revprai_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
        const { overallScore, items, rawMarkdown } = this.parsePaperReviewAiJson(payload, runId);
        const run: ReviewRunRecord = {
          id: runId,
          source: 'paperreview_ai',
          title: `PaperReview.ai (${maskPaperReviewToken(job.token)})`,
          status: 'done',
          overallScore,
          rawMarkdown,
          createdAt: job.createdAt,
          finishedAt: now,
        };
        this.store.upsertReviewRun(paperId, run, items);
        const doneJob: PaperReviewAiJob = {
          ...job,
          status: 'done',
          attempts: nextAttempts,
          lastCheckedAt: now,
          runId,
          error: undefined,
        };
        this.store.upsertPaperReviewAiJob(paperId, doneJob);
        return doneJob;
      }

      const failMsg =
        res.statusCode === 404
          ? '未找到对应 Token（HTTP 404），请确认 Token 是否正确。'
          : res.statusCode === 429 || res.statusCode === 403
            ? `PaperReview.ai 限流或受保护（HTTP ${res.statusCode}），已停止轮询；请改用「手动粘贴导入」。`
            : `PaperReview.ai 接口返回 HTTP ${res.statusCode}`;
      const failed: PaperReviewAiJob = {
        ...job,
        status: 'failed',
        attempts: nextAttempts,
        lastCheckedAt: now,
        error: failMsg,
      };
      this.store.upsertPaperReviewAiJob(paperId, failed);
      return failed;
    } catch (err) {
      if (!this.isPaperAlive(paperId)) return job;
      const msg = redactSecrets(err instanceof Error ? err.message : String(err), [job.token]);
      if (nextAttempts < 6) {
        const retryJob: PaperReviewAiJob = {
          ...job,
          status: 'polling',
          attempts: nextAttempts,
          lastCheckedAt: now,
          error: `网络波动，将稍后重试：${msg}`,
        };
        this.store.upsertPaperReviewAiJob(paperId, retryJob);
        this.scheduleNextPaperReviewPoll(paperId, retryJob);
        return retryJob;
      }
      const failed: PaperReviewAiJob = {
        ...job,
        status: 'failed',
        attempts: nextAttempts,
        lastCheckedAt: now,
        error: `轮询多次失败（${msg}），请直接粘贴审稿文本导入。`,
      };
      this.store.upsertPaperReviewAiJob(paperId, failed);
      return failed;
    }
  }

  private scheduleNextPaperReviewPoll(paperId: string, job: PaperReviewAiJob): void {
    if (!this.isPaperAlive(paperId)) return;
    if (job.attempts >= 60) {
      this.store.upsertPaperReviewAiJob(paperId, {
        ...job,
        status: 'failed',
        error: '已超过最大轮询次数，可点击「立即检查」手动刷新或改用粘贴导入。',
      });
      return;
    }
    const prev = this.pollTimers.get(job.id);
    if (prev) clearTimeout(prev.timer);
    const delayMs = Math.min(90_000, 30_000 + Math.floor(job.attempts / 5) * 10_000);
    const timer = setTimeout(() => {
      this.pollTimers.delete(job.id);
      if (!this.isPaperAlive(paperId)) return;
      void this.checkPaperReviewJobNow(paperId, job.id).catch(() => {});
    }, delayMs);
    timer.unref();
    this.pollTimers.set(job.id, { paperId, timer });
  }

  resumePendingPaperReviewJobs(): void {
    const papers = this.store.listPapers();
    for (const p of papers) {
      const reviews = this.store.getReviewsFile(p.paperId);
      for (const run of reviews.runs) {
        if (run.source === 'external_llm' && run.status === 'running') {
          this.store.upsertReviewRun(p.paperId, {
            ...run,
            status: 'failed',
            error: '服务重启导致上次外部审稿中断，请重新发起',
            finishedAt: new Date().toISOString(),
          });
        }
      }
      for (const job of reviews.paperReviewJobs) {
        if (job.status === 'polling') {
          this.scheduleNextPaperReviewPoll(p.paperId, job);
        }
      }
    }
  }

  private parsePaperReviewAiJson(
    payload: unknown,
    runId: string,
  ): { overallScore?: string; items: ReviewItem[]; rawMarkdown: string } {
    if (typeof payload === 'string') {
      const parsed = parseFreeformReviewMarkdown(payload, runId, 'paperreview_ai', 'PaperReview.ai');
      return { ...parsed, rawMarkdown: payload };
    }
    const obj = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    const rawMd =
      typeof obj.review === 'string'
        ? obj.review
        : typeof obj.markdown === 'string'
          ? obj.markdown
          : typeof obj.content === 'string'
            ? obj.content
            : '';

    const now = new Date().toISOString();
    const items: ReviewItem[] = [];
    const pushArr = (val: unknown, category: ReviewItem['category'], defaultTitle: string) => {
      if (typeof val === 'string' && val.trim()) {
        items.push({
          id: `ri_${Date.now()}_${items.length + 1}_${Math.random().toString(36).slice(2, 5)}`,
          runId,
          source: 'paperreview_ai',
          sourceLabel: 'PaperReview.ai',
          category,
          severity: normalizeSeverity(undefined, category),
          title: defaultTitle,
          content: val.trim(),
          disposition: 'pending',
          linkedProposalIds: [],
          createdAt: now,
          updatedAt: now,
        });
      } else if (Array.isArray(val)) {
        val.forEach((entry, i) => {
          const text = typeof entry === 'string' ? entry : JSON.stringify(entry);
          if (!text.trim()) return;
          items.push({
            id: `ri_${Date.now()}_${items.length + 1}_${Math.random().toString(36).slice(2, 5)}`,
            runId,
            source: 'paperreview_ai',
            sourceLabel: 'PaperReview.ai',
            category,
            severity: normalizeSeverity(undefined, category),
            title: `${defaultTitle} #${i + 1}`,
            content: text.trim(),
            disposition: 'pending',
            linkedProposalIds: [],
            createdAt: now,
            updatedAt: now,
          });
        });
      }
    };

    pushArr(obj.summary, 'summary', 'Summary');
    pushArr(obj.strengths, 'strength', 'Strength');
    pushArr(obj.weaknesses, 'weakness', 'Weakness');
    pushArr(obj.questions, 'question', 'Question');
    pushArr(obj.suggestions || obj.improvements, 'suggestion', 'Suggestion');

    const overallScore =
      obj.overall_score !== undefined
        ? String(obj.overall_score)
        : obj.rating !== undefined
          ? String(obj.rating)
          : obj.score !== undefined
            ? String(obj.score)
            : undefined;

    if (items.length > 0) {
      const md =
        rawMd ||
        items.map((it) => `### [${it.category.toUpperCase()}] ${it.title}\n\n${it.content}`).join('\n\n');
      return { overallScore, items, rawMarkdown: md };
    }

    if (rawMd) {
      const parsed = parseFreeformReviewMarkdown(rawMd, runId, 'paperreview_ai', 'PaperReview.ai');
      return { overallScore: overallScore || parsed.overallScore, items: parsed.items, rawMarkdown: rawMd };
    }

    const fallbackText = JSON.stringify(payload, null, 2);
    const fallback = parseFreeformReviewMarkdown(fallbackText, runId, 'paperreview_ai', 'PaperReview.ai');
    return { overallScore, items: fallback.items, rawMarkdown: fallbackText };
  }

  // ---------- Rebuttal & Version Changelog Reports ----------

  generateRebuttalReport(paperId: string, runId?: string): { reportId: string; title: string; markdown: string } {
    const paper = this.store.getPaper(paperId);
    if (!paper) throw new Error(`Paper not found: ${paperId}`);
    const reviews = this.store.getReviewsFile(paperId);
    const proposals = this.store.getProposalsFile(paperId).batches;

    const targetItems = runId ? reviews.items.filter((i) => i.runId === runId) : reviews.items;
    const statusLabel: Record<ReviewItem['disposition'], string> = {
      pending: '待处理',
      proposal_linked: '已生成修改提案',
      resolved: '已修改解决',
      wont_fix: '不采纳 / 澄清说明',
    };

    const lines: string[] = [
      `# Rebuttal & Response to Reviewers — ${paper.titleEn}`,
      '',
      `> 生成时间：${new Date().toLocaleString()} | 共汇总 ${targetItems.length} 条审稿意见`,
      '',
    ];

    const grouped = new Map<string, ReviewItem[]>();
    for (const item of targetItems) {
      const key = item.sourceLabel || 'Reviewer';
      const arr = grouped.get(key) || [];
      arr.push(item);
      grouped.set(key, arr);
    }

    for (const [sourceLabel, items] of grouped.entries()) {
      lines.push(`## ${sourceLabel}`, '');
      items.forEach((it, idx) => {
        lines.push(`### Point ${idx + 1}: ${it.title} \`[${it.category} · ${statusLabel[it.disposition]}]\``);
        lines.push(`> **Reviewer Comment:** ${it.content.replace(/\n+/g, '\n> ')}`);
        lines.push('');
        if (it.dispositionNote?.trim()) {
          lines.push(`**Author Response:** ${it.dispositionNote.trim()}`);
        } else if (it.disposition === 'resolved') {
          lines.push('**Author Response:** We thank the reviewer for this insightful comment and have revised the manuscript accordingly.');
        } else {
          lines.push('**Author Response:** _[待补充具体回应与实验数据]_');
        }
        if (it.linkedProposalIds.length > 0) {
          const linked = proposals.filter((b) => it.linkedProposalIds.includes(b.id));
          if (linked.length > 0) {
            lines.push(`- **关联修改记录：** ${linked.map((b) => `${b.title} (${b.status})`).join('；')}`);
          }
        }
        lines.push('');
      });
    }

    const markdown = lines.join('\n');
    const title = `Rebuttal 草稿 (${new Date().toISOString().slice(0, 10)})`;
    const saved = this.store.saveReport(paperId, { kind: 'rebuttal', title, contentMarkdown: markdown });
    return { reportId: saved.report.id, title: saved.report.title, markdown };
  }

  async generateChangelogReport(
    paperId: string,
    baseRef: string,
    targetRef = 'working',
  ): Promise<{ reportId: string; title: string; markdown: string }> {
    const diff = await this.versionManager.compareVersions(paperId, baseRef, targetRef);
    const lines: string[] = [
      `# Version Revision Changelog (${baseRef} -> ${targetRef})`,
      '',
      `> 共改动 **${diff.stats.modified}** 段 · 新增 **${diff.stats.added}** 段 · 删除 **${diff.stats.removed}** 段（未变 ${diff.stats.unchanged} 段）`,
      '',
    ];

    const changed = diff.pairs.filter((p) => p.status !== 'unchanged');
    let curSec = '';
    for (const p of changed) {
      if (p.sectionTitleEn !== curSec) {
        curSec = p.sectionTitleEn;
        lines.push(`## ${curSec}${p.sourceFile ? ` (\`${p.sourceFile}\`)` : ''}`, '');
      }
      const id = p.newBlock?.id || p.oldBlock?.id || p.key;
      if (p.status === 'added') {
        lines.push(`- **[新增 \`${id}\`]** ${(p.newBlock?.en || '').slice(0, 260)}`);
      } else if (p.status === 'removed') {
        lines.push(`- **[删除 \`${id}\`]** ${(p.oldBlock?.en || '').slice(0, 260)}`);
      } else {
        lines.push(`- **[修改 \`${id}\`]**`);
        lines.push(`  - Before: ${(p.oldBlock?.en || '').slice(0, 220)}`);
        lines.push(`  - After: ${(p.newBlock?.en || '').slice(0, 220)}`);
      }
    }

    const markdown = lines.join('\n');
    const title = `版本修改日志 (${baseRef} → ${targetRef})`;
    const saved = this.store.saveReport(paperId, { kind: 'changelog', title, contentMarkdown: markdown });
    return { reportId: saved.report.id, title: saved.report.title, markdown };
  }
}
