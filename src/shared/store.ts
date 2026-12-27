import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BuiltInCompileToolId,
  CustomCompileChain,
  CustomCompileStep,
  DEFAULT_SETTINGS,
  DEFAULT_TAGS,
  DeadlineConfig,
  EditHistoryEntry,
  EditHistoryFile,
  LocalSnapshotRecord,
  NoteRecord,
  PaperDocument,
  PaperNotesFile,
  PaperProposalsFile,
  PaperReviewAiJob,
  PaperReviewsFile,
  PaperSummary,
  ProjectGlossary,
  ProposalBatch,
  ReaderSettings,
  ReportRecord,
  ReviewDisposition,
  ReviewItem,
  ReviewRunRecord,
  SkillBindingsConfig,
  TagDef,
  ZhCacheFile,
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

export function hashNormalizedText(text: string): string {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha1').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

function tokenizeForOverlap(s: string): Set<string> {
  const tokens = new Set<string>();
  const lower = (s || '').toLowerCase();
  const asciiMatches = lower.match(/[a-z0-9]+/g) || [];
  for (const w of asciiMatches) tokens.add(w);
  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

function hasTokenOverlap(a: string, b: string, minOverlap = 0.15): boolean {
  const toksA = tokenizeForOverlap(a);
  const toksB = tokenizeForOverlap(b);
  if (toksA.size < 4 || toksB.size < 4) return true;
  let inter = 0;
  for (const t of toksA) {
    if (toksB.has(t)) inter++;
  }
  return inter / Math.min(toksA.size, toksB.size) >= minOverlap;
}

export function canonicalizePath(p: string): string {
  const resolved = path.resolve(p);
  try {
    return typeof fs.realpathSync.native === 'function'
      ? fs.realpathSync.native(resolved)
      : fs.realpathSync(resolved);
  } catch {
    const parent = path.dirname(resolved);
    if (parent !== resolved) {
      return path.join(canonicalizePath(parent), path.basename(resolved));
    }
    return resolved;
  }
}

export function isPathInsideDir(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(canonicalizePath(rootDir), canonicalizePath(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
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

const VALID_COMPILE_TOOLS = new Set<BuiltInCompileToolId>([
  'pdflatex',
  'xelatex',
  'lualatex',
  'bibtex',
  'biber',
  'latexmk',
  'shell',
]);

function sanitizeCustomCompileChains(raw: unknown): CustomCompileChain[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomCompileChain[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= 30) break;
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<CustomCompileChain>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!id || !name || seen.has(id) || !Array.isArray(obj.steps)) continue;
    const steps: CustomCompileStep[] = [];
    for (const s of obj.steps) {
      if (steps.length >= 20) break;
      if (!s || typeof s !== 'object') continue;
      const so = s as Partial<CustomCompileStep>;
      if (typeof so.tool !== 'string' || !VALID_COMPILE_TOOLS.has(so.tool as BuiltInCompileToolId)) continue;
      const tool = so.tool as BuiltInCompileToolId;
      const args = typeof so.args === 'string' ? so.args.trim() : undefined;
      const label = typeof so.label === 'string' ? so.label.trim() : undefined;
      if (tool === 'shell' && !args) continue;
      steps.push({
        tool,
        ...(args ? { args } : {}),
        ...(label ? { label } : {}),
      });
    }
    if (steps.length === 0) continue;
    seen.add(id);
    out.push({ id, name, steps });
  }
  return out;
}

export interface PaperRevisions {
  paperRev: number;
  notesRev: number;
  proposalsRev: number;
  historyRev: number;
  reviewsRev: number;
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

  getProposalsJsonPath(paperId: string): string {
    return path.join(this.getPaperDir(paperId), 'proposals.json');
  }

  getEditHistoryJsonPath(paperId: string): string {
    return path.join(this.getPaperDir(paperId), 'edit-history.json');
  }

  getReviewsJsonPath(paperId: string): string {
    return path.join(this.getPaperDir(paperId), 'reviews.json');
  }

  getZhByHashJsonPath(paperId: string): string {
    return path.join(this.getPaperDir(paperId), 'zh-by-hash.json');
  }

  getZhCacheDir(paperId: string): string {
    return path.join(this.getPaperDir(paperId), 'zh-cache');
  }

  getSnapshotsDir(paperId: string): string {
    return path.join(this.getPaperDir(paperId), 'snapshots');
  }

  getFiguresDir(paperId: string): string {
    return path.join(this.getPaperDir(paperId), 'figures');
  }

  getSettings(): ReaderSettings {
    const saved = readJsonSafe<Partial<ReaderSettings>>(this.settingsPath, {});
    const tags = Array.isArray(saved.tags) && saved.tags.length > 0 ? saved.tags : DEFAULT_TAGS;
    const engine =
      saved.translationEngine === 'external_api' || saved.translationEngine === 'agent_main'
        ? saved.translationEngine
        : 'agent_flash';
    const rawGlobalGlossary = saved.globalGlossary;
    const globalGlossary: ProjectGlossary = {
      rules: Array.isArray(rawGlobalGlossary?.rules) ? rawGlobalGlossary.rules : [],
      styleNotes: typeof rawGlobalGlossary?.styleNotes === 'string' ? rawGlobalGlossary.styleNotes : '',
    };
    const rawSkills = saved.skillBindings;
    const skillBindings: SkillBindingsConfig = {
      agentSkills: Array.isArray(rawSkills?.agentSkills)
        ? rawSkills.agentSkills.filter((s) => Boolean(s?.name && s?.skillMdPath))
        : [],
      externalSkills: Array.isArray(rawSkills?.externalSkills)
        ? rawSkills.externalSkills.filter((s) => Boolean(s?.name && s?.skillMdPath))
        : [],
    };
    return {
      tags,
      defaultViewMode:
        saved.defaultViewMode === 'zh' || saved.defaultViewMode === 'en' ? saved.defaultViewMode : 'bilingual',
      defaultBackgroundAsk: Boolean(saved.defaultBackgroundAsk),
      fontSizePx:
        typeof saved.fontSizePx === 'number' && saved.fontSizePx >= 12 && saved.fontSizePx <= 22
          ? saved.fontSizePx
          : DEFAULT_SETTINGS.fontSizePx,
      translationEngine: engine,
      reviewProfileId: saved.reviewProfileId ?? null,
      translationProfileId: saved.translationProfileId ?? null,
      customReviewTemplates: Array.isArray(saved.customReviewTemplates) ? saved.customReviewTemplates : [],
      customCompileChains: sanitizeCustomCompileChains(saved.customCompileChains),
      globalGlossary,
      skillBindings,
    };
  }

  saveSettings(partial: Partial<ReaderSettings>): ReaderSettings {
    const current = this.getSettings();
    const dedupeSkillRefs = (list: SkillBindingsConfig['agentSkills']) => {
      const out: SkillBindingsConfig['agentSkills'] = [];
      const seen = new Set<string>();
      for (const item of list || []) {
        const name = (item?.name || '').trim();
        const skillMdPath = (item?.skillMdPath || '').trim();
        if (!name || !skillMdPath) continue;
        const resolved = path.resolve(skillMdPath);
        const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ name, skillMdPath: resolved });
      }
      return out;
    };
    const nextGlobalGlossary: ProjectGlossary = partial.globalGlossary
      ? {
          rules: Array.isArray(partial.globalGlossary.rules) ? partial.globalGlossary.rules : [],
          styleNotes: typeof partial.globalGlossary.styleNotes === 'string' ? partial.globalGlossary.styleNotes : '',
        }
      : current.globalGlossary;
    const nextSkillBindings: SkillBindingsConfig = partial.skillBindings
      ? {
          agentSkills: dedupeSkillRefs(partial.skillBindings.agentSkills || []),
          externalSkills: dedupeSkillRefs(partial.skillBindings.externalSkills || []),
        }
      : current.skillBindings;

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
      translationEngine:
        partial.translationEngine === 'agent_flash' ||
        partial.translationEngine === 'external_api' ||
        partial.translationEngine === 'agent_main'
          ? partial.translationEngine
          : current.translationEngine,
      reviewProfileId: partial.reviewProfileId !== undefined ? partial.reviewProfileId : current.reviewProfileId,
      translationProfileId:
        partial.translationProfileId !== undefined ? partial.translationProfileId : current.translationProfileId,
      customReviewTemplates: Array.isArray(partial.customReviewTemplates)
        ? partial.customReviewTemplates
        : current.customReviewTemplates,
      customCompileChains: Array.isArray(partial.customCompileChains)
        ? sanitizeCustomCompileChains(partial.customCompileChains)
        : current.customCompileChains,
      globalGlossary: nextGlobalGlossary,
      skillBindings: nextSkillBindings,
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
    if (!doc.sourceType) doc.sourceType = doc.latex ? 'latex' : 'pdf';
    return doc;
  }

  /**
   * Persist a PaperDocument while preserving existing metadata (deadlines, glossary)
   * and recording any non-empty Chinese translations into the content-hash cache.
   */
  upsertPaper(
    input: Omit<PaperDocument, 'paperRev' | 'createdAt' | 'updatedAt'> &
      Partial<Pick<PaperDocument, 'paperRev' | 'createdAt' | 'updatedAt'>>,
  ): PaperDocument {
    const safeId = sanitizeId(input.paperId);
    const existing = this.getPaper(safeId);
    const now = new Date().toISOString();

    const doc: PaperDocument = {
      ...input,
      paperId: safeId,
      sourceType: input.sourceType || (input.latex ? 'latex' : existing?.sourceType || 'pdf'),
      deadlines: input.deadlines !== undefined ? input.deadlines : existing?.deadlines,
      glossary: input.glossary !== undefined ? input.glossary : existing?.glossary,
      skillBindings: input.skillBindings !== undefined ? input.skillBindings : existing?.skillBindings,
      compiledPageCount:
        input.compiledPageCount !== undefined ? input.compiledPageCount : existing?.compiledPageCount,
      paperRev: existing ? existing.paperRev + 1 : 1,
      createdAt: existing?.createdAt || input.createdAt || now,
      updatedAt: now,
    };

    // Stamp enHash on every block and update zh-by-hash cache
    const zhHashMap = this.getZhByHash(safeId);
    let hashDirty = false;
    for (const sec of doc.sections) {
      for (const blk of sec.blocks) {
        const textForHash = blk.type === 'figure' ? blk.captionEn || blk.en || '' : blk.en || '';
        const h = hashNormalizedText(textForHash);
        blk.enHash = h;
        const zhVal = blk.type === 'figure' ? blk.captionZh : blk.zh;
        if (zhVal && zhVal.trim()) {
          if (!blk.zhStale) {
            blk.zhForEnHash = h;
            if (zhHashMap[h] !== zhVal.trim()) {
              zhHashMap[h] = zhVal.trim();
              hashDirty = true;
            }
          }
        }
      }
    }

    atomicWriteJson(this.getPaperJsonPath(safeId), doc);
    if (hashDirty) {
      atomicWriteJson(this.getZhByHashJsonPath(safeId), zhHashMap);
    }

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

  /**
   * Merge newly parsed LaTeX document with previously persisted translations, deadlines, glossary,
   * reusing translations by blockId (if enHash matches) or by global content hash, and marking
   * modified blocks as zhStale=true while retaining old zh for side-by-side visibility.
   */
  mergeReparsedLatexPaper(paperId: string, fresh: Omit<PaperDocument, 'paperRev' | 'createdAt' | 'updatedAt'>): PaperDocument {
    const existing = this.getPaper(paperId);
    const zhByHash = this.getZhByHash(paperId);

    const oldBlockById = new Map<
      string,
      { enHash?: string; en?: string; zhForEnHash?: string; zhStale?: boolean; zh?: string; captionZh?: string }
    >();
    const oldSecZhById = new Map<string, string>();
    const oldSecZhByTitle = new Map<string, string>();

    if (existing) {
      for (const sec of existing.sections) {
        if (sec.titleZh) {
          oldSecZhById.set(sec.id, sec.titleZh);
          oldSecZhByTitle.set(sec.titleEn.trim().toLowerCase(), sec.titleZh);
        }
        for (const blk of sec.blocks) {
          const primaryEn = blk.type === 'figure' ? blk.captionEn || blk.en : blk.en;
          oldBlockById.set(blk.id, {
            enHash: blk.enHash || hashNormalizedText(primaryEn),
            en: primaryEn,
            zhForEnHash: blk.zhForEnHash,
            zhStale: blk.zhStale,
            zh: blk.zh,
            captionZh: blk.captionZh,
          });
        }
      }
    }

    const freshEnHashes = new Set<string>();
    for (const sec of fresh.sections) {
      for (const blk of sec.blocks) {
        const textForHash = blk.type === 'figure' ? blk.captionEn || blk.en || '' : blk.en || '';
        freshEnHashes.add(hashNormalizedText(textForHash));
      }
    }

    const mergedSections = fresh.sections.map((sec) => {
      const titleZh =
        sec.titleZh || oldSecZhById.get(sec.id) || oldSecZhByTitle.get(sec.titleEn.trim().toLowerCase()) || undefined;
      const blocks = sec.blocks.map((blk) => {
        const textForHash = blk.type === 'figure' ? blk.captionEn || blk.en || '' : blk.en || '';
        const newHash = hashNormalizedText(textForHash);
        const prev = oldBlockById.get(blk.id);
        const fromHash = zhByHash[newHash];

        if (blk.type === 'figure') {
          if (blk.captionZh) {
            return { ...blk, enHash: newHash, zhForEnHash: newHash, zhStale: false };
          }
          if (fromHash) {
            return { ...blk, captionZh: fromHash, enHash: newHash, zhForEnHash: newHash, zhStale: false };
          }
          if (prev?.captionZh) {
            const shiftedElsewhere = Boolean(prev.enHash && prev.enHash !== newHash && freshEnHashes.has(prev.enHash));
            const unrelated = Boolean(
              prev.en && textForHash && prev.enHash !== newHash && !hasTokenOverlap(prev.en, textForHash),
            );
            if (shiftedElsewhere || unrelated) {
              return { ...blk, enHash: newHash, zhStale: false };
            }
            const baseZhHash = prev.zhForEnHash || (prev.zhStale ? undefined : prev.enHash);
            const stale = !baseZhHash || baseZhHash !== newHash;
            return {
              ...blk,
              captionZh: prev.captionZh,
              enHash: newHash,
              zhForEnHash: stale ? baseZhHash : newHash,
              zhStale: stale,
            };
          }
          return { ...blk, enHash: newHash, zhStale: false };
        }

        if (blk.zh) {
          return { ...blk, enHash: newHash, zhForEnHash: newHash, zhStale: false };
        }
        if (fromHash) {
          return { ...blk, zh: fromHash, enHash: newHash, zhForEnHash: newHash, zhStale: false };
        }
        if (prev?.zh) {
          const shiftedElsewhere = Boolean(prev.enHash && prev.enHash !== newHash && freshEnHashes.has(prev.enHash));
          const unrelated = Boolean(
            prev.en && textForHash && prev.enHash !== newHash && !hasTokenOverlap(prev.en, textForHash),
          );
          if (shiftedElsewhere || unrelated) {
            return { ...blk, enHash: newHash, zhStale: false };
          }
          const baseZhHash = prev.zhForEnHash || (prev.zhStale ? undefined : prev.enHash);
          const stale = !baseZhHash || baseZhHash !== newHash;
          return {
            ...blk,
            zh: prev.zh,
            enHash: newHash,
            zhForEnHash: stale ? baseZhHash : newHash,
            zhStale: stale,
          };
        }
        return { ...blk, enHash: newHash, zhStale: false };
      });
      return { ...sec, titleZh, blocks };
    });

    const { zhCacheDirty } = this.healSectionsZhAlignment(mergedSections, zhByHash);
    if (zhCacheDirty) {
      atomicWriteJson(this.getZhByHashJsonPath(paperId), zhByHash);
    }

    return this.upsertPaper({
      ...fresh,
      titleZh: fresh.titleZh || existing?.titleZh,
      abstractZh: fresh.abstractZh || existing?.abstractZh,
      sections: mergedSections,
      deadlines: fresh.deadlines ?? existing?.deadlines,
      glossary: fresh.glossary ?? existing?.glossary,
      skillBindings: fresh.skillBindings ?? existing?.skillBindings,
      latex: fresh.latex
        ? {
            ...fresh.latex,
            compile: existing?.latex?.compile
              ? {
                  ...fresh.latex.compile,
                  ...existing.latex.compile,
                  lastPageCount:
                    fresh.latex.compile.lastPageCount ?? existing.latex.compile.lastPageCount ?? null,
                }
              : fresh.latex.compile,
          }
        : existing?.latex,
    });
  }

  private healSectionsZhAlignment(
    sections: PaperDocument['sections'],
    zhByHash: Record<string, string>,
  ): { changed: boolean; zhCacheDirty: boolean } {
    let changed = false;
    let zhCacheDirty = false;
    for (const sec of sections) {
      // Pass A: remove stale duplicated ghost ZH whose exact text already lives on a non-stale block in the same section
      const nonStaleZhSet = new Set(
        sec.blocks
          .filter((b) => b.type !== 'figure' && b.zh && !b.zhStale)
          .map((b) => b.zh!.trim()),
      );
      for (const b of sec.blocks) {
        if (b.type !== 'figure' && b.zhStale && b.zh && nonStaleZhSet.has(b.zh.trim())) {
          b.zh = undefined;
          b.zhStale = false;
          b.zhForEnHash = undefined;
          changed = true;
        }
      }

      // Pass B: split a crammed multi-paragraph blk.zh across consecutive paragraph blocks
      // Eligible following blocks: empty ZH, stale/shifted ZH, or already matching non-stale ZH (we trim b.zh while preserving nb.zh)
      for (let i = 0; i < sec.blocks.length; i++) {
        const b = sec.blocks[i];
        if (b.type !== 'paragraph' || !b.zh || (b.en || '').includes('\n\n')) continue;
        const zhParts = b.zh
          .trim()
          .split(/\r?\n[ \t]*\r?\n/)
          .map((p) => p.trim())
          .filter(Boolean);
        if (zhParts.length <= 1) continue;
        if (i + zhParts.length > sec.blocks.length) continue;
        let canSplit = true;
        for (let k = 1; k < zhParts.length; k++) {
          const nb = sec.blocks[i + k];
          if (nb.type !== 'paragraph') {
            canSplit = false;
            break;
          }
          const nbZh = (nb.zh || '').trim();
          const eligible = !nbZh || Boolean(nb.zhStale) || hasTokenOverlap(nbZh, zhParts[k], 0.45);
          if (!eligible) {
            canSplit = false;
            break;
          }
        }
        if (canSplit) {
          b.zh = zhParts[0];
          b.zhForEnHash = b.enHash;
          b.zhStale = false;
          if (b.enHash) {
            zhByHash[b.enHash] = zhParts[0];
            zhCacheDirty = true;
          }
          for (let k = 1; k < zhParts.length; k++) {
            const nb = sec.blocks[i + k];
            if (!(nb.zh || '').trim() || nb.zhStale) {
              nb.zh = zhParts[k];
              nb.zhForEnHash = nb.enHash;
              nb.zhStale = false;
              if (nb.enHash) {
                zhByHash[nb.enHash] = zhParts[k];
                zhCacheDirty = true;
              }
            }
          }
          changed = true;
          i += zhParts.length - 1;
        }
      }
    }

    // Pass C: rescue misassigned prose paragraph Chinese sitting on a `table` block
    for (const sec of sections) {
      for (const b of sec.blocks) {
        if (b.type !== 'table' || !b.zh || b.captionZh) continue;
        const zhTrim = b.zh.trim();
        const refMatch = /\\ref\{(tab:[^}]+)\}/.exec(zhTrim);
        const capLen = (b.captionEn || b.en || '').length;
        const isMisassignedProse = Boolean(refMatch) || zhTrim.length > Math.max(260, capLen * 2.2);
        if (!isMisassignedProse) continue;

        if (refMatch) {
          const refNeedle = `\\ref{${refMatch[1]}}`;
          let targetPara: PaperDocument['sections'][number]['blocks'][number] | null = null;
          for (const s2 of sections) {
            for (const p of s2.blocks) {
              if (p.type !== 'paragraph' || (p.zh && p.zh.trim())) continue;
              if ((p.en && p.en.includes(refNeedle)) || (p.rawTex && p.rawTex.includes(refNeedle))) {
                targetPara = p;
                break;
              }
            }
            if (targetPara) break;
          }
          if (targetPara) {
            targetPara.zh = zhTrim;
            targetPara.zhForEnHash = targetPara.enHash;
            targetPara.zhStale = false;
            if (targetPara.enHash) {
              zhByHash[targetPara.enHash] = zhTrim;
              zhCacheDirty = true;
            }
          }
        }

        if (b.enHash && zhByHash[b.enHash]?.trim() === zhTrim) {
          delete zhByHash[b.enHash];
          zhCacheDirty = true;
        }
        b.zh = undefined;
        b.zhStale = false;
        b.zhForEnHash = undefined;
        changed = true;
      }
    }

    return { changed, zhCacheDirty };
  }

  healPaperZhAlignment(paperId: string): PaperDocument | null {
    const doc = this.getPaper(paperId);
    if (!doc) return null;
    const zhByHash = this.getZhByHash(paperId);
    const { changed, zhCacheDirty } = this.healSectionsZhAlignment(doc.sections, zhByHash);
    if (zhCacheDirty) {
      atomicWriteJson(this.getZhByHashJsonPath(paperId), zhByHash);
    }
    if (changed) {
      doc.paperRev = (doc.paperRev || 1) + 1;
      doc.updatedAt = new Date().toISOString();
      atomicWriteJson(this.getPaperJsonPath(paperId), doc);
    }
    return doc;
  }

  updatePaperMetadata(
    paperId: string,
    patch: {
      deadlines?: DeadlineConfig;
      glossary?: ProjectGlossary;
      skillBindings?: SkillBindingsConfig;
      compiledPageCount?: number | null;
      compileConfig?: Partial<NonNullable<PaperDocument['latex']>['compile']>;
      venue?: string;
    },
  ): PaperDocument {
    const doc = this.getPaper(paperId);
    if (!doc) throw new Error(`Paper not found: ${paperId}`);
    if (patch.deadlines !== undefined) doc.deadlines = patch.deadlines;
    if (patch.glossary !== undefined) doc.glossary = patch.glossary;
    if (patch.skillBindings !== undefined) doc.skillBindings = patch.skillBindings;
    if (patch.compiledPageCount !== undefined) doc.compiledPageCount = patch.compiledPageCount;
    if (patch.venue !== undefined) doc.venue = patch.venue;
    if (patch.compileConfig && doc.latex) {
      doc.latex.compile = { ...doc.latex.compile, ...patch.compileConfig };
    }
    doc.paperRev = (doc.paperRev || 1) + 1;
    doc.updatedAt = new Date().toISOString();
    atomicWriteJson(this.getPaperJsonPath(paperId), doc);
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
    const zhHashMap = this.getZhByHash(paperId);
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
          const zh = patch.paragraphs[blk.id].trim();
          const h = blk.enHash || hashNormalizedText(blk.en);
          blk.zh = zh;
          blk.enHash = h;
          blk.zhForEnHash = h;
          blk.zhStale = false;
          if (zh) zhHashMap[h] = zh;
          updatedCount += 1;
        }
        if (patch.figureCaptions && typeof patch.figureCaptions[blk.id] === 'string') {
          const zh = patch.figureCaptions[blk.id].trim();
          const h = blk.enHash || hashNormalizedText(blk.captionEn || blk.en);
          blk.captionZh = zh;
          blk.enHash = h;
          blk.zhForEnHash = h;
          blk.zhStale = false;
          if (zh) zhHashMap[h] = zh;
          updatedCount += 1;
        }
      }
    }

    let totalTranslatable = 0;
    let translatedCount = 0;
    for (const sec of doc.sections) {
      for (const blk of sec.blocks) {
        if (blk.type === 'figure') {
          totalTranslatable += 1;
          if (blk.captionZh && blk.captionZh.trim() && !blk.zhStale) translatedCount += 1;
        } else if (blk.en && blk.en.trim()) {
          totalTranslatable += 1;
          if (blk.zh && blk.zh.trim() && !blk.zhStale) translatedCount += 1;
        }
      }
    }
    if (totalTranslatable > 0 && translatedCount === totalTranslatable) {
      doc.importMode = 'bilingual';
    }

    doc.paperRev = (doc.paperRev || 1) + 1;
    doc.updatedAt = new Date().toISOString();
    atomicWriteJson(this.getPaperJsonPath(paperId), doc);
    atomicWriteJson(this.getZhByHashJsonPath(paperId), zhHashMap);
    return { paper: doc, updatedCount };
  }

  // ---------- ZH Cache (per version ref + content hash) ----------

  getZhByHash(paperId: string): Record<string, string> {
    return readJsonSafe<Record<string, string>>(this.getZhByHashJsonPath(paperId), {});
  }

  private getZhCachePath(paperId: string, refId: string): string {
    const slug = sanitizeId(refId).slice(0, 32);
    const digest = crypto.createHash('sha1').update(refId, 'utf8').digest('hex').slice(0, 12);
    return path.join(this.getZhCacheDir(paperId), `${slug}_${digest}.json`);
  }

  saveZhCacheForRef(paperId: string, refId: string, doc: PaperDocument): ZhCacheFile {
    const byBlockId: Record<string, string> = {};
    const byEnHash: Record<string, string> = { ...this.getZhByHash(paperId) };
    const sectionTitles: Record<string, string> = {};

    for (const sec of doc.sections) {
      if (sec.titleZh) sectionTitles[sec.id] = sec.titleZh;
      for (const blk of sec.blocks) {
        const text = blk.type === 'figure' ? blk.captionEn || blk.en : blk.en;
        const zh = blk.type === 'figure' ? blk.captionZh : blk.zh;
        if (zh && zh.trim() && !blk.zhStale) {
          byBlockId[blk.id] = zh.trim();
          const h = blk.enHash || hashNormalizedText(text);
          byEnHash[h] = zh.trim();
        }
      }
    }

    const cache: ZhCacheFile = {
      refId,
      byBlockId,
      byEnHash,
      sectionTitles,
      titleZh: doc.titleZh,
      abstractZh: doc.abstractZh,
      savedAt: new Date().toISOString(),
    };
    const fp = this.getZhCachePath(paperId, refId);
    atomicWriteJson(fp, cache);
    atomicWriteJson(this.getZhByHashJsonPath(paperId), byEnHash);
    return cache;
  }

  getZhCacheForRef(paperId: string, refId: string): ZhCacheFile | null {
    const hashed = readJsonSafe<ZhCacheFile | null>(this.getZhCachePath(paperId, refId), null);
    if (hashed && hashed.refId === refId) return hashed;
    // Legacy filename fallback for caches written before hash-suffixed filenames
    const legacyPath = path.join(this.getZhCacheDir(paperId), `${sanitizeId(refId)}.json`);
    const legacy = readJsonSafe<ZhCacheFile | null>(legacyPath, null);
    if (legacy && legacy.refId === refId) return legacy;
    return null;
  }

  hasZhCacheForRef(paperId: string, refId: string): boolean {
    return this.getZhCacheForRef(paperId, refId) !== null;
  }

  applyZhCacheToDoc(paperId: string, refId: string | null, doc: PaperDocument): PaperDocument {
    const refCache = refId ? this.getZhCacheForRef(paperId, refId) : null;
    const globalHash = this.getZhByHash(paperId);
    const cloned: PaperDocument = JSON.parse(JSON.stringify(doc));
    if (refCache?.titleZh && !cloned.titleZh) cloned.titleZh = refCache.titleZh;
    if (refCache?.abstractZh && !cloned.abstractZh) cloned.abstractZh = refCache.abstractZh;

    for (const sec of cloned.sections) {
      if (!sec.titleZh && refCache?.sectionTitles[sec.id]) {
        sec.titleZh = refCache.sectionTitles[sec.id];
      }
      for (const blk of sec.blocks) {
        const text = blk.type === 'figure' ? blk.captionEn || blk.en : blk.en;
        const h = blk.enHash || hashNormalizedText(text);
        blk.enHash = h;
        const cachedZh = refCache?.byBlockId[blk.id] || refCache?.byEnHash[h] || globalHash[h];
        if (blk.type === 'figure') {
          if (!blk.captionZh && cachedZh) blk.captionZh = cachedZh;
        } else {
          if (!blk.zh && cachedZh) blk.zh = cachedZh;
        }
      }
    }
    return cloned;
  }

  // ---------- Local Snapshots (non-Git fallback) ----------

  saveLocalSnapshot(paperId: string, snap: LocalSnapshotRecord): LocalSnapshotRecord {
    const fp = path.join(this.getSnapshotsDir(paperId), `${sanitizeId(snap.id)}.json`);
    atomicWriteJson(fp, snap);
    this.saveZhCacheForRef(paperId, `snap:${snap.id}`, snap.document);
    return snap;
  }

  listLocalSnapshots(paperId: string): LocalSnapshotRecord[] {
    const dir = this.getSnapshotsDir(paperId);
    if (!fs.existsSync(dir)) return [];
    const entries = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    const out: LocalSnapshotRecord[] = [];
    for (const f of entries) {
      const rec = readJsonSafe<LocalSnapshotRecord | null>(path.join(dir, f), null);
      if (rec) out.push(rec);
    }
    out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return out;
  }

  getLocalSnapshot(paperId: string, snapId: string): LocalSnapshotRecord | null {
    const fp = path.join(this.getSnapshotsDir(paperId), `${sanitizeId(snapId)}.json`);
    return readJsonSafe<LocalSnapshotRecord | null>(fp, null);
  }

  // ---------- Notes & Reports ----------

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

  saveNotesBatch(paperId: string, notes: NoteRecord[]): PaperNotesFile {
    const doc = this.getPaper(paperId);
    if (!doc) throw new Error(`Paper not found: ${paperId}`);
    const file = this.getNotesFile(paperId);
    const now = new Date().toISOString();
    for (const note of notes) {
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
    }
    return this.writeNotesFile(paperId, file);
  }

  deleteNote(paperId: string, noteId: string): PaperNotesFile {
    const file = this.getNotesFile(paperId);
    file.notes = file.notes.filter((n) => n.id !== noteId);
    return this.writeNotesFile(paperId, file);
  }

  deleteNotes(paperId: string, noteIds: string[]): { file: PaperNotesFile; deletedIds: string[] } {
    const targetSet = new Set(noteIds.filter(Boolean));
    const file = this.getNotesFile(paperId);
    const deletedIds = file.notes.filter((n) => targetSet.has(n.id)).map((n) => n.id);
    if (deletedIds.length === 0) {
      return { file, deletedIds: [] };
    }
    file.notes = file.notes.filter((n) => !targetSet.has(n.id));
    return { file: this.writeNotesFile(paperId, file), deletedIds };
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
    input: { id?: string; kind: ReportRecord['kind']; title: string; contentMarkdown: string },
  ): { file: PaperNotesFile; report: ReportRecord } {
    const doc = this.getPaper(paperId);
    if (!doc) throw new Error(`Paper not found: ${paperId}`);
    const file = this.getNotesFile(paperId);
    const now = new Date().toISOString();
    const existing = input.id ? file.reports.find((r) => r.id === input.id) : undefined;
    const fallbackTitle =
      input.kind === 'review'
        ? '审稿意见'
        : input.kind === 'rebuttal'
          ? 'Rebuttal 回复稿'
          : input.kind === 'changelog'
            ? '版本变更摘要'
            : '精读笔记总结';
    const report: ReportRecord = {
      id: existing?.id || input.id || `rep_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: input.kind,
      title: input.title.trim() || fallbackTitle,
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

  // ---------- Proposals ----------

  getProposalsFile(paperId: string): PaperProposalsFile {
    const safeId = sanitizeId(paperId);
    const fallback: PaperProposalsFile = {
      paperId: safeId,
      proposalsRev: 1,
      batches: [],
      updatedAt: new Date().toISOString(),
    };
    const file = readJsonSafe<PaperProposalsFile>(this.getProposalsJsonPath(safeId), fallback);
    if (!Array.isArray(file.batches)) file.batches = [];
    if (typeof file.proposalsRev !== 'number') file.proposalsRev = 1;
    return file;
  }

  private writeProposalsFile(paperId: string, file: PaperProposalsFile): PaperProposalsFile {
    file.proposalsRev = (file.proposalsRev || 1) + 1;
    file.updatedAt = new Date().toISOString();
    atomicWriteJson(this.getProposalsJsonPath(paperId), file);
    return file;
  }

  saveProposalBatch(paperId: string, batch: ProposalBatch): PaperProposalsFile {
    const file = this.getProposalsFile(paperId);
    const idx = file.batches.findIndex((b) => b.id === batch.id);
    if (idx >= 0) {
      file.batches[idx] = batch;
    } else {
      file.batches.unshift(batch);
    }
    // If linked to a review item, mark review item as proposal_linked
    if (batch.reviewItemId) {
      const revFile = this.getReviewsFile(paperId);
      const item = revFile.items.find((i) => i.id === batch.reviewItemId);
      if (item) {
        if (!item.linkedProposalIds.includes(batch.id)) item.linkedProposalIds.push(batch.id);
        if (item.disposition === 'pending') item.disposition = 'proposal_linked';
        item.updatedAt = new Date().toISOString();
        this.writeReviewsFile(paperId, revFile);
      }
    }
    return this.writeProposalsFile(paperId, file);
  }

  selectProposalVariant(paperId: string, batchId: string, variantId: string): PaperProposalsFile {
    const file = this.getProposalsFile(paperId);
    const batch = file.batches.find((b) => b.id === batchId);
    if (!batch) throw new Error(`Proposal batch not found: ${batchId}`);
    if (!batch.variants.some((v) => v.id === variantId)) {
      throw new Error(`Variant not found: ${variantId}`);
    }
    batch.activeVariantId = variantId;
    batch.updatedAt = new Date().toISOString();
    return this.writeProposalsFile(paperId, file);
  }

  updateProposalHunkStatus(
    paperId: string,
    batchId: string,
    variantId: string,
    hunkId: string,
    status: 'pending' | 'accepted' | 'dismissed',
  ): PaperProposalsFile {
    const file = this.getProposalsFile(paperId);
    const batch = file.batches.find((b) => b.id === batchId);
    if (!batch) throw new Error(`Proposal batch not found: ${batchId}`);
    const variant = batch.variants.find((v) => v.id === variantId);
    if (!variant) throw new Error(`Variant not found: ${variantId}`);
    const hunk = variant.hunks.find((h) => h.id === hunkId);
    if (!hunk) throw new Error(`Hunk not found: ${hunkId}`);
    hunk.status = status;

    const allDone = variant.hunks.every((h) => h.status !== 'pending');
    const anyAccepted = variant.hunks.some((h) => h.status === 'accepted');
    if (allDone) {
      batch.status = anyAccepted ? 'resolved' : 'dismissed';
    } else {
      batch.status = 'open';
    }
    batch.updatedAt = new Date().toISOString();
    return this.writeProposalsFile(paperId, file);
  }

  dismissProposalBatch(paperId: string, batchId: string): PaperProposalsFile {
    const file = this.getProposalsFile(paperId);
    const batch = file.batches.find((b) => b.id === batchId);
    if (batch) {
      for (const v of batch.variants) {
        for (const h of v.hunks) {
          if (h.status === 'pending') h.status = 'dismissed';
        }
      }
      batch.status = 'dismissed';
      batch.updatedAt = new Date().toISOString();
    }
    return this.writeProposalsFile(paperId, file);
  }

  deleteProposalBatch(paperId: string, batchId: string): PaperProposalsFile {
    const file = this.getProposalsFile(paperId);
    file.batches = file.batches.filter((b) => b.id !== batchId);
    return this.writeProposalsFile(paperId, file);
  }

  // ---------- Persistent Edit / Undo History ----------

  getEditHistory(paperId: string): EditHistoryFile {
    const safeId = sanitizeId(paperId);
    const fallback: EditHistoryFile = {
      paperId: safeId,
      historyRev: 1,
      undoStack: [],
      redoStack: [],
      updatedAt: new Date().toISOString(),
    };
    const file = readJsonSafe<EditHistoryFile>(this.getEditHistoryJsonPath(safeId), fallback);
    if (!Array.isArray(file.undoStack)) file.undoStack = [];
    if (!Array.isArray(file.redoStack)) file.redoStack = [];
    if (typeof file.historyRev !== 'number') file.historyRev = 1;
    return file;
  }

  saveEditHistory(paperId: string, file: EditHistoryFile): EditHistoryFile {
    file.historyRev = (file.historyRev || 1) + 1;
    file.updatedAt = new Date().toISOString();
    if (file.undoStack.length > 100) {
      file.undoStack = file.undoStack.slice(-100);
    }
    if (file.redoStack.length > 100) {
      file.redoStack = file.redoStack.slice(-100);
    }
    atomicWriteJson(this.getEditHistoryJsonPath(paperId), file);
    return file;
  }

  pushEditHistoryEntry(paperId: string, entry: EditHistoryEntry): EditHistoryFile {
    const file = this.getEditHistory(paperId);
    file.undoStack.push(entry);
    file.redoStack = [];
    return this.saveEditHistory(paperId, file);
  }

  // ---------- External Reviews & PaperReview.ai ----------

  getReviewsFile(paperId: string): PaperReviewsFile {
    const safeId = sanitizeId(paperId);
    const fallback: PaperReviewsFile = {
      paperId: safeId,
      reviewsRev: 1,
      runs: [],
      items: [],
      paperReviewJobs: [],
      updatedAt: new Date().toISOString(),
    };
    const file = readJsonSafe<PaperReviewsFile>(this.getReviewsJsonPath(safeId), fallback);
    if (!Array.isArray(file.runs)) file.runs = [];
    if (!Array.isArray(file.items)) file.items = [];
    if (!Array.isArray(file.paperReviewJobs)) file.paperReviewJobs = [];
    if (typeof file.reviewsRev !== 'number') file.reviewsRev = 1;
    return file;
  }

  writeReviewsFile(paperId: string, file: PaperReviewsFile): PaperReviewsFile {
    file.reviewsRev = (file.reviewsRev || 1) + 1;
    file.updatedAt = new Date().toISOString();
    atomicWriteJson(this.getReviewsJsonPath(paperId), file);
    return file;
  }

  upsertReviewRun(paperId: string, run: ReviewRunRecord, newItems?: ReviewItem[]): PaperReviewsFile {
    const file = this.getReviewsFile(paperId);
    const idx = file.runs.findIndex((r) => r.id === run.id);
    if (idx >= 0) file.runs[idx] = run;
    else file.runs.unshift(run);
    if (Array.isArray(newItems) && newItems.length > 0) {
      file.items = [...newItems, ...file.items.filter((x) => x.runId !== run.id)];
    }
    return this.writeReviewsFile(paperId, file);
  }

  updateReviewItemDisposition(
    paperId: string,
    itemId: string,
    disposition: ReviewDisposition,
    dispositionNote?: string,
  ): PaperReviewsFile {
    const file = this.getReviewsFile(paperId);
    const item = file.items.find((i) => i.id === itemId);
    if (!item) throw new Error(`Review item not found: ${itemId}`);
    item.disposition = disposition;
    if (dispositionNote !== undefined) item.dispositionNote = dispositionNote;
    item.updatedAt = new Date().toISOString();
    return this.writeReviewsFile(paperId, file);
  }

  linkProposalToReviewItem(paperId: string, itemId: string, batchId: string): PaperReviewsFile | null {
    const file = this.getReviewsFile(paperId);
    const item = file.items.find((i) => i.id === itemId);
    if (!item) return null;
    if (!item.linkedProposalIds.includes(batchId)) {
      item.linkedProposalIds.push(batchId);
    }
    if (item.disposition === 'pending') {
      item.disposition = 'proposal_linked';
    }
    item.updatedAt = new Date().toISOString();
    return this.writeReviewsFile(paperId, file);
  }

  deleteReviewRun(paperId: string, runId: string): PaperReviewsFile {
    const file = this.getReviewsFile(paperId);
    file.runs = file.runs.filter((r) => r.id !== runId);
    file.items = file.items.filter((i) => i.runId !== runId);
    return this.writeReviewsFile(paperId, file);
  }

  upsertPaperReviewAiJob(paperId: string, job: PaperReviewAiJob): PaperReviewsFile {
    const file = this.getReviewsFile(paperId);
    const idx = file.paperReviewJobs.findIndex((j) => j.id === job.id);
    if (idx >= 0) file.paperReviewJobs[idx] = job;
    else file.paperReviewJobs.unshift(job);
    return this.writeReviewsFile(paperId, file);
  }

  // ---------- Library, Revisions & Figures ----------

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
      const proposalsFile = this.getProposalsFile(ent.name);
      const reviewsFile = this.getReviewsFile(ent.name);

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
      let pendingProposalCount = 0;
      for (const b of proposalsFile.batches) {
        if (b.status !== 'open') continue;
        const active = b.variants.find((v) => v.id === b.activeVariantId) || b.variants[0];
        if (active) {
          pendingProposalCount += active.hunks.filter((h) => h.status === 'pending').length;
        }
      }
      const pendingReviewCount = reviewsFile.items.filter((i) => i.disposition === 'pending').length;

      const latest = [doc.updatedAt, notesFile.updatedAt, proposalsFile.updatedAt, reviewsFile.updatedAt]
        .filter(Boolean)
        .sort()
        .pop() || doc.updatedAt;

      summaries.push({
        paperId: doc.paperId,
        sourceType: doc.sourceType || (doc.latex ? 'latex' : 'pdf'),
        titleEn: doc.titleEn,
        titleZh: doc.titleZh || '',
        authors: doc.authors,
        venue: doc.venue,
        sourcePdfPath: doc.sourcePdfPath,
        projectDir: doc.latex?.projectDir,
        importMode: doc.importMode,
        sectionCount: doc.sections.length,
        blockCount,
        figureCount,
        noteCount: notesFile.notes.length,
        unansweredCount,
        reportCount: notesFile.reports.length,
        pendingProposalCount,
        pendingReviewCount,
        compiledPageCount: doc.compiledPageCount ?? doc.latex?.compile?.lastPageCount ?? null,
        deadlines: doc.deadlines,
        createdAt: doc.createdAt,
        updatedAt: latest,
      });
    }

    summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return summaries;
  }

  getRevisions(paperId: string): PaperRevisions {
    const doc = this.getPaper(paperId);
    const notesFile = this.getNotesFile(paperId);
    const proposalsFile = this.getProposalsFile(paperId);
    const historyFile = this.getEditHistory(paperId);
    const reviewsFile = this.getReviewsFile(paperId);
    return {
      paperRev: doc?.paperRev || 0,
      notesRev: notesFile.notesRev || 0,
      proposalsRev: proposalsFile.proposalsRev || 0,
      historyRev: historyFile.historyRev || 0,
      reviewsRev: reviewsFile.reviewsRev || 0,
    };
  }

  readFigureBase64(paperId: string, imageFile: string): { mimeType: string; base64: string } | null {
    const safeName = path.basename(imageFile);
    const fp = path.join(this.getFiguresDir(paperId), safeName);
    if (!fs.existsSync(fp)) return null;
    const ext = path.extname(safeName).toLowerCase();
    const mimeType =
      ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.svg'
            ? 'image/svg+xml'
            : 'image/png';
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
      `- **类型:** ${doc.sourceType === 'latex' ? 'LaTeX 写作工程' : 'PDF 精读论文'}`,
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

    for (const [tagId, list] of grouped.entries()) {
      if (tagMap.has(tagId)) continue;
      lines.push(`## ${tagId} (${list.length})`, '');
      for (const n of list) {
        lines.push(`- [${n.sectionLabel}] ${n.comment}`);
      }
      lines.push('');
    }

    if (notesFile.reports.length > 0) {
      lines.push('---', '', '## 已保存的总结、审稿与 Rebuttal 报告', '');
      for (const rep of notesFile.reports) {
        lines.push(`### ${rep.title} (${rep.kind})`, '', rep.contentMarkdown, '');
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
