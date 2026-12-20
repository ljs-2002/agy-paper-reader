import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  REVISED_TEX_PREAMBLE_MACROS,
  buildHighlightedLatexDiff,
  diffDocuments,
} from '../shared/diff.js';
import { PaperReaderStore, canonicalizePath, isPathInsideDir, sanitizeId } from '../shared/store.js';
import {
  DiffBlockPair,
  LocalSnapshotRecord,
  PaperDocument,
  VersionRef,
} from '../shared/types.js';
import {
  VirtualFileReader,
  createDiskFileReader,
  parseLatexProjectFromReader,
} from './latexParser.js';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    maxBuffer: 24 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

export async function getGitRoot(dir: string): Promise<string | null> {
  try {
    const out = await runGit(canonicalizePath(dir), ['rev-parse', '--show-toplevel']);
    return out.trim() ? canonicalizePath(out.trim()) : null;
  } catch {
    return null;
  }
}

function getProjectSubdirPosix(gitRoot: string, projectDir: string): string {
  const rel = path.relative(canonicalizePath(gitRoot), canonicalizePath(projectDir)).replace(/\\/g, '/');
  return rel === '.' ? '' : rel;
}

export async function isGitRepository(dir: string): Promise<boolean> {
  return Boolean(await getGitRoot(dir));
}

function createGitTreeFileReader(
  gitRoot: string,
  projectSubdirPosix: string,
  gitRef: string,
  fileMap: Map<string, string>,
): VirtualFileReader {
  const toProjectRel = (gitRel: string): string | null => {
    const clean = gitRel.replace(/\\/g, '/');
    if (!projectSubdirPosix) return clean;
    const prefix = `${projectSubdirPosix}/`;
    if (!clean.startsWith(prefix)) return null;
    return clean.slice(prefix.length);
  };

  const projFiles = new Map<string, string>();
  for (const [gitRel, content] of fileMap.entries()) {
    const pRel = toProjectRel(gitRel);
    if (pRel) projFiles.set(pRel, content);
  }

  return {
    exists(relPath: string): boolean {
      const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
      return projFiles.has(norm);
    },
    readText(relPath: string): string | null {
      const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
      return projFiles.has(norm) ? projFiles.get(norm)! : null;
    },
    listRelFiles(): string[] {
      return Array.from(projFiles.keys());
    },
  };
}

export class VersionManager {
  constructor(private readonly store: PaperReaderStore) {}

  async listVersions(paperId: string): Promise<{ isGitRepo: boolean; versions: VersionRef[] }> {
    const paper = this.store.getPaper(paperId);
    if (!paper) throw new Error(`Paper not found: ${paperId}`);

    const versions: VersionRef[] = [
      {
        id: 'working',
        kind: 'working',
        label: '当前工作区 (Current)',
        createdAt: paper.updatedAt,
        hasZhCache: true,
      },
    ];

    let isGit = false;
    if (paper.latex?.projectDir && fs.existsSync(paper.latex.projectDir)) {
      const gitRoot = await getGitRoot(paper.latex.projectDir);
      if (gitRoot) {
        isGit = true;
        const taggedHashes = new Map<string, string[]>();

        // 1. Git tags (pinned first)
        try {
          const tagRaw = await runGit(gitRoot, [
            'tag',
            '--sort=-creatordate',
            '--format=%(refname:short)%09%(objectname:short)%09%(creatordate:iso-strict)%09%(subject)',
          ]);
          for (const line of tagRaw.split(/\r?\n/)) {
            if (!line.trim()) continue;
            const [tagName, shortHash, dateIso, subject] = line.split('\t');
            if (!tagName) continue;
            let commitHash = shortHash;
            try {
              commitHash = (await runGit(gitRoot, ['rev-list', '-n', '1', tagName])).trim();
            } catch {
              // fallback
            }
            const refId = `git:${tagName}`;
            const hashRefId = `git:${commitHash}`;
            const hasCache =
              this.store.hasZhCacheForRef(paperId, refId) ||
              this.store.hasZhCacheForRef(paperId, hashRefId);

            versions.push({
              id: refId,
              kind: 'git_tag',
              label: `🏷 ${tagName}${subject ? ` · ${subject.slice(0, 36)}` : ''}`,
              ref: tagName,
              message: subject || '',
              createdAt: dateIso || '',
              hasZhCache: hasCache,
            });
            const arr = taggedHashes.get(commitHash) || [];
            arr.push(tagName);
            taggedHashes.set(commitHash, arr);
          }
        } catch {
          // no tags yet
        }

        // 2. Recent git commits (filtering to paper subdirectory if inside larger repo)
        try {
          const subRel = getProjectSubdirPosix(gitRoot, paper.latex.projectDir);
          const logArgs = [
            'log',
            '-n',
            '35',
            '--format=%H%x09%h%x09%cI%x09%s',
            ...(subRel ? ['--', subRel] : []),
          ];
          const logRaw = await runGit(gitRoot, logArgs);
          for (const line of logRaw.split(/\r?\n/)) {
            if (!line.trim()) continue;
            const [fullHash, shortHash, dateIso, subject] = line.split('\t');
            if (!fullHash) continue;
            const tagsOnCommit = taggedHashes.get(fullHash);
            const refId = `git:${fullHash}`;
            versions.push({
              id: refId,
              kind: 'git_commit',
              label: `${shortHash}${tagsOnCommit ? ` [${tagsOnCommit.join(', ')}]` : ''} · ${(subject || '').slice(0, 42)}`,
              ref: fullHash,
              message: subject || '',
              createdAt: dateIso || '',
              hasZhCache:
                this.store.hasZhCacheForRef(paperId, refId) ||
                Boolean(tagsOnCommit?.some((t) => this.store.hasZhCacheForRef(paperId, `git:${t}`))),
            });
          }
        } catch {
          // empty repo (no commits yet)
        }
      }
    }

    // 3. Local snapshots (non-Git directories or PDF papers)
    const snaps = this.store.listLocalSnapshots(paperId);
    for (const s of snaps) {
      versions.push({
        id: `snap:${s.id}`,
        kind: 'snapshot',
        label: `📌 ${s.tag}${s.message ? ` · ${s.message.slice(0, 36)}` : ''}`,
        ref: s.id,
        message: s.message,
        createdAt: s.createdAt,
        hasZhCache: true,
      });
    }

    return { isGitRepo: isGit, versions };
  }

  /**
   * Create a version checkpoint:
   * - In a Git LaTeX repo: stages ONLY the paper's .tex/.bib files, commits if dirty, creates git tag,
   *   and silently caches current Chinese translations under zh-cache/<commitHash>.json (zero repo pollution).
   * - In a non-Git dir or PDF paper: creates a self-contained local snapshot.
   */
  async createVersionTag(
    paperId: string,
    tagName: string,
    message?: string,
  ): Promise<{ version: VersionRef; mode: 'git' | 'snapshot'; committedFiles: string[] }> {
    let paper = this.store.getPaper(paperId);
    if (!paper) throw new Error(`Paper not found: ${paperId}`);

    const cleanTag = tagName
      .trim()
      .replace(/\s+/g, '-')
      .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff/]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!cleanTag) {
      throw new Error('版本号不能为空');
    }

    if (paper.latex?.projectDir && fs.existsSync(paper.latex.projectDir)) {
      // Refresh dependency graph & current blocks from disk before checkpointing
      try {
        const diskReader = createDiskFileReader(paper.latex.projectDir);
        const reparsed = parseLatexProjectFromReader(diskReader, {
          projectDir: paper.latex.projectDir,
          paperId,
          mainTexRelPath: paper.latex.mainTexRelPath,
          isGitRepo: paper.latex.isGitRepo,
          compiledPageCount: paper.compiledPageCount ?? null,
        });
        paper = this.store.mergeReparsedLatexPaper(paperId, reparsed.document);
      } catch {
        // proceed with persisted snapshot if disk reparse temporarily fails
      }

      const latexMeta = paper.latex;
      if (!latexMeta?.projectDir) {
        throw new Error('LaTeX 工程元数据缺失');
      }

      const gitRoot = await getGitRoot(latexMeta.projectDir);
      if (gitRoot) {
        // Validate tag format & ensure tag does not already exist BEFORE staging/committing
        try {
          await runGit(gitRoot, ['check-ref-format', `refs/tags/${cleanTag}`]);
        } catch {
          throw new Error(`无效的 Git 标签名 "${cleanTag}"，请换一个合法版本号`);
        }
        let tagExists = false;
        try {
          await runGit(gitRoot, ['rev-parse', '--verify', '--quiet', `refs/tags/${cleanTag}`]);
          tagExists = true;
        } catch {
          tagExists = false;
        }
        if (tagExists) {
          throw new Error(`Git 标签 "${cleanTag}" 已存在，请换一个版本号（例如 ${cleanTag}-2）`);
        }

        const canonGitRoot = canonicalizePath(gitRoot);
        const projectDir = canonicalizePath(latexMeta.projectDir);
        const targetFiles = Array.from(
          new Set([...(latexMeta.chapterFiles || []), ...(latexMeta.bibFiles || [])]),
        )
          .map((rel) => canonicalizePath(path.resolve(projectDir, rel)))
          .filter((abs) => isPathInsideDir(canonGitRoot, abs) && fs.existsSync(abs))
          .map((abs) => path.relative(canonGitRoot, abs).replace(/\\/g, '/'));

        const committedFiles: string[] = [];
        if (targetFiles.length > 0) {
          // Guard against clobbering user's partially staged hunks in Git index
          try {
            const porcelain = await runGit(gitRoot, ['status', '--porcelain', '--', ...targetFiles]);
            const partiallyStaged = porcelain
              .split(/\r?\n/)
              .filter((line) => line.length >= 3 && line[0] !== ' ' && line[0] !== '?' && line[1] !== ' ')
              .map((line) => line.slice(3).trim());
            if (partiallyStaged.length > 0) {
              throw new Error(
                `检测到以下文件在 Git 中同时存在已暂存(staged)与未暂存修改，为避免覆盖你的部分暂存状态已中止：${partiallyStaged.join(', ')}`,
              );
            }
          } catch (err) {
            if (err instanceof Error && err.message.includes('同时存在已暂存')) throw err;
          }

          await runGit(gitRoot, ['add', '--', ...targetFiles]);
          // Check whether staged paper files actually differ from HEAD (or HEAD doesn't exist yet)
          let hasHead = true;
          try {
            await runGit(gitRoot, ['rev-parse', '--verify', 'HEAD']);
          } catch {
            hasHead = false;
          }

          let needsCommit = !hasHead;
          if (hasHead) {
            try {
              const diffOut = await runGit(gitRoot, ['diff', '--cached', '--name-only', '--', ...targetFiles]);
              const changed = diffOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
              if (changed.length > 0) {
                needsCommit = true;
                committedFiles.push(...changed);
              }
            } catch {
              needsCommit = true;
            }
          } else {
            committedFiles.push(...targetFiles);
          }

          if (needsCommit) {
            const commitMsg = `[paper-reader] ${cleanTag}${message?.trim() ? `: ${message.trim()}` : ''}`;
            await runGit(gitRoot, ['commit', '-m', commitMsg, '--only', '--', ...targetFiles]);
          }
        }

        const headHash = (await runGit(gitRoot, ['rev-parse', 'HEAD'])).trim();
        await runGit(gitRoot, [
          'tag',
          '-a',
          cleanTag,
          '-m',
          message?.trim() || `Paper Reader checkpoint ${cleanTag}`,
          headHash,
        ]);

        // Silently cache Chinese translations for both tag name and commit hash (never touches git!)
        this.store.saveZhCacheForRef(paperId, `git:${headHash}`, paper);
        this.store.saveZhCacheForRef(paperId, `git:${cleanTag}`, paper);

        const version: VersionRef = {
          id: `git:${cleanTag}`,
          kind: 'git_tag',
          label: `🏷 ${cleanTag}${message?.trim() ? ` · ${message.trim().slice(0, 36)}` : ''}`,
          ref: cleanTag,
          message: message?.trim() || '',
          createdAt: new Date().toISOString(),
          hasZhCache: true,
        };
        return { version, mode: 'git', committedFiles };
      }
    }

    // Fallback: local snapshot (for non-Git directories or PDF papers)
    const files: Record<string, string> = {};
    if (paper.latex?.projectDir) {
      const reader = createDiskFileReader(paper.latex.projectDir);
      for (const rel of [...(paper.latex.chapterFiles || []), ...(paper.latex.bibFiles || [])]) {
        const txt = reader.readText(rel);
        if (txt !== null) files[rel] = txt;
      }
    }

    const snapId = `${sanitizeId(cleanTag)}_${Date.now().toString(36)}`;
    const snap: LocalSnapshotRecord = {
      id: snapId,
      tag: cleanTag,
      message: message?.trim() || undefined,
      createdAt: new Date().toISOString(),
      files,
      document: paper,
    };
    this.store.saveLocalSnapshot(paperId, snap);

    const version: VersionRef = {
      id: `snap:${snapId}`,
      kind: 'snapshot',
      label: `📌 ${cleanTag}${message?.trim() ? ` · ${message.trim().slice(0, 36)}` : ''}`,
      ref: snapId,
      message: message?.trim() || '',
      createdAt: snap.createdAt,
      hasZhCache: true,
    };
    return { version, mode: 'snapshot', committedFiles: Object.keys(files) };
  }

  async loadFilesAtVersion(paperId: string, refId: string): Promise<Map<string, string>> {
    const paper = this.store.getPaper(paperId);
    if (!paper) throw new Error(`Paper not found: ${paperId}`);
    const out = new Map<string, string>();

    if (refId === 'working') {
      if (paper.latex?.projectDir) {
        const reader = createDiskFileReader(paper.latex.projectDir);
        for (const rel of [...(paper.latex.chapterFiles || []), ...(paper.latex.bibFiles || [])]) {
          const txt = reader.readText(rel);
          if (txt !== null) out.set(rel, txt);
        }
      }
      return out;
    }

    if (refId.startsWith('snap:')) {
      const snap = this.store.getLocalSnapshot(paperId, refId.slice(5));
      if (!snap) throw new Error(`Snapshot not found: ${refId}`);
      for (const [k, v] of Object.entries(snap.files || {})) {
        out.set(k, v);
      }
      return out;
    }

    if (refId.startsWith('git:')) {
      if (!paper.latex?.projectDir) throw new Error('Git version requires a LaTeX project');
      const gitRef = refId.slice(4);
      const gitRoot = await getGitRoot(paper.latex.projectDir);
      if (!gitRoot) throw new Error('Not a Git repository');
      const subRel = getProjectSubdirPosix(gitRoot, paper.latex.projectDir);
      const prefix = subRel ? `${subRel}/` : '';

      const treeList = await runGit(gitRoot, [
        'ls-tree',
        '-r',
        '--name-only',
        gitRef,
        ...(subRel ? ['--', subRel] : []),
      ]);
      const texOrBib = treeList
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => /\.(tex|bib)$/i.test(s));

      for (const gitRel of texOrBib) {
        try {
          const content = await runGit(gitRoot, ['show', `${gitRef}:${gitRel}`]);
          const projRel = prefix && gitRel.startsWith(prefix) ? gitRel.slice(prefix.length) : gitRel;
          out.set(projRel, content);
        } catch {
          // skip unreadable tree object
        }
      }
      return out;
    }

    throw new Error(`Unsupported version ref: ${refId}`);
  }

  async loadDocumentAtVersion(paperId: string, refId: string): Promise<PaperDocument> {
    const paper = this.store.getPaper(paperId);
    if (!paper) throw new Error(`Paper not found: ${paperId}`);

    if (!refId || refId === 'working') {
      return paper;
    }

    if (refId.startsWith('snap:')) {
      const snap = this.store.getLocalSnapshot(paperId, refId.slice(5));
      if (!snap) throw new Error(`Snapshot not found: ${refId}`);
      return this.store.applyZhCacheToDoc(paperId, refId, snap.document);
    }

    if (refId.startsWith('git:')) {
      if (!paper.latex?.projectDir) {
        throw new Error('Git versions are only supported for LaTeX projects');
      }
      const gitRef = refId.slice(4);
      const gitRoot = await getGitRoot(paper.latex.projectDir);
      if (!gitRoot) throw new Error('Project is not inside a Git repository');
      const projectSubdirPosix = getProjectSubdirPosix(gitRoot, paper.latex.projectDir);

      const rawMap = await this.loadFilesAtVersion(paperId, refId);
      // Map back to git-root keys for helper
      const gitKeyMap = new Map<string, string>();
      for (const [projRel, content] of rawMap.entries()) {
        const gKey = projectSubdirPosix ? `${projectSubdirPosix}/${projRel}` : projRel;
        gitKeyMap.set(gKey, content);
      }

      const reader = createGitTreeFileReader(gitRoot, projectSubdirPosix, gitRef, gitKeyMap);
      const parsed = parseLatexProjectFromReader(reader, {
        projectDir: paper.latex.projectDir,
        paperId,
        mainTexRelPath: reader.exists(paper.latex.mainTexRelPath) ? paper.latex.mainTexRelPath : undefined,
        isGitRepo: true,
      });

      const doc: PaperDocument = {
        ...parsed.document,
        paperRev: 0,
        createdAt: paper.createdAt,
        updatedAt: paper.updatedAt,
      };

      // Resolve commit hash too so cache saved under either tag or hash hits cleanly
      let resolvedHashRef: string | null = refId;
      if (!this.store.hasZhCacheForRef(paperId, refId)) {
        try {
          const h = (await runGit(gitRoot, ['rev-list', '-n', '1', gitRef])).trim();
          if (h && this.store.hasZhCacheForRef(paperId, `git:${h}`)) {
            resolvedHashRef = `git:${h}`;
          }
        } catch {
          // ignore
        }
      }
      return this.store.applyZhCacheToDoc(paperId, resolvedHashRef, doc);
    }

    throw new Error(`Unsupported version ref: ${refId}`);
  }

  async compareVersions(
    paperId: string,
    baseRefId: string,
    targetRefId = 'working',
  ): Promise<{
    baseRefId: string;
    targetRefId: string;
    baseDoc: PaperDocument;
    targetDoc: PaperDocument;
    pairs: DiffBlockPair[];
    stats: { modified: number; added: number; removed: number; unchanged: number };
  }> {
    const [baseDoc, targetDoc] = await Promise.all([
      this.loadDocumentAtVersion(paperId, baseRefId),
      this.loadDocumentAtVersion(paperId, targetRefId),
    ]);

    const pairs = diffDocuments(baseDoc, targetDoc);
    const stats = { modified: 0, added: 0, removed: 0, unchanged: 0 };
    for (const p of pairs) {
      stats[p.status] += 1;
    }

    return { baseRefId, targetRefId, baseDoc, targetDoc, pairs, stats };
  }

  /**
   * Export a revised-manuscript highlight LaTeX folder (blue additions + red strikethrough deletions)
   * comparing baseRefId -> targetRefId.
   */
  async exportRevisedLatex(
    paperId: string,
    baseRefId: string,
    targetRefId = 'working',
  ): Promise<{ exportDir: string; mainTexPath: string; filesWritten: string[]; changedFiles: string[] }> {
    const paper = this.store.getPaper(paperId);
    if (!paper || !paper.latex?.projectDir) {
      throw new Error('标色修改稿导出仅支持 LaTeX 工程');
    }

    const [baseFiles, targetFiles] = await Promise.all([
      this.loadFilesAtVersion(paperId, baseRefId),
      this.loadFilesAtVersion(paperId, targetRefId),
    ]);

    const tagSlug = `${sanitizeId(baseRefId)}_vs_${sanitizeId(targetRefId)}`;
    const exportDir = path.join(paper.latex.projectDir, '.paper-reader-revised', tagSlug);
    fs.mkdirSync(exportDir, { recursive: true });

    const filesWritten: string[] = [];
    const changedFiles: string[] = [];
    const mainRel = paper.latex.mainTexRelPath;

    for (const [rel, targetContent] of targetFiles.entries()) {
      const dst = path.join(exportDir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });

      if (!rel.toLowerCase().endsWith('.tex')) {
        fs.writeFileSync(dst, targetContent, 'utf8');
        filesWritten.push(rel);
        continue;
      }

      const baseContent = baseFiles.get(rel);
      let outContent = targetContent;

      if (baseContent !== undefined && baseContent !== targetContent) {
        changedFiles.push(rel);
        outContent = buildRevisedFileContent(baseContent, targetContent, rel === mainRel);
      } else if (baseContent === undefined) {
        changedFiles.push(rel);
      }

      if (rel === mainRel) {
        outContent = injectRevisedMacrosIntoPreamble(outContent);
      }

      fs.writeFileSync(dst, outContent, 'utf8');
      filesWritten.push(rel);
    }

    return {
      exportDir,
      mainTexPath: path.join(exportDir, mainRel),
      filesWritten,
      changedFiles,
    };
  }
}

function injectRevisedMacrosIntoPreamble(mainTex: string): string {
  if (/\\(?:provide|new|renew)command\*?\{\\pradd\}/.test(mainTex)) return mainTex;
  const idx = mainTex.indexOf('\\begin{document}');
  if (idx < 0) return `${REVISED_TEX_PREAMBLE_MACROS}\n${mainTex}`;
  return `${mainTex.slice(0, idx)}\n${REVISED_TEX_PREAMBLE_MACROS}\n\n${mainTex.slice(idx)}`;
}

interface TexDiffSegment {
  kind: 'structural' | 'prose';
  text: string;
}

const PROTECTED_ENV_OPEN_RE =
  /^\s*\\begin\{(figure\*?|table\*?|equation\*?|align\*?|gather\*?|algorithm\*?|algorithm2e|tabular\*?)\}/;
const SINGLE_LINE_STRUCTURAL_RE =
  /^\s*\\(?:part|chapter|section|subsection|subsubsection|paragraph|input|include|subfile|begin\{|end\{|bibliography|bibliographystyle|printbibliography|maketitle|tableofcontents|appendix|clearpage|newpage|balance|IEEEpeerreviewmaketitle|label|vspace|hspace|centering|includegraphics|usepackage|documentclass)\b/;

function splitTexSegments(body: string): TexDiffSegment[] {
  const lines = body.split(/\r?\n/);
  const segs: TexDiffSegment[] = [];
  let proseBuf: string[] = [];
  let protectedEnv: string | null = null;
  let protectedBuf: string[] = [];

  const flushProse = () => {
    if (proseBuf.length > 0) {
      segs.push({ kind: 'prose', text: proseBuf.join('\n') });
      proseBuf = [];
    }
  };

  for (const line of lines) {
    if (protectedEnv) {
      protectedBuf.push(line);
      if (line.includes(`\\end{${protectedEnv}}`)) {
        segs.push({ kind: 'structural', text: protectedBuf.join('\n') });
        protectedBuf = [];
        protectedEnv = null;
      }
      continue;
    }

    const openMatch = PROTECTED_ENV_OPEN_RE.exec(line);
    if (openMatch) {
      flushProse();
      const envName = openMatch[1];
      if (line.includes(`\\end{${envName}}`)) {
        segs.push({ kind: 'structural', text: line });
      } else {
        protectedEnv = envName;
        protectedBuf = [line];
      }
      continue;
    }

    if (!line.trim() || SINGLE_LINE_STRUCTURAL_RE.test(line)) {
      flushProse();
      segs.push({ kind: 'structural', text: line });
      continue;
    }

    proseBuf.push(line);
  }

  flushProse();
  if (protectedBuf.length > 0) {
    segs.push({ kind: 'structural', text: protectedBuf.join('\n') });
  }
  return segs;
}

function buildRevisedFileContent(baseTex: string, targetTex: string, isMain: boolean): string {
  // Preserve preamble untouched in main.tex
  let prefix = '';
  let baseBody = baseTex;
  let targetBody = targetTex;
  let suffix = '';

  if (isMain) {
    const bStart = baseTex.indexOf('\\begin{document}');
    const tStart = targetTex.indexOf('\\begin{document}');
    const bEnd = baseTex.lastIndexOf('\\end{document}');
    const tEnd = targetTex.lastIndexOf('\\end{document}');
    if (bStart >= 0 && tStart >= 0) {
      const tBodyStart = tStart + '\\begin{document}'.length;
      const bBodyStart = bStart + '\\begin{document}'.length;
      prefix = targetTex.slice(0, tBodyStart);
      suffix = tEnd >= 0 ? targetTex.slice(tEnd) : '';
      baseBody = baseTex.slice(bBodyStart, bEnd >= 0 ? bEnd : baseTex.length);
      targetBody = targetTex.slice(tBodyStart, tEnd >= 0 ? tEnd : targetTex.length);
    }
  }

  const baseSegs = splitTexSegments(baseBody);
  const targetSegs = splitTexSegments(targetBody);
  const outLines: string[] = [];

  const emitGap = (bFrom: number, bTo: number, tFrom: number, tTo: number) => {
    const baseProse = baseSegs.slice(bFrom, bTo).filter((s) => s.kind === 'prose');
    let bpIdx = 0;
    for (let ti = tFrom; ti < tTo; ti++) {
      const tSeg = targetSegs[ti];
      if (tSeg.kind === 'structural') {
        outLines.push(tSeg.text);
        continue;
      }
      if (bpIdx < baseProse.length) {
        const bSeg = baseProse[bpIdx++];
        outLines.push(bSeg.text === tSeg.text ? tSeg.text : buildHighlightedLatexDiff(bSeg.text, tSeg.text));
      } else {
        outLines.push(`\\pradd{${tSeg.text.trim()}}`);
      }
    }
    while (bpIdx < baseProse.length) {
      outLines.push(`\\prdel{${baseProse[bpIdx++].text.trim()}}`);
    }
  };

  const m = baseSegs.length;
  const n = targetSegs.length;
  if (m * n <= 400_000) {
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (baseSegs[i].kind === targetSegs[j].kind && baseSegs[i].text === targetSegs[j].text) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }
    const anchors: Array<[number, number]> = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (baseSegs[i].kind === targetSegs[j].kind && baseSegs[i].text === targetSegs[j].text) {
        anchors.push([i, j]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        i++;
      } else {
        j++;
      }
    }
    let bCursor = 0;
    let tCursor = 0;
    for (const [bi, tj] of anchors) {
      emitGap(bCursor, bi, tCursor, tj);
      outLines.push(targetSegs[tj].text);
      bCursor = bi + 1;
      tCursor = tj + 1;
    }
    emitGap(bCursor, m, tCursor, n);
  } else {
    emitGap(0, m, 0, n);
  }

  return `${prefix}${outLines.join('\n')}${suffix}`;
}
