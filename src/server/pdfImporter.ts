import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { PaperReaderStore, sanitizeId } from '../shared/store.js';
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

async function runPythonExtractor(scriptPath: string, args: string[]): Promise<string> {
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

  // Ensure notes.json exists and optional titleZh is applied via upsertPaper
  const finalDoc = store.upsertPaper({
    ...extractedDoc,
    titleZh: options.titleZh || extractedDoc.titleZh || '',
  });

  return { paper: finalDoc, summary };
}
