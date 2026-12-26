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
    src = src.replace(/\\(?:textit|emph)\{([^{}]*)\}/g, '*$1*');
    src = src.replace(/\\texttt\{([^{}]*)\}/g, '`$1`');
  }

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
