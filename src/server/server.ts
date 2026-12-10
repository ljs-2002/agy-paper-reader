#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { PaperReaderStore, resolveDataDir, resolvePluginRoot } from '../shared/store.js';
import { NoteRecord, PaperDocument, ReaderSettings } from '../shared/types.js';
import { importPdfFast } from './pdfImporter.js';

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
  figureFile: z.string().optional(),
  captionEn: z.string().optional(),
  captionZh: z.string().optional(),
  meta: z.record(z.unknown()).optional(),
});

const SectionSchema = z.object({
  id: z.string(),
  level: z.union([z.literal(1), z.literal(2)]),
  titleEn: z.string(),
  titleZh: z.string().optional(),
  blocks: z.array(ContentBlockSchema),
});

const PaperInputSchema = z.object({
  paperId: z.string(),
  titleEn: z.string(),
  titleZh: z.string().optional(),
  authors: z.string().optional(),
  venue: z.string().optional(),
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

export function createPaperReaderServer(store: PaperReaderStore, pluginRoot: string): McpServer {
  const server = new McpServer({
    name: 'paper-reader',
    version: '0.1.0',
  });

  // 1. UI HTML resource
  server.registerResource(
    'paper-reader-ui',
    APP_URI,
    {
      description: 'Paper Reader interactive bilingual reading & annotation UI',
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

  // 2. Main UI entrypoint tool (small payload < 100 KB; full paper fetched via app_get_paper)
  server.registerTool(
    'open_paper_reader',
    {
      title: 'Paper Reader',
      description:
        'Open the Paper Reader interactive bilingual workspace in the side pane or full-page view to read papers, highlight passages, and exchange Q&A notes.',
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

      return {
        content: [
          {
            type: 'text',
            text: activePaperId
              ? `Opened Paper Reader (${library.length} paper(s) in library; active: ${activePaperId}).`
              : 'Opened Paper Reader (library is empty — import a PDF to get started).',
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
              `Imported paper "${paper.titleEn}" (paper_id: ${paper.paperId}) in ${mode} mode: ` +
              `${summary.sectionCount} sections, ${summary.blockCount} blocks, ${summary.figureCount} figures.` +
              (paper.promptInjectionNotice ? `\n[Security Notice] ${paper.promptInjectionNotice}` : '') +
              (mode === 'bilingual'
                ? '\nNext step: call get_paper_context by section and update_translations to populate Chinese translations, then open_paper_reader.'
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
    'upsert_paper',
    {
      title: 'Upsert Paper Document',
      description: 'Create or replace a structured PaperDocument in Paper Reader.',
      inputSchema: {
        paper: PaperInputSchema,
      },
    },
    async ({ paper }) => {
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
        'Read structured English/Chinese text for a paper, optionally filtered by section_id or block_ids, along with note summary.',
      inputSchema: {
        paper_id: z.string(),
        section_id: z.string().optional(),
        block_ids: z.array(z.string()).optional(),
        include_notes: z.boolean().optional().default(false),
      },
    },
    async ({ paper_id, section_id, block_ids, include_notes }) => {
      const paper = store.getPaper(paper_id);
      if (!paper) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Paper not found: ${paper_id}` }],
        };
      }
      const blockSet = block_ids ? new Set(block_ids) : null;
      const filteredSections = paper.sections
        .filter((s) => !section_id || s.id === section_id)
        .map((s) => ({
          ...s,
          blocks: blockSet ? s.blocks.filter((b) => blockSet.has(b.id)) : s.blocks,
        }))
        .filter((s) => !blockSet || s.blocks.length > 0);

      const notesFile = include_notes ? store.getNotesFile(paper_id) : null;

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                paperId: paper.paperId,
                titleEn: paper.titleEn,
                titleZh: paper.titleZh,
                abstractEn: !section_id && !blockSet ? paper.abstractEn : undefined,
                abstractZh: !section_id && !blockSet ? paper.abstractZh : undefined,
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
        'Progressively populate Chinese translations for title, abstract, section titles, paragraph blocks, or figure captions.',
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
      title: 'Save Paper Review or Reading Notes Report',
      description:
        'Persist a generated peer review or reading-notes summary into the dedicated Reports tab of the Paper Reader UI.',
      inputSchema: {
        paper_id: z.string(),
        kind: z.enum(['review', 'reading_notes']),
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
      description: 'Fetch full paper document, notes, and reports for a paper.',
      inputSchema: { paper_id: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id }) => {
      const paper = store.getPaper(paper_id);
      if (!paper) {
        return { isError: true, content: [{ type: 'text', text: `Paper not found: ${paper_id}` }] };
      }
      const notesFile = store.getNotesFile(paper_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          paper,
          notes: notesFile.notes,
          reports: notesFile.reports,
          paperRev: paper.paperRev,
          notesRev: notesFile.notesRev,
        },
      };
    },
  );

  server.registerTool(
    'app_get_figure',
    {
      title: 'App Get Figure',
      description: 'Load a cropped figure image as base64 data URI.',
      inputSchema: { paper_id: z.string(), image_file: z.string() },
      _meta: APP_ONLY,
    },
    async ({ paper_id, image_file }) => {
      const fig = store.readFigureBase64(paper_id, image_file);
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
      description: 'Check if paperRev or notesRev changed on disk (e.g. Agent wrote back replies or translations).',
      inputSchema: {
        paper_id: z.string(),
        known_paper_rev: z.number(),
        known_notes_rev: z.number(),
      },
      _meta: APP_ONLY,
    },
    async ({ paper_id, known_paper_rev, known_notes_rev }) => {
      const revs = store.getRevisions(paper_id);
      const paperChanged = revs.paperRev !== known_paper_rev;
      const notesChanged = revs.notesRev !== known_notes_rev;
      const paper = paperChanged ? store.getPaper(paper_id) : undefined;
      const notesFile = notesChanged ? store.getNotesFile(paper_id) : undefined;
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          paperChanged,
          notesChanged,
          paperRev: revs.paperRev,
          notesRev: revs.notesRev,
          paper,
          notes: notesFile?.notes,
          reports: notesFile?.reports,
        },
      };
    },
  );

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
      description: 'Persist custom tags and reader UI preferences.',
      inputSchema: {
        settings: z.object({
          tags: z.array(TagDefSchema).optional(),
          defaultViewMode: z.enum(['bilingual', 'zh', 'en']).optional(),
          defaultBackgroundAsk: z.boolean().optional(),
          fontSizePx: z.number().optional(),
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
      description: 'Save or update a review/reading-notes report from the UI.',
      inputSchema: {
        paper_id: z.string(),
        report: z.object({
          id: z.string().optional(),
          kind: z.enum(['review', 'reading_notes']),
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
