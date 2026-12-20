import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { PaperReaderStore, isPathInsideDir, sanitizeId } from '../shared/store.js';
import { PaperDocument } from '../shared/types.js';

const execFileAsync = promisify(execFile);

export interface PdfExtractSummary {
  paperId: string;
  titleEn: string;
  sectionCount: number;
  blockCount: number;
  figureCount: number;
  figures: string[];
  promptInjectionDetected: boolean;
  paperJsonPath: string;
}

export async function runPythonExtractor(scriptPath: string, args: string[]): Promise<string> {
  const candidates = process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
  let lastErr: unknown = null;

  for (const cmd of candidates) {
    try {
      const cmdArgs = cmd === 'py' ? ['-3', scriptPath, ...args] : [scriptPath, ...args];
      const { stdout } = await execFileAsync(cmd, cmdArgs, {
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      });
      return stdout;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `Failed to run Python PDF extractor (${scriptPath}): ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
  );
}

/**
 * Fast compiled PDF page counter: tries PyMuPDF via extract_pdf.py, with pure-Node PDF header fallback.
 */
export async function readPdfPageCount(pluginRoot: string, pdfPath: string): Promise<number | null> {
  const resolved = path.resolve(pdfPath);
  if (!fs.existsSync(resolved)) return null;

  const scriptPath = path.join(pluginRoot, 'scripts', 'extract_pdf.py');
  if (fs.existsSync(scriptPath)) {
    try {
      const stdout = await runPythonExtractor(scriptPath, ['--pdf', resolved, '--page-count']);
      const last = stdout.trim().split(/\r?\n/).pop() || '{}';
      const parsed = JSON.parse(last) as { pageCount?: number };
      if (typeof parsed.pageCount === 'number' && parsed.pageCount > 0) {
        return parsed.pageCount;
      }
    } catch {
      // Fallback to lightweight regex scan below
    }
  }

  try {
    const buf = fs.readFileSync(resolved);
    const latin = buf.toString('latin1');
    const counts = [...latin.matchAll(/\/Type\s*\/Pages\b[\s\S]{0,200}?\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
    if (counts.length > 0) return Math.max(...counts);
    const pages = latin.match(/\/Type\s*\/Page\b(?!s)/g);
    if (pages && pages.length > 0) return pages.length;
  } catch {
    // ignore
  }
  return null;
}

/**
 * Render page 1 of a local vector PDF figure (used inside LaTeX \includegraphics{...pdf})
 * into a cached PNG under the paper's figures directory, keyed by path + mtime.
 */
export async function readLatexFigureBase64(
  store: PaperReaderStore,
  pluginRoot: string,
  paper: PaperDocument,
  relPath: string,
): Promise<{ mimeType: string; base64: string } | null> {
  if (!paper.latex?.projectDir) return null;
  const projectRoot = path.resolve(paper.latex.projectDir);
  const fullPath = path.resolve(projectRoot, relPath);
  if (!isPathInsideDir(projectRoot, fullPath) || !fs.existsSync(fullPath)) return null;

  const ext = path.extname(fullPath).toLowerCase();
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.svg') {
    const mimeType =
      ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.svg'
            ? 'image/svg+xml'
            : 'image/png';
    return { mimeType, base64: fs.readFileSync(fullPath).toString('base64') };
  }

  if (ext === '.pdf') {
    const stat = fs.statSync(fullPath);
    const key = crypto
      .createHash('sha1')
      .update(`${fullPath}:${stat.mtimeMs}:${stat.size}`)
      .digest('hex')
      .slice(0, 16);
    const cachedPng = path.join(store.getFiguresDir(paper.paperId), `latex_pdf_${key}.png`);
    if (!fs.existsSync(cachedPng)) {
      const scriptPath = path.join(pluginRoot, 'scripts', 'extract_pdf.py');
      if (!fs.existsSync(scriptPath)) return null;
      await runPythonExtractor(scriptPath, ['--pdf', fullPath, '--render-pdf-fig', cachedPng]);
    }
    if (fs.existsSync(cachedPng)) {
      return { mimeType: 'image/png', base64: fs.readFileSync(cachedPng).toString('base64') };
    }
  }

  return null;
}

export async function importPdfFast(
  store: PaperReaderStore,
  pluginRoot: string,
  options: {
    pdfPath: string;
    paperId?: string;
    titleEn?: string;
    titleZh?: string;
  },
): Promise<{ paper: PaperDocument; summary: PdfExtractSummary }> {
  const resolvedPdf = path.resolve(options.pdfPath);
  if (!fs.existsSync(resolvedPdf)) {
    throw new Error(`PDF file not found: ${resolvedPdf}`);
  }

  const scriptPath = path.join(pluginRoot, 'scripts', 'extract_pdf.py');
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Extractor script not found: ${scriptPath}`);
  }

  const baseName = path.basename(resolvedPdf, path.extname(resolvedPdf));
  const paperId = sanitizeId(options.paperId || baseName);
  const outDir = store.getPaperDir(paperId);

  const cliArgs = ['--pdf', resolvedPdf, '--out-dir', outDir, '--paper-id', paperId];
  if (options.titleEn) {
    cliArgs.push('--title', options.titleEn);
  }

  const stdout = await runPythonExtractor(scriptPath, cliArgs);
  const lastLine = stdout.trim().split(/\r?\n/).pop() || '{}';
  const summary = JSON.parse(lastLine) as PdfExtractSummary;

  const extractedDoc = store.getPaper(paperId);
  if (!extractedDoc) {
    throw new Error(`Extractor did not produce paper.json at ${outDir}`);
  }

  const pageCount = await readPdfPageCount(pluginRoot, resolvedPdf);

  const finalDoc = store.upsertPaper({
    ...extractedDoc,
    sourceType: 'pdf',
    compiledPageCount: pageCount,
    titleZh: options.titleZh || extractedDoc.titleZh || '',
  });

  return { paper: finalDoc, summary };
}
