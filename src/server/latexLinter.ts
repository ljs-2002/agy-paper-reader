import fs from 'node:fs';
import path from 'node:path';
import { LintIssue, PaperDocument } from '../shared/types.js';

function stripLineComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '%') {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) backslashes++;
      if (backslashes % 2 === 0) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function findBlockForLine(
  paper: PaperDocument,
  fileRelPath: string,
  lineNum: number,
): { sectionId?: string; blockId?: string } {
  const norm = fileRelPath.replace(/\\/g, '/');
  for (const sec of paper.sections) {
    for (const blk of sec.blocks) {
      const sp = blk.sourceSpan;
      if (sp && sp.fileRelPath === norm && lineNum >= sp.startLine && lineNum <= sp.endLine) {
        return { sectionId: sec.id, blockId: blk.id };
      }
    }
  }
  const secFallback = paper.sections.find((s) => s.sourceFile === norm);
  return { sectionId: secFallback?.id };
}

export function runLatexStaticLint(paper: PaperDocument): LintIssue[] {
  if (paper.sourceType !== 'latex' || !paper.latex?.projectDir) {
    return [];
  }

  const projectDir = path.resolve(paper.latex.projectDir);
  const files = paper.latex.chapterFiles || [paper.latex.mainTexRelPath];
  const fileContents = new Map<string, string[]>();

  for (const rel of files) {
    const abs = path.resolve(projectDir, rel);
    if (!fs.existsSync(abs)) continue;
    try {
      const text = fs.readFileSync(abs, 'utf8');
      fileContents.set(rel.replace(/\\/g, '/'), text.split(/\r?\n/));
    } catch {
      // ignore unreadable file
    }
  }

  // Pass 1: collect all \label{...} definitions across all chapter files
  const definedLabels = new Set<string>();
  const labelRe = /\\label\{([^}]+)\}/g;
  for (const lines of fileContents.values()) {
    for (const rawLine of lines) {
      const line = stripLineComment(rawLine);
      let m: RegExpExecArray | null;
      labelRe.lastIndex = 0;
      while ((m = labelRe.exec(line)) !== null) {
        const lbl = m[1].trim();
        if (lbl) definedLabels.add(lbl);
      }
    }
  }

  // Collect known bib keys from paper.bibEntries
  const bibKeys = new Set<string>(Object.keys(paper.bibEntries || {}));
  const hasBib = bibKeys.size > 0 || (paper.latex.bibFiles && paper.latex.bibFiles.length > 0);

  const issues: LintIssue[] = [];
  let issueSeq = 1;
  const pushIssue = (
    rule: LintIssue['rule'],
    severity: LintIssue['severity'],
    fileRelPath: string,
    line: number,
    message: string,
    snippet?: string,
  ) => {
    const loc = findBlockForLine(paper, fileRelPath, line);
    issues.push({
      id: `lint_${issueSeq++}`,
      rule,
      severity,
      fileRelPath,
      line,
      sectionId: loc.sectionId,
      blockId: loc.blockId,
      message,
      snippet: snippet?.trim().slice(0, 140),
    });
  };

  // Track abbreviation consistency across all files
  type Occ = { file: string; line: number; snippet: string };
  const abbrevCounts: Record<string, { short: Occ[]; long: Occ[]; shortLabel: string; longLabel: string }> = {
    fig: { short: [], long: [], shortLabel: 'Fig.', longLabel: 'Figure' },
    sec: { short: [], long: [], shortLabel: 'Sec.', longLabel: 'Section' },
    tab: { short: [], long: [], shortLabel: 'Tab.', longLabel: 'Table' },
  };

  const refRe = /\\(?:eq|auto|page|name|v|c|C)?ref\*?\{([^}]+)\}/g;
  const citeRe = /\\cite(?:p|t|alp|alt|year|author|num)?\*?(?:\[[^\]]*\])*\{([^}]+)\}/g;
  const todoRe = /(?:\\todo(?:\[[^\]]*\])?\{|\b(?:TODO|FIXME|XXX|TBD)\b|\?\?)/;
  const redRe = /\\textcolor\{red\}|\{\s*\\color\{red\}/i;

  for (const [rel, lines] of fileContents.entries()) {
    let inBody = rel !== paper.latex.mainTexRelPath.replace(/\\/g, '/');

    for (let idx = 0; idx < lines.length; idx++) {
      const lineNum = idx + 1;
      const rawLine = lines[idx];
      const code = stripLineComment(rawLine);

      if (!inBody) {
        if (code.includes('\\begin{document}')) inBody = true;
        continue;
      }
      if (code.includes('\\end{document}')) break;

      // 1. Broken \ref / \eqref / \cref
      refRe.lastIndex = 0;
      let rm: RegExpExecArray | null;
      while ((rm = refRe.exec(code)) !== null) {
        const keys = rm[1].split(',').map((s) => s.trim()).filter(Boolean);
        for (const key of keys) {
          if (!definedLabels.has(key)) {
            pushIssue(
              'broken_ref',
              'error',
              rel,
              lineNum,
              `悬空引用 \\ref{${key}}：全文未找到匹配的 \\label{${key}}`,
              code,
            );
          }
        }
      }

      // 2. Broken \cite
      if (hasBib) {
        citeRe.lastIndex = 0;
        let cm: RegExpExecArray | null;
        while ((cm = citeRe.exec(code)) !== null) {
          const keys = cm[1].split(',').map((s) => s.trim()).filter(Boolean);
          for (const key of keys) {
            if (!bibKeys.has(key)) {
              pushIssue(
                'broken_cite',
                'error',
                rel,
                lineNum,
                `未定义文献引用 \\cite{${key}}：.bib 文件中未找到该条目`,
                code,
              );
            }
          }
        }
      }

      // 3. Leftover TODO / FIXME / XXX / ??
      const todoHit = todoRe.exec(code);
      if (todoHit) {
        pushIssue(
          'todo_marker',
          'warning',
          rel,
          lineNum,
          `残留草稿标记 "${todoHit[0]}"，投稿前请清理`,
          code,
        );
      }

      // 4. Leftover \textcolor{red} / {\color{red}
      if (redRe.test(code)) {
        pushIssue(
          'red_draft',
          'warning',
          rel,
          lineNum,
          '检测到残留红色批注/修订标记 (\\textcolor{red} 或 \\color{red})',
          code,
        );
      }

      // 5. Abbreviation consistency (skip captions/commands declarations)
      if (!/^\s*\\(?:newcommand|renewcommand|def|usepackage)/.test(code)) {
        if (/\bFig\.\s*(?:~|\\ref|\d)/.test(code)) abbrevCounts.fig.short.push({ file: rel, line: lineNum, snippet: code });
        if (/\bFigure\s*(?:~|\\ref|\d)/.test(code)) abbrevCounts.fig.long.push({ file: rel, line: lineNum, snippet: code });
        if (/\bSec\.\s*(?:~|\\ref|\d)/.test(code)) abbrevCounts.sec.short.push({ file: rel, line: lineNum, snippet: code });
        if (/\bSection\s*(?:~|\\ref|\d)/.test(code)) abbrevCounts.sec.long.push({ file: rel, line: lineNum, snippet: code });
        if (/\bTab\.\s*(?:~|\\ref|\d)/.test(code)) abbrevCounts.tab.short.push({ file: rel, line: lineNum, snippet: code });
        if (/\bTable\s*(?:~|\\ref|\d)/.test(code)) abbrevCounts.tab.long.push({ file: rel, line: lineNum, snippet: code });
      }
    }
  }

  for (const group of Object.values(abbrevCounts)) {
    if (group.short.length > 0 && group.long.length > 0) {
      const minority = group.short.length <= group.long.length ? group.short : group.long;
      const minLabel = group.short.length <= group.long.length ? group.shortLabel : group.longLabel;
      const majLabel = group.short.length <= group.long.length ? group.longLabel : group.shortLabel;
      const majCount = Math.max(group.short.length, group.long.length);
      for (const occ of minority.slice(0, 8)) {
        pushIssue(
          'inconsistent_abbrev',
          'warning',
          occ.file,
          occ.line,
          `缩写风格混用：此处使用 "${minLabel}"，但全文多数 (${majCount} 处) 使用 "${majLabel}"`,
          occ.snippet,
        );
      }
    }
  }

  return issues;
}
