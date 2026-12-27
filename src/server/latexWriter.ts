import fs from 'node:fs';
import path from 'node:path';
import { PaperReaderStore, hashNormalizedText, isPathInsideDir } from '../shared/store.js';
import { EditHistoryEntry, EditUnitRecord, PaperDocument, isBlockTranslatable } from '../shared/types.js';
import { cleanLatexToReadable, createDiskFileReader, parseLatexProjectFromReader } from './latexParser.js';
import { readPdfPageCount } from './pdfImporter.js';

export interface LatexEditSpec {
  fileRelPath: string;
  blockId?: string;
  expectedBeforeRawTex: string;
  newRawTex: string;
  beforeZh?: string;
  afterZh?: string;
  insertedTex?: string;
  targetSectionId?: string;
  prefixContext?: string;
  suffixContext?: string;
  originalOffset?: number;
}

export interface ApplyLatexEditsResult {
  ok: boolean;
  conflict?: boolean;
  error?: string;
  paper?: PaperDocument;
  historyEntry?: EditHistoryEntry;
  historyRev?: number;
}

function writeFileAtomically(filePath: string, content: string): void {
  const tmpPath = `${filePath}.pr.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Fallback if Windows antivirus/IDE briefly locks target during rename
    fs.writeFileSync(filePath, content, 'utf8');
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
  }
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

function detectFileEol(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function findAllIndices(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const hits: number[] = [];
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx < 0) break;
    hits.push(idx);
    pos = idx + Math.max(1, needle.length);
  }
  return hits;
}

function replaceExactFragment(
  fileContent: string,
  expectedFragment: string,
  replacement: string,
  hint?: { rawOffset?: number; normOffset?: number; prefixContext?: string; suffixContext?: string },
):
  | { ok: true; nextContent: string; matchOffset: number; prefixContext: string; suffixContext: string }
  | { ok: false; reason: string } {
  const eol = detectFileEol(fileContent);
  const normFile = normalizeLineEndings(fileContent);
  const normExpected = normalizeLineEndings(expectedFragment);
  const normRepl = normalizeLineEndings(replacement);

  const normHint =
    typeof hint?.normOffset === 'number' && hint.normOffset >= 0
      ? hint.normOffset
      : typeof hint?.rawOffset === 'number' && hint.rawOffset >= 0
        ? normalizeLineEndings(fileContent.slice(0, Math.min(fileContent.length, hint.rawOffset))).length
        : undefined;

  let matchIndex = -1;

  if (normExpected.length === 0) {
    // Re-inserting into an empty span (e.g. undoing a deletion): anchor strictly by prefix+suffix context
    const pre = normalizeLineEndings(hint?.prefixContext || '');
    const suf = normalizeLineEndings(hint?.suffixContext || '');
    const joined = pre + suf;
    if (!joined) {
      return {
        ok: false,
        reason: '待替换片段为空且缺少上下文锚点，已中止写回以防错位。',
      };
    }
    const anchorHits = findAllIndices(normFile, joined).map((idx) => idx + pre.length);
    if (anchorHits.length === 0) {
      return {
        ok: false,
        reason: '无法在当前 .tex 文件中定位删除恢复锚点（文件可能已在外部被修改），已中止写回。',
      };
    }
    if (anchorHits.length === 1) {
      matchIndex = anchorHits[0];
    } else if (normHint !== undefined) {
      const sorted = [...anchorHits].sort((a, b) => Math.abs(a - normHint) - Math.abs(b - normHint));
      if (Math.abs(sorted[0] - normHint) <= 400) {
        matchIndex = sorted[0];
      } else {
        return {
          ok: false,
          reason: '删除恢复锚点在文件中存在多处匹配，已中止写回以防错位。',
        };
      }
    } else {
      return {
        ok: false,
        reason: '删除恢复锚点在文件中存在多处匹配且缺少偏移提示，已中止写回。',
      };
    }
  } else {
    // 1. Exact check at normalized span offset first
    if (normHint !== undefined && normFile.startsWith(normExpected, normHint)) {
      matchIndex = normHint;
    } else {
      const hits = findAllIndices(normFile, normExpected);
      if (hits.length === 0) {
        return {
          ok: false,
          reason: '目标源码片段在当前 .tex 文件中未找到（可能已在外部编辑器中被修改），已中止写回以防覆盖。',
        };
      }
      if (hits.length === 1) {
        matchIndex = hits[0];
      } else {
        // Disambiguate duplicate occurrences via prefix/suffix context or strict offset proximity
        const pre = normalizeLineEndings(hint?.prefixContext || '');
        const suf = normalizeLineEndings(hint?.suffixContext || '');
        const ctxHits =
          pre || suf
            ? hits.filter(
                (idx) =>
                  (!pre || normFile.slice(Math.max(0, idx - pre.length), idx) === pre) &&
                  (!suf || normFile.slice(idx + normExpected.length, idx + normExpected.length + suf.length) === suf),
              )
            : [];
        if (ctxHits.length === 1) {
          matchIndex = ctxHits[0];
        } else if (normHint !== undefined) {
          const pool = ctxHits.length > 0 ? ctxHits : hits;
          const sorted = [...pool].sort((a, b) => Math.abs(a - normHint) - Math.abs(b - normHint));
          if (Math.abs(sorted[0] - normHint) <= 400) {
            matchIndex = sorted[0];
          } else {
            return {
              ok: false,
              reason: '目标源码片段在文件中出现多处且偏移差距过大，已中止写回以防改错位置。',
            };
          }
        } else {
          return {
            ok: false,
            reason: '目标源码片段在文件中出现多处且缺少位置锚点，已中止写回以防改错位置。',
          };
        }
      }
    }
  }

  const prefixContext = normFile.slice(Math.max(0, matchIndex - 48), matchIndex);
  const suffixContext = normFile.slice(
    matchIndex + normExpected.length,
    Math.min(normFile.length, matchIndex + normExpected.length + 48),
  );
  const nextNorm = normFile.slice(0, matchIndex) + normRepl + normFile.slice(matchIndex + normExpected.length);
  const nextContent = eol === '\r\n' ? nextNorm.replace(/\n/g, '\r\n') : nextNorm;
  return { ok: true, nextContent, matchOffset: matchIndex, prefixContext, suffixContext };
}

export class LatexWorkspaceManager {
  private watchers = new Map<string, { watchers: fs.FSWatcher[]; dirsKey: string; debounceTimer?: NodeJS.Timeout }>();
  private suppressWatchUntil = new Map<string, number>();
  private projectLocks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: PaperReaderStore,
    private readonly pluginRoot: string,
  ) {}

  private async withProjectLock<T>(paperId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.projectLocks.get(paperId) || Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const chained = prev.then(() => gate);
    this.projectLocks.set(paperId, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.projectLocks.get(paperId) === chained) {
        this.projectLocks.delete(paperId);
      }
    }
  }

  suppressWatch(paperId: string, ms = 1200): void {
    this.suppressWatchUntil.set(paperId, Date.now() + ms);
  }

  async reparseLatexPaper(paperId: string): Promise<PaperDocument> {
    const existing = this.store.getPaper(paperId);
    if (!existing || !existing.latex?.projectDir) {
      throw new Error(`Paper ${paperId} is not a LaTeX project`);
    }
    const projectDir = existing.latex.projectDir;
    const reader = createDiskFileReader(projectDir);
    const pdfRel = existing.latex.compile?.outputPdfRelPath || existing.latex.mainTexRelPath.replace(/\.tex$/i, '.pdf');
    const pdfAbs = path.resolve(projectDir, pdfRel);
    const pageCount = fs.existsSync(pdfAbs) ? await readPdfPageCount(this.pluginRoot, pdfAbs) : existing.compiledPageCount ?? null;

    const parsed = parseLatexProjectFromReader(reader, {
      projectDir,
      paperId,
      mainTexRelPath: existing.latex.mainTexRelPath,
      isGitRepo: existing.latex.isGitRepo,
      compiledPageCount: pageCount,
    });

    const merged = this.store.mergeReparsedLatexPaper(paperId, parsed.document);
    if (this.watchers.has(paperId)) {
      this.ensureWatching(paperId);
    }
    return merged;
  }

  /**
   * Atomically apply one or more LaTeX edits, record them to persistent edit-history.json,
   * re-parse the project, and immediately sync any provided Chinese translations.
   */
  async applyLatexEdits(
    paperId: string,
    edits: LatexEditSpec[],
    meta: {
      summary: string;
      source: 'proposal' | 'manual';
      proposalBatchId?: string;
      proposalVariantId?: string;
      proposalHunkIds?: string[];
      hunkId?: string;
    },
    skipHistoryPush = false,
  ): Promise<ApplyLatexEditsResult> {
    return this.withProjectLock(paperId, () => this.applyLatexEditsLocked(paperId, edits, meta, skipHistoryPush));
  }

  private async applyLatexEditsLocked(
    paperId: string,
    edits: LatexEditSpec[],
    meta: {
      summary: string;
      source: 'proposal' | 'manual';
      proposalBatchId?: string;
      proposalVariantId?: string;
      proposalHunkIds?: string[];
      hunkId?: string;
    },
    skipHistoryPush = false,
  ): Promise<ApplyLatexEditsResult> {
    const paper = this.store.getPaper(paperId);
    if (!paper || !paper.latex?.projectDir) {
      return { ok: false, error: `Paper ${paperId} is not a LaTeX project` };
    }
    if (!edits.length) {
      return { ok: false, error: 'No edits provided' };
    }

    const projectRoot = path.resolve(paper.latex.projectDir);
    const beforeBlockIds = new Set<string>();
    const blockHintMap = new Map<string, { startOffset: number; zh?: string }>();
    for (const sec of paper.sections) {
      for (const blk of sec.blocks) {
        beforeBlockIds.add(blk.id);
        if (blk.sourceSpan) {
          blockHintMap.set(blk.id, {
            startOffset: blk.sourceSpan.startOffset,
            zh: blk.type === 'figure' ? blk.captionZh : blk.zh,
          });
        }
      }
    }

    // Stage all file modifications in memory first so multi-file edits are all-or-nothing
    const originalFiles = new Map<string, string>();
    const stagedFiles = new Map<string, string>();
    const historyUnits: EditUnitRecord[] = [];

    for (const ed of edits) {
      const fullPath = path.resolve(projectRoot, ed.fileRelPath);
      if (!isPathInsideDir(projectRoot, fullPath) || !fs.existsSync(fullPath)) {
        return { ok: false, error: `Target TeX file not found: ${ed.fileRelPath}` };
      }
      if (!originalFiles.has(fullPath)) {
        originalFiles.set(fullPath, fs.readFileSync(fullPath, 'utf8'));
      }
      const currentContent = stagedFiles.has(fullPath)
        ? stagedFiles.get(fullPath)!
        : originalFiles.get(fullPath)!;
      const hint = ed.blockId ? blockHintMap.get(ed.blockId) : undefined;
      const replaced = replaceExactFragment(
        currentContent,
        ed.expectedBeforeRawTex,
        ed.newRawTex,
        {
          rawOffset: ed.originalOffset === undefined ? hint?.startOffset : undefined,
          normOffset: ed.originalOffset,
          prefixContext: ed.prefixContext,
          suffixContext: ed.suffixContext,
        },
      );
      if (!replaced.ok) {
        return { ok: false, conflict: true, error: `${ed.fileRelPath}: ${replaced.reason}` };
      }
      stagedFiles.set(fullPath, replaced.nextContent);
      historyUnits.push({
        fileRelPath: ed.fileRelPath,
        blockId: ed.blockId,
        beforeRawTex: ed.expectedBeforeRawTex,
        afterRawTex: ed.newRawTex,
        beforeZh: ed.beforeZh !== undefined ? ed.beforeZh : hint?.zh,
        afterZh: ed.afterZh,
        prefixContext: replaced.prefixContext,
        suffixContext: replaced.suffixContext,
        originalOffset: replaced.matchOffset,
      });
    }

    // Write staged files atomically while suppressing file watcher bounce, with rollback on failure
    this.suppressWatch(paperId, 1500);
    const writtenPaths: string[] = [];
    try {
      for (const [fullPath, nextContent] of stagedFiles.entries()) {
        writeFileAtomically(fullPath, nextContent);
        writtenPaths.push(fullPath);
      }
    } catch (err) {
      for (const p of writtenPaths) {
        const orig = originalFiles.get(p);
        if (orig !== undefined) {
          try {
            writeFileAtomically(p, orig);
          } catch {
            // best-effort rollback
          }
        }
      }
      return {
        ok: false,
        error: `写入 .tex 文件失败（已尝试回滚）：${err instanceof Error ? err.message : String(err)}`,
      };
    }

    let updatedPaper = await this.reparseLatexPaper(paperId);

    // Apply synchronized Chinese translations immediately if provided
    const paraZhPatch: Record<string, string> = {};
    const figZhPatch: Record<string, string> = {};
    const claimedNewBlockIds = new Set<string>();
    for (let idx = 0; idx < historyUnits.length; idx++) {
      const unit = historyUnits[idx];
      const ed = edits[idx];
      const afterZh = typeof unit.afterZh === 'string' ? unit.afterZh.trim() : '';
      if (!afterZh) continue;

      if (ed?.insertedTex) {
        const candidateSections = ed.targetSectionId
          ? updatedPaper.sections.filter((s) => s.id === ed.targetSectionId)
          : updatedPaper.sections.filter((s) => s.sourceFile === ed.fileRelPath);
        const searchSections =
          candidateSections.length > 0
            ? candidateSections
            : updatedPaper.sections.filter((s) => s.sourceFile === ed.fileRelPath);
        const allSectionBlocks = searchSections.flatMap((s) => s.blocks);
        const sameFileBlocks = updatedPaper.sections
          .filter((s) => s.sourceFile === ed.fileRelPath)
          .flatMap((s) => s.blocks);
        const isFloatInsert = /^\\begin\{(?:table|figure)/i.test(ed.insertedTex.trim());

        const texParas = ed.insertedTex
          .trim()
          .split(/\r?\n[ \t]*\r?\n/)
          .map((p) => p.trim())
          .filter(Boolean);

        // 1. Match inserted paragraphs by enHash against ALL blocks in searchSections (then same-file) first,
        //    so inserting before an existing table/block never confuses shifted positional IDs.
        let matchedNewBlocks: typeof allSectionBlocks = [];
        if (texParas.length > 0) {
          const hashPool = allSectionBlocks.length > 0 ? allSectionBlocks : sameFileBlocks;
          const used = new Set<string>();
          for (const tp of texParas) {
            const targetHash = hashNormalizedText(cleanLatexToReadable(tp));
            const match = hashPool.find(
              (b) => !used.has(b.id) && !claimedNewBlockIds.has(b.id) && b.enHash === targetHash,
            );
            if (match) {
              used.add(match.id);
              matchedNewBlocks.push(match);
            }
          }
          // Try same-file fallback for any unmatched paragraphs if searchSections didn't cover everything
          if (matchedNewBlocks.length === 0 && sameFileBlocks.length > allSectionBlocks.length) {
            for (const tp of texParas) {
              const targetHash = hashNormalizedText(cleanLatexToReadable(tp));
              const match = sameFileBlocks.find(
                (b) => !used.has(b.id) && !claimedNewBlockIds.has(b.id) && b.enHash === targetHash,
              );
              if (match) {
                used.add(match.id);
                matchedNewBlocks.push(match);
              }
            }
          }
        }

        // 2. Fallback to newly appeared block IDs if hash matching found nothing
        if (matchedNewBlocks.length === 0) {
          matchedNewBlocks = allSectionBlocks.filter(
            (b) => !beforeBlockIds.has(b.id) && !claimedNewBlockIds.has(b.id),
          );
        }

        // 3. Guard: when inserting prose, never let a table/figure block steal prose Chinese
        const proseTargets = !isFloatInsert
          ? matchedNewBlocks.filter((b) => b.type === 'paragraph' || b.type === 'callout')
          : [];
        const translatableTargets = matchedNewBlocks.filter((b) => isBlockTranslatable(b));
        const targets =
          proseTargets.length > 0
            ? proseTargets
            : translatableTargets.length > 0
              ? translatableTargets
              : matchedNewBlocks;

        if (targets.length === 1) {
          const nb = targets[0];
          claimedNewBlockIds.add(nb.id);
          if (nb.type === 'figure') figZhPatch[nb.id] = afterZh;
          else paraZhPatch[nb.id] = afterZh;
        } else if (targets.length > 1) {
          const zhParts = afterZh
            .split(/\r?\n\s*\r?\n/)
            .map((p) => p.trim())
            .filter(Boolean);
          if (zhParts.length <= 1) {
            const nb = targets[0];
            claimedNewBlockIds.add(nb.id);
            if (nb.type === 'figure') figZhPatch[nb.id] = afterZh;
            else paraZhPatch[nb.id] = afterZh;
          } else {
            const pairCount = Math.min(zhParts.length, targets.length);
            for (let bi = 0; bi < pairCount; bi++) {
              const nb = targets[bi];
              claimedNewBlockIds.add(nb.id);
              const val =
                bi === pairCount - 1 && zhParts.length > targets.length
                  ? zhParts.slice(bi).join('\n\n')
                  : zhParts[bi];
              if (nb.type === 'figure') figZhPatch[nb.id] = val;
              else paraZhPatch[nb.id] = val;
            }
          }
        }
        continue;
      }

      if (unit.blockId) {
        const enTexParas = (ed?.newRawTex || '')
          .trim()
          .split(/\r?\n[ \t]*\r?\n/)
          .map((p) => p.trim())
          .filter(Boolean);
        const zhParas = afterZh
          .split(/\r?\n[ \t]*\r?\n/)
          .map((p) => p.trim())
          .filter(Boolean);

        if (enTexParas.length > 1 && zhParas.length > 1) {
          const preferredBlocks = updatedPaper.sections
            .flatMap((s) => s.blocks)
            .filter((b) => (b.sourceSpan?.fileRelPath || '') === ed.fileRelPath);
          const allBlocks = updatedPaper.sections.flatMap((s) => s.blocks);
          const pool = preferredBlocks.length > 0 ? preferredBlocks : allBlocks;
          const used = new Set<string>();
          const matchedBlocks: typeof pool = [];
          for (let pi = 0; pi < enTexParas.length; pi++) {
            const targetHash = hashNormalizedText(cleanLatexToReadable(enTexParas[pi]));
            const match = pool.find((b) => !used.has(b.id) && b.enHash === targetHash);
            if (match) {
              used.add(match.id);
              matchedBlocks.push(match);
            }
          }
          if (matchedBlocks.length > 0) {
            let targets = matchedBlocks;
            if (zhParas.length < matchedBlocks.length) {
              const proseOnly = matchedBlocks.filter(
                (b) => b.type === 'paragraph' || b.type === 'callout',
              );
              const untranslated = matchedBlocks.filter((b) =>
                b.type === 'figure' ? !b.captionZh?.trim() : !b.zh?.trim(),
              );
              if (proseOnly.length >= zhParas.length) {
                const untranslatedProse = proseOnly.filter((b) => !b.zh?.trim());
                targets = zhParas.length === untranslatedProse.length ? untranslatedProse : proseOnly;
              } else if (zhParas.length === untranslated.length) {
                targets = untranslated;
              }
            }
            const assignCount = Math.min(zhParas.length, targets.length);
            for (let pi = 0; pi < assignCount; pi++) {
              const target = targets[pi];
              if (target.type === 'figure') figZhPatch[target.id] = zhParas[pi];
              else paraZhPatch[target.id] = zhParas[pi];
            }
            continue;
          }
        }

        const blk = findBlockById(updatedPaper, unit.blockId);
        if (blk?.type === 'figure') {
          figZhPatch[unit.blockId] = afterZh;
        } else if (blk) {
          paraZhPatch[unit.blockId] = afterZh;
        }
      }
    }
    if (Object.keys(paraZhPatch).length > 0 || Object.keys(figZhPatch).length > 0) {
      updatedPaper = this.store.updateTranslations(paperId, {
        paragraphs: Object.keys(paraZhPatch).length > 0 ? paraZhPatch : undefined,
        figureCaptions: Object.keys(figZhPatch).length > 0 ? figZhPatch : undefined,
      }).paper;
    }

    let historyEntry: EditHistoryEntry | undefined;
    let historyRev = this.store.getEditHistory(paperId).historyRev;
    if (!skipHistoryPush) {
      historyEntry = {
        id: `edit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        summary: meta.summary,
        source: meta.source,
        proposalBatchId: meta.proposalBatchId,
        proposalVariantId: meta.proposalVariantId,
        proposalHunkIds: meta.proposalHunkIds,
        hunkId: meta.hunkId,
        edits: historyUnits,
      };
      const savedHist = this.store.pushEditHistoryEntry(paperId, historyEntry);
      historyRev = savedHist.historyRev;
    }

    return { ok: true, paper: updatedPaper, historyEntry, historyRev };
  }

  async undoLastEdit(paperId: string): Promise<ApplyLatexEditsResult> {
    return this.withProjectLock(paperId, async () => {
      const hist = this.store.getEditHistory(paperId);
      if (hist.undoStack.length === 0) {
        return { ok: false, error: '当前没有可撤销的写回记录' };
      }
      const entry = hist.undoStack[hist.undoStack.length - 1];
      // Reverse order of units when undoing
      const reverseEdits: LatexEditSpec[] = [...entry.edits].reverse().map((u) => ({
        fileRelPath: u.fileRelPath,
        blockId: u.blockId,
        expectedBeforeRawTex: u.afterRawTex,
        newRawTex: u.beforeRawTex,
        beforeZh: u.afterZh,
        afterZh: u.beforeZh,
        prefixContext: u.prefixContext,
        suffixContext: u.suffixContext,
        originalOffset: u.originalOffset,
      }));

      const applied = await this.applyLatexEditsLocked(
        paperId,
        reverseEdits,
        { summary: `撤销: ${entry.summary}`, source: entry.source },
        true,
      );
      if (!applied.ok) return applied;

      hist.undoStack.pop();
      hist.redoStack.push(entry);
      const savedHist = this.store.saveEditHistory(paperId, hist);

      // Revert ONLY the exact proposal hunks inside the exact variant touched by this edit
      if (entry.proposalBatchId) {
        const propFile = this.store.getProposalsFile(paperId);
        const batch = propFile.batches.find((b) => b.id === entry.proposalBatchId);
        if (batch) {
          const variant =
            (entry.proposalVariantId ? batch.variants.find((v) => v.id === entry.proposalVariantId) : undefined) ||
            batch.variants.find((v) => v.id === batch.activeVariantId) ||
            batch.variants[0];
          if (variant) {
            const targetHunkIds =
              entry.proposalHunkIds && entry.proposalHunkIds.length > 0
                ? new Set(entry.proposalHunkIds)
                : entry.hunkId
                  ? new Set([entry.hunkId])
                  : null;
            for (const h of variant.hunks) {
              if (!targetHunkIds || targetHunkIds.has(h.id)) {
                if (h.status === 'accepted') h.status = 'pending';
              }
            }
            batch.status = 'open';
            this.store.saveProposalBatch(paperId, batch);
          }
        }
      }

      return { ok: true, paper: applied.paper, historyEntry: entry, historyRev: savedHist.historyRev };
    });
  }

  async redoLastEdit(paperId: string): Promise<ApplyLatexEditsResult> {
    return this.withProjectLock(paperId, async () => {
      const hist = this.store.getEditHistory(paperId);
      if (hist.redoStack.length === 0) {
        return { ok: false, error: '当前没有可重做的记录' };
      }
      const entry = hist.redoStack[hist.redoStack.length - 1];
      const forwardEdits: LatexEditSpec[] = entry.edits.map((u) => ({
        fileRelPath: u.fileRelPath,
        blockId: u.blockId,
        expectedBeforeRawTex: u.beforeRawTex,
        newRawTex: u.afterRawTex,
        beforeZh: u.beforeZh,
        afterZh: u.afterZh,
        prefixContext: u.prefixContext,
        suffixContext: u.suffixContext,
        originalOffset: u.originalOffset,
      }));

      const applied = await this.applyLatexEditsLocked(
        paperId,
        forwardEdits,
        { summary: `重做: ${entry.summary}`, source: entry.source },
        true,
      );
      if (!applied.ok) return applied;

      hist.redoStack.pop();
      hist.undoStack.push(entry);
      const savedHist = this.store.saveEditHistory(paperId, hist);

      // Symmetrically re-mark the exact proposal hunks as accepted
      if (entry.proposalBatchId) {
        const propFile = this.store.getProposalsFile(paperId);
        const batch = propFile.batches.find((b) => b.id === entry.proposalBatchId);
        if (batch) {
          const variant =
            (entry.proposalVariantId ? batch.variants.find((v) => v.id === entry.proposalVariantId) : undefined) ||
            batch.variants.find((v) => v.id === batch.activeVariantId) ||
            batch.variants[0];
          if (variant) {
            const targetHunkIds =
              entry.proposalHunkIds && entry.proposalHunkIds.length > 0
                ? new Set(entry.proposalHunkIds)
                : entry.hunkId
                  ? new Set([entry.hunkId])
                  : null;
            for (const h of variant.hunks) {
              if (!targetHunkIds || targetHunkIds.has(h.id)) {
                if (h.status === 'pending') h.status = 'accepted';
              }
            }
            const allDone = variant.hunks.every((h) => h.status !== 'pending');
            if (allDone) {
              batch.status = variant.hunks.some((h) => h.status === 'accepted') ? 'resolved' : 'dismissed';
            }
            this.store.saveProposalBatch(paperId, batch);
          }
        }
      }

      return { ok: true, paper: applied.paper, historyEntry: entry, historyRev: savedHist.historyRev };
    });
  }

  /**
   * Ensure live fs.watch monitoring is active for the given LaTeX project's directories.
   * Automatically refreshes watched directories if newly included chapter folders appear.
   */
  ensureWatching(paperId: string): void {
    const paper = this.store.getPaper(paperId);
    if (!paper || !paper.latex?.projectDir) return;

    const projectRoot = path.resolve(paper.latex.projectDir);
    if (!fs.existsSync(projectRoot)) return;

    const dirs = new Set<string>([projectRoot]);
    for (const rel of [...(paper.latex.chapterFiles || []), ...(paper.latex.bibFiles || [])]) {
      const d = path.dirname(path.resolve(projectRoot, rel));
      if (isPathInsideDir(projectRoot, d) && fs.existsSync(d)) dirs.add(d);
    }

    const dirsKey = Array.from(dirs).sort().join('\n');
    const prev = this.watchers.get(paperId);
    if (prev && prev.dirsKey === dirsKey) return;
    if (prev) this.stopWatching(paperId);

    const entry: { watchers: fs.FSWatcher[]; dirsKey: string; debounceTimer?: NodeJS.Timeout } = {
      watchers: [],
      dirsKey,
    };
    const triggerReload = (filename?: string | Buffer | null) => {
      const nameStr = filename ? String(filename) : '';
      if (nameStr && !/\.(tex|bib|pdf)$/i.test(nameStr)) return;
      if (nameStr.includes('.pr.') && nameStr.endsWith('.tmp')) return;
      const suppressUntil = this.suppressWatchUntil.get(paperId) || 0;
      if (Date.now() < suppressUntil) return;

      if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
      entry.debounceTimer = setTimeout(() => {
        this.reparseLatexPaper(paperId).catch(() => {
          // ignore transient mid-save read errors
        });
      }, 400);
    };

    for (const dir of dirs) {
      try {
        const w = fs.watch(dir, { persistent: false }, (_eventType, filename) => {
          triggerReload(filename);
        });
        w.on('error', () => {
          // ignore watch errors
        });
        entry.watchers.push(w);
      } catch {
        // ignore unwatcheable subdir
      }
    }

    this.watchers.set(paperId, entry);
  }

  stopWatching(paperId: string): void {
    const entry = this.watchers.get(paperId);
    if (!entry) return;
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
    for (const w of entry.watchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    this.watchers.delete(paperId);
  }

  stopAllWatchers(): void {
    for (const pid of Array.from(this.watchers.keys())) {
      this.stopWatching(pid);
    }
  }
}

function findBlockById(doc: PaperDocument, blockId: string) {
  for (const sec of doc.sections) {
    for (const blk of sec.blocks) {
      if (blk.id === blockId) return blk;
    }
  }
  return null;
}
