import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_SETTINGS,
  DEFAULT_TAGS,
  NoteRecord,
  PaperDocument,
  PaperNotesFile,
  PaperSummary,
  ReaderSettings,
  ReportRecord,
  TagDef,
} from './types.js';

export function resolvePluginRoot(startDir: string): string {
  const candidates = [
    process.env.PAPER_READER_PLUGIN_ROOT,
    path.resolve(startDir, '..'),
    path.resolve(startDir, '../..'),
    startDir,
  ].filter((x): x is string => Boolean(x));

  for (const cand of candidates) {
    if (
      fs.existsSync(path.join(cand, 'plugin.json')) ||
      fs.existsSync(path.join(cand, 'scripts', 'extract_pdf.py'))
    ) {
      return cand;
    }
  }
  return path.resolve(startDir, '..');
}

export function resolveDataDir(cliDataDir?: string): string {
  const raw =
    cliDataDir ||
    process.env.PAPER_READER_DATA_DIR ||
    path.join(os.homedir(), '.gemini', 'config', 'plugins', 'paper-reader-data');
  fs.mkdirSync(raw, { recursive: true });
  return raw;
}

export function sanitizeId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || `paper-${Date.now()}`;
}

export function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class PaperReaderStore {
  readonly dataDir: string;
  readonly papersDir: string;
  readonly settingsPath: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.papersDir = path.join(dataDir, 'papers');
    this.settingsPath = path.join(dataDir, 'settings.json');
    fs.mkdirSync(this.papersDir, { recursive: true });
  }

  getPaperDir(paperId: string): string {
    const safe = sanitizeId(paperId);
    return path.join(this.papersDir, safe);
  }

  getPaperJsonPath(paperId: string): string {
    return path.join(this.getPaperDir(paperId), 'paper.json');
  }

  getNotesJsonPath(paperId: string): string {
    return path.join(this.getPaperDir(paperId), 'notes.json');
  }

  getFiguresDir(paperId: string): string {
    return path.join(this.getPaperDir(paperId), 'figures');
  }

  getSettings(): ReaderSettings {
    const saved = readJsonSafe<Partial<ReaderSettings>>(this.settingsPath, {});
    const tags = Array.isArray(saved.tags) && saved.tags.length > 0 ? saved.tags : DEFAULT_TAGS;
    return {
      tags,
      defaultViewMode:
        saved.defaultViewMode === 'zh' || saved.defaultViewMode === 'en' ? saved.defaultViewMode : 'bilingual',
      defaultBackgroundAsk: Boolean(saved.defaultBackgroundAsk),
      fontSizePx:
        typeof saved.fontSizePx === 'number' && saved.fontSizePx >= 12 && saved.fontSizePx <= 22
          ? saved.fontSizePx
          : DEFAULT_SETTINGS.fontSizePx,
    };
  }

  saveSettings(partial: Partial<ReaderSettings>): ReaderSettings {
    const current = this.getSettings();
    const next: ReaderSettings = {
      tags: Array.isArray(partial.tags) && partial.tags.length > 0 ? sanitizeTags(partial.tags) : current.tags,
      defaultViewMode:
        partial.defaultViewMode === 'bilingual' || partial.defaultViewMode === 'zh' || partial.defaultViewMode === 'en'
          ? partial.defaultViewMode
          : current.defaultViewMode,
      defaultBackgroundAsk:
        typeof partial.defaultBackgroundAsk === 'boolean'
          ? partial.defaultBackgroundAsk
          : current.defaultBackgroundAsk,
      fontSizePx:
        typeof partial.fontSizePx === 'number' && partial.fontSizePx >= 12 && partial.fontSizePx <= 22
          ? partial.fontSizePx
          : current.fontSizePx,
    };
    atomicWriteJson(this.settingsPath, next);
    return next;
  }

  getPaper(paperId: string): PaperDocument | null {
    const fp = this.getPaperJsonPath(paperId);
    if (!fs.existsSync(fp)) return null;
    const doc = readJsonSafe<PaperDocument | null>(fp, null);
    if (!doc) return null;
    if (typeof doc.paperRev !== 'number') doc.paperRev = 1;
    return doc;
  }

  upsertPaper(input: Omit<PaperDocument, 'paperRev' | 'createdAt' | 'updatedAt'> & Partial<Pick<PaperDocument, 'paperRev' | 'createdAt' | 'updatedAt'>>): PaperDocument {
    const safeId = sanitizeId(input.paperId);
    const existing = this.getPaper(safeId);
    const now = new Date().toISOString();
    const doc: PaperDocument = {
      ...input,
      paperId: safeId,
      paperRev: existing ? existing.paperRev + 1 : 1,
      createdAt: existing?.createdAt || input.createdAt || now,
      updatedAt: now,
    };
    atomicWriteJson(this.getPaperJsonPath(safeId), doc);
    // Ensure notes file exists
    const notesPath = this.getNotesJsonPath(safeId);
    if (!fs.existsSync(notesPath)) {
      const emptyNotes: PaperNotesFile = {
        paperId: safeId,
        notesRev: 1,
        notes: [],
        reports: [],
        updatedAt: now,
      };
      atomicWriteJson(notesPath, emptyNotes);
    }
    return doc;
  }

  updateTranslations(
    paperId: string,
    patch: {
      titleZh?: string;
      abstractZh?: string;
      sectionTitles?: Record<string, string>;
      paragraphs?: Record<string, string>;
      figureCaptions?: Record<string, string>;
    },
  ): { paper: PaperDocument; updatedCount: number } {
    const doc = this.getPaper(paperId);
    if (!doc) throw new Error(`Paper not found: ${paperId}`);
    let updatedCount = 0;

    if (typeof patch.titleZh === 'string' && patch.titleZh.trim()) {
      doc.titleZh = patch.titleZh.trim();
      updatedCount += 1;
    }
    if (typeof patch.abstractZh === 'string' && patch.abstractZh.trim()) {
      doc.abstractZh = patch.abstractZh.trim();
      updatedCount += 1;
    }

    for (const sec of doc.sections) {
      if (patch.sectionTitles && typeof patch.sectionTitles[sec.id] === 'string') {
        sec.titleZh = patch.sectionTitles[sec.id].trim();
        updatedCount += 1;
      }
      for (const blk of sec.blocks) {
        if (patch.paragraphs && typeof patch.paragraphs[blk.id] === 'string') {
          blk.zh = patch.paragraphs[blk.id].trim();
          updatedCount += 1;
        }
        if (patch.figureCaptions && typeof patch.figureCaptions[blk.id] === 'string') {
          blk.captionZh = patch.figureCaptions[blk.id].trim();
          updatedCount += 1;
        }
      }
    }

    // Check if paper now has mostly translated content
    let totalTranslatable = 0;
    let translatedCount = 0;
    for (const sec of doc.sections) {
      for (const blk of sec.blocks) {
        if (blk.type === 'figure') {
          totalTranslatable += 1;
          if (blk.captionZh && blk.captionZh.trim()) translatedCount += 1;
        } else if (blk.en && blk.en.trim()) {
          totalTranslatable += 1;
          if (blk.zh && blk.zh.trim()) translatedCount += 1;
        }
      }
    }
    if (totalTranslatable > 0 && translatedCount === totalTranslatable) {
      doc.importMode = 'bilingual';
    }

    doc.paperRev = (doc.paperRev || 1) + 1;
    doc.updatedAt = new Date().toISOString();
    atomicWriteJson(this.getPaperJsonPath(paperId), doc);
    return { paper: doc, updatedCount };
  }

  getNotesFile(paperId: string): PaperNotesFile {
    const safeId = sanitizeId(paperId);
    const fallback: PaperNotesFile = {
      paperId: safeId,
      notesRev: 1,
      notes: [],
      reports: [],
      updatedAt: new Date().toISOString(),
    };
    const file = readJsonSafe<PaperNotesFile>(this.getNotesJsonPath(safeId), fallback);
    if (!Array.isArray(file.notes)) file.notes = [];
    if (!Array.isArray(file.reports)) file.reports = [];
    if (typeof file.notesRev !== 'number') file.notesRev = 1;
    return file;
  }

  private writeNotesFile(paperId: string, file: PaperNotesFile): PaperNotesFile {
    file.notesRev = (file.notesRev || 1) + 1;
    file.updatedAt = new Date().toISOString();
    atomicWriteJson(this.getNotesJsonPath(paperId), file);
    return file;
  }

  saveNote(paperId: string, note: NoteRecord): PaperNotesFile {
    const doc = this.getPaper(paperId);
    if (!doc) throw new Error(`Paper not found: ${paperId}`);
    const file = this.getNotesFile(paperId);
    const now = new Date().toISOString();
    const normalized: NoteRecord = {
      ...note,
      highlights: Array.isArray(note.highlights) ? note.highlights : [],
      messages: Array.isArray(note.messages) ? note.messages : [],
      status: note.status || 'draft',
      createdAt: note.createdAt || now,
      updatedAt: now,
    };
    const idx = file.notes.findIndex((n) => n.id === normalized.id);
    if (idx >= 0) {
      file.notes[idx] = normalized;
    } else {
      file.notes.unshift(normalized);
    }
    return this.writeNotesFile(paperId, file);
  }

  deleteNote(paperId: string, noteId: string): PaperNotesFile {
    const file = this.getNotesFile(paperId);
    file.notes = file.notes.filter((n) => n.id !== noteId);
    return this.writeNotesFile(paperId, file);
  }

  deleteHighlight(paperId: string, noteId: string, hlId: string): PaperNotesFile {
    const file = this.getNotesFile(paperId);
    const note = file.notes.find((n) => n.id === noteId);
    if (note) {
      note.highlights = (note.highlights || []).filter((h) => h.hlId !== hlId);
      note.updatedAt = new Date().toISOString();
    }
    return this.writeNotesFile(paperId, file);
  }

  appendAgentReply(paperId: string, noteId: string, replyMarkdown: string): { file: PaperNotesFile; note: NoteRecord } {
    const file = this.getNotesFile(paperId);
    const note = file.notes.find((n) => n.id === noteId);
    if (!note) throw new Error(`Note not found: ${noteId} in paper ${paperId}`);
    const now = new Date().toISOString();
    note.messages = Array.isArray(note.messages) ? note.messages : [];
    note.messages.push({
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      source: 'agent',
      content: replyMarkdown.trim(),
      createdAt: now,
    });
    note.status = 'answered';
    note.updatedAt = now;
    const saved = this.writeNotesFile(paperId, file);
    return { file: saved, note };
  }

  appendAgentRepliesBatch(
    paperId: string,
    replies: { noteId: string; replyMarkdown: string }[],
  ): { file: PaperNotesFile; updatedIds: string[]; missingIds: string[] } {
    const file = this.getNotesFile(paperId);
    const now = new Date().toISOString();
    const updatedIds: string[] = [];
    const missingIds: string[] = [];

    for (const item of replies) {
      const note = file.notes.find((n) => n.id === item.noteId);
      if (!note) {
        missingIds.push(item.noteId);
        continue;
      }
      note.messages = Array.isArray(note.messages) ? note.messages : [];
      note.messages.push({
        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        source: 'agent',
        content: item.replyMarkdown.trim(),
        createdAt: now,
      });
      note.status = 'answered';
      note.updatedAt = now;
      updatedIds.push(item.noteId);
    }

    const saved = this.writeNotesFile(paperId, file);
    return { file: saved, updatedIds, missingIds };
  }

  saveReport(
    paperId: string,
    input: { id?: string; kind: 'review' | 'reading_notes'; title: string; contentMarkdown: string },
  ): { file: PaperNotesFile; report: ReportRecord } {
    const doc = this.getPaper(paperId);
    if (!doc) throw new Error(`Paper not found: ${paperId}`);
    const file = this.getNotesFile(paperId);
    const now = new Date().toISOString();
    const existing = input.id ? file.reports.find((r) => r.id === input.id) : undefined;
    const report: ReportRecord = {
      id: existing?.id || input.id || `rep_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: input.kind,
      title: input.title.trim() || (input.kind === 'review' ? '审稿意见' : '精读笔记总结'),
      contentMarkdown: input.contentMarkdown,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    if (existing) {
      const idx = file.reports.findIndex((r) => r.id === report.id);
      file.reports[idx] = report;
    } else {
      file.reports.unshift(report);
    }
    const saved = this.writeNotesFile(paperId, file);
    return { file: saved, report };
  }

  deleteReport(paperId: string, reportId: string): PaperNotesFile {
    const file = this.getNotesFile(paperId);
    file.reports = file.reports.filter((r) => r.id !== reportId);
    return this.writeNotesFile(paperId, file);
  }

  deletePaper(paperId: string): boolean {
    const dir = this.getPaperDir(paperId);
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  }

  listPapers(): PaperSummary[] {
    if (!fs.existsSync(this.papersDir)) return [];
    const entries = fs.readdirSync(this.papersDir, { withFileTypes: true });
    const summaries: PaperSummary[] = [];

    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const doc = this.getPaper(ent.name);
      if (!doc) continue;
      const notesFile = this.getNotesFile(ent.name);
      let blockCount = 0;
      let figureCount = 0;
      for (const sec of doc.sections) {
        blockCount += sec.blocks.length;
        for (const blk of sec.blocks) {
          if (blk.type === 'figure') figureCount += 1;
        }
      }
      const unansweredCount = notesFile.notes.filter(
        (n) => n.status !== 'answered' && (n.comment.trim().length > 0 || n.messages.some((m) => m.role === 'user')),
      ).length;
      summaries.push({
        paperId: doc.paperId,
        titleEn: doc.titleEn,
        titleZh: doc.titleZh || '',
        authors: doc.authors,
        venue: doc.venue,
        sourcePdfPath: doc.sourcePdfPath,
        importMode: doc.importMode,
        sectionCount: doc.sections.length,
        blockCount,
        figureCount,
        noteCount: notesFile.notes.length,
        unansweredCount,
        reportCount: notesFile.reports.length,
        createdAt: doc.createdAt,
        updatedAt: notesFile.updatedAt > doc.updatedAt ? notesFile.updatedAt : doc.updatedAt,
      });
    }

    summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return summaries;
  }

  getRevisions(paperId: string): { paperRev: number; notesRev: number } {
    const doc = this.getPaper(paperId);
    const notesFile = this.getNotesFile(paperId);
    return {
      paperRev: doc?.paperRev || 0,
      notesRev: notesFile.notesRev || 0,
    };
  }

  readFigureBase64(paperId: string, imageFile: string): { mimeType: string; base64: string } | null {
    const safeName = path.basename(imageFile);
    const fp = path.join(this.getFiguresDir(paperId), safeName);
    if (!fs.existsSync(fp)) return null;
    const ext = path.extname(safeName).toLowerCase();
    const mimeType =
      ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
    const base64 = fs.readFileSync(fp).toString('base64');
    return { mimeType, base64 };
  }

  exportPaperMarkdown(paperId: string, includeReplies = true): string {
    const doc = this.getPaper(paperId);
    if (!doc) throw new Error(`Paper not found: ${paperId}`);
    const notesFile = this.getNotesFile(paperId);
    const settings = this.getSettings();
    const tagMap = new Map(settings.tags.map((t) => [t.id, t]));

    const lines: string[] = [
      `# ${doc.titleEn}`,
      ...(doc.titleZh ? [`> ${doc.titleZh}`] : []),
      '',
      `- **Paper ID:** \`${doc.paperId}\``,
      `- **笔记总数:** ${notesFile.notes.length}`,
      `- **导出时间:** ${new Date().toLocaleString()}`,
      '',
    ];

    const grouped = new Map<string, NoteRecord[]>();
    const orderedNotes = [...notesFile.notes].reverse();
    for (const n of orderedNotes) {
      const list = grouped.get(n.tagId) || [];
      list.push(n);
      grouped.set(n.tagId, list);
    }

    for (const tag of settings.tags) {
      const list = grouped.get(tag.id);
      if (!list || !list.length) continue;
      lines.push(`## ${tag.label} (${list.length})`, '');
      list.forEach((n, idx) => {
        lines.push(`### ${idx + 1}. [${n.sectionLabel || '总体'}]`);
        if (n.highlights.length === 1) {
          lines.push(`> ${n.highlights[0].quote.replace(/\s+/g, ' ')}`, '');
        } else if (n.highlights.length > 1) {
          n.highlights.forEach((h, hIdx) => {
            lines.push(`- **关联引文 ${hIdx + 1}** (\`${h.sectionLabel || '正文'}\`):`);
            lines.push(`  > ${h.quote.replace(/\s+/g, ' ')}`);
          });
          lines.push('');
        }
        if (n.comment.trim()) {
          lines.push(`**笔记 / 疑问：** ${n.comment.trim()}`, '');
        }
        if (includeReplies && n.messages.length > 0) {
          lines.push('**问答记录：**');
          for (const msg of n.messages) {
            const who = msg.role === 'user' ? '用户追问' : 'Agent 回答';
            lines.push(`- **${who}：** ${msg.content}`);
          }
          lines.push('');
        }
      });
    }

    // Any notes using removed/unknown tags
    for (const [tagId, list] of grouped.entries()) {
      if (tagMap.has(tagId)) continue;
      lines.push(`## ${tagId} (${list.length})`, '');
      for (const n of list) {
        lines.push(`- [${n.sectionLabel}] ${n.comment}`);
      }
      lines.push('');
    }

    if (notesFile.reports.length > 0) {
      lines.push('---', '', '## 已保存的总结与审稿意见', '');
      for (const rep of notesFile.reports) {
        lines.push(`### ${rep.title} (${rep.kind === 'review' ? '审稿意见' : '精读笔记'})`, '', rep.contentMarkdown, '');
      }
    }

    return lines.join('\n');
  }
}

function sanitizeTags(tags: TagDef[]): TagDef[] {
  const seen = new Set<string>();
  const allowedColors = new Set(['red', 'green', 'amber', 'blue', 'purple', 'teal', 'pink', 'slate']);
  const out: TagDef[] = [];
  for (const t of tags) {
    const id = sanitizeId(t.id || t.label || `tag-${out.length + 1}`);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: String(t.label || id).trim().slice(0, 32),
      color: (allowedColors.has(t.color) ? t.color : 'blue') as TagDef['color'],
      description: t.description ? String(t.description).trim().slice(0, 120) : undefined,
    });
  }
  return out.length > 0 ? out : DEFAULT_TAGS;
}
