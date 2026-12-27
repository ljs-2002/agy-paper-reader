import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hashNormalizedText, isPathInsideDir, sanitizeId } from '../shared/store.js';
import {
  BibEntry,
  CcsConcept,
  CompileRecipeId,
  ContentBlock,
  PaperDocument,
  Section,
} from '../shared/types.js';

export interface VirtualFileReader {
  exists(relPath: string): boolean;
  readText(relPath: string): string | null;
  listRelFiles(): string[];
}

export function createDiskFileReader(projectDir: string): VirtualFileReader {
  const root = path.resolve(projectDir);
  return {
    exists(relPath: string): boolean {
      const full = path.resolve(root, relPath);
      if (!isPathInsideDir(root, full)) return false;
      return fs.existsSync(full) && fs.statSync(full).isFile();
    },
    readText(relPath: string): string | null {
      const full = path.resolve(root, relPath);
      if (!isPathInsideDir(root, full)) return null;
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
      return fs.readFileSync(full, 'utf8');
    },
    listRelFiles(): string[] {
      const out: string[] = [];
      const walk = (dir: string, depth: number) => {
        if (depth > 5) return;
        let entries: fs.Dirent[] = [];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const ent of entries) {
          if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) {
            walk(full, depth + 1);
          } else {
            out.push(path.relative(root, full).replace(/\\/g, '/'));
          }
        }
      };
      walk(root, 0);
      return out;
    },
  };
}

/**
 * Strip unescaped LaTeX comments (%...) while preserving character indices for offset mapping
 * when `preserveOffsets` is true, or removing comment text completely otherwise.
 */
export function stripLatexComments(src: string, preserveOffsets = false): string {
  const chars = src.split('');
  let i = 0;
  let inComment = false;
  while (i < chars.length) {
    const ch = chars[i];
    if (inComment) {
      if (ch === '\n') {
        inComment = false;
      } else if (preserveOffsets) {
        chars[i] = ' ';
      } else {
        chars[i] = '';
      }
      i++;
      continue;
    }
    if (ch === '%') {
      // Count preceding backslashes
      let bs = 0;
      for (let k = i - 1; k >= 0 && src[k] === '\\'; k--) bs++;
      if (bs % 2 === 0) {
        inComment = true;
        chars[i] = preserveOffsets ? ' ' : '';
      }
    }
    i++;
  }
  return chars.join('');
}

/**
 * Extract brace-balanced argument starting at `openBraceIdx` (where src[openBraceIdx] === '{').
 * Returns `{ content, endIdx }` where `endIdx` is index right after matching `}`.
 */
export function extractBracedArg(src: string, openBraceIdx: number): { content: string; endIdx: number } | null {
  if (src[openBraceIdx] !== '{') return null;
  let depth = 0;
  for (let i = openBraceIdx; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') {
      i++; // skip escaped char
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return {
          content: src.slice(openBraceIdx + 1, i),
          endIdx: i + 1,
        };
      }
    }
  }
  return null;
}

function skipOptionalBracket(src: string, idx: number): number {
  let i = idx;
  while (i < src.length && /\s/.test(src[i])) i++;
  if (src[i] !== '[') return i;
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '\\') {
      i++;
      continue;
    }
    if (src[i] === '[') depth++;
    else if (src[i] === ']') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return i;
}

function extractCommandArg(src: string, cmdName: string): string | null {
  const calls = extractAllCommandCalls(src, cmdName);
  return calls.length > 0 ? calls[0].arg : null;
}

function extractAllCommandCalls(src: string, cmdName: string): Array<{ opt?: string; arg: string }> {
  const results: Array<{ opt?: string; arg: string }> = [];
  const re = new RegExp(`\\\\${cmdName}\\*?(?![A-Za-z@])`, 'g');
  let m: RegExpExecArray | null;
  let guard = 0;
  while (guard++ < 200 && (m = re.exec(src)) !== null) {
    let pos = m.index + m[0].length;
    while (pos < src.length && /\s/.test(src[pos])) pos++;
    let opt: string | undefined;
    if (src[pos] === '[') {
      const optEnd = skipOptionalBracket(src, pos);
      if (optEnd > pos + 1 && src[optEnd - 1] === ']') {
        opt = src.slice(pos + 1, optEnd - 1).trim();
        pos = optEnd;
        while (pos < src.length && /\s/.test(src[pos])) pos++;
      } else {
        re.lastIndex = Math.max(re.lastIndex, m.index + 1);
        continue;
      }
    }
    if (src[pos] !== '{') {
      re.lastIndex = Math.max(re.lastIndex, pos);
      continue;
    }
    const arg = extractBracedArg(src, pos);
    if (!arg) {
      re.lastIndex = Math.max(re.lastIndex, pos + 1);
      continue;
    }
    results.push({ opt, arg: arg.content });
    re.lastIndex = Math.max(re.lastIndex, arg.endIdx);
  }
  return results;
}

function stripCommandCall(src: string, cmdName: string): string {
  const re = new RegExp(`\\\\${cmdName}\\*?(?![A-Za-z@])`, 'g');
  let out = src;
  let guard = 0;
  while (guard++ < 80) {
    re.lastIndex = 0;
    const m = re.exec(out);
    if (!m) break;
    let pos = m.index + m[0].length;
    while (pos < out.length && /\s/.test(out[pos])) pos++;
    if (out[pos] === '[') {
      const optEnd = skipOptionalBracket(out, pos);
      if (optEnd > pos) {
        pos = optEnd;
        while (pos < out.length && /\s/.test(out[pos])) pos++;
      }
    }
    if (out[pos] === '{') {
      const arg = extractBracedArg(out, pos);
      if (arg) {
        out = out.slice(0, m.index) + ' ' + out.slice(arg.endIdx);
        continue;
      }
    }
    // Avoid infinite loop if command has no balanced arg
    out = out.slice(0, m.index) + ' ' + out.slice(m.index + m[0].length);
  }
  return out;
}

function parseKeywordsFromText(raw: string): string[] {
  const cleaned = cleanLatexToReadable(raw);
  return Array.from(
    new Set(
      cleaned
        .split(/[,;]|\\sep/)
        .map((s) => s.replace(/\s+/g, ' ').trim())
        .filter(Boolean),
    ),
  );
}

function offsetToLine(src: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, src.length);
  for (let i = 0; i < limit; i++) {
    if (src[i] === '\n') line++;
  }
  return line;
}

/**
 * Clean a LaTeX fragment into readable academic text while keeping math ($...$, $$...$$, \(...\), \[...\])
 * and citation/reference tokens (\cite{...}, \ref{...}, \eqref{...}) intact for the rich renderer.
 */
export function cleanLatexToReadable(raw: string): string {
  if (!raw) return '';
  let text = stripLatexComments(raw, false);

  // Protect math segments temporarily so formatting cleaners don't damage math internals
  const mathSlots: string[] = [];
  const stashMath = (m: string): string => {
    const idx = mathSlots.push(m) - 1;
    return `@@MATH_${idx}@@`;
  };

  // Display math environments
  text = text.replace(
    /\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|eqnarray\*?)\}[\s\S]*?\\end\{\1\}/g,
    (m) => stashMath(m),
  );
  text = text.replace(/\\\[[\s\S]*?\\\]/g, (m) => stashMath(m));
  text = text.replace(/\$\$[\s\S]*?\$\$/g, (m) => stashMath(m));
  text = text.replace(/\\\([\s\S]*?\\\)/g, (m) => stashMath(m));
  // Inline $...$ (avoid escaped \$)
  text = text.replace(/(?<!\\)\$(?!\$)([^$\n]+?)(?<!\\)\$/g, (m) => stashMath(m));

  // Remove labels, vspace, hspace, centering, noindent, hline
  text = text.replace(/\\label\{[^}]*\}/g, '');
  text = text.replace(/\\(?:vspace|hspace)\*?\{[^}]*\}/g, '');
  text = text.replace(/\\(?:noindent|centering|raggedright|raggedleft|clearpage|newpage|smallskip|medskip|bigskip)\b/g, '');
  text = text.replace(/\\footnote\{([^}]*)\}/g, ' (Footnote: $1)');

  // Convert itemize / enumerate items cleanly
  text = text.replace(/\\begin\{(?:itemize|enumerate|description)\}(?:\[[^\]]*\])?/g, '\n');
  text = text.replace(/\\end\{(?:itemize|enumerate|description)\}/g, '\n');
  text = text.replace(/\\item(?:\[([^\]]*)\])?\s*/g, (_m, opt) => (opt ? `\n• **${opt}** ` : '\n• '));

  // Unwrap formatting commands iteratively (handles nested braces cleanly up to 4 levels)
  const unwrapCmd = (input: string, cmd: string, prefix: string, suffix: string): string => {
    const re = new RegExp(`\\\\${cmd}\\s*\\{`, 'g');
    let out = input;
    let guard = 0;
    while (guard++ < 40) {
      re.lastIndex = 0;
      const m = re.exec(out);
      if (!m) break;
      const openIdx = m.index + m[0].length - 1;
      const arg = extractBracedArg(out, openIdx);
      if (!arg) break;
      out = out.slice(0, m.index) + prefix + arg.content + suffix + out.slice(arg.endIdx);
    }
    return out;
  };

  for (let pass = 0; pass < 3; pass++) {
    text = unwrapCmd(text, 'textbf', '**', '**');
    text = unwrapCmd(text, 'mathbf', '**', '**');
    text = unwrapCmd(text, 'textit', '*', '*');
    text = unwrapCmd(text, 'emph', '*', '*');
    text = unwrapCmd(text, 'texttt', '`', '`');
    text = unwrapCmd(text, 'textsc', '', '');
    text = unwrapCmd(text, 'underline', '', '');
    text = unwrapCmd(text, 'paragraph', '**', '.** ');
    text = unwrapCmd(text, 'subparagraph', '**', '.** ');
    text = unwrapCmd(text, 'url', '', '');
    text = unwrapCmd(text, 'text', '', '');
  }

  // \textcolor{color}{body} -> body
  text = text.replace(/\\textcolor\{[^}]*\}\{([^{}]*)\}/g, '$1');
  // \href{url}{label} -> label
  text = text.replace(/\\href\{[^}]*\}\{([^{}]*)\}/g, '$1');
  // Normalize \citep / \citet / \citeauthor -> \cite for uniform hover chips
  text = text.replace(/\\cite(?:p|t|alp|alt|year|author)?\*?(?:\[[^\]]*\])*\{([^}]*)\}/g, '\\cite{$1}');
  text = text.replace(/\\(?:Cref|cref|autoref|nameref)\{([^}]*)\}/g, '\\ref{$1}');

  // Typographic replacements
  text = text.replace(/~/g, ' ');
  text = text.replace(/\\ /g, ' ');
  text = text.replace(/\\,/g, ' ');
  text = text.replace(/\\;/g, ' ');
  text = text.replace(/\\quad\b|\\qquad\b/g, ' ');
  text = text.replace(/``/g, '“').replace(/''/g, '”');
  text = text.replace(/---/g, '—').replace(/--/g, '–');
  text = text.replace(/\\%/g, '%');
  text = text.replace(/\\_/g, '_');
  text = text.replace(/\\&/g, '&');
  text = text.replace(/\\#/g, '#');
  text = text.replace(/\\\$/g, '$');
  text = text.replace(/\\\\(?:\[[^\]]*\])?/g, '\n');

  // Collapse excess whitespace while preserving bullet newlines
  text = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/([^\n])\n(?!•|\n)/g, '$1 ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  // Restore math segments
  text = text.replace(/@@MATH_(\d+)@@/g, (_m, idx) => mathSlots[Number(idx)] || '');
  return text.trim();
}

export function parseBibTeX(bibRaw: string): Record<string, BibEntry> {
  const entries: Record<string, BibEntry> = {};
  if (!bibRaw) return entries;

  const entryRe = /@([a-zA-Z]+)\s*\{\s*([^,\s]+)\s*,/g;
  let m: RegExpExecArray | null;
  while ((m = entryRe.exec(bibRaw)) !== null) {
    const type = m[1].toLowerCase();
    if (type === 'comment' || type === 'preamble' || type === 'string') continue;
    const key = m[2].trim();
    const braceStart = bibRaw.indexOf('{', m.index);
    const fullEntry = extractBracedArg(bibRaw, braceStart);
    if (!fullEntry) continue;
    const body = fullEntry.content;

    const getField = (fieldName: string): string | undefined => {
      const fRe = new RegExp(`\\b${fieldName}\\s*=\\s*`, 'i');
      const fm = fRe.exec(body);
      if (!fm) return undefined;
      let pos = fm.index + fm[0].length;
      while (pos < body.length && /\s/.test(body[pos])) pos++;
      if (body[pos] === '{') {
        const val = extractBracedArg(body, pos);
        return val ? cleanBibVal(val.content) : undefined;
      }
      if (body[pos] === '"') {
        let end = pos + 1;
        while (end < body.length && body[end] !== '"') {
          if (body[end] === '\\') end++;
          end++;
        }
        return cleanBibVal(body.slice(pos + 1, end));
      }
      const numMatch = /^[A-Za-z0-9_-]+/.exec(body.slice(pos));
      return numMatch ? numMatch[0] : undefined;
    };

    const rawDoi = getField('doi');
    const rawUrl = getField('url');
    const rawEprint = getField('eprint');
    const archivePrefix = (getField('archiveprefix') || '').toLowerCase();
    const derivedUrl =
      rawUrl ||
      (rawEprint && (archivePrefix === 'arxiv' || /^\d{4}\.\d{4,5}(?:v\d+)?$/.test(rawEprint))
        ? `https://arxiv.org/abs/${rawEprint}`
        : undefined);
    const rawAbs = getField('abstract');
    entries[key] = {
      key,
      type,
      title: getField('title'),
      author: getField('author'),
      year: getField('year'),
      venue: getField('booktitle') || getField('journal') || getField('publisher'),
      ...(rawDoi ? { doi: rawDoi } : {}),
      ...(derivedUrl ? { url: derivedUrl } : {}),
      ...(getField('pages') ? { pages: getField('pages') } : {}),
      ...(rawAbs ? { abstract: rawAbs.slice(0, 600) } : {}),
    };
  }
  return entries;
}

function cleanBibVal(val: string): string {
  return val
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectMainTexFile(reader: VirtualFileReader, explicitMain?: string): string {
  if (explicitMain) {
    const norm = explicitMain.replace(/\\/g, '/').replace(/^\.\//, '');
    if (reader.exists(norm)) return norm;
    if (!norm.endsWith('.tex') && reader.exists(`${norm}.tex`)) return `${norm}.tex`;
    throw new Error(`Main TeX file not found: ${explicitMain}`);
  }

  const allFiles = reader.listRelFiles().filter((f) => f.toLowerCase().endsWith('.tex'));
  if (allFiles.length === 0) {
    throw new Error('No .tex files found in project directory');
  }

  const priorityNames = ['main.tex', 'paper.tex', 'ms.tex', 'manuscript.tex', 'root.tex'];
  for (const name of priorityNames) {
    const found = allFiles.find((f) => f.toLowerCase() === name);
    if (found) {
      const txt = reader.readText(found) || '';
      if (/\\documentclass/.test(txt)) return found;
    }
  }

  for (const f of allFiles) {
    const txt = reader.readText(f) || '';
    if (/\\documentclass/.test(txt) && /\\begin\{document\}/.test(txt)) {
      return f;
    }
  }

  return allFiles[0];
}

export function suggestDefaultCompileRecipe(mainTexContent: string): CompileRecipeId {
  // 1. Respect explicit TeX magic comments first
  if (/%\s*!TeX\s+program\s*=\s*lualatex/i.test(mainTexContent)) {
    return 'lualatex_bibtex';
  }
  if (/%\s*!TeX\s+program\s*=\s*xelatex/i.test(mainTexContent)) {
    return 'xelatex_bibtex';
  }
  if (/%\s*!TeX\s+program\s*=\s*pdflatex/i.test(mainTexContent)) {
    return /\\usepackage(?:\[[^\]]*\])?\{biblatex\}/.test(mainTexContent)
      ? 'pdflatex_biber'
      : 'pdflatex_bibtex';
  }

  // 2. Detect LuaLaTeX / modern acmart v2.22+ accessible PDF tagging (\DocumentMetadata)
  if (
    /\\DocumentMetadata\s*\{/.test(mainTexContent) ||
    /\\usepackage(?:\[[^\]]*\])?\{(?:luacode|luatexja|luatextra)\}/.test(mainTexContent)
  ) {
    return 'lualatex_bibtex';
  }

  // 3. Detect XeLaTeX / CJK packages
  if (/\\usepackage(?:\[[^\]]*\])?\{(?:xeCJK|ctex|fontspec)\}/.test(mainTexContent)) {
    return 'xelatex_bibtex';
  }

  // 4. Detect biblatex
  if (/\\usepackage(?:\[[^\]]*\])?\{biblatex\}/.test(mainTexContent)) {
    return 'pdflatex_biber';
  }

  return 'pdflatex_bibtex';
}

function extractGraphicsPaths(preamble: string): string[] {
  const paths = ['', 'figs', 'figures', 'images', 'img', 'fig'];
  const m = /\\graphicspath\s*\{/.exec(preamble);
  if (m) {
    const outer = extractBracedArg(preamble, m.index + m[0].length - 1);
    if (outer) {
      const innerRe = /\{([^}]+)\}/g;
      let im: RegExpExecArray | null;
      while ((im = innerRe.exec(outer.content)) !== null) {
        paths.unshift(im[1].replace(/\\/g, '/').replace(/\/$/, ''));
      }
    }
  }
  return Array.from(new Set(paths));
}

function resolveGraphicsRelPath(
  reader: VirtualFileReader,
  rawTarget: string,
  graphicsPaths: string[],
  currentFileRel: string,
): string | undefined {
  const clean = rawTarget.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const exts = path.extname(clean) ? [''] : ['.png', '.jpg', '.jpeg', '.webp', '.pdf', '.svg', ''];
  const currentDir = path.posix.dirname(currentFileRel);
  const dirs = Array.from(new Set(['', ...graphicsPaths, currentDir === '.' ? '' : currentDir]));

  for (const dir of dirs) {
    for (const ext of exts) {
      const cand = dir ? `${dir}/${clean}${ext}` : `${clean}${ext}`;
      const norm = path.posix.normalize(cand).replace(/^\.\//, '');
      if (reader.exists(norm)) return norm;
    }
  }
  return undefined;
}

interface ParsedFileToken {
  kind: 'section' | 'input' | 'env' | 'paragraph';
  fileRelPath: string;
  startOffset: number;
  endOffset: number;
  rawTex: string;
  level?: 1 | 2;
  title?: string;
  inputTarget?: string;
  envName?: string;
}

const STRUCTURAL_ENVS = new Set([
  'abstract',
  'CCSXML',
  'IEEEkeywords',
  'acks',
  'teaserfigure',
  'figure',
  'figure*',
  'table',
  'table*',
  'equation',
  'equation*',
  'align',
  'align*',
  'gather',
  'gather*',
  'algorithm',
  'algorithm*',
  'algorithm2e',
  'itemize',
  'enumerate',
  'description',
  'theorem',
  'lemma',
  'definition',
  'proposition',
  'corollary',
  'proof',
  'verbatim',
  'Verbatim',
  'lstlisting',
  'minted',
  'alltt',
]);

const METADATA_OR_CONTROL_CMDS = new Set([
  // Front-matter / author commands
  'title',
  'subtitle',
  'titlenote',
  'subtitlenote',
  'author',
  'authornote',
  'authornotemark',
  'orcid',
  'email',
  'affiliation',
  'additionalaffiliation',
  'institution',
  'department',
  'streetaddress',
  'city',
  'state',
  'country',
  'postcode',
  'position',
  'thanks',
  'date',
  'keywords',
  'ccsdesc',
  'received',
  'shortauthors',
  'shorttitle',
  'IEEEauthorblockN',
  'IEEEauthorblockA',
  'affil',
  'icmltitle',
  'icmltitlerunning',
  'icmlauthor',
  'icmlaffiliation',
  'icmlcorrespondingauthor',
  'icmlkeywords',
  'icmlsetsymbol',
  // ACM / IEEE / LaTeX macro & setup commands
  'setcopyright',
  'copyrightyear',
  'acmYear',
  'acmDOI',
  'acmISBN',
  'acmConference',
  'acmBooktitle',
  'acmPrice',
  'acmSubmissionID',
  'settopmatter',
  'renewcommand',
  'newcommand',
  'providecommand',
  'DeclareMathOperator',
  'setlength',
  'addtolength',
  'setcounter',
  'stepcounter',
  'pagestyle',
  'thispagestyle',
  'pagenumbering',
  'hypersetup',
  'def',
  'gdef',
  'edef',
  'xdef',
  'let',
  'makeatletter',
  'makeatother',
  'AtBeginDocument',
  'AtEndDocument',
  // Standalone layout / control commands
  'maketitle',
  'tableofcontents',
  'appendix',
  'bibliographystyle',
  'bibliography',
  'addbibresource',
  'printbibliography',
  'clearpage',
  'newpage',
  'pagebreak',
  'balance',
  'IEEEpeerreviewmaketitle',
  'label',
  'vspace',
  'hspace',
  'noindent',
  'centering',
  'raggedright',
  'raggedleft',
  'smallskip',
  'medskip',
  'bigskip',
  'phantomsection',
  'addcontentsline',
  'pdfbookmark',
  'suppressfloats',
  'enlargethispage',
  'sloppy',
  'fussy',
  'flushbottom',
  'raggedbottom',
  'onecolumn',
  'twocolumn',
]);

const MACRO_DEF_CMDS = new Set(['renewcommand', 'newcommand', 'providecommand', 'DeclareMathOperator', 'let']);
const TEX_DEF_CMDS = new Set(['def', 'gdef', 'edef', 'xdef']);

function isLatexMetadataOnlyChunk(trimmedMasked: string): boolean {
  let pos = 0;
  let sawCmd = false;
  const len = trimmedMasked.length;
  let guard = 0;

  while (pos < len) {
    if (guard++ > 500) return false;
    while (pos < len && /\s/.test(trimmedMasked[pos])) pos++;
    if (pos >= len) break;
    if (trimmedMasked[pos] !== '\\') return false;

    const cmdMatch = /^\\([A-Za-z@]+)\*?/.exec(trimmedMasked.slice(pos));
    if (!cmdMatch) return false;
    const cmdName = cmdMatch[1];
    if (!METADATA_OR_CONTROL_CMDS.has(cmdName)) return false;
    sawCmd = true;
    pos += cmdMatch[0].length;

    while (pos < len && /\s/.test(trimmedMasked[pos])) pos++;

    // Allow optional unbraced \macroName target (e.g. \renewcommand\shortauthors{...})
    if (MACRO_DEF_CMDS.has(cmdName) && pos < len && trimmedMasked[pos] === '\\') {
      const targetMatch = /^\\[A-Za-z@]+/.exec(trimmedMasked.slice(pos));
      if (!targetMatch) return false;
      pos += targetMatch[0].length;
      if (cmdName === 'let') {
        while (pos < len && (/\s/.test(trimmedMasked[pos]) || trimmedMasked[pos] === '=')) pos++;
        const rhsMatch = /^\\[A-Za-z@]+/.exec(trimmedMasked.slice(pos));
        if (!rhsMatch) return false;
        pos += rhsMatch[0].length;
        continue;
      }
    } else if (TEX_DEF_CMDS.has(cmdName)) {
      const openIdx = trimmedMasked.indexOf('{', pos);
      if (openIdx < 0) return false;
      const bodyArg = extractBracedArg(trimmedMasked, openIdx);
      if (!bodyArg || bodyArg.endIdx <= pos) return false;
      pos = bodyArg.endIdx;
      continue;
    }

    // Consume any following optional [...] and balanced {...} arguments
    let argGuard = 0;
    while (pos < len && argGuard++ < 40) {
      let wsPos = pos;
      while (wsPos < len && /\s/.test(trimmedMasked[wsPos])) wsPos++;
      if (wsPos >= len) {
        pos = wsPos;
        break;
      }
      const ch = trimmedMasked[wsPos];
      if (ch === '[') {
        const endOpt = skipOptionalBracket(trimmedMasked, wsPos);
        if (endOpt <= wsPos || trimmedMasked[endOpt - 1] !== ']') return false;
        pos = endOpt;
      } else if (ch === '{') {
        const arg = extractBracedArg(trimmedMasked, wsPos);
        if (!arg || arg.endIdx <= wsPos) return false;
        pos = arg.endIdx;
      } else {
        pos = wsPos;
        break;
      }
    }
  }

  return sawCmd;
}

function scanLatexBodyTokens(rawSrc: string, fileRelPath: string, bodyStart: number, bodyEnd: number): ParsedFileToken[] {
  const masked = stripLatexComments(rawSrc, true);
  const tokens: ParsedFileToken[] = [];
  let paraStart = bodyStart;
  let scanPos = bodyStart;

  const pushParagraphsFromRange = (from: number, to: number) => {
    if (to <= from) return;
    const chunk = rawSrc.slice(from, to);
    const maskedChunk = masked.slice(from, to);
    // Split on blank lines (two or more newlines with optional spaces)
    const blankRe = /\r?\n[ \t]*\r?\n/g;
    let cursor = 0;
    const flushSub = (subStart: number, subEnd: number) => {
      const rawSub = chunk.slice(subStart, subEnd);
      const maskedSub = maskedChunk.slice(subStart, subEnd);
      // Trim leading/trailing whitespace while tracking exact offsets
      const leadMatch = /^[\s]*/.exec(rawSub);
      const trailMatch = /[\s]*$/.exec(rawSub);
      const leadLen = leadMatch ? leadMatch[0].length : 0;
      const trailLen = trailMatch ? trailMatch[0].length : 0;
      if (leadLen + trailLen >= rawSub.length) return;
      const trimmedRaw = rawSub.slice(leadLen, rawSub.length - trailLen);
      const trimmedMasked = maskedSub.slice(leadLen, rawSub.length - trailLen).trim();
      if (!trimmedMasked) return;
      // Ignore chunks consisting solely of LaTeX front-matter metadata or control commands
      if (isLatexMetadataOnlyChunk(trimmedMasked)) {
        return;
      }
      tokens.push({
        kind: 'paragraph',
        fileRelPath,
        startOffset: from + subStart + leadLen,
        endOffset: from + subEnd - trailLen,
        rawTex: trimmedRaw,
      });
    };

    let bm: RegExpExecArray | null;
    while ((bm = blankRe.exec(chunk)) !== null) {
      flushSub(cursor, bm.index);
      cursor = bm.index + bm[0].length;
    }
    flushSub(cursor, chunk.length);
  };

  // Scan top-level structural directives inside [bodyStart, bodyEnd)
  const directiveRe = /\\(section|subsection|subsubsection|input|include|subfile|begin)\*?(\s*\[[^\]]*\])?\s*\{/g;
  directiveRe.lastIndex = bodyStart;

  while (scanPos < bodyEnd) {
    directiveRe.lastIndex = scanPos;
    const m = directiveRe.exec(masked);
    if (!m || m.index >= bodyEnd) {
      pushParagraphsFromRange(paraStart, bodyEnd);
      break;
    }

    const cmd = m[1];
    const openBraceIdx = m.index + m[0].length - 1;
    const arg = extractBracedArg(masked, openBraceIdx);
    if (!arg || arg.endIdx > bodyEnd) {
      scanPos = m.index + 1;
      continue;
    }

    if (cmd === 'begin') {
      const envName = arg.content.trim();
      if (!STRUCTURAL_ENVS.has(envName)) {
        // Keep non-structural environments (center, quote, minipage, etc.) inside paragraph stream
        scanPos = arg.endIdx;
        continue;
      }
      const endTag = `\\end{${envName}}`;
      const endPos = masked.indexOf(endTag, arg.endIdx);
      if (endPos < 0 || endPos + endTag.length > bodyEnd) {
        scanPos = arg.endIdx;
        continue;
      }
      pushParagraphsFromRange(paraStart, m.index);
      const envEnd = endPos + endTag.length;
      tokens.push({
        kind: 'env',
        fileRelPath,
        startOffset: m.index,
        endOffset: envEnd,
        rawTex: rawSrc.slice(m.index, envEnd),
        envName,
      });
      paraStart = envEnd;
      scanPos = envEnd;
      continue;
    }

    if (cmd === 'section' || cmd === 'subsection' || cmd === 'subsubsection') {
      pushParagraphsFromRange(paraStart, m.index);
      const rawTitleArg = extractBracedArg(rawSrc, openBraceIdx);
      tokens.push({
        kind: 'section',
        fileRelPath,
        startOffset: m.index,
        endOffset: arg.endIdx,
        rawTex: rawSrc.slice(m.index, arg.endIdx),
        level: cmd === 'section' ? 1 : 2,
        title: cleanLatexToReadable(rawTitleArg?.content || arg.content),
      });
      paraStart = arg.endIdx;
      scanPos = arg.endIdx;
      continue;
    }

    if (cmd === 'input' || cmd === 'include' || cmd === 'subfile') {
      pushParagraphsFromRange(paraStart, m.index);
      tokens.push({
        kind: 'input',
        fileRelPath,
        startOffset: m.index,
        endOffset: arg.endIdx,
        rawTex: rawSrc.slice(m.index, arg.endIdx),
        inputTarget: arg.content.trim(),
      });
      paraStart = arg.endIdx;
      scanPos = arg.endIdx;
      continue;
    }

    scanPos = arg.endIdx;
  }

  return tokens;
}

function resolveIncludedTexPath(reader: VirtualFileReader, currentFileRel: string, target: string): string | null {
  const clean = target.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const currentDir = path.posix.dirname(currentFileRel);
  const candidates = [
    clean,
    clean.endsWith('.tex') ? '' : `${clean}.tex`,
    currentDir !== '.' ? path.posix.normalize(`${currentDir}/${clean}`) : '',
    currentDir !== '.' && !clean.endsWith('.tex') ? path.posix.normalize(`${currentDir}/${clean}.tex`) : '',
  ].filter(Boolean);

  for (const c of candidates) {
    if (reader.exists(c)) return c;
  }
  return null;
}

export interface ParsedLatexProject {
  document: Omit<PaperDocument, 'paperRev' | 'createdAt' | 'updatedAt'>;
  chapterFiles: string[];
  bibFiles: string[];
  suggestedRecipe: CompileRecipeId;
}

export function parseLatexProjectFromReader(
  reader: VirtualFileReader,
  options: {
    projectDir: string;
    paperId?: string;
    mainTexRelPath?: string;
    titleEnOverride?: string;
    isGitRepo?: boolean;
    compiledPageCount?: number | null;
  },
): ParsedLatexProject {
  const mainTexRelPath = detectMainTexFile(reader, options.mainTexRelPath);
  const mainRaw = reader.readText(mainTexRelPath);
  if (mainRaw === null) {
    throw new Error(`Unable to read main TeX file: ${mainTexRelPath}`);
  }
  const mainMasked = stripLatexComments(mainRaw, true);

  const beginDocMatch = /\\begin\{document\}/.exec(mainMasked);
  const endDocMatch = /\\end\{document\}/.exec(mainMasked);
  const preambleEnd = beginDocMatch ? beginDocMatch.index : 0;
  const bodyStart = beginDocMatch ? beginDocMatch.index + beginDocMatch[0].length : 0;
  const bodyEnd = endDocMatch ? endDocMatch.index : mainRaw.length;
  const preamble = mainRaw.slice(0, preambleEnd);

  const suggestedRecipe = suggestDefaultCompileRecipe(mainRaw);
  const graphicsPaths = extractGraphicsPaths(preamble);

  // Extract title, authors, keywords & ACM CCS concepts from main file (preamble or early body)
  const searchHeaderArea = mainRaw.slice(0, Math.min(mainRaw.length, bodyStart + 12000));
  const headerClean = stripLatexComments(searchHeaderArea, false);
  const titleCalls = extractAllCommandCalls(headerClean, 'title');
  const rawTitle = titleCalls.length > 0 ? titleCalls[0].arg : null;
  const authorCalls = extractAllCommandCalls(headerClean, 'author');
  const authorParts: string[] = [];
  for (const call of authorCalls) {
    let a = call.arg;
    for (const sub of ['orcid', 'email', 'authornote', 'authornotemark', 'thanks', 'affiliation']) {
      a = stripCommandCall(a, sub);
    }
    const cleaned = cleanLatexToReadable(a)
      .replace(/\\and/g, ',')
      .replace(/\n+/g, ', ');
    for (const part of cleaned.split(',')) {
      const trimmed = part.replace(/\s{2,}/g, ' ').trim();
      if (trimmed && !authorParts.includes(trimmed)) authorParts.push(trimmed);
    }
  }

  const titleEn =
    options.titleEnOverride?.trim() ||
    (rawTitle ? cleanLatexToReadable(rawTitle).replace(/\n+/g, ' ') : path.basename(options.projectDir));
  const authors = authorParts.length > 0 ? authorParts.join(', ').slice(0, 400) : undefined;

  const keywords: string[] = [];
  const pushKeywords = (list: string[]) => {
    for (const kw of list) {
      if (kw && !keywords.includes(kw)) keywords.push(kw);
    }
  };
  for (const kwCall of extractAllCommandCalls(headerClean, 'keywords')) {
    pushKeywords(parseKeywordsFromText(kwCall.arg));
  }
  const ieeeKwMatch = /\\begin\{IEEEkeywords\}([\s\S]*?)\\end\{IEEEkeywords\}/.exec(headerClean);
  if (ieeeKwMatch) {
    pushKeywords(parseKeywordsFromText(ieeeKwMatch[1]));
  }

  const ccsConcepts: CcsConcept[] = [];
  for (const ccsCall of extractAllCommandCalls(headerClean, 'ccsdesc')) {
    const descNormalized = ccsCall.arg
      .replace(/\\textrightarrow\s*/g, ' → ')
      .replace(/~/g, ' → ');
    const desc = cleanLatexToReadable(descNormalized).replace(/\s*→\s*/g, ' → ').trim();
    if (!desc) continue;
    ccsConcepts.push({
      ...(ccsCall.opt ? { significance: ccsCall.opt } : {}),
      desc,
    });
  }

  // Recursively flatten tokens across main.tex and all \input/\include chapter files first
  const chapterFiles: string[] = [mainTexRelPath];
  const visited = new Set<string>([mainTexRelPath]);
  const allTokens: ParsedFileToken[] = [];

  const collectFile = (fileRel: string, start: number, end: number, depth: number) => {
    if (depth > 8) return;
    const raw = reader.readText(fileRel);
    if (raw === null) return;
    const toks = scanLatexBodyTokens(raw, fileRel, start, end);
    for (const tok of toks) {
      if (tok.kind === 'input' && tok.inputTarget) {
        const childRel = resolveIncludedTexPath(reader, fileRel, tok.inputTarget);
        if (childRel && !visited.has(childRel)) {
          visited.add(childRel);
          chapterFiles.push(childRel);
          const childRaw = reader.readText(childRel) || '';
          // If subfile has its own \begin{document}, slice its body
          const childMasked = stripLatexComments(childRaw, true);
          const cb = /\\begin\{document\}/.exec(childMasked);
          const ce = /\\end\{document\}/.exec(childMasked);
          const cStart = cb ? cb.index + cb[0].length : 0;
          const cEnd = ce ? ce.index : childRaw.length;
          collectFile(childRel, cStart, cEnd, depth + 1);
        }
      } else {
        allTokens.push(tok);
      }
    }
  };

  collectFile(mainTexRelPath, bodyStart, bodyEnd, 0);

  // Discover .bib files referenced in main.tex or any included chapter file
  const bibFileSet = new Set<string>();
  const bibCmdRe = /\\(?:bibliography|addbibresource)\{([^}]+)\}/g;
  for (const cf of chapterFiles) {
    const raw = cf === mainTexRelPath ? mainRaw : reader.readText(cf);
    if (!raw) continue;
    const maskedCf = cf === mainTexRelPath ? mainMasked : stripLatexComments(raw, true);
    const cfDir = path.posix.dirname(cf);
    bibCmdRe.lastIndex = 0;
    let bm: RegExpExecArray | null;
    while ((bm = bibCmdRe.exec(maskedCf)) !== null) {
      const names = bm[1].split(',').map((s) => s.trim()).filter(Boolean);
      for (const n of names) {
        const clean = n.replace(/\\/g, '/').replace(/^\.\//, '');
        const cand = clean.endsWith('.bib') ? clean : `${clean}.bib`;
        if (reader.exists(cand)) {
          bibFileSet.add(cand);
        } else if (cfDir !== '.') {
          const relCand = path.posix.normalize(`${cfDir}/${cand}`);
          if (reader.exists(relCand)) bibFileSet.add(relCand);
        }
      }
    }
  }
  // Fall back ONLY to root-level .bib files (never grab unrelated nested subdir .bib files)
  if (bibFileSet.size === 0) {
    const mainDir = path.posix.dirname(mainTexRelPath);
    for (const f of reader.listRelFiles()) {
      if (!f.toLowerCase().endsWith('.bib')) continue;
      const fDir = path.posix.dirname(f);
      if (fDir === '.' || fDir === mainDir) bibFileSet.add(f);
    }
  }

  const bibEntries: Record<string, BibEntry> = {};
  for (const bf of bibFileSet) {
    const txt = reader.readText(bf);
    if (txt) Object.assign(bibEntries, parseBibTeX(txt));
  }

  // Build sections & blocks with deterministic stable IDs
  const sections: Section[] = [];
  let currentSection: Section | null = null;
  let abstractEn = '';
  const secIdCounts = new Map<string, number>();
  let secNum = 0;
  let subNum = 0;

  const makeUniqueSecId = (base: string): string => {
    const slug = sanitizeId(base.toLowerCase()).slice(0, 36) || 'sec';
    const count = (secIdCounts.get(slug) || 0) + 1;
    secIdCounts.set(slug, count);
    return count === 1 ? `sec_${slug}` : `sec_${slug}_${count}`;
  };

  const ensureCurrentSection = (fileRel: string): Section => {
    if (!currentSection) {
      currentSection = {
        id: makeUniqueSecId('preamble_body'),
        level: 1,
        titleEn: 'Front Matter',
        sourceFile: fileRel,
        blocks: [],
      };
      sections.push(currentSection);
    }
    return currentSection;
  };

  const fileContentsCache = new Map<string, string>();
  const getFileText = (rel: string): string => {
    let txt = fileContentsCache.get(rel);
    if (txt === undefined) {
      txt = reader.readText(rel) || '';
      fileContentsCache.set(rel, txt);
    }
    return txt;
  };

  for (const tok of allTokens) {
    const fileSrc = getFileText(tok.fileRelPath);
    const startLine = offsetToLine(fileSrc, tok.startOffset);
    const endLine = offsetToLine(fileSrc, tok.endOffset);
    const rawHash = crypto.createHash('sha1').update(tok.rawTex, 'utf8').digest('hex').slice(0, 16);

    if (tok.kind === 'section') {
      const lvl = tok.level || 1;
      if (lvl === 1) {
        secNum++;
        subNum = 0;
      } else {
        subNum++;
      }
      const prefix = lvl === 1 ? `${secNum} ` : `${secNum}.${subNum} `;
      const rawTitleText = tok.title || 'Untitled Section';
      const displayTitle = /^\d/.test(rawTitleText) ? rawTitleText : `${prefix}${rawTitleText}`;
      currentSection = {
        id: makeUniqueSecId(`${path.posix.basename(tok.fileRelPath, '.tex')}_${rawTitleText}`),
        level: lvl,
        titleEn: displayTitle,
        sourceFile: tok.fileRelPath,
        rawHeadingTex: tok.rawTex,
        blocks: [],
      };
      sections.push(currentSection);
      continue;
    }

    if (tok.kind === 'env' && tok.envName === 'abstract') {
      const inner = tok.rawTex.replace(/^\\begin\{abstract\}/, '').replace(/\\end\{abstract\}$/, '').trim();
      const readable = cleanLatexToReadable(inner);
      abstractEn = readable;
      const absSec: Section = {
        id: makeUniqueSecId('abstract'),
        level: 1,
        titleEn: 'Abstract',
        sourceFile: tok.fileRelPath,
        blocks: [
          {
            id: 'sec_abstract_b1',
            type: 'paragraph',
            en: readable,
            rawTex: tok.rawTex,
            enHash: hashNormalizedText(readable),
            sourceSpan: {
              fileRelPath: tok.fileRelPath,
              startOffset: tok.startOffset,
              endOffset: tok.endOffset,
              startLine,
              endLine,
              rawHash,
            },
          },
        ],
      };
      sections.push(absSec);
      currentSection = absSec;
      continue;
    }

    const sec = ensureCurrentSection(tok.fileRelPath);
    const blkIdx = sec.blocks.length + 1;
    const blockId = `${sec.id}_b${blkIdx}`;

    if (tok.kind === 'env') {
      const env = tok.envName || '';
      if (env === 'CCSXML') {
        continue;
      }
      if (env === 'IEEEkeywords') {
        const innerKw = tok.rawTex
          .replace(/^\\begin\{IEEEkeywords\}/, '')
          .replace(/\\end\{IEEEkeywords\}$/, '')
          .trim();
        pushKeywords(parseKeywordsFromText(innerKw));
        continue;
      }
      if (env === 'acks') {
        const inner = tok.rawTex.replace(/^\\begin\{acks\}/, '').replace(/\\end\{acks\}$/, '').trim();
        const readable = cleanLatexToReadable(inner);
        const ackSec: Section = {
          id: makeUniqueSecId('acks'),
          level: 1,
          titleEn: 'Acknowledgments',
          sourceFile: tok.fileRelPath,
          blocks: readable
            ? [
                {
                  id: `sec_acks_b1`,
                  type: 'paragraph',
                  en: readable,
                  rawTex: tok.rawTex,
                  enHash: hashNormalizedText(readable),
                  sourceSpan: {
                    fileRelPath: tok.fileRelPath,
                    startOffset: tok.startOffset,
                    endOffset: tok.endOffset,
                    startLine,
                    endLine,
                    rawHash,
                  },
                  meta: { env },
                },
              ]
            : [],
        };
        if (ackSec.blocks.length > 0) {
          sections.push(ackSec);
          currentSection = ackSec;
        }
        continue;
      }
      if (env === 'verbatim' || env === 'Verbatim' || env === 'lstlisting' || env === 'minted' || env === 'alltt') {
        const inner = tok.rawTex
          .replace(new RegExp(`^\\\\begin\\{${env}\\}(?:\\[[^\\]]*\\])?(?:\\{[^}]*\\})?\\r?\\n?`), '')
          .replace(new RegExp(`\\r?\\n?\\\\end\\{${env}\\}$`), '');
        sec.blocks.push({
          id: blockId,
          type: 'callout',
          en: inner,
          rawTex: tok.rawTex,
          enHash: hashNormalizedText(inner),
          sourceSpan: {
            fileRelPath: tok.fileRelPath,
            startOffset: tok.startOffset,
            endOffset: tok.endOffset,
            startLine,
            endLine,
            rawHash,
          },
          meta: { env, isCode: true, nonTranslatable: true },
        });
        continue;
      }
      if (env === 'figure' || env === 'figure*' || env === 'teaserfigure') {
        const capRaw = extractCommandArg(tok.rawTex, 'caption');
        const capEn = capRaw ? cleanLatexToReadable(capRaw) : '';
        const incMatch = /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/.exec(stripLatexComments(tok.rawTex, false));
        const figRelPath = incMatch
          ? resolveGraphicsRelPath(reader, incMatch[1], graphicsPaths, tok.fileRelPath)
          : undefined;
        const labels = extractLabels(tok.rawTex);
        const block: ContentBlock = {
          id: blockId,
          type: 'figure',
          en: capEn || `[Figure: ${incMatch?.[1] || blockId}]`,
          captionEn: capEn,
          figureRelPath: figRelPath,
          figureFile: figRelPath ? `latex-fig:${figRelPath}` : undefined,
          rawTex: tok.rawTex,
          enHash: hashNormalizedText(capEn || tok.rawTex),
          sourceSpan: {
            fileRelPath: tok.fileRelPath,
            startOffset: tok.startOffset,
            endOffset: tok.endOffset,
            startLine,
            endLine,
            rawHash,
          },
          meta: { env, labels, graphicsArg: incMatch?.[1] },
        };
        sec.blocks.push(block);
        continue;
      }

      if (env === 'table' || env === 'table*') {
        const capRaw = extractCommandArg(tok.rawTex, 'caption');
        const capEn = capRaw ? cleanLatexToReadable(capRaw) : '';
        const labels = extractLabels(tok.rawTex);
        const readable = capEn ? `**Table:** ${capEn}` : cleanLatexToReadable(tok.rawTex);
        let expandedTableTex: string | undefined;
        if (/\\input\s*\{/.test(tok.rawTex)) {
          let replacedAny = false;
          const expanded = tok.rawTex.replace(/\\input\s*\{([^}]+)\}/g, (full, targetRaw) => {
            const resolved = resolveIncludedTexPath(reader, tok.fileRelPath, String(targetRaw).trim());
            if (!resolved) return full;
            const incText = reader.readText(resolved);
            if (incText === null) return full;
            replacedAny = true;
            return incText;
          });
          if (replacedAny) expandedTableTex = expanded;
        }
        sec.blocks.push({
          id: blockId,
          type: 'table',
          en: readable,
          captionEn: capEn,
          rawTex: tok.rawTex,
          enHash: hashNormalizedText(readable),
          sourceSpan: {
            fileRelPath: tok.fileRelPath,
            startOffset: tok.startOffset,
            endOffset: tok.endOffset,
            startLine,
            endLine,
            rawHash,
          },
          meta: { env, labels, ...(expandedTableTex ? { expandedTableTex } : {}) },
        });
        continue;
      }

      if (env.startsWith('equation') || env.startsWith('align') || env.startsWith('gather')) {
        const labels = extractLabels(tok.rawTex);
        sec.blocks.push({
          id: blockId,
          type: 'equation',
          en: tok.rawTex.trim(),
          rawTex: tok.rawTex,
          enHash: hashNormalizedText(tok.rawTex),
          sourceSpan: {
            fileRelPath: tok.fileRelPath,
            startOffset: tok.startOffset,
            endOffset: tok.endOffset,
            startLine,
            endLine,
            rawHash,
          },
          meta: { env, labels },
        });
        continue;
      }

      if (env.startsWith('algorithm')) {
        const capRaw = extractCommandArg(tok.rawTex, 'caption');
        const readable = capRaw ? `**Algorithm:** ${cleanLatexToReadable(capRaw)}` : cleanLatexToReadable(tok.rawTex);
        sec.blocks.push({
          id: blockId,
          type: 'algorithm',
          en: readable,
          captionEn: capRaw ? cleanLatexToReadable(capRaw) : undefined,
          rawTex: tok.rawTex,
          enHash: hashNormalizedText(readable),
          sourceSpan: {
            fileRelPath: tok.fileRelPath,
            startOffset: tok.startOffset,
            endOffset: tok.endOffset,
            startLine,
            endLine,
            rawHash,
          },
          meta: { env, labels: extractLabels(tok.rawTex) },
        });
        continue;
      }

      // Callout-like theorem/lemma/definition/proof or list environments
      const readable = cleanLatexToReadable(tok.rawTex);
      if (readable) {
        const isCallout = ['theorem', 'lemma', 'definition', 'proposition', 'corollary', 'proof'].includes(env);
        sec.blocks.push({
          id: blockId,
          type: isCallout ? 'callout' : 'paragraph',
          en: isCallout ? `**${env[0].toUpperCase() + env.slice(1)}.** ${readable}` : readable,
          rawTex: tok.rawTex,
          enHash: hashNormalizedText(readable),
          sourceSpan: {
            fileRelPath: tok.fileRelPath,
            startOffset: tok.startOffset,
            endOffset: tok.endOffset,
            startLine,
            endLine,
            rawHash,
          },
          meta: { env, labels: extractLabels(tok.rawTex) },
        });
      }
      continue;
    }

    // Regular paragraph
    const readable = cleanLatexToReadable(tok.rawTex);
    if (!readable) continue;
    sec.blocks.push({
      id: blockId,
      type: 'paragraph',
      en: readable,
      rawTex: tok.rawTex,
      enHash: hashNormalizedText(readable),
      sourceSpan: {
        fileRelPath: tok.fileRelPath,
        startOffset: tok.startOffset,
        endOffset: tok.endOffset,
        startLine,
        endLine,
        rawHash,
      },
      meta: { labels: extractLabels(tok.rawTex) },
    });
  }

  // Remove empty non-abstract sections only if there are other sections
  const filteredSections = sections.filter((s) => s.blocks.length > 0 || s.rawHeadingTex);
  const paperId = options.paperId
    ? sanitizeId(options.paperId)
    : sanitizeId(
        `${sanitizeId(path.basename(options.projectDir)).slice(0, 40)}_${crypto
          .createHash('sha1')
          .update(path.resolve(options.projectDir).toLowerCase())
          .digest('hex')
          .slice(0, 6)}`,
      );
  const mainPdfGuess = mainTexRelPath.replace(/\.tex$/i, '.pdf');

  const document: Omit<PaperDocument, 'paperRev' | 'createdAt' | 'updatedAt'> = {
    paperId,
    sourceType: 'latex',
    titleEn,
    authors,
    ...(keywords.length > 0 ? { keywords } : {}),
    ...(ccsConcepts.length > 0 ? { ccsConcepts } : {}),
    abstractEn: abstractEn || undefined,
    importMode: 'fast',
    bibEntries,
    compiledPageCount: options.compiledPageCount ?? null,
    latex: {
      projectDir: path.resolve(options.projectDir),
      mainTexRelPath,
      chapterFiles,
      bibFiles: Array.from(bibFileSet),
      isGitRepo: options.isGitRepo,
      compile: {
        recipe: suggestedRecipe,
        outputPdfRelPath: mainPdfGuess,
        lastPageCount: options.compiledPageCount ?? null,
      },
    },
    sections: filteredSections,
  };

  return {
    document,
    chapterFiles,
    bibFiles: Array.from(bibFileSet),
    suggestedRecipe,
  };
}

function extractLabels(raw: string): string[] {
  const out: string[] = [];
  const re = /\\label\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    out.push(m[1].trim());
  }
  return out;
}
