import katex from 'katex';
import { BibEntry, DiffToken } from '../shared/types.js';
import { escHtml } from './markdown.js';

function renderKatexSafe(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
    });
  } catch {
    return `<code class="math-fallback">${escHtml(tex)}</code>`;
  }
}

function stripOuterEquationEnv(raw: string): { tex: string; isDisplay: boolean } {
  const trimmed = raw.trim();
  const envMatch = /^\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|eqnarray\*?)\}([\s\S]*?)\\end\{\1\}$/.exec(
    trimmed,
  );
  if (envMatch) {
    const env = envMatch[1];
    let inner = envMatch[2].replace(/\\label\{[^}]*\}/g, '').trim();
    if (env.startsWith('align')) {
      inner = `\\begin{aligned}\n${inner}\n\\end{aligned}`;
    } else if (env.startsWith('gather')) {
      inner = `\\begin{gathered}\n${inner}\n\\end{gathered}`;
    }
    return { tex: inner, isDisplay: true };
  }
  if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
    return { tex: trimmed.slice(2, -2), isDisplay: true };
  }
  if (trimmed.startsWith('\\[') && trimmed.endsWith('\\]') && trimmed.length > 4) {
    return { tex: trimmed.slice(2, -2), isDisplay: true };
  }
  return { tex: trimmed, isDisplay: true };
}

export function renderEquationBlock(rawTex: string): string {
  const { tex } = stripOuterEquationEnv(rawTex);
  return `<div class="eq-render">${renderKatexSafe(tex, true)}</div>`;
}

/**
 * Render readable academic prose with offline KaTeX math, interactive \cite hover pills,
 * \ref badges, and light inline formatting (**bold**, *italic*, `code`, bullet newlines).
 */
export function renderAcademicText(
  text: string,
  bibEntries?: Record<string, BibEntry>,
): string {
  if (!text) return '';

  const slots: string[] = [];
  const stash = (html: string): string => {
    const idx = slots.push(html) - 1;
    return `@@SLOT_${idx}@@`;
  };

  let src = text;

  // 1. Display math environments
  src = src.replace(
    /\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|eqnarray\*?)\}([\s\S]*?)\\end\{\1\}/g,
    (m) => {
      const { tex } = stripOuterEquationEnv(m);
      return stash(`<div class="eq-render">${renderKatexSafe(tex, true)}</div>`);
    },
  );
  src = src.replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner) =>
    stash(`<div class="eq-render">${renderKatexSafe(inner, true)}</div>`),
  );
  src = src.replace(/\$\$([\s\S]*?)\$\$/g, (_m, inner) =>
    stash(`<div class="eq-render">${renderKatexSafe(inner, true)}</div>`),
  );

  // 2. Inline math: \(...\) and $...$
  src = src.replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner) =>
    stash(`<span class="math-inline">${renderKatexSafe(inner, false)}</span>`),
  );
  src = src.replace(/(?<!\\)\$(?!\$)([^$\n]+?)(?<!\\)\$/g, (_m, inner) =>
    stash(`<span class="math-inline">${renderKatexSafe(inner, false)}</span>`),
  );

  // 3. Citations \cite{k1, k2}
  src = src.replace(/\\cite(?:p|t|alp|alt|year|author)?\*?(?:\[[^\]]*\])*\{([^}]+)\}/g, (_m, keysRaw) => {
    const keys = String(keysRaw)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const pills = keys.map((k) => {
      const entry = bibEntries?.[k];
      const missing = bibEntries && Object.keys(bibEntries).length > 0 && !entry;
      const shortLabel = entry?.year ? `${k.slice(0, 18)}` : k.slice(0, 22);
      return `<span class="cite-pill${missing ? ' cite-missing' : ''}" data-cite-key="${escHtml(k)}">[${escHtml(shortLabel)}]</span>`;
    });
    return stash(pills.join(' '));
  });

  // 4. Cross-references \ref{...} / \eqref{...}
  src = src.replace(/\\(eq)?ref\{([^}]+)\}/g, (_m, isEq, lbl) => {
    const label = String(lbl).trim();
    const display = isEq ? `(${label})` : label;
    return stash(`<span class="ref-pill" data-ref-label="${escHtml(label)}">${escHtml(display)}</span>`);
  });

  // Remove LaTeX non-breaking space tilde left right before \cite / \ref (e.g. "第~\ref{...}节")
  src = src.replace(/~(?=@@SLOT_)/g, ' ');

  // 5. Unwrap simple residual LaTeX formatting commands (e.g. if a translator left \textbf{...})
  for (let pass = 0; pass < 2; pass++) {
    src = src.replace(/\\textbf\{([^{}]*)\}/g, '**$1**');
    src = src.replace(/\\mathbf\{([^{}]*)\}/g, '**$1**');
    src = src.replace(/\\(?:textit|emph)\{([^{}]*)\}/g, '*$1*');
    src = src.replace(/\\texttt\{([^{}]*)\}/g, '`$1`');
    src = src.replace(/\\(?:underline|text|textsc|mathrm)\{([^{}]*)\}/g, '$1');
    src = src.replace(/\\textcolor(?:\[[^\]]*\])?\{[^{}]*\}\{([^{}]*)\}/g, '$1');
  }

  // Unescape common LaTeX text escapes and standalone symbols left outside math mode
  src = src
    .replace(/\\%/g, '%')
    .replace(/\\&/g, '&')
    .replace(/\\_/g, '_')
    .replace(/\\#/g, '#')
    .replace(/\\\$/g, '$')
    .replace(/\\pm(?![A-Za-z])/g, '±')
    .replace(/\\times(?![A-Za-z])/g, '×')
    .replace(/\\uparrow(?![A-Za-z])/g, '↑')
    .replace(/\\downarrow(?![A-Za-z])/g, '↓')
    .replace(/\\dagger(?![A-Za-z])/g, '†')
    .replace(/\\ddagger(?![A-Za-z])/g, '‡')
    .replace(/\\checkmark(?![A-Za-z])/g, '✓');

  // Normalize inline bullet separators collapsed by translators (e.g. "。• **Title**")
  src = src.replace(/([。！？.!?;；:])[ \t]*•[ \t]+/g, '$1\n\n• ');
  src = src.replace(/(?<!\n)\n•[ \t]+/g, '\n\n• ');

  // 6. Escape remaining plain text and apply light inline styles
  let html = escHtml(src);
  html = html.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
  html = html.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '<em>$1</em>');
  html = html.replace(/\n/g, '<br/>');

  // 7. Restore stashed KaTeX / cite / ref widgets
  html = html.replace(/@@SLOT_(\d+)@@/g, (_m, idx) => slots[Number(idx)] || '');
  return html;
}

/**
 * Split a multi-bullet or multi-paragraph block into aligned sub-paragraphs.
 * Normalizes collapsed inline bullet separators (e.g. "。• **Title**") first.
 */
export function splitAlignedSubParagraphs(text: string): string[] {
  if (!text) return [];
  const normalized = text
    .replace(/([。！？.!?;；:])[ \t]*•[ \t]+/g, '$1\n\n• ')
    .replace(/(?<!\n)\n•[ \t]+/g, '\n\n• ');
  return normalized
    .split(/\r?\n[ \t]*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * Render word-level diff tokens safely as HTML.
 * - mode='inline': shows eq + del (red) + ins (green)
 * - mode='old': shows eq + del (red) only (for baseline column)
 * - mode='new': shows eq + ins (green) only (for target column)
 */
export function renderDiffTokensHtml(
  tokens: DiffToken[],
  mode: 'inline' | 'old' | 'new',
  opts?: { bibEntries?: Record<string, BibEntry>; raw?: boolean },
): string {
  if (!tokens || tokens.length === 0) return '';
  const renderSeg = (txt: string): string =>
    opts?.raw ? escHtml(txt).replace(/\n/g, '<br/>') : renderAcademicText(txt, opts?.bibEntries);
  const parts: string[] = [];
  for (const t of tokens) {
    if (t.op === 'eq') {
      parts.push(renderSeg(t.text));
    } else if (t.op === 'del' && (mode === 'inline' || mode === 'old')) {
      parts.push(`<del class="diff-del">${renderSeg(t.text)}</del>`);
    } else if (t.op === 'ins' && (mode === 'inline' || mode === 'new')) {
      parts.push(`<ins class="diff-ins">${renderSeg(t.text)}</ins>`);
    }
  }
  return parts.join('');
}

// =========================================================================
// LaTeX Tabular -> HTML Table Renderer (booktabs / multicolumn / multirow)
// =========================================================================

type TableAlign = 'left' | 'center' | 'right';

function stripLatexCommentsSafe(raw: string): string {
  const lines = raw.split(/\r?\n/);
  return lines
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '%') {
          let bs = 0;
          for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) bs++;
          if (bs % 2 === 0) return line.slice(0, i);
        }
      }
      return line;
    })
    .join('\n');
}

function readBalancedGroup(s: string, startPos: number, openCh = '{', closeCh = '}'): { content: string; end: number } | null {
  let i = startPos;
  let guard = 0;
  while (i < s.length && /\s/.test(s[i]) && guard++ < 500) i++;
  if (i >= s.length || s[i] !== openCh) return null;
  let depth = 0;
  const contentStart = i + 1;
  guard = 0;
  while (i < s.length && guard++ < 200000) {
    const ch = s[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) {
        return { content: s.slice(contentStart, i), end: i + 1 };
      }
    }
    i++;
  }
  return null;
}

function parseTabularColSpec(spec: string): TableAlign[] {
  const cols: TableAlign[] = [];
  const expand = (s: string, depth: number) => {
    if (depth > 6) return;
    let i = 0;
    let guard = 0;
    while (i < s.length && guard++ < 2000) {
      const ch = s[i];
      if (ch === '*' ) {
        const countGrp = readBalancedGroup(s, i + 1);
        const patGrp = countGrp ? readBalancedGroup(s, countGrp.end) : null;
        if (countGrp && patGrp) {
          const n = Math.min(40, Math.max(0, parseInt(countGrp.content.trim(), 10) || 0));
          for (let k = 0; k < n; k++) expand(patGrp.content, depth + 1);
          i = patGrp.end;
          continue;
        }
      }
      if (ch === '@' || ch === '!' || ch === '>' || ch === '<') {
        const grp = readBalancedGroup(s, i + 1);
        if (grp) {
          i = grp.end;
          continue;
        }
      }
      if (ch === 'p' || ch === 'm' || ch === 'b' || ch === 'P' || ch === 'M' || ch === 'B') {
        const grp = readBalancedGroup(s, i + 1);
        if (grp) {
          cols.push('left');
          i = grp.end;
          continue;
        }
      }
      if (ch === 'l' || ch === 'L') cols.push('left');
      else if (ch === 'c' || ch === 'C' || ch === 'X' || ch === 'S') cols.push('center');
      else if (ch === 'r' || ch === 'R') cols.push('right');
      i++;
    }
  };
  expand(spec, 0);
  return cols;
}

function cleanTableCellContent(raw: string): string {
  let s = raw.trim();
  if (!s) return '';

  // Remove color/layout commands without content
  s = s.replace(/\\(?:cellcolor|rowcolor|color)(?:\[[^\]]*\])?\{[^{}]*\}/g, '');
  s = s.replace(/\\(?:tiny|scriptsize|footnotesize|small|normalsize|large|centering|raggedright|raggedleft|bfseries|itshape|normalfont)\b/g, '');
  s = s.replace(/\\hspace\*?\{[^{}]*\}/g, ' ');
  s = s.replace(/\\vspace\*?\{[^{}]*\}/g, '');

  // Unwrap \rotatebox, \scalebox, \resizebox, \makecell, \shortstack
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    const unwrapCmd = (cmdRe: RegExp, skipGroups: number, replaceNewline: boolean) => {
      const m = cmdRe.exec(s);
      if (!m) return;
      let pos = m.index + m[0].length;
      if (s[pos] === '[') {
        const opt = readBalancedGroup(s, pos, '[', ']');
        if (opt) pos = opt.end;
      }
      for (let g = 0; g < skipGroups; g++) {
        const skip = readBalancedGroup(s, pos);
        if (!skip) return;
        pos = skip.end;
      }
      const body = readBalancedGroup(s, pos);
      if (!body) return;
      const inner = replaceNewline ? body.content.replace(/\\\\\*?(?:\[[^\]]*\])?/g, '\n') : body.content;
      s = s.slice(0, m.index) + inner + s.slice(body.end);
      changed = true;
    };
    unwrapCmd(/\\rotatebox\b/, 1, false);
    unwrapCmd(/\\scalebox\b/, 1, false);
    unwrapCmd(/\\resizebox\b/, 2, false);
    unwrapCmd(/\\makecell\b/, 0, true);
    unwrapCmd(/\\shortstack\b/, 0, true);
    if (!changed) break;
  }

  return s.trim();
}

function splitAtDepthZero(str: string, mode: 'rows' | 'cells'): string[] {
  const out: string[] = [];
  let start = 0;
  let braceDepth = 0;
  let inMath = false;
  let i = 0;
  let guard = 0;

  while (i < str.length && guard++ < 500000) {
    const ch = str[i];
    if (ch === '\\') {
      if (mode === 'rows' && braceDepth === 0 && !inMath && str[i + 1] === '\\') {
        out.push(str.slice(start, i));
        let next = i + 2;
        if (str[next] === '*') next++;
        while (next < str.length && /[ \t]/.test(str[next])) next++;
        if (str[next] === '[') {
          const opt = readBalancedGroup(str, next, '[', ']');
          if (opt) next = opt.end;
        }
        start = next;
        i = next;
        continue;
      }
      i += 2;
      continue;
    }
    if (ch === '$') {
      inMath = !inMath;
      i++;
      continue;
    }
    if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (mode === 'cells' && ch === '&' && braceDepth === 0 && !inMath) {
      out.push(str.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  out.push(str.slice(start));
  return out;
}

function stripLeadingTableRules(line: string): { rest: string; sawTop: boolean; sawMid: boolean; sawBottom: boolean } {
  let s = line.trim();
  let sawTop = false;
  let sawMid = false;
  let sawBottom = false;
  let guard = 0;

  while (s && guard++ < 120) {
    let matched = false;
    const simpleRule = /^\\(toprule|midrule|bottomrule|hline)\b(?:\[[^\]]*\])?/.exec(s);
    if (simpleRule) {
      if (simpleRule[1] === 'toprule') sawTop = true;
      else if (simpleRule[1] === 'midrule' || simpleRule[1] === 'hline') sawMid = true;
      else if (simpleRule[1] === 'bottomrule') sawBottom = true;
      s = s.slice(simpleRule[0].length).trimStart();
      matched = true;
    }
    if (!matched) {
      const cmid = /^\\(cmidrule|cline|specialrule|addlinespace|noalign|rowcolor|arrayrulecolor)\b/.exec(s);
      if (cmid) {
        const name = cmid[1];
        if (name === 'cmidrule' || name === 'cline' || name === 'specialrule') sawMid = true;
        let pos = cmid[0].length;
        while (pos < s.length && /\s/.test(s[pos])) pos++;
        if (s[pos] === '(') {
          const paren = readBalancedGroup(s, pos, '(', ')');
          if (paren) pos = paren.end;
        }
        while (pos < s.length && /\s/.test(s[pos])) pos++;
        if (s[pos] === '[') {
          const opt = readBalancedGroup(s, pos, '[', ']');
          if (opt) pos = opt.end;
        }
        const argCount = name === 'specialrule' ? 3 : name === 'addlinespace' ? 0 : 1;
        for (let a = 0; a < argCount; a++) {
          const grp = readBalancedGroup(s, pos);
          if (!grp) break;
          pos = grp.end;
        }
        s = s.slice(pos).trimStart();
        matched = true;
      }
    }
    if (!matched) break;
  }

  return { rest: s, sawTop, sawMid, sawBottom };
}

export function renderLatexTableHtml(rawTex: string, bibEntries?: Record<string, BibEntry>): string | null {
  if (!rawTex) return null;
  const cleaned = stripLatexCommentsSafe(rawTex);
  const envMatch = /\\begin\{(tabular\*?|tabularx|longtable|supertabular)\}/.exec(cleaned);
  if (!envMatch) return null;
  const envName = envMatch[1];
  const endTag = `\\end{${envName}}`;
  const endIdx = cleaned.indexOf(endTag, envMatch.index + envMatch[0].length);
  if (endIdx < 0) return null;

  let pos = envMatch.index + envMatch[0].length;
  // Skip optional [t|b|c] position arg
  let ws = pos;
  while (ws < endIdx && /\s/.test(cleaned[ws])) ws++;
  if (cleaned[ws] === '[') {
    const opt = readBalancedGroup(cleaned, ws, '[', ']');
    if (opt) pos = opt.end;
  }
  // Skip width arg for tabular* and tabularx
  if (envName === 'tabular*' || envName === 'tabularx') {
    const wGrp = readBalancedGroup(cleaned, pos);
    if (wGrp) pos = wGrp.end;
  }
  const specGrp = readBalancedGroup(cleaned, pos);
  if (!specGrp) return null;
  const colAligns = parseTabularColSpec(specGrp.content);
  const body = cleaned.slice(specGrp.end, endIdx);

  const rawLines = splitAtDepthZero(body, 'rows');
  interface ParsedRow {
    cells: string[];
    ruleAbove: boolean;
  }
  const rows: ParsedRow[] = [];
  let pendingMidRule = false;
  let headerEndIdx = -1;
  let sawBooktabs = false;

  for (const rl of rawLines) {
    const { rest, sawTop, sawMid } = stripLeadingTableRules(rl);
    if (sawTop) sawBooktabs = true;
    if (sawMid) {
      pendingMidRule = true;
      if (rows.length > 0 && headerEndIdx < 0 && !sawBooktabs) {
        headerEndIdx = rows.length;
      } else if (rows.length > 0 && headerEndIdx < 0 && sawBooktabs) {
        headerEndIdx = rows.length;
      }
    }
    if (!rest.trim()) continue;
    const cells = splitAtDepthZero(rest, 'cells');
    if (cells.every((c) => !c.trim())) continue;
    rows.push({ cells, ruleAbove: pendingMidRule && rows.length > 0 });
    pendingMidRule = false;
  }

  if (rows.length === 0) return null;
  if (headerEndIdx < 0) headerEndIdx = Math.min(1, rows.length);

  const activeRowspans: number[] = [];
  const renderRow = (row: ParsedRow, isHeader: boolean): string => {
    const tag = isHeader ? 'th' : 'td';
    const cls = !isHeader && row.ruleAbove ? ' class="tr-midrule"' : '';
    const cellHtmls: string[] = [];
    let colIdx = 0;

    for (let ci = 0; ci < row.cells.length; ci++) {
      let cellRaw = row.cells[ci].trim();
      let colspan = 1;
      let rowspan = 1;
      let align: TableAlign = colAligns[colIdx] || (isHeader ? 'center' : colIdx === 0 ? 'left' : 'center');

      // Handle \multicolumn{N}{align}{content}
      const mcMatch = /^\\multicolumn\b/.exec(cellRaw);
      if (mcMatch) {
        const nGrp = readBalancedGroup(cellRaw, mcMatch[0].length);
        const aGrp = nGrp ? readBalancedGroup(cellRaw, nGrp.end) : null;
        const cGrp = aGrp ? readBalancedGroup(cellRaw, aGrp.end) : null;
        if (nGrp && aGrp && cGrp) {
          colspan = Math.max(1, parseInt(nGrp.content.trim(), 10) || 1);
          const mcAlign = parseTabularColSpec(aGrp.content);
          if (mcAlign[0]) align = mcAlign[0];
          cellRaw = cGrp.content.trim();
        }
      }

      // Handle \multirow[vpos]{N}[bigstruts]{width}[vmove]{content}
      const mrMatch = /\\multirow\b/.exec(cellRaw);
      if (mrMatch) {
        let mPos = mrMatch.index + mrMatch[0].length;
        if (cellRaw[mPos] === '[') {
          const opt = readBalancedGroup(cellRaw, mPos, '[', ']');
          if (opt) mPos = opt.end;
        }
        const nGrp = readBalancedGroup(cellRaw, mPos);
        if (nGrp) {
          mPos = nGrp.end;
          if (cellRaw[mPos] === '[') {
            const opt = readBalancedGroup(cellRaw, mPos, '[', ']');
            if (opt) mPos = opt.end;
          }
          const wGrp = readBalancedGroup(cellRaw, mPos);
          if (wGrp) {
            mPos = wGrp.end;
            if (cellRaw[mPos] === '[') {
              const opt = readBalancedGroup(cellRaw, mPos, '[', ']');
              if (opt) mPos = opt.end;
            }
            const cGrp = readBalancedGroup(cellRaw, mPos);
            if (cGrp) {
              rowspan = Math.max(1, Math.abs(parseInt(nGrp.content.trim(), 10) || 1));
              cellRaw = cGrp.content.trim();
            }
          }
        }
      }

      // Skip empty placeholder cells covered by an active \multirow from a previous row
      if (colspan === 1 && !cellRaw && (activeRowspans[colIdx] || 0) > 0) {
        activeRowspans[colIdx] -= 1;
        colIdx += 1;
        continue;
      }

      if (rowspan > 1) {
        for (let c = 0; c < colspan; c++) {
          activeRowspans[colIdx + c] = rowspan - 1;
        }
      }

      const cleanedCell = cleanTableCellContent(cellRaw);
      const rendered = cleanedCell ? renderAcademicText(cleanedCell, bibEntries) : '';
      const attrs = [
        colspan > 1 ? `colspan="${colspan}"` : '',
        rowspan > 1 ? `rowspan="${rowspan}"` : '',
        `style="text-align:${align};"`,
      ]
        .filter(Boolean)
        .join(' ');
      cellHtmls.push(`<${tag} ${attrs}>${rendered}</${tag}>`);
      colIdx += colspan;
    }

    // Decrement any trailing active rowspans not explicitly emitted on this row
    for (let k = colIdx; k < activeRowspans.length; k++) {
      if (activeRowspans[k] > 0) activeRowspans[k] -= 1;
    }

    return `<tr${cls}>${cellHtmls.join('')}</tr>`;
  };

  const headRows = rows.slice(0, headerEndIdx).map((r) => renderRow(r, true)).join('');
  const bodyRows = rows.slice(headerEndIdx).map((r) => renderRow(r, false)).join('');
  return `<div class="tex-table-scroll"><table class="tex-table">${headRows ? `<thead>${headRows}</thead>` : ''}${bodyRows ? `<tbody>${bodyRows}</tbody>` : ''}</table></div>`;
}
