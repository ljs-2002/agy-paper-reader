#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { PaperReaderStore, canonicalizePath, isPathInsideDir, resolveDataDir, resolvePluginRoot } from '../shared/store.js';
import {
  ApiProtocol,
  CompileRecipeId,
  DeadlineConfig,
  NoteRecord,
  PaperDocument,
  ProjectGlossary,
  ProposalBatch,
  ProposalHunk,
  ProposalOperation,
  ProposalVariant,
  ProxyMode,
  ReaderSettings,
  ReasoningEffort,
  ReviewDisposition,
  ReviewTemplate,
  SkillBindingsConfig,
  isBlockTranslatable,
} from '../shared/types.js';
import { LatexCompileManager } from './latexCompiler.js';
import { runLatexStaticLint } from './latexLinter.js';
import {
  cleanLatexToReadable,
  createDiskFileReader,
  parseLatexProjectFromReader,
} from './latexParser.js';
import { LatexEditSpec, LatexWorkspaceManager } from './latexWriter.js';
import { fetchLlmModels, testLlmProfile } from './llmClient.js';
import { LlmProfileManager } from './llmProfiles.js';
import { importPdfFast, readLatexFigureBase64, readPdfPageCount } from './pdfImporter.js';
import {
  BUILTIN_VENUES,
  ReviewAndTranslationEngine,
  sanitizePaperReviewJob,
  sanitizeReviewsForPublic,
} from './reviewEngine.js';
import { discoverLocalSkills } from './skillDiscovery.js';
import { VersionManager, isGitRepository } from './versionManager.js';

const APP_URI = 'ui://paper-reader/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

function parseCliDataDir(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data-dir' && argv[i + 1]) return argv[i + 1];
    if (argv[i].startsWith('--data-dir=')) return argv[i].slice('--data-dir='.length);
  }
  return undefined;
}

function readUiHtml(pluginRoot: string): string {
  const override = process.env.PAPER_READER_APP_HTML;
  const candidates = [
    override,
    path.join(__dirname, 'ui.html'),
    path.join(pluginRoot, 'dist', 'ui.html'),
  ].filter((x): x is string => Boolean(x));

  for (const fp of candidates) {
    if (fs.existsSync(fp)) {
      return fs.readFileSync(fp, 'utf8');
    }
  }
  return '<!DOCTYPE html><html><body><p>paper-reader UI bundle not found.</p></body></html>';
}

const TagDefSchema = z.object({
  id: z.string(),
  label: z.string(),
  color: z.enum(['red', 'green', 'amber', 'blue', 'purple', 'teal', 'pink', 'slate']),
  description: z.string().optional(),
});

const ContentBlockSchema = z.object({
  id: z.string(),
  type: z.enum(['paragraph', 'figure', 'table', 'equation', 'algorithm', 'callout']),
  en: z.string(),
  zh: z.string().optional(),
  rawTex: z.string().optional(),
  figureFile: z.string().optional(),
  figureRelPath: z.string().optional(),
  captionEn: z.string().optional(),
  captionZh: z.string().optional(),
  meta: z.record(z.unknown()).optional(),
});

const SectionSchema = z.object({
  id: z.string(),
  level: z.union([z.literal(1), z.literal(2)]),
  titleEn: z.string(),
  titleZh: z.string().optional(),
  sourceFile: z.string().optional(),
  blocks: z.array(ContentBlockSchema),
});

const PaperInputSchema = z.object({
  paperId: z.string(),
  sourceType: z.enum(['pdf', 'latex']).optional(),
  titleEn: z.string(),
  titleZh: z.string().optional(),
  authors: z.string().optional(),
  venue: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  ccsConcepts: z
    .array(
      z.object({
        significance: z.string().optional(),
        desc: z.string(),
      }),
    )
    .optional(),
  abstractEn: z.string().optional(),
  abstractZh: z.string().optional(),
  sourcePdfPath: z.string().optional(),
  importMode: z.enum(['fast', 'bilingual']).default('bilingual'),
  promptInjectionNotice: z.string().optional(),
  sections: z.array(SectionSchema),
});

const HighlightAnchorSchema = z.object({
  hlId: z.string(),
  blockId: z.string(),
  lang: z.enum(['en', 'zh', 'caption']),
  prefix: z.string(),
  quote: z.string(),
  suffix: z.string(),
  sectionId: z.string(),
  sectionLabel: z.string(),
});

const ThreadMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  source: z.enum(['user', 'agent', 'llm']),
  content: z.string(),
  createdAt: z.string(),
});

const NoteInputSchema = z.object({
  id: z.string(),
  type: z.enum(['highlight', 'section', 'general']),
  targetKind: z.enum(['block', 'section', 'figure', 'general']),
  targetId: z.string(),
  sectionId: z.string(),
  sectionLabel: z.string(),
  tagId: z.string(),
  highlights: z.array(HighlightAnchorSchema),
  comment: z.string(),
  messages: z.array(ThreadMessageSchema),
  status: z.enum(['draft', 'pending_agent', 'answered']),
  createdAt: z.string(),
  updatedAt: z.string().optional(),
});

const CompileRecipeSchema = z.enum([
  'pdflatex_bibtex',
  'lualatex_bibtex',
  'xelatex_bibtex',
  'pdflatex_biber',
  'pdflatex',
  'lualatex',
  'xelatex',
  'bibtex',
  'latexmk',
  'custom_chain',
  'custom',
]);

const CustomCompileStepSchema = z.object({
  tool: z.enum(['pdflatex', 'xelatex', 'lualatex', 'bibtex', 'biber', 'latexmk', 'shell']),
  args: z.string().optional(),
  label: z.string().optional(),
});

const CustomCompileChainSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  steps: z.array(CustomCompileStepSchema).min(1),
});

const DeadlineEntrySchema = z
  .object({
    label: z.string(),
    isoUtc: z.string(),
    inputMode: z.enum(['aoe', 'beijing']),
    rawInput: z.string(),
  })
  .nullable()
  .optional();

const DeadlineConfigSchema = z.object({
  venueName: z.string().optional(),
  abstractDeadline: DeadlineEntrySchema,
  fullPaperDeadline: DeadlineEntrySchema,
});

const GlossaryConfigSchema = z.object({
  rules: z.array(
    z.object({
      id: z.string(),
      term: z.string(),
      preferred: z.string(),
      avoid: z.string().optional(),
      note: z.string().optional(),
    }),
  ),
  styleNotes: z.string().default(''),
});

const BoundSkillRefSchema = z.object({
  name: z.string(),
  skillMdPath: z.string(),
});

const SkillBindingsSchema = z.object({
  agentSkills: z.array(BoundSkillRefSchema).default([]),
  externalSkills: z.array(BoundSkillRefSchema).default([]),
});

function findBlockLocation(doc: PaperDocument, blockId: string) {
  for (const sec of doc.sections) {
    for (const blk of sec.blocks) {
      if (blk.id === blockId) {
        return { section: sec, block: blk };
      }
    }
  }
  return null;
}

export function createPaperReaderServer(store: PaperReaderStore, pluginRoot: string): McpServer {
  const workspace = new LatexWorkspaceManager(store, pluginRoot);
  const compiler = new LatexCompileManager(store, pluginRoot);
  const versionManager = new VersionManager(store);
  const profileManager = new LlmProfileManager(store.dataDir);
  const reviewEngine = new ReviewAndTranslationEngine(store, profileManager, versionManager);
  reviewEngine.resumePendingPaperReviewJobs();

  const server = new McpServer({
    name: 'paper-reader',
    version: '0.2.0',
  });

  async function importLatexProjectInternal(options: {
    projectDir: string;
    mainTexRelPath?: string;
    paperId?: string;
    titleEn?: string;
    titleZh?: string;
  }) {
    const resolvedDir = canonicalizePath(options.projectDir);
    if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
      throw new Error(`LaTeX project directory not found: ${resolvedDir}`);
    }
    const reader = createDiskFileReader(resolvedDir);
    const isGit = await isGitRepository(resolvedDir);
    const parsed = parseLatexProjectFromReader(reader, {
      projectDir: resolvedDir,
      paperId: options.paperId,
      mainTexRelPath: options.mainTexRelPath,
      titleEnOverride: options.titleEn,
      isGitRepo: isGit,
    });
    const pdfRel = parsed.document.latex?.compile.outputPdfRelPath;
    if (pdfRel) {
      const pdfAbs = path.resolve(resolvedDir, pdfRel);
      if (fs.existsSync(pdfAbs)) {
        const pc = await readPdfPageCount(pluginRoot, pdfAbs);
        parsed.document.compiledPageCount = pc;
        if (parsed.document.latex) parsed.document.latex.compile.lastPageCount = pc;
      }
    }
    if (options.titleZh) {
      parsed.document.titleZh = options.titleZh;
    }

    const paper = store.mergeReparsedLatexPaper(parsed.document.paperId, parsed.document);
    workspace.ensureWatching(paper.paperId);
    return { paper, parsed };
  }

  function resolvePaperForAgent(
    paperId?: string,
    projectDir?: string,
  ): {
    paper: PaperDocument | null;
    candidates?: Array<{ paperId: string; titleEn: string; projectDir?: string }>;
  } {
    if (paperId) {
      return { paper: store.getPaper(paperId) };
    }
    const allLatex = store.listPapers().filter((p) => p.sourceType === 'latex');
    if (projectDir) {
      const targetCanon = canonicalizePath(projectDir);
      const targetCmp = process.platform === 'win32' ? targetCanon.toLowerCase() : targetCanon;
      const matches = allLatex.filter((p) => {
        if (!p.projectDir) return false;
        const projCanon = canonicalizePath(p.projectDir);
        const projCmp = process.platform === 'win32' ? projCanon.toLowerCase() : projCanon;
        return projCmp === targetCmp || isPathInsideDir(targetCanon, projCanon) || isPathInsideDir(projCanon, targetCanon);
      });
      if (matches.length > 0) {
        return { paper: store.getPaper(matches[0].paperId) };
      }
      return {
        paper: null,
        candidates: allLatex.slice(0, 8).map((p) => ({
          paperId: p.paperId,
          titleEn: p.titleEn,
          projectDir: p.projectDir,
        })),
      };
    }
    if (allLatex.length > 0) {
      return { paper: store.getPaper(allLatex[0].paperId) };
    }
    return { paper: null, candidates: [] };
  }

  function mergeGlossariesForAgent(globalG?: ProjectGlossary, paperG?: ProjectGlossary): ProjectGlossary | undefined {
    const mergedRules = [...(globalG?.rules || [])];
    const indexByTerm = new Map<string, number>();
    mergedRules.forEach((r, idx) => indexByTerm.set(r.term.trim().toLowerCase(), idx));
    for (const r of paperG?.rules || []) {
      const key = r.term.trim().toLowerCase();
      if (indexByTerm.has(key)) {
        mergedRules[indexByTerm.get(key)!] = r;
      } else {
        indexByTerm.set(key, mergedRules.length);
        mergedRules.push(r);
      }
    }
    const styleParts = [globalG?.styleNotes?.trim(), paperG?.styleNotes?.trim()].filter(Boolean) as string[];
    if (mergedRules.length === 0 && styleParts.length === 0) return undefined;
    return {
      rules: mergedRules,
      styleNotes: styleParts.join('\n'),
    };
  }

  function buildLatexEditForProposalHunk(
    paper: PaperDocument,
    hunk: ProposalHunk,
  ): { ok: true; edit: LatexEditSpec } | { ok: false; error: string } {
    const op: ProposalOperation = hunk.operation || 'replace';
    if (op === 'insert_in_section') {
      const sec = paper.sections.find((s) => s.id === hunk.sectionId);
      if (!sec) {
        return { ok: false, error: `Cannot locate target section ${hunk.sectionId || '(missing)'}` };
      }
      const lastBlk = sec.blocks.length > 0 ? sec.blocks[sec.blocks.length - 1] : null;
      const insertedTex = hunk.proposedTex.trim();
      if (!insertedTex) {
        return { ok: false, error: 'Proposed inserted LaTeX is empty' };
      }
      if (lastBlk && lastBlk.rawTex) {
        const fileRelPath = lastBlk.sourceSpan?.fileRelPath || hunk.fileRelPath || sec.sourceFile || paper.latex?.mainTexRelPath;
        if (!fileRelPath) return { ok: false, error: `Cannot locate .tex file for section ${sec.id}` };
        return {
          ok: true,
          edit: {
            fileRelPath,
            blockId: lastBlk.id,
            expectedBeforeRawTex: lastBlk.rawTex,
            newRawTex: `${lastBlk.rawTex}\n\n${insertedTex}`,
            afterZh: hunk.proposedZh,
            insertedTex,
            targetSectionId: sec.id,
          },
        };
      }
      if (sec.rawHeadingTex) {
        const fileRelPath = hunk.fileRelPath || sec.sourceFile || paper.latex?.mainTexRelPath;
        if (!fileRelPath) return { ok: false, error: `Cannot locate .tex file for section ${sec.id}` };
        return {
          ok: true,
          edit: {
            fileRelPath,
            expectedBeforeRawTex: sec.rawHeadingTex,
            newRawTex: `${sec.rawHeadingTex}\n\n${insertedTex}`,
            afterZh: hunk.proposedZh,
            insertedTex,
            targetSectionId: sec.id,
          },
        };
      }
      return { ok: false, error: `Section ${sec.id} has no heading or block anchor to insert into` };
    }

    if (op === 'insert_after') {
      const loc = findBlockLocation(paper, hunk.blockId);
      if (!loc || !loc.block.rawTex) {
        return { ok: false, error: `Cannot locate anchor block ${hunk.blockId} for insert_after` };
      }
      const fileRelPath = loc.block.sourceSpan?.fileRelPath || hunk.fileRelPath || loc.section.sourceFile;
      if (!fileRelPath) {
        return { ok: false, error: `Cannot locate .tex file for block ${hunk.blockId}` };
      }
      const insertedTex = hunk.proposedTex.trim();
      if (!insertedTex) {
        return { ok: false, error: 'Proposed inserted LaTeX is empty' };
      }
      return {
        ok: true,
        edit: {
          fileRelPath,
          blockId: loc.block.id,
          expectedBeforeRawTex: loc.block.rawTex,
          newRawTex: `${loc.block.rawTex}\n\n${insertedTex}`,
          afterZh: hunk.proposedZh,
          insertedTex,
          targetSectionId: loc.section.id,
        },
      };
    }

    const loc = findBlockLocation(paper, hunk.blockId);
    const fileRelPath = hunk.fileRelPath || loc?.block.sourceSpan?.fileRelPath || loc?.section.sourceFile;
    const expectedBefore = hunk.originalTex || loc?.block.rawTex || '';
    if (!fileRelPath) {
      return { ok: false, error: `Cannot locate .tex file for block ${hunk.blockId}` };
    }
    return {
      ok: true,
      edit: {
        fileRelPath,
        blockId: hunk.blockId,
        expectedBeforeRawTex: expectedBefore,
        newRawTex: hunk.proposedTex,
        afterZh: hunk.proposedZh,
      },
    };
  }

  function buildLatexEditsForHunks(
    paper: PaperDocument,
    hunks: ProposalHunk[],
  ): { ok: true; edits: LatexEditSpec[] } | { ok: false; error: string } {
    const coalesced: ProposalHunk[] = [];
    const insertBySecIdx = new Map<string, number>();
    for (const h of hunks) {
      if ((h.operation || 'replace') === 'insert_in_section' && h.sectionId) {
        const existingIdx = insertBySecIdx.get(h.sectionId);
        if (existingIdx !== undefined) {
          const prev = coalesced[existingIdx];
          const joinedTex = [prev.proposedTex.trim(), h.proposedTex.trim()].filter(Boolean).join('\n\n');
          const joinedZh = [prev.proposedZh?.trim(), h.proposedZh?.trim()].filter(Boolean).join('\n\n');
          coalesced[existingIdx] = {
            ...prev,
            proposedTex: joinedTex,
            proposedEn: cleanLatexToReadable(joinedTex),
            proposedZh: joinedZh || undefined,
          };
          continue;
        }
        insertBySecIdx.set(h.sectionId, coalesced.length);
      }
      coalesced.push(h);
    }

    const edits: LatexEditSpec[] = [];
    for (const h of coalesced) {
      const built = buildLatexEditForProposalHunk(paper, h);
      if (!built.ok) return built;
      edits.push(built.edit);
    }
    return { ok: true, edits };
  }

  // 1. UI HTML resource
  server.registerResource(
    'paper-reader-ui',
    APP_URI,
    {
      description: 'Paper Reader interactive bilingual reading, LaTeX writing, diffing & peer-review UI',
      mimeType: APP_MIME,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME,
          text: readUiHtml(pluginRoot),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    }),
  );

  // 2. Main UI entrypoint tool
  server.registerTool(
    'open_paper_reader',
    {
      title: 'Paper Reader',
      description:
        'Open the Paper Reader interactive workspace (PDF reading + multi-file LaTeX writing, Git version 4-column diff, inline AI revision proposals, LaTeX compilation, and peer review).',
      inputSchema: {
        paper_id: z.string().optional().describe('Optional paper ID to open immediately'),
        tab: z.enum(['reader', 'reports', 'library']).optional().describe('Optional initial tab'),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ['model', 'app'],
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Paper Reader' },
            { type: 'global', title: 'Paper Reader' },
          ],
        },
      },
    },
    async ({ paper_id, tab }) => {
      const library = store.listPapers();
      const settings = store.getSettings();
      const activePaperId =
        paper_id && library.some((p) => p.paperId === paper_id)
          ? paper_id
          : library[0]?.paperId || null;

      if (activePaperId) {
        workspace.ensureWatching(activePaperId);
      }

      return {
        content: [
          {
            type: 'text',
            text: activePaperId
              ? `Opened Paper Reader (${library.length} item(s) in library; active: ${activePaperId}).`
              : 'Opened Paper Reader (library is empty — import a PDF or LaTeX project to get started).',
          },
        ],
        structuredContent: {
          activePaperId,
          tab: tab || (activePaperId ? 'reader' : 'library'),
          library,
          settings,
        },
      };
    },
  );

  // =========================================================================
  // Model-visible tools (used by the Antigravity Agent)
  // =========================================================================

  server.registerTool(
    'import_paper_from_pdf',
    {
      title: 'Import Paper from PDF',
      description:
        'Extract reading-order English paragraphs, sections, and cropped figures from a local PDF into the Paper Reader library. Strips hidden/repeated prompt-injection blocks.',
      inputSchema: {
        pdf_path: z.string().describe('Absolute path to the local PDF file'),
        mode: z.enum(['fast', 'bilingual']).optional().default('fast'),
        paper_id: z.string().optional().describe('Optional custom paper ID'),
        title_en: z.string().optional().describe('Optional English title override'),
        title_zh: z.string().optional().describe('Optional Chinese title'),
      },
    },
    async ({ pdf_path, mode, paper_id, title_en, title_zh }) => {
      const { paper, summary } = await importPdfFast(store, pluginRoot, {
        pdfPath: pdf_path,
        paperId: paper_id,
        titleEn: title_en,
        titleZh: title_zh,
      });

      const sectionsPreview = paper.sections.map((s) => ({
        sectionId: s.id,
        level: s.level,
        titleEn: s.titleEn,
        blockCount: s.blocks.length,
        blockIds: s.blocks.map((b) => b.id),
      }));

      return {
        content: [
          {
            type: 'text',
            text:
              `Imported PDF "${paper.titleEn}" (paper_id: ${paper.paperId}) in ${mode} mode: ` +
              `${summary.sectionCount} sections, ${summary.blockCount} blocks, ${summary.figureCount} figures.` +
              (paper.promptInjectionNotice ? `\n[Security Notice] ${paper.promptInjectionNotice}` : '') +
              (mode === 'bilingual'
                ? '\nNext step: translate sections and call update_translations, then open_paper_reader.'
                : '\nNext step: call open_paper_reader(paper_id) so the user can start reading immediately.'),
          },
        ],
        structuredContent: {
          paperId: paper.paperId,
          titleEn: paper.titleEn,
          mode,
          summary,
          sectionsPreview,
          promptInjectionNotice: paper.promptInjectionNotice || null,
        },
      };
    },
  );

  server.registerTool(
    'import_latex_project',
    {
      title: 'Import Multi-file LaTeX Paper Project',
      description:
        'Import a local LaTeX paper project (auto-discovering main.tex, \\input/\\include chapter .tex files, .bib references, local figures, Git history, and compiled PDF page count) into Paper Reader for interactive writing, version diffing, and inline AI proposals.',
      inputSchema: {
        project_dir: z.string().describe('Absolute path to the LaTeX project root directory'),
        main_tex: z.string().optional().describe('Optional relative path to main .tex file (auto-detected if omitted)'),
        paper_id: z.string().optional().describe('Optional custom paper ID'),
        title_en: z.string().optional().describe('Optional title override'),
        title_zh: z.string().optional().describe('Optional Chinese title'),
      },
    },
    async ({ project_dir, main_tex, paper_id, title_en, title_zh }) => {
      const { paper, parsed } = await importLatexProjectInternal({
        projectDir: project_dir,
        mainTexRelPath: main_tex,
        paperId: paper_id,
        titleEn: title_en,
        titleZh: title_zh,
      });

      const sectionsPreview = paper.sections.map((s) => ({
        sectionId: s.id,
        titleEn: s.titleEn,
        sourceFile: s.sourceFile,
        blockCount: s.blocks.length,
      }));

      return {
        content: [
          {
            type: 'text',
            text:
              `Imported LaTeX project "${paper.titleEn}" (paper_id: ${paper.paperId}): ` +
              `${parsed.chapterFiles.length} .tex file(s), ${paper.sections.length} sections, ` +
              `${Object.keys(paper.bibEntries || {}).length} BibTeX entries` +
              `${paper.latex?.isGitRepo ? ' (Git repo detected)' : ' (local snapshot mode)'}` +
              `${paper.compiledPageCount ? `, compiled PDF: ${paper.compiledPageCount} pages` : ''}.`,
          },
        ],
        structuredContent: {
          paperId: paper.paperId,
          titleEn: paper.titleEn,
          mainTex: paper.latex?.mainTexRelPath,
          chapterFiles: parsed.chapterFiles,
          bibFiles: parsed.bibFiles,
          isGitRepo: Boolean(paper.latex?.isGitRepo),
          compiledPageCount: paper.compiledPageCount ?? null,
          sectionsPreview,
        },
      };
    },
  );

  server.registerTool(
    'propose_revisions',
    {
      title: 'Propose Inline Paper Revisions (Single or Multi-Variant)',
      description:
        'Submit reviewable inline revision proposals (1 or more candidate variants, supporting replace, insert_after, and insert_in_section for drafting empty sections, plus ripple/consistency edits across chapters) to Paper Reader. Set auto_apply: true to write the first variant directly to .tex on disk with Ctrl+Z undo and instant 1-to-1 Chinese sync (skipping pending approval cards — ideal for initial drafting). ALWAYS include synchronized proposed_zh when updating bilingual papers.',
      inputSchema: {
        paper_id: z.string(),
        title: z.string().describe('Short summary of this revision batch'),
        source: z.enum(['agent', 'llm']).optional().default('agent'),
        auto_apply: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            'When true, immediately apply the first variant directly to .tex on disk with Ctrl+Z undo and synchronized Chinese translations, skipping pending inline approval cards.',
          ),
        note_id: z.string().optional().describe('Optional note ID that triggered this revision'),
        note_ids: z.array(z.string()).optional().describe('Optional list of note IDs addressed by this revision batch'),
        review_item_id: z.string().optional().describe('Optional review item ID linked to this revision'),
        scope_label: z.string().optional().describe('Optional scope label (e.g. Section 3 or Full Paper)'),
        reply_markdown: z
          .string()
          .optional()
          .describe('Optional concise reply also written back to note_id if provided'),
        variants: z
          .array(
            z.object({
              id: z.string().optional(),
              label: z.string().describe('Variant tab label, e.g. "方案 A（紧凑学术）"'),
              rationale: z.string().optional(),
              hunks: z
                .array(
                  z.object({
                    id: z.string().optional(),
                    operation: z.enum(['replace', 'insert_after', 'insert_in_section']).optional().default('replace'),
                    block_id: z.string().optional().describe('Target ContentBlock ID (required for replace and insert_after)'),
                    section_id: z.string().optional().describe('Target Section ID (required when operation is insert_in_section)'),
                    note_id: z.string().optional().describe('Optional note ID specifically addressed by this hunk'),
                    role: z.enum(['primary', 'ripple']).optional().default('primary'),
                    reason: z.string().optional().describe('Why this block is changed (especially for ripple edits)'),
                    original_tex: z.string().optional().describe('Optional original raw LaTeX (auto-filled from current block if omitted)'),
                    proposed_tex: z.string().describe('Complete proposed replacement or inserted raw LaTeX'),
                    proposed_zh: z
                      .string()
                      .optional()
                      .describe('Synchronized Chinese translation for the revised or inserted paragraph(s). ALWAYS preserve exact LaTeX \\cite{...}, \\ref{...}, \\eqref{...}, and $...$ math verbatim so interactive citation pills render on the Chinese side.'),
                  }),
                )
                .min(1),
            }),
          )
          .min(1),
      },
    },
    async ({ paper_id, title, source, auto_apply, note_id, note_ids, review_item_id, scope_label, reply_markdown, variants }) => {
      const paper = store.getPaper(paper_id);
      if (!paper) {
        return { isError: true, content: [{ type: 'text', text: `Paper not found: ${paper_id}` }] };
      }

      const now = new Date().toISOString();
      const batchId = `prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const missingBlockIds: string[] = [];
      const linkedNoteIdSet = new Set<string>();
      if (note_id) linkedNoteIdSet.add(note_id);
      for (const nid of note_ids || []) {
        if (nid) linkedNoteIdSet.add(nid);
      }

      const normalizedVariants: ProposalVariant[] = variants.map((v, vIdx) => {
        const varId = v.id || `var_${vIdx + 1}`;
        const hunks: ProposalHunk[] = v.hunks.map((h, hIdx) => {
          const op: ProposalOperation = h.operation || 'replace';
          const hunkId = h.id || `hunk_${vIdx + 1}_${hIdx + 1}_${Math.random().toString(36).slice(2, 5)}`;
          if (h.note_id) linkedNoteIdSet.add(h.note_id);
          if (op === 'insert_in_section') {
            const sec = paper.sections.find((s) => s.id === h.section_id);
            if (!sec) missingBlockIds.push(`section:${h.section_id || '(missing)'}`);
            return {
              id: hunkId,
              operation: 'insert_in_section',
              blockId: h.block_id || (sec ? `section:${sec.id}` : 'section:unknown'),
              sectionId: sec?.id || h.section_id,
              noteId: h.note_id,
              fileRelPath: sec?.sourceFile || paper.latex?.mainTexRelPath,
              role: h.role || 'primary',
              reason: h.reason,
              originalTex: '',
              proposedTex: h.proposed_tex,
              originalEn: '',
              proposedEn: cleanLatexToReadable(h.proposed_tex),
              proposedZh: h.proposed_zh?.trim() || undefined,
              status: 'pending',
            };
          }
          if (op === 'insert_after') {
            const loc = h.block_id ? findBlockLocation(paper, h.block_id) : null;
            if (!loc) missingBlockIds.push(h.block_id || '(missing)');
            return {
              id: hunkId,
              operation: 'insert_after',
              blockId: h.block_id || '',
              sectionId: loc?.section.id || h.section_id,
              noteId: h.note_id,
              fileRelPath: loc?.block.sourceSpan?.fileRelPath || loc?.section.sourceFile,
              role: h.role || 'primary',
              reason: h.reason,
              originalTex: '',
              proposedTex: h.proposed_tex,
              originalEn: '',
              proposedEn: cleanLatexToReadable(h.proposed_tex),
              proposedZh: h.proposed_zh?.trim() || undefined,
              status: 'pending',
            };
          }
          const loc = h.block_id ? findBlockLocation(paper, h.block_id) : null;
          if (!loc) missingBlockIds.push(h.block_id || '(missing)');
          const origTex = h.original_tex ?? loc?.block.rawTex ?? loc?.block.en ?? '';
          const origEn = loc?.block.en ?? cleanLatexToReadable(origTex);
          const propEn = cleanLatexToReadable(h.proposed_tex);
          return {
            id: hunkId,
            operation: 'replace',
            blockId: h.block_id || '',
            sectionId: loc?.section.id,
            noteId: h.note_id,
            fileRelPath: loc?.block.sourceSpan?.fileRelPath || loc?.section.sourceFile,
            role: h.role || 'primary',
            reason: h.reason,
            originalTex: origTex,
            proposedTex: h.proposed_tex,
            originalEn: origEn,
            proposedEn: propEn,
            proposedZh: h.proposed_zh?.trim() || undefined,
            status: 'pending',
          };
        });
        return {
          id: varId,
          label: v.label || `方案 ${String.fromCharCode(65 + vIdx)}`,
          rationale: v.rationale,
          hunks,
        };
      });

      const allLinkedNoteIds = [...linkedNoteIdSet];
      const batch: ProposalBatch = {
        id: batchId,
        title: title.trim() || '修改提案',
        source,
        noteId: note_id || allLinkedNoteIds[0],
        noteIds: allLinkedNoteIds.length > 0 ? allLinkedNoteIds : undefined,
        reviewItemId: review_item_id,
        scopeLabel: scope_label,
        activeVariantId: normalizedVariants[0].id,
        variants: normalizedVariants,
        status: 'open',
        createdAt: now,
        updatedAt: now,
      };

      if (auto_apply) {
        const firstVariant = normalizedVariants[0];
        let updatedPaper = paper;
        if (paper.sourceType === 'latex' && paper.latex?.projectDir) {
          const built = buildLatexEditsForHunks(paper, firstVariant.hunks);
          if (!built.ok) {
            return { isError: true, content: [{ type: 'text', text: built.error }] };
          }
          const applied = await workspace.applyLatexEdits(paper_id, built.edits, {
            summary: `直接写入：${batch.title} (${firstVariant.hunks.length} 处)`,
            source: 'proposal',
            proposalBatchId: batch.id,
            proposalVariantId: firstVariant.id,
            proposalHunkIds: firstVariant.hunks.map((h) => h.id),
          });
          if (!applied.ok) {
            return { isError: true, content: [{ type: 'text', text: applied.error || 'Auto-apply failed' }] };
          }
          updatedPaper = applied.paper!;
        } else {
          for (const h of firstVariant.hunks) {
            const loc = findBlockLocation(paper, h.blockId);
            if (loc) {
              loc.block.en = h.proposedEn || cleanLatexToReadable(h.proposedTex);
              if (h.proposedZh) {
                loc.block.zh = h.proposedZh;
                loc.block.zhStale = false;
              }
            }
          }
          updatedPaper = store.upsertPaper(paper);
        }

        for (const h of firstVariant.hunks) {
          h.status = 'accepted';
        }
        batch.status = 'resolved';
        const saved = store.saveProposalBatch(paper_id, batch);

        let clearedNoteIds: string[] = [];
        if (allLinkedNoteIds.length > 0) {
          try {
            clearedNoteIds = store.deleteNotes(paper_id, allLinkedNoteIds).deletedIds;
          } catch {
            // ignore missing notes
          }
        }
        if (review_item_id) {
          try {
            store.linkProposalToReviewItem(paper_id, review_item_id, batch.id);
          } catch {
            // ignore missing review item
          }
        }

        return {
          content: [
            {
              type: 'text',
              text:
                `Auto-applied "${batch.title}" directly to disk (id: ${batch.id}, ${firstVariant.hunks.length} hunk(s), ` +
                `paperRev: ${updatedPaper.paperRev}, proposalsRev: ${saved.proposalsRev}; Ctrl+Z undoable).` +
                (clearedNoteIds.length ? ` Cleared note(s): ${clearedNoteIds.join(', ')}.` : '') +
                (missingBlockIds.length ? ` Warning: unknown block_ids: ${missingBlockIds.join(', ')}` : ''),
            },
          ],
          structuredContent: {
            paperId: paper_id,
            batchId: batch.id,
            autoApplied: true,
            appliedHunkCount: firstVariant.hunks.length,
            paperRev: updatedPaper.paperRev,
            proposalsRev: saved.proposalsRev,
            clearedNoteIds,
            missingBlockIds,
          },
        };
      }

      const saved = store.saveProposalBatch(paper_id, batch);

      if (allLinkedNoteIds.length > 0) {
        try {
          const replyText =
            reply_markdown?.trim() ||
            `已生成内联修改提案「${batch.title}」，请在正文预览并接受写回或继续迭代。`;
          store.appendAgentRepliesBatch(
            paper_id,
            allLinkedNoteIds.map((nid) => ({ noteId: nid, replyMarkdown: replyText })),
          );
        } catch {
          // ignore missing notes
        }
      }
      if (review_item_id) {
        try {
          store.linkProposalToReviewItem(paper_id, review_item_id, batch.id);
        } catch {
          // ignore missing review item
        }
      }

      const primaryCount = normalizedVariants[0].hunks.filter((h) => h.role === 'primary').length;
      const rippleCount = normalizedVariants[0].hunks.filter((h) => h.role === 'ripple').length;

      return {
        content: [
          {
            type: 'text',
            text:
              `Submitted proposal batch "${batch.title}" (id: ${batch.id}, ${normalizedVariants.length} variant(s), ` +
              `${primaryCount} primary + ${rippleCount} ripple hunk(s), proposalsRev: ${saved.proposalsRev}).` +
              (missingBlockIds.length ? ` Warning: unknown block_ids: ${missingBlockIds.join(', ')}` : ''),
          },
        ],
        structuredContent: {
          paperId: paper_id,
          batchId: batch.id,
          variantCount: normalizedVariants.length,
          proposalsRev: saved.proposalsRev,
          missingBlockIds,
        },
      };
    },
  );

  server.registerTool(
    'list_proposals',
    {
      title: 'List Revision Proposals',
      description: 'Inspect open or resolved inline revision proposal batches for a paper.',
      inputSchema: {
        paper_id: z.string(),
        status: z.enum(['all', 'open', 'resolved', 'dismissed']).optional().default('open'),
      },
    },
    async ({ paper_id, status }) => {
      const file = store.getProposalsFile(paper_id);
      const batches = status === 'all' ? file.batches : file.batches.filter((b) => b.status === status);
      return {
        content: [{ type: 'text', text: JSON.stringify({ paperId: paper_id, batches }, null, 2) }],
        structuredContent: { paperId: paper_id, proposalsRev: file.proposalsRev, batches },
      };
    },
  );

  server.registerTool(
    'list_review_items',
    {
      title: 'List Paper Peer Review Items',
      description:
        'List structured peer-review critiques (from external LLM reviews, PaperReview.ai, or imported OpenReview feedback) and their disposition status.',
      inputSchema: {
        paper_id: z.string(),
        item_ids: z.array(z.string()).optional(),
        disposition: z.enum(['all', 'pending', 'proposal_linked', 'resolved', 'wont_fix']).optional().default('all'),
      },
    },
    async ({ paper_id, item_ids, disposition }) => {
      const file = store.getReviewsFile(paper_id);
      const idSet = item_ids ? new Set(item_ids) : null;
      const items = file.items.filter((it) => {
        if (idSet && !idSet.has(it.id)) return false;
        if (disposition !== 'all' && it.disposition !== disposition) return false;
        return true;
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ paperId: paper_id, runs: file.runs, items }, null, 2) }],
        structuredContent: { paperId: paper_id, reviewsRev: file.reviewsRev, runs: file.runs, items },
      };
    },
  );

  server.registerTool(
    'upsert_paper',
    {
      title: 'Upsert Paper Document',
      description: 'Create or replace a structured PaperDocument in Paper Reader.',
      inputSchema: {
        paper: PaperInputSchema,
      },
    },
    async ({ paper }) => {
      const existing = store.getPaper(paper.paperId);
      if (existing && existing.sourceType === 'latex') {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Paper "${existing.paperId}" is a live LaTeX project. Refusing to overwrite it with upsert_paper (which would strip LaTeX source spans); use propose_revisions or update_translations instead.`,
            },
          ],
        };
      }
      const saved = store.upsertPaper(paper as Omit<PaperDocument, 'paperRev' | 'createdAt' | 'updatedAt'>);
      return {
        content: [{ type: 'text', text: `Saved paper ${saved.paperId} (rev ${saved.paperRev}).` }],
        structuredContent: { paperId: saved.paperId, paperRev: saved.paperRev },
      };
    },
  );

  server.registerTool(
    'get_paper_context',
    {
      title: 'Get Paper Context',
      description:
        'Read structured English/Chinese text (and raw LaTeX source, merged glossary, and lightweight boundAgentSkills references) for a paper. Omit paper_id and pass project_dir to auto-locate an imported LaTeX project in the current workspace.',
      inputSchema: {
        paper_id: z.string().optional().describe('Optional Paper Reader paper_id'),
        project_dir: z
          .string()
          .optional()
          .describe('Optional local LaTeX project directory (or workspace root) to auto-locate an imported Paper Reader project when paper_id is omitted'),
        section_id: z.string().optional(),
        chapter_file: z.string().optional().describe('Optional relative .tex chapter file path filter'),
        block_ids: z.array(z.string()).optional(),
        include_notes: z.boolean().optional().default(false),
        include_raw_tex: z.boolean().optional().default(true),
      },
    },
    async ({ paper_id, project_dir, section_id, chapter_file, block_ids, include_notes, include_raw_tex }) => {
      const resolved = resolvePaperForAgent(paper_id, project_dir);
      const paper = resolved.paper;
      if (!paper) {
        return {
          isError: Boolean(paper_id),
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  found: false,
                  message: paper_id
                    ? `Paper not found: ${paper_id}`
                    : project_dir
                      ? `No imported Paper Reader LaTeX project matches "${project_dir}".`
                      : 'No imported LaTeX papers found in Paper Reader.',
                  candidates: resolved.candidates || [],
                },
                null,
                2,
              ),
            },
          ],
        };
      }
      const settings = store.getSettings();
      const boundAgentSkills = settings.skillBindings?.agentSkills || [];
      const mergedGlossary = mergeGlossariesForAgent(settings.globalGlossary, paper.glossary);
      const blockSet = block_ids ? new Set(block_ids) : null;
      const normChapter = chapter_file ? chapter_file.replace(/\\/g, '/') : null;
      const filteredSections = paper.sections
        .filter((s) => !section_id || s.id === section_id)
        .map((s) => ({
          ...s,
          blocks: s.blocks
            .filter((b) => !normChapter || (b.sourceSpan?.fileRelPath || s.sourceFile) === normChapter)
            .filter((b) => !blockSet || blockSet.has(b.id))
            .map((b) => {
              const base = include_raw_tex ? b : { ...b, rawTex: undefined };
              return isBlockTranslatable(b) ? base : { ...base, skipTranslation: true };
            }),
        }))
        .filter((s) => (!blockSet && !normChapter) || s.blocks.length > 0);

      const notesFile = include_notes ? store.getNotesFile(paper.paperId) : null;

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                paperId: paper.paperId,
                sourceType: paper.sourceType || 'pdf',
                titleEn: paper.titleEn,
                titleZh: paper.titleZh,
                latex: paper.latex
                  ? {
                      projectDir: paper.latex.projectDir,
                      mainTexRelPath: paper.latex.mainTexRelPath,
                      chapterFiles: paper.latex.chapterFiles,
                    }
                  : undefined,
                boundAgentSkills,
                glossary: mergedGlossary,
                abstractEn: !section_id && !blockSet && !normChapter ? paper.abstractEn : undefined,
                abstractZh: !section_id && !blockSet && !normChapter ? paper.abstractZh : undefined,
                sections: filteredSections,
                notes: notesFile?.notes,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerTool(
    'list_paper_notes',
    {
      title: 'List Paper Notes',
      description: 'List user highlights, notes, and Q&A threads for a paper (optionally filtered by status or note_ids).',
      inputSchema: {
        paper_id: z.string(),
        status: z.enum(['all', 'draft', 'pending_agent', 'answered']).optional().default('all'),
        note_ids: z.array(z.string()).optional(),
      },
    },
    async ({ paper_id, status, note_ids }) => {
      const paper = store.getPaper(paper_id);
      if (!paper) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Paper not found: ${paper_id}` }],
        };
      }
      const file = store.getNotesFile(paper_id);
      const settings = store.getSettings();
      const idSet = note_ids ? new Set(note_ids) : null;
      const notes = file.notes.filter((n) => {
        if (status !== 'all' && n.status !== status) return false;
        if (idSet && !idSet.has(n.id)) return false;
        return true;
      });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                paperId: paper.paperId,
                titleEn: paper.titleEn,
                titleZh: paper.titleZh,
                tags: settings.tags,
                notes,
                reportsCount: file.reports.length,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerTool(
    'reply_to_note',
    {
      title: 'Reply to Paper Note',
      description:
        'Write an Agent answer back into a specific note card and its inline paper Q&A thread, marking the note answered.',
      inputSchema: {
        paper_id: z.string(),
        note_id: z.string(),
        reply_markdown: z.string().describe('Concise, well-structured Markdown answer to display under the note'),
      },
    },
    async ({ paper_id, note_id, reply_markdown }) => {
      const { file, note } = store.appendAgentReply(paper_id, note_id, reply_markdown);
      return {
        content: [
          {
            type: 'text',
            text: `Saved Agent reply to note ${note.id} (paper: ${paper_id}, notesRev: ${file.notesRev}).`,
          },
        ],
        structuredContent: { paperId: paper_id, noteId: note.id, notesRev: file.notesRev, status: note.status },
      };
    },
  );

  server.registerTool(
    'reply_to_notes_batch',
    {
      title: 'Reply to Multiple Notes',
      description: 'Write Agent answers back to multiple notes at once, updating both the notes drawer and inline paper cards.',
      inputSchema: {
        paper_id: z.string(),
        replies: z.array(
          z.object({
            note_id: z.string(),
            reply_markdown: z.string(),
          }),
        ),
      },
    },
    async ({ paper_id, replies }) => {
      const { file, updatedIds, missingIds } = store.appendAgentRepliesBatch(
        paper_id,
        replies.map((r) => ({ noteId: r.note_id, replyMarkdown: r.reply_markdown })),
      );
      return {
        content: [
          {
            type: 'text',
            text: `Saved ${updatedIds.length} replies (notesRev: ${file.notesRev})${missingIds.length ? `; missing: ${missingIds.join(', ')}` : ''}.`,
          },
        ],
        structuredContent: { paperId: paper_id, updatedIds, missingIds, notesRev: file.notesRev },
      };
    },
  );

  server.registerTool(
    'update_translations',
    {
      title: 'Update Paper Translations',
      description:
        'Progressively populate Chinese translations for title, abstract, section titles, paragraph blocks, or figure captions. ALWAYS preserve exact LaTeX \\cite{...}, \\ref{...}, \\eqref{...}, and $...$ math verbatim in Chinese text so interactive citation/reference pills render identically on the Chinese side.',
      inputSchema: {
        paper_id: z.string(),
        title_zh: z.string().optional(),
        abstract_zh: z.string().optional(),
        section_titles: z.record(z.string()).optional().describe('Map of sectionId -> Chinese title'),
        paragraphs: z.record(z.string()).optional().describe('Map of blockId -> Chinese paragraph translation'),
        figure_captions: z.record(z.string()).optional().describe('Map of figure blockId -> Chinese caption'),
      },
    },
    async ({ paper_id, title_zh, abstract_zh, section_titles, paragraphs, figure_captions }) => {
      const { paper, updatedCount } = store.updateTranslations(paper_id, {
        titleZh: title_zh,
        abstractZh: abstract_zh,
        sectionTitles: section_titles,
        paragraphs,
        figureCaptions: figure_captions,
      });
      return {
        content: [
          {
            type: 'text',
            text: `Updated ${updatedCount} translation item(s) for ${paper.paperId} (paperRev: ${paper.paperRev}).`,
          },
        ],
        structuredContent: { paperId: paper.paperId, paperRev: paper.paperRev, updatedCount },
      };
    },
  );

  server.registerTool(
    'save_paper_report',
    {
      title: 'Save Paper Review, Rebuttal, Changelog, or Reading Notes Report',
      description:
        'Persist a generated peer review, reading-notes summary, rebuttal draft, or version changelog into the Reports tab of Paper Reader.',
      inputSchema: {
        paper_id: z.string(),
        kind: z.enum(['review', 'reading_notes', 'rebuttal', 'changelog']),
        title: z.string(),
        content_markdown: z.string(),
      },
    },
    async ({ paper_id, kind, title, content_markdown }) => {
      const { file, report } = store.saveReport(paper_id, {
        kind,
        title,
        contentMarkdown: content_markdown,
      });
      return {
        content: [
          {
            type: 'text',
            text: `Saved ${kind} report "${report.title}" (id: ${report.id}, notesRev: ${file.notesRev}) in Paper Reader.`,
          },
        ],
        structuredContent: { paperId: paper_id, reportId: report.id, notesRev: file.notesRev },
      };
    },
  );

  // =========================================================================
  // App-only tools (callable only by the MCP App UI)
  // =========================================================================

  const APP_ONLY = { ui: { visibility: ['app'] as ('app' | 'model')[] } };

  server.registerTool(
    'app_get_bootstrap',
    {
      title: 'App Bootstrap',
      description: 'Return library list and reader settings for the UI.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      const library = store.listPapers();
      const settings = store.getSettings();
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { library, settings },
      };
    },
  );

  server.registerTool(
    'app_get_paper',
    {
      title: 'App Get Paper',
      description: 'Fetch full paper document, notes, reports, proposals, edit history, and compile status.',
      inputSchema: { paper_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      const paper = store.healPaperZhAlignment(paper_id);
      if (!paper) {
        return { isError: true, content: [{ type: 'text', text: `Paper not found: ${paper_id}` }] };
      }
      if (paper.sourceType === 'latex') {
        workspace.ensureWatching(paper_id);
      }
      const notesFile = store.getNotesFile(paper_id);
      const proposalsFile = store.getProposalsFile(paper_id);
      const editHistory = store.getEditHistory(paper_id);
      const reviewsFile = store.getReviewsFile(paper_id);
      const compileState = compiler.getState(paper_id);

      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          paper,
          notes: notesFile.notes,
          reports: notesFile.reports,
          proposals: proposalsFile.batches,
          editHistory: {
            undoCount: editHistory.undoStack.length,
            redoCount: editHistory.redoStack.length,
            recentUndo: editHistory.undoStack.slice(-10).reverse().map((e) => ({
              id: e.id,
              timestamp: e.timestamp,
              summary: e.summary,
              source: e.source,
              fileCount: e.edits.length,
            })),
          },
          reviews: sanitizeReviewsForPublic(reviewsFile),
          compileState,
          paperRev: paper.paperRev,
          notesRev: notesFile.notesRev,
          proposalsRev: proposalsFile.proposalsRev,
          historyRev: editHistory.historyRev,
          reviewsRev: reviewsFile.reviewsRev,
        },
      };
    },
  );

  server.registerTool(
    'app_get_figure',
    {
      title: 'App Get Figure',
      description: 'Load a cropped PDF figure or local LaTeX figure (PNG/JPG/SVG/vector PDF) as base64 data URI.',
      inputSchema: { paper_id: z.string(), image_file: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, image_file }) => {
      let fig: { mimeType: string; base64: string } | null = null;
      if (image_file.startsWith('latex-fig:')) {
        const paper = store.getPaper(paper_id);
        if (paper) {
          fig = await readLatexFigureBase64(store, pluginRoot, paper, image_file.slice('latex-fig:'.length));
        }
      } else {
        fig = store.readFigureBase64(paper_id, image_file);
      }
      if (!fig) {
        return { isError: true, content: [{ type: 'text', text: `Figure not found: ${image_file}` }] };
      }
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { dataUrl: `data:${fig.mimeType};base64,${fig.base64}` },
      };
    },
  );

  server.registerTool(
    'app_poll_updates',
    {
      title: 'App Poll Updates',
      description: 'Check if paper, notes, proposals, edit history, reviews, or compile status changed.',
      inputSchema: {
        paper_id: z.string(),
        known_paper_rev: z.number(),
        known_notes_rev: z.number(),
        known_proposals_rev: z.number().optional().default(0),
        known_history_rev: z.number().optional().default(0),
        known_reviews_rev: z.number().optional().default(0),
      },
      _meta: APP_ONLY,
    },
    async ({
      paper_id,
      known_paper_rev,
      known_notes_rev,
      known_proposals_rev,
      known_history_rev,
      known_reviews_rev,
    }) => {
      const revs = store.getRevisions(paper_id);
      const paperChanged = revs.paperRev !== known_paper_rev;
      const notesChanged = revs.notesRev !== known_notes_rev;
      const proposalsChanged = revs.proposalsRev !== known_proposals_rev;
      const historyChanged = revs.historyRev !== known_history_rev;
      const reviewsChanged = revs.reviewsRev !== known_reviews_rev;

      const paper = paperChanged ? store.getPaper(paper_id) : undefined;
      const notesFile = notesChanged ? store.getNotesFile(paper_id) : undefined;
      const proposalsFile = proposalsChanged ? store.getProposalsFile(paper_id) : undefined;
      const historyFile = historyChanged ? store.getEditHistory(paper_id) : undefined;
      const reviewsFile = reviewsChanged ? store.getReviewsFile(paper_id) : undefined;
      const compileState = compiler.getState(paper_id);

      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          paperChanged,
          notesChanged,
          proposalsChanged,
          historyChanged,
          reviewsChanged,
          paperRev: revs.paperRev,
          notesRev: revs.notesRev,
          proposalsRev: revs.proposalsRev,
          historyRev: revs.historyRev,
          reviewsRev: revs.reviewsRev,
          paper,
          notes: notesFile?.notes,
          reports: notesFile?.reports,
          proposals: proposalsFile?.batches,
          editHistory: historyFile
            ? {
                undoCount: historyFile.undoStack.length,
                redoCount: historyFile.redoStack.length,
                recentUndo: historyFile.undoStack.slice(-10).reverse().map((e) => ({
                  id: e.id,
                  timestamp: e.timestamp,
                  summary: e.summary,
                  source: e.source,
                  fileCount: e.edits.length,
                })),
              }
            : undefined,
          reviews: reviewsFile ? sanitizeReviewsForPublic(reviewsFile) : undefined,
          compileState,
        },
      };
    },
  );

  // ---------- LaTeX Project Import / Reload / Edit / Undo ----------

  server.registerTool(
    'app_import_latex_project',
    {
      title: 'App Import LaTeX Project',
      description: 'Import a multi-file LaTeX paper directory directly from the UI.',
      inputSchema: {
        project_dir: z.string(),
        main_tex: z.string().optional(),
        title_en: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async ({ project_dir, main_tex, title_en }) => {
      const { paper, parsed } = await importLatexProjectInternal({
        projectDir: project_dir,
        mainTexRelPath: main_tex,
        titleEn: title_en,
      });
      const library = store.listPapers();
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          paper,
          chapterFiles: parsed.chapterFiles,
          library,
        },
      };
    },
  );

  server.registerTool(
    'app_reload_latex',
    {
      title: 'App Reload LaTeX',
      description: 'Manually re-parse a LaTeX project from disk.',
      inputSchema: { paper_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      const paper = await workspace.reparseLatexPaper(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { paper, paperRev: paper.paperRev },
      };
    },
  );

  server.registerTool(
    'app_edit_block_tex',
    {
      title: 'App Edit Block LaTeX Source',
      description: 'Directly edit a single block’s raw LaTeX source, write back atomically to disk, and push to persistent undo history.',
      inputSchema: {
        paper_id: z.string(),
        block_id: z.string(),
        expected_before_raw_tex: z.string().optional(),
        new_raw_tex: z.string(),
        new_zh: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, block_id, expected_before_raw_tex, new_raw_tex, new_zh }) => {
      const paper = store.getPaper(paper_id);
      if (!paper) return { isError: true, content: [{ type: 'text', text: `Paper not found: ${paper_id}` }] };
      const loc = findBlockLocation(paper, block_id);
      if (!loc || !loc.block.sourceSpan || loc.block.rawTex === undefined) {
        return { isError: true, content: [{ type: 'text', text: `Block ${block_id} is not mapped to a .tex source span` }] };
      }
      const res = await workspace.applyLatexEdits(
        paper_id,
        [
          {
            fileRelPath: loc.block.sourceSpan.fileRelPath,
            blockId: block_id,
            expectedBeforeRawTex: expected_before_raw_tex !== undefined ? expected_before_raw_tex : loc.block.rawTex,
            newRawTex: new_raw_tex,
            afterZh: new_zh,
          },
        ],
        {
          summary: `手改源码 (${loc.section.titleEn})`,
          source: 'manual',
        },
      );
      if (!res.ok) {
        return { isError: true, content: [{ type: 'text', text: res.error || 'Write-back failed' }] };
      }
      const hist = store.getEditHistory(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          paper: res.paper,
          paperRev: res.paper?.paperRev,
          historyRev: hist.historyRev,
          undoCount: hist.undoStack.length,
          redoCount: hist.redoStack.length,
        },
      };
    },
  );

  server.registerTool(
    'app_undo_edit',
    {
      title: 'App Undo LaTeX Edit',
      description: 'Undo the most recent write-back edit to .tex files using persistent edit history.',
      inputSchema: { paper_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      const res = await workspace.undoLastEdit(paper_id);
      if (!res.ok) {
        return { isError: true, content: [{ type: 'text', text: res.error || 'Undo failed' }] };
      }
      const hist = store.getEditHistory(paper_id);
      const propFile = store.getProposalsFile(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          paper: res.paper,
          paperRev: res.paper?.paperRev,
          proposals: propFile.batches,
          proposalsRev: propFile.proposalsRev,
          historyRev: hist.historyRev,
          undoCount: hist.undoStack.length,
          redoCount: hist.redoStack.length,
          undoneSummary: res.historyEntry?.summary,
        },
      };
    },
  );

  server.registerTool(
    'app_redo_edit',
    {
      title: 'App Redo LaTeX Edit',
      description: 'Redo a previously undone write-back edit.',
      inputSchema: { paper_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      const res = await workspace.redoLastEdit(paper_id);
      if (!res.ok) {
        return { isError: true, content: [{ type: 'text', text: res.error || 'Redo failed' }] };
      }
      const hist = store.getEditHistory(paper_id);
      const propFile = store.getProposalsFile(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          paper: res.paper,
          paperRev: res.paper?.paperRev,
          proposals: propFile.batches,
          proposalsRev: propFile.proposalsRev,
          historyRev: hist.historyRev,
          undoCount: hist.undoStack.length,
          redoCount: hist.redoStack.length,
          redoneSummary: res.historyEntry?.summary,
        },
      };
    },
  );

  // ---------- Proposals Actions ----------

  server.registerTool(
    'app_select_proposal_variant',
    {
      title: 'App Select Proposal Variant',
      description: 'Switch the active candidate variant tab on a multi-variant proposal batch.',
      inputSchema: { paper_id: z.string(), batch_id: z.string(), variant_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, batch_id, variant_id }) => {
      const file = store.selectProposalVariant(paper_id, batch_id, variant_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { proposals: file.batches, proposalsRev: file.proposalsRev },
      };
    },
  );

  function clearCompletedNotesForAcceptedProposal(
    paperId: string,
    batchBefore: ProposalBatch,
    nextPropsFile: { batches: ProposalBatch[] },
    variantId: string,
    acceptedHunkIds: string[],
  ): { notes?: NoteRecord[]; notesRev?: number; clearedNoteIds: string[] } {
    const toDelete = new Set<string>();
    const acceptedSet = new Set(acceptedHunkIds);
    const variantBefore = batchBefore.variants.find((v) => v.id === variantId);
    for (const h of variantBefore?.hunks || []) {
      if (acceptedSet.has(h.id) && h.noteId) {
        toDelete.add(h.noteId);
      }
    }
    const batchAfter = nextPropsFile.batches.find((b) => b.id === batchBefore.id);
    if (batchAfter?.status === 'resolved') {
      if (batchBefore.noteId) toDelete.add(batchBefore.noteId);
      for (const nid of batchBefore.noteIds || []) {
        if (nid) toDelete.add(nid);
      }
    }
    if (toDelete.size === 0) return { clearedNoteIds: [] };
    const { file, deletedIds } = store.deleteNotes(paperId, [...toDelete]);
    return deletedIds.length > 0
      ? { notes: file.notes, notesRev: file.notesRev, clearedNoteIds: deletedIds }
      : { clearedNoteIds: [] };
  }

  server.registerTool(
    'app_accept_proposal_hunk',
    {
      title: 'App Accept Proposal Hunk',
      description: 'Accept one proposal hunk: write back to .tex (or update PDF doc), sync proposedZh, and record in undo history.',
      inputSchema: {
        paper_id: z.string(),
        batch_id: z.string(),
        variant_id: z.string(),
        hunk_id: z.string(),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, batch_id, variant_id, hunk_id }) => {
      const paper = store.getPaper(paper_id);
      if (!paper) return { isError: true, content: [{ type: 'text', text: `Paper not found: ${paper_id}` }] };
      const propFile = store.getProposalsFile(paper_id);
      const batch = propFile.batches.find((b) => b.id === batch_id);
      const variant = batch?.variants.find((v) => v.id === variant_id);
      const hunk = variant?.hunks.find((h) => h.id === hunk_id);
      if (!batch || !variant || !hunk) {
        return { isError: true, content: [{ type: 'text', text: 'Proposal hunk not found' }] };
      }

      let updatedPaper = paper;
      if (paper.sourceType === 'latex' && paper.latex?.projectDir) {
        const built = buildLatexEditForProposalHunk(paper, hunk);
        if (!built.ok) {
          return { isError: true, content: [{ type: 'text', text: built.error }] };
        }
        const isInsert = hunk.operation === 'insert_in_section' || hunk.operation === 'insert_after';
        const applied = await workspace.applyLatexEdits(
          paper_id,
          [built.edit],
          {
            summary: `${isInsert ? '接受新增' : '接受提案'}：${batch.title}${hunk.reason ? ` (${hunk.reason})` : ''}`,
            source: 'proposal',
            proposalBatchId: batch.id,
            proposalVariantId: variant.id,
            proposalHunkIds: [hunk.id],
            hunkId: hunk.id,
          },
        );
        if (!applied.ok) {
          return { isError: true, content: [{ type: 'text', text: applied.error || 'Failed to apply hunk' }] };
        }
        updatedPaper = applied.paper!;
      } else {
        // Non-LaTeX document: apply directly in stored PaperDocument
        const loc = findBlockLocation(paper, hunk.blockId);
        if (loc) {
          loc.block.en = hunk.proposedEn || cleanLatexToReadable(hunk.proposedTex);
          if (hunk.proposedZh) {
            loc.block.zh = hunk.proposedZh;
            loc.block.zhStale = false;
          }
          updatedPaper = store.upsertPaper(paper);
        }
      }

      const nextProps = store.updateProposalHunkStatus(paper_id, batch_id, variant_id, hunk_id, 'accepted');
      const cleared = clearCompletedNotesForAcceptedProposal(paper_id, batch, nextProps, variant_id, [hunk.id]);
      const hist = store.getEditHistory(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          paper: updatedPaper,
          paperRev: updatedPaper.paperRev,
          proposals: nextProps.batches,
          proposalsRev: nextProps.proposalsRev,
          historyRev: hist.historyRev,
          undoCount: hist.undoStack.length,
          redoCount: hist.redoStack.length,
          ...(cleared.clearedNoteIds.length > 0
            ? { notes: cleared.notes, notesRev: cleared.notesRev, clearedNoteIds: cleared.clearedNoteIds }
            : {}),
        },
      };
    },
  );

  server.registerTool(
    'app_accept_proposal_batch',
    {
      title: 'App Accept Entire Proposal Batch',
      description: 'Atomically accept all remaining pending hunks in the active variant of a proposal batch as one undoable edit.',
      inputSchema: { paper_id: z.string(), batch_id: z.string(), variant_id: z.string().optional() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, batch_id, variant_id }) => {
      const paper = store.getPaper(paper_id);
      if (!paper) return { isError: true, content: [{ type: 'text', text: `Paper not found: ${paper_id}` }] };
      const propFile = store.getProposalsFile(paper_id);
      const batch = propFile.batches.find((b) => b.id === batch_id);
      if (!batch) return { isError: true, content: [{ type: 'text', text: 'Proposal batch not found' }] };
      const vId = variant_id || batch.activeVariantId;
      const variant = batch.variants.find((v) => v.id === vId) || batch.variants[0];
      if (!variant) return { isError: true, content: [{ type: 'text', text: 'Variant not found' }] };

      const pending = variant.hunks.filter((h) => h.status === 'pending');
      if (pending.length === 0) {
        const hist = store.getEditHistory(paper_id);
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
            paper,
            paperRev: paper.paperRev,
            proposals: propFile.batches,
            proposalsRev: propFile.proposalsRev,
            historyRev: hist.historyRev,
            undoCount: hist.undoStack.length,
            redoCount: hist.redoStack.length,
          },
        };
      }

      let updatedPaper = paper;
      if (paper.sourceType === 'latex' && paper.latex?.projectDir) {
        const built = buildLatexEditsForHunks(paper, pending);
        if (!built.ok) {
          return { isError: true, content: [{ type: 'text', text: built.error }] };
        }
        const applied = await workspace.applyLatexEdits(paper_id, built.edits, {
          summary: `批量接受提案：${batch.title} (${pending.length} 处)`,
          source: 'proposal',
          proposalBatchId: batch.id,
          proposalVariantId: variant.id,
          proposalHunkIds: pending.map((h) => h.id),
        });
        if (!applied.ok) {
          return { isError: true, content: [{ type: 'text', text: applied.error || 'Batch apply failed' }] };
        }
        updatedPaper = applied.paper!;
      } else {
        for (const h of pending) {
          const loc = findBlockLocation(paper, h.blockId);
          if (loc) {
            loc.block.en = h.proposedEn || cleanLatexToReadable(h.proposedTex);
            if (h.proposedZh) {
              loc.block.zh = h.proposedZh;
              loc.block.zhStale = false;
            }
          }
        }
        updatedPaper = store.upsertPaper(paper);
      }

      let nextProps = propFile;
      for (const h of pending) {
        nextProps = store.updateProposalHunkStatus(paper_id, batch_id, variant.id, h.id, 'accepted');
      }
      const cleared = clearCompletedNotesForAcceptedProposal(
        paper_id,
        batch,
        nextProps,
        variant.id,
        pending.map((h) => h.id),
      );
      const hist = store.getEditHistory(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          paper: updatedPaper,
          paperRev: updatedPaper.paperRev,
          proposals: nextProps.batches,
          proposalsRev: nextProps.proposalsRev,
          historyRev: hist.historyRev,
          undoCount: hist.undoStack.length,
          redoCount: hist.redoStack.length,
          ...(cleared.clearedNoteIds.length > 0
            ? { notes: cleared.notes, notesRev: cleared.notesRev, clearedNoteIds: cleared.clearedNoteIds }
            : {}),
        },
      };
    },
  );

  server.registerTool(
    'app_dismiss_proposal_hunk',
    {
      title: 'App Dismiss Proposal Hunk',
      description: 'Dismiss a single proposal hunk without modifying source files.',
      inputSchema: { paper_id: z.string(), batch_id: z.string(), variant_id: z.string(), hunk_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, batch_id, variant_id, hunk_id }) => {
      const next = store.updateProposalHunkStatus(paper_id, batch_id, variant_id, hunk_id, 'dismissed');
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { proposals: next.batches, proposalsRev: next.proposalsRev },
      };
    },
  );

  server.registerTool(
    'app_dismiss_proposal_batch',
    {
      title: 'App Dismiss Proposal Batch',
      description: 'Dismiss an entire proposal batch without modifying source files.',
      inputSchema: { paper_id: z.string(), batch_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, batch_id }) => {
      const next = store.dismissProposalBatch(paper_id, batch_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { proposals: next.batches, proposalsRev: next.proposalsRev },
      };
    },
  );

  // ---------- Git-First Versioning, Diff & Revised .tex Export ----------

  server.registerTool(
    'app_list_versions',
    {
      title: 'App List Versions',
      description: 'List working tree, Git tags, recent Git commits, and local snapshots for a paper.',
      inputSchema: { paper_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      const res = await versionManager.listVersions(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: res,
      };
    },
  );

  server.registerTool(
    'app_create_version',
    {
      title: 'App Create Version Tag / Snapshot',
      description:
        'Create a named version checkpoint (scoped .tex/.bib git commit + git tag + silent zh-cache, or local snapshot fallback).',
      inputSchema: {
        paper_id: z.string(),
        tag_name: z.string(),
        message: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, tag_name, message }) => {
      const res = await versionManager.createVersionTag(paper_id, tag_name, message);
      const list = await versionManager.listVersions(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { ...res, versions: list.versions, isGitRepo: list.isGitRepo },
      };
    },
  );

  server.registerTool(
    'app_compare_versions',
    {
      title: 'App Compare Versions',
      description: 'Compare baseline version against target version and return aligned block pairs with word-level diff tokens.',
      inputSchema: {
        paper_id: z.string(),
        base_ref: z.string(),
        target_ref: z.string().optional().default('working'),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, base_ref, target_ref }) => {
      const res = await versionManager.compareVersions(paper_id, base_ref, target_ref);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          baseRefId: res.baseRefId,
          targetRefId: res.targetRefId,
          stats: res.stats,
          pairs: res.pairs,
          baseTitleEn: res.baseDoc.titleEn,
          targetTitleEn: res.targetDoc.titleEn,
        },
      };
    },
  );

  server.registerTool(
    'app_get_version_doc',
    {
      title: 'App Get Document At Version',
      description: 'Fetch a full PaperDocument rendered at a specific historical version ref (for single-version inspection).',
      inputSchema: { paper_id: z.string(), ref_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, ref_id }) => {
      const doc = await versionManager.loadDocumentAtVersion(paper_id, ref_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { refId: ref_id, paper: doc },
      };
    },
  );

  server.registerTool(
    'app_export_revised_latex',
    {
      title: 'App Export Revised Highlight LaTeX',
      description: 'Export latexdiff-style blue-addition / red-strikethrough .tex files between two versions.',
      inputSchema: {
        paper_id: z.string(),
        base_ref: z.string(),
        target_ref: z.string().optional().default('working'),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, base_ref, target_ref }) => {
      const res = await versionManager.exportRevisedLatex(paper_id, base_ref, target_ref);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: res,
      };
    },
  );

  // ---------- LaTeX Compilation (Explicit Recipes) ----------

  server.registerTool(
    'app_start_compile',
    {
      title: 'App Start LaTeX Compile',
      description: 'Start asynchronous LaTeX compilation using an explicit recipe (and remember it as project default).',
      inputSchema: {
        paper_id: z.string(),
        recipe: CompileRecipeSchema.optional(),
        custom_chain_id: z.string().optional(),
        custom_command: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, recipe, custom_chain_id, custom_command }) => {
      const state = compiler.startCompile(paper_id, {
        recipe: recipe as CompileRecipeId | undefined,
        customChainId: custom_chain_id,
        customCommand: custom_command,
      });
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { compileState: state },
      };
    },
  );

  server.registerTool(
    'app_get_compile_status',
    {
      title: 'App Get Compile Status',
      description: 'Fetch live LaTeX compilation progress, parsed error/warning list, and PDF page count.',
      inputSchema: { paper_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { compileState: compiler.getState(paper_id) },
      };
    },
  );

  server.registerTool(
    'app_cancel_compile',
    {
      title: 'App Cancel LaTeX Compile',
      description: 'Terminate the currently running LaTeX compiler process.',
      inputSchema: { paper_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      const res = compiler.cancelCompile(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: res,
      };
    },
  );

  server.registerTool(
    'app_clean_aux',
    {
      title: 'App Clean LaTeX Aux Files',
      description: 'Remove temporary LaTeX build artifacts (.aux, .log, .bbl, .out, .synctex.gz, etc.).',
      inputSchema: { paper_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      const res = compiler.cleanAuxFiles(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: res,
      };
    },
  );

  server.registerTool(
    'app_open_compiled_pdf',
    {
      title: 'App Open Compiled PDF',
      description: 'Open the compiled PDF in the OS default PDF viewer.',
      inputSchema: { paper_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      const res = compiler.openCompiledPdf(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: res,
      };
    },
  );

  // ---------- Deadlines & Glossary ----------

  server.registerTool(
    'app_save_deadlines',
    {
      title: 'App Save Submission Deadlines',
      description: 'Persist abstract and full-paper submission deadlines (AoE or Beijing time).',
      inputSchema: { paper_id: z.string(), deadlines: DeadlineConfigSchema },
      _meta: APP_ONLY,
    },
    async ({ paper_id, deadlines }) => {
      const paper = store.updatePaperMetadata(paper_id, { deadlines: deadlines as DeadlineConfig });
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { paper, paperRev: paper.paperRev },
      };
    },
  );

  server.registerTool(
    'app_save_glossary',
    {
      title: 'App Save Project Glossary / Style Rules',
      description: 'Persist project-level terminology and writing style rules.',
      inputSchema: { paper_id: z.string(), glossary: GlossaryConfigSchema },
      _meta: APP_ONLY,
    },
    async ({ paper_id, glossary }) => {
      const paper = store.updatePaperMetadata(paper_id, { glossary: glossary as ProjectGlossary });
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { paper, paperRev: paper.paperRev },
      };
    },
  );

  // ---------- Local Antigravity Writing Skills Discovery & Global Bindings ----------

  server.registerTool(
    'app_list_local_skills',
    {
      title: 'App List Local Antigravity Skills',
      description: 'Discover locally installed project/workspace, global, and plugin skills (SKILL.md) plus global bindings.',
      inputSchema: { paper_id: z.string().optional() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      const paper = paper_id ? store.getPaper(paper_id) : null;
      const projectDir = paper?.latex?.projectDir || null;
      const skills = discoverLocalSkills(projectDir);
      const settings = store.getSettings();
      const hasGlobal =
        (settings.skillBindings?.agentSkills?.length || 0) > 0 ||
        (settings.skillBindings?.externalSkills?.length || 0) > 0;
      const bindings: SkillBindingsConfig = hasGlobal
        ? settings.skillBindings
        : paper?.skillBindings || { agentSkills: [], externalSkills: [] };
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { skills, bindings, settings },
      };
    },
  );

  server.registerTool(
    'app_save_skill_bindings',
    {
      title: 'App Save Global Writing Skill Bindings',
      description: 'Persist separately selected Main-Agent skills and External-LLM skills globally across writing projects.',
      inputSchema: { paper_id: z.string().optional(), skill_bindings: SkillBindingsSchema },
      _meta: APP_ONLY,
    },
    async ({ paper_id, skill_bindings }) => {
      const savedSettings = store.saveSettings({
        skillBindings: {
          agentSkills: skill_bindings.agentSkills || [],
          externalSkills: skill_bindings.externalSkills || [],
        },
      });
      // Clear any legacy per-paper skillBindings on the active paper so global settings remain the single source of truth
      let updatedPaper: PaperDocument | undefined;
      if (paper_id) {
        const existing = store.getPaper(paper_id);
        if (existing?.skillBindings) {
          updatedPaper = store.updatePaperMetadata(paper_id, {
            skillBindings: { agentSkills: [], externalSkills: [] },
          });
        }
      }
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          settings: savedSettings,
          bindings: savedSettings.skillBindings,
          paper: updatedPaper,
          paperRev: updatedPaper?.paperRev,
        },
      };
    },
  );

  // ---------- Stage 2: External LLM Profiles, Peer Review, Fast Translation, PaperReview.ai & Linter ----------

  server.registerTool(
    'app_list_llm_profiles',
    {
      title: 'App List LLM Profiles & Review Presets',
      description: 'Return own profiles + read-only synced code-reviewer profiles (secrets masked), plus venue and style templates.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      const info = profileManager.listPublicProfiles();
      const settings = store.getSettings();
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          ...info,
          venues: [...BUILTIN_VENUES],
          templates: reviewEngine.getAllTemplates(),
          settings,
        },
      };
    },
  );

  server.registerTool(
    'app_save_llm_profile',
    {
      title: 'App Save Standalone LLM Profile',
      description: 'Create or update a Paper Reader standalone LLM profile (secrets stored locally with 0600 permissions).',
      inputSchema: {
        profile: z.object({
          id: z.string().optional(),
          name: z.string(),
          protocol: z.enum(['openai_chat', 'openai_responses', 'anthropic_messages']).default('openai_chat'),
          base_url: z.string(),
          api_key: z.string().optional(),
          model: z.string(),
          reasoning_effort: z.enum(['default', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
          thinking_budget_tokens: z.number().nullable().optional(),
          proxy_mode: z.enum(['system', 'direct', 'custom']).optional().default('system'),
          proxy_url: z.string().optional(),
          max_tokens: z.number().optional(),
          timeout_ms: z.number().optional(),
        }),
      },
      _meta: APP_ONLY,
    },
    async ({ profile }) => {
      const saved = profileManager.saveOwnProfile({
        ...profile,
        protocol: profile.protocol as ApiProtocol,
        proxy_mode: profile.proxy_mode as ProxyMode,
        reasoning_effort: profile.reasoning_effort as ReasoningEffort | undefined,
      });
      const info = profileManager.listPublicProfiles();
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { saved, ...info },
      };
    },
  );

  server.registerTool(
    'app_delete_llm_profile',
    {
      title: 'App Delete Standalone LLM Profile',
      description: 'Delete a standalone Paper Reader LLM profile (synced code-reviewer profiles are read-only).',
      inputSchema: { profile_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ profile_id }) => {
      const deleted = profileManager.deleteOwnProfile(profile_id);
      const info = profileManager.listPublicProfiles();
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { deleted, ...info },
      };
    },
  );

  server.registerTool(
    'app_test_llm_profile',
    {
      title: 'App Test LLM Profile Connectivity',
      description: 'Send a lightweight connectivity test request using an own or synced code-reviewer LLM profile.',
      inputSchema: { profile_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ profile_id }) => {
      const resolved = profileManager.resolveProfileById(profile_id);
      if (!resolved) {
        return { isError: true, content: [{ type: 'text', text: `Profile not found: ${profile_id}` }] };
      }
      const res = await testLlmProfile(resolved.profile);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: res,
      };
    },
  );

  server.registerTool(
    'app_fetch_llm_models',
    {
      title: 'App Fetch LLM Models',
      description: 'Query GET /models on a profile endpoint to list available model IDs.',
      inputSchema: { profile_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ profile_id }) => {
      const resolved = profileManager.resolveProfileById(profile_id);
      if (!resolved) {
        return { isError: true, content: [{ type: 'text', text: `Profile not found: ${profile_id}` }] };
      }
      const models = await fetchLlmModels(resolved.profile);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { models },
      };
    },
  );

  server.registerTool(
    'app_save_review_template',
    {
      title: 'App Save Custom Review Style Template',
      description: 'Save or delete a reusable custom reviewer prompt template.',
      inputSchema: {
        action: z.enum(['save', 'delete']).default('save'),
        template: z
          .object({
            id: z.string().optional(),
            name: z.string(),
            venue: z.string(),
            style: z.string(),
            systemPrompt: z.string(),
          })
          .optional(),
        template_id: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async ({ action, template, template_id }) => {
      const settings = store.getSettings();
      let list: ReviewTemplate[] = [...(settings.customReviewTemplates || [])];
      if (action === 'delete' && template_id) {
        list = list.filter((t) => t.id !== template_id);
      } else if (action === 'save' && template) {
        const id = template.id || `tpl_usr_${Date.now().toString(36)}`;
        const rec: ReviewTemplate = { ...template, id, builtIn: false };
        const idx = list.findIndex((t) => t.id === id);
        if (idx >= 0) list[idx] = rec;
        else list.push(rec);
      }
      const saved = store.saveSettings({ customReviewTemplates: list });
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { settings: saved, templates: reviewEngine.getAllTemplates() },
      };
    },
  );

  server.registerTool(
    'app_run_external_review',
    {
      title: 'App Run External LLM Peer Review',
      description: 'Start an asynchronous venue-calibrated external LLM peer review (optional inline revision proposals).',
      inputSchema: {
        paper_id: z.string(),
        profile_id: z.string().optional(),
        venue: z.string(),
        style: z.string().optional(),
        template_id: z.string().optional(),
        extra_instructions: z.string().optional(),
        scope: z.enum(['whole_paper', 'chapter', 'section', 'blocks']).default('whole_paper'),
        chapter_file: z.string().optional(),
        section_id: z.string().optional(),
        block_ids: z.array(z.string()).optional(),
        include_proposals: z.boolean().optional().default(false),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      const run = reviewEngine.startExternalReview({
        paperId: args.paper_id,
        profileId: args.profile_id,
        venue: args.venue,
        style: args.style,
        templateId: args.template_id,
        extraInstructions: args.extra_instructions,
        scope: args.scope,
        chapterFile: args.chapter_file,
        sectionId: args.section_id,
        blockIds: args.block_ids,
        includeProposals: args.include_proposals,
      });
      const file = store.getReviewsFile(args.paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          run,
          reviews: sanitizeReviewsForPublic(file),
          reviewsRev: file.reviewsRev,
        },
      };
    },
  );

  server.registerTool(
    'app_import_pasted_review',
    {
      title: 'App Import Pasted Peer Review',
      description: 'Parse pasted OpenReview / EasyChair / HotCRP / PaperReview.ai text into structured collapsible review items.',
      inputSchema: {
        paper_id: z.string(),
        title: z.string(),
        raw_text: z.string(),
        venue: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, title, raw_text, venue }) => {
      const run = reviewEngine.importPastedReview(paper_id, title, raw_text, venue);
      const file = store.getReviewsFile(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          run,
          reviews: sanitizeReviewsForPublic(file),
          reviewsRev: file.reviewsRev,
        },
      };
    },
  );

  server.registerTool(
    'app_add_paperreview_token',
    {
      title: 'App Track PaperReview.ai Access Token',
      description: 'Persist a PaperReview.ai token/URL and start gentle background polling until the review JSON is ready.',
      inputSchema: {
        paper_id: z.string(),
        token_or_url: z.string(),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, token_or_url }) => {
      const job = reviewEngine.addPaperReviewToken(paper_id, token_or_url);
      const file = store.getReviewsFile(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          job: sanitizePaperReviewJob(job),
          reviews: sanitizeReviewsForPublic(file),
          reviewsRev: file.reviewsRev,
        },
      };
    },
  );

  server.registerTool(
    'app_check_paperreview_now',
    {
      title: 'App Check PaperReview.ai Job Now',
      description: 'Immediately poll a PaperReview.ai job once.',
      inputSchema: { paper_id: z.string(), job_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, job_id }) => {
      const job = await reviewEngine.checkPaperReviewJobNow(paper_id, job_id);
      const file = store.getReviewsFile(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          job: sanitizePaperReviewJob(job),
          reviews: sanitizeReviewsForPublic(file),
          reviewsRev: file.reviewsRev,
        },
      };
    },
  );

  server.registerTool(
    'app_update_review_disposition',
    {
      title: 'App Update Review Item Disposition',
      description: 'Update disposition status (pending / proposal_linked / resolved / wont_fix) and optional note on a review item.',
      inputSchema: {
        paper_id: z.string(),
        item_id: z.string(),
        disposition: z.enum(['pending', 'proposal_linked', 'resolved', 'wont_fix']),
        disposition_note: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, item_id, disposition, disposition_note }) => {
      const file = store.updateReviewItemDisposition(
        paper_id,
        item_id,
        disposition as ReviewDisposition,
        disposition_note,
      );
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          reviews: sanitizeReviewsForPublic(file),
          reviewsRev: file.reviewsRev,
        },
      };
    },
  );

  server.registerTool(
    'app_delete_review_run',
    {
      title: 'App Delete Review Run',
      description: 'Remove a review run and its parsed items.',
      inputSchema: { paper_id: z.string(), run_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, run_id }) => {
      const file = store.deleteReviewRun(paper_id, run_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          reviews: sanitizeReviewsForPublic(file),
          reviewsRev: file.reviewsRev,
        },
      };
    },
  );

  server.registerTool(
    'app_generate_rebuttal',
    {
      title: 'App Generate Rebuttal Markdown',
      description: 'Generate a structured Response-to-Reviewers / Rebuttal report from tracked review items and linked proposals.',
      inputSchema: { paper_id: z.string(), run_id: z.string().optional() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, run_id }) => {
      const res = reviewEngine.generateRebuttalReport(paper_id, run_id);
      const notesFile = store.getNotesFile(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { ...res, reports: notesFile.reports, notesRev: notesFile.notesRev },
      };
    },
  );

  server.registerTool(
    'app_generate_changelog',
    {
      title: 'App Generate Version Revision Changelog',
      description: 'Generate a structured Markdown changelog summarizing modifications between two paper versions.',
      inputSchema: {
        paper_id: z.string(),
        base_ref: z.string(),
        target_ref: z.string().optional().default('working'),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, base_ref, target_ref }) => {
      const res = await reviewEngine.generateChangelogReport(paper_id, base_ref, target_ref);
      const notesFile = store.getNotesFile(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { ...res, reports: notesFile.reports, notesRev: notesFile.notesRev },
      };
    },
  );

  server.registerTool(
    'app_run_external_translate',
    {
      title: 'App Run Dedicated External Fast Translation',
      description: 'Translate untranslated/stale blocks progressively using the configured external lightweight translation API profile.',
      inputSchema: {
        paper_id: z.string(),
        profile_id: z.string().optional(),
        section_id: z.string().optional(),
        block_ids: z.array(z.string()).optional(),
        only_untranslated_or_stale: z.boolean().optional().default(true),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, profile_id, section_id, block_ids, only_untranslated_or_stale }) => {
      const result = await reviewEngine.runExternalTranslation({
        paperId: paper_id,
        profileId: profile_id,
        sectionId: section_id,
        blockIds: block_ids,
        onlyUntranslatedOrStale: only_untranslated_or_stale,
      });
      const paper = store.getPaper(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { ...result, paper, paperRev: paper?.paperRev },
      };
    },
  );

  server.registerTool(
    'app_run_lint',
    {
      title: 'App Run Zero-LLM Static LaTeX Linter',
      description: 'Scan all .tex/.bib files for dangling \\ref/\\cite, inconsistent abbreviations, TODO markers, and leftover red draft markup.',
      inputSchema: { paper_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      const paper = store.getPaper(paper_id);
      if (!paper) return { isError: true, content: [{ type: 'text', text: `Paper not found: ${paper_id}` }] };
      const issues = runLatexStaticLint(paper);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { issues, count: issues.length },
      };
    },
  );

  // ---------- Existing Notes / Settings / Reports / Library Tools ----------

  server.registerTool(
    'app_save_note',
    {
      title: 'App Save Note',
      description: 'Create or update a note on disk.',
      inputSchema: { paper_id: z.string(), note: NoteInputSchema },
      _meta: APP_ONLY,
    },
    async ({ paper_id, note }) => {
      const file = store.saveNote(paper_id, note as NoteRecord);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { notesRev: file.notesRev, notes: file.notes },
      };
    },
  );

  server.registerTool(
    'app_delete_note',
    {
      title: 'App Delete Note',
      description: 'Delete a note by ID.',
      inputSchema: { paper_id: z.string(), note_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, note_id }) => {
      const file = store.deleteNote(paper_id, note_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { notesRev: file.notesRev, notes: file.notes },
      };
    },
  );

  server.registerTool(
    'app_save_notes_batch',
    {
      title: 'App Save Multiple Notes',
      description: 'Atomically upsert multiple notes on disk.',
      inputSchema: { paper_id: z.string(), notes: z.array(NoteInputSchema) },
      _meta: APP_ONLY,
    },
    async ({ paper_id, notes }) => {
      const file = store.saveNotesBatch(paper_id, notes as NoteRecord[]);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { notesRev: file.notesRev, notes: file.notes },
      };
    },
  );

  server.registerTool(
    'app_delete_notes',
    {
      title: 'App Delete Multiple Notes',
      description: 'Delete multiple notes by IDs atomically.',
      inputSchema: { paper_id: z.string(), note_ids: z.array(z.string()) },
      _meta: APP_ONLY,
    },
    async ({ paper_id, note_ids }) => {
      const { file, deletedIds } = store.deleteNotes(paper_id, note_ids);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { notesRev: file.notesRev, notes: file.notes, deletedIds },
      };
    },
  );

  server.registerTool(
    'app_delete_highlight',
    {
      title: 'App Delete Highlight',
      description: 'Remove one highlight anchor from a multi-highlight note.',
      inputSchema: { paper_id: z.string(), note_id: z.string(), hl_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, note_id, hl_id }) => {
      const file = store.deleteHighlight(paper_id, note_id, hl_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { notesRev: file.notesRev, notes: file.notes },
      };
    },
  );

  server.registerTool(
    'app_save_settings',
    {
      title: 'App Save Settings',
      description: 'Persist global custom tags, translation channel, writing skills, global glossary, and reader UI preferences.',
      inputSchema: {
        settings: z.object({
          tags: z.array(TagDefSchema).optional(),
          defaultViewMode: z.enum(['bilingual', 'zh', 'en']).optional(),
          defaultBackgroundAsk: z.boolean().optional(),
          fontSizePx: z.number().optional(),
          translationEngine: z.enum(['agent_flash', 'external_api', 'agent_main']).optional(),
          reviewProfileId: z.string().nullable().optional(),
          translationProfileId: z.string().nullable().optional(),
          globalGlossary: GlossaryConfigSchema.optional(),
          skillBindings: SkillBindingsSchema.optional(),
          customCompileChains: z.array(CustomCompileChainSchema).optional(),
        }),
      },
      _meta: APP_ONLY,
    },
    async ({ settings }) => {
      const saved = store.saveSettings(settings as Partial<ReaderSettings>);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { settings: saved },
      };
    },
  );

  server.registerTool(
    'app_save_report',
    {
      title: 'App Save Report',
      description: 'Save or update a review/reading-notes/rebuttal/changelog report from the UI.',
      inputSchema: {
        paper_id: z.string(),
        report: z.object({
          id: z.string().optional(),
          kind: z.enum(['review', 'reading_notes', 'rebuttal', 'changelog']),
          title: z.string(),
          contentMarkdown: z.string(),
        }),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, report }) => {
      const { file, report: saved } = store.saveReport(paper_id, report);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { notesRev: file.notesRev, reports: file.reports, report: saved },
      };
    },
  );

  server.registerTool(
    'app_delete_report',
    {
      title: 'App Delete Report',
      description: 'Delete a saved report.',
      inputSchema: { paper_id: z.string(), report_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, report_id }) => {
      const file = store.deleteReport(paper_id, report_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { notesRev: file.notesRev, reports: file.reports },
      };
    },
  );

  server.registerTool(
    'app_delete_paper',
    {
      title: 'App Delete Paper',
      description: 'Delete a paper and its notes from the library.',
      inputSchema: { paper_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      workspace.stopWatching(paper_id);
      reviewEngine.cancelPaperJobs(paper_id);
      const deleted = store.deletePaper(paper_id);
      const library = store.listPapers();
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { deleted, library },
      };
    },
  );

  server.registerTool(
    'app_export_markdown',
    {
      title: 'App Export Markdown',
      description: 'Export a paper’s highlights, notes, Q&A threads, and reports as Markdown.',
      inputSchema: { paper_id: z.string(), include_replies: z.boolean().optional().default(true) },
      _meta: APP_ONLY,
    },
    async ({ paper_id, include_replies }) => {
      const markdown = store.exportPaperMarkdown(paper_id, include_replies);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { markdown },
      };
    },
  );

  server.registerTool(
    'app_import_pdf_fast',
    {
      title: 'App Fast Import PDF',
      description: 'Fast-import a local PDF directly from the Paper Reader UI.',
      inputSchema: { pdf_path: z.string(), title_en: z.string().optional() },
      _meta: APP_ONLY,
    },
    async ({ pdf_path, title_en }) => {
      const { paper, summary } = await importPdfFast(store, pluginRoot, {
        pdfPath: pdf_path,
        titleEn: title_en,
      });
      const library = store.listPapers();
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { paper, summary, library },
      };
    },
  );

  return server;
}

async function main(): Promise<void> {
  const cliDataDir = parseCliDataDir(process.argv.slice(2));
  const dataDir = resolveDataDir(cliDataDir);
  const pluginRoot = resolvePluginRoot(__dirname);
  const store = new PaperReaderStore(dataDir);
  const server = createPaperReaderServer(store, pluginRoot);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isEntrypoint =
  typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module;

if (isEntrypoint) {
  main().catch((err) => {
    console.error('[paper-reader] fatal error:', err);
    process.exit(1);
  });
}
