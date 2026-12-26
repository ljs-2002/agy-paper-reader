import { ContentBlock, DiffBlockPair, DiffToken, PaperDocument } from './types.js';

/**
 * Tokenize text into words, CJK characters, LaTeX commands, punctuation, and whitespace
 * so inline word-diff produces clean, human-readable red/green spans for both EN and ZH.
 */
export function tokenizeForDiff(text: string): string[] {
  if (!text) return [];
  const tokens: string[] = [];
  const re = /(\\cite(?:p|t|alp|alt|year|author)?\*?(?:\[[^\]]*\])*\{[^}]+\}|\\(?:eq)?ref\{[^}]+\}|\\[a-zA-Z@]+\*?|[A-Za-z0-9_]+(?:['’-][A-Za-z0-9_]+)*|[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]|\s+|[^\sA-Za-z0-9_\u4e00-\u9fff])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    tokens.push(m[0]);
  }
  return tokens;
}

function mergeAdjacentTokens(tokens: DiffToken[]): DiffToken[] {
  const out: DiffToken[] = [];
  for (const t of tokens) {
    if (!t.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.op === t.op) {
      prev.text += t.text;
    } else {
      out.push({ op: t.op, text: t.text });
    }
  }
  return out;
}

/**
 * Compute word/token-level LCS diff with prefix/suffix trimming and fallback cap for huge inputs.
 */
export function diffTextTokens(oldText: string, newText: string): DiffToken[] {
  const a = oldText || '';
  const b = newText || '';
  if (a === b) return a ? [{ op: 'eq', text: a }] : [];
  if (!a) return [{ op: 'ins', text: b }];
  if (!b) return [{ op: 'del', text: a }];

  const tokA = tokenizeForDiff(a);
  const tokB = tokenizeForDiff(b);

  let start = 0;
  while (start < tokA.length && start < tokB.length && tokA[start] === tokB[start]) {
    start++;
  }
  let endA = tokA.length - 1;
  let endB = tokB.length - 1;
  while (endA >= start && endB >= start && tokA[endA] === tokB[endB]) {
    endA--;
    endB--;
  }

  const prefix = start > 0 ? tokA.slice(0, start).join('') : '';
  const suffix = endA + 1 < tokA.length ? tokA.slice(endA + 1).join('') : '';

  const midA = tokA.slice(start, endA + 1);
  const midB = tokB.slice(start, endB + 1);

  const tokens: DiffToken[] = [];
  if (prefix) tokens.push({ op: 'eq', text: prefix });

  if (midA.length === 0) {
    if (midB.length > 0) tokens.push({ op: 'ins', text: midB.join('') });
  } else if (midB.length === 0) {
    tokens.push({ op: 'del', text: midA.join('') });
  } else if (midA.length * midB.length > 350_000) {
    // Line/sentence fallback for extremely large blocks so UI never stalls
    tokens.push({ op: 'del', text: midA.join('') });
    tokens.push({ op: 'ins', text: midB.join('') });
  } else {
    const n = midA.length;
    const m = midB.length;
    const dp = new Uint32Array((n + 1) * (m + 1));
    const stride = m + 1;
    for (let i = n - 1; i >= 0; i--) {
      const row = i * stride;
      const nextRow = (i + 1) * stride;
      for (let j = m - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[row + j] = dp[nextRow + j + 1] + 1;
        } else {
          const down = dp[nextRow + j];
          const right = dp[row + j + 1];
          dp[row + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        tokens.push({ op: 'eq', text: midA[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
        tokens.push({ op: 'del', text: midA[i] });
        i++;
      } else {
        tokens.push({ op: 'ins', text: midB[j] });
        j++;
      }
    }
    while (i < n) tokens.push({ op: 'del', text: midA[i++] });
    while (j < m) tokens.push({ op: 'ins', text: midB[j++] });
  }

  if (suffix) tokens.push({ op: 'eq', text: suffix });
  return mergeAdjacentTokens(tokens);
}

function normKey(text: string): string {
  return (text || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function jaccardSimilarity(a: string, b: string): number {
  const setA = new Set(normKey(a).split(/[^a-z0-9\u4e00-\u9fff]+/).filter(Boolean));
  const setB = new Set(normKey(b).split(/[^a-z0-9\u4e00-\u9fff]+/).filter(Boolean));
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const w of setA) {
    if (setB.has(w)) inter++;
  }
  return inter / (setA.size + setB.size - inter);
}

interface FlatBlockEntry {
  sectionId: string;
  sectionTitleEn: string;
  sectionTitleZh?: string;
  sourceFile?: string;
  block: ContentBlock;
}

function flattenDoc(doc: PaperDocument): FlatBlockEntry[] {
  const out: FlatBlockEntry[] = [];
  for (const sec of doc.sections || []) {
    for (const blk of sec.blocks || []) {
      out.push({
        sectionId: sec.id,
        sectionTitleEn: sec.titleEn,
        sectionTitleZh: sec.titleZh,
        sourceFile: sec.sourceFile || blk.sourceSpan?.fileRelPath,
        block: blk,
      });
    }
  }
  return out;
}

function blockPrimaryEn(blk: ContentBlock): string {
  return blk.type === 'figure' ? blk.captionEn || blk.en || '' : blk.en || '';
}

function blockPrimaryZh(blk: ContentBlock): string {
  return (blk.type === 'figure' ? blk.captionZh : blk.zh) || '';
}

/**
 * Align blocks between baseline (oldDoc) and target (newDoc) documents.
 * Uses content-first exact match within same section first (preventing insertion shift misalignment),
 * then exact blockId match for in-place edits, then text similarity alignment.
 */
export function diffDocuments(oldDoc: PaperDocument, newDoc: PaperDocument): DiffBlockPair[] {
  const oldFlat = flattenDoc(oldDoc);
  const newFlat = flattenDoc(newDoc);

  const oldById = new Map<string, number>();
  oldFlat.forEach((e, idx) => oldById.set(e.block.id, idx));

  const matchedOld = new Set<number>();
  const matchedNew = new Set<number>();
  const pairs: Array<{ oldIdx: number | null; newIdx: number | null; order: number }> = [];

  // Pass 0: content-first exact match within same section & block type (prevents insertion shift bugs)
  newFlat.forEach((nf, nIdx) => {
    const nSec = normKey(nf.sectionTitleEn);
    const nKey = normKey(blockPrimaryEn(nf.block));
    if (!nKey) return;
    let exactSameIdIdx = -1;
    let firstMatchIdx = -1;
    for (let oIdx = 0; oIdx < oldFlat.length; oIdx++) {
      if (matchedOld.has(oIdx)) continue;
      const of = oldFlat[oIdx];
      if (of.block.type !== nf.block.type) continue;
      if (normKey(of.sectionTitleEn) !== nSec) continue;
      if (normKey(blockPrimaryEn(of.block)) !== nKey) continue;
      if (of.block.id === nf.block.id) {
        exactSameIdIdx = oIdx;
        break;
      }
      if (firstMatchIdx < 0) firstMatchIdx = oIdx;
    }
    const pick = exactSameIdIdx >= 0 ? exactSameIdIdx : firstMatchIdx;
    if (pick >= 0) {
      matchedOld.add(pick);
      matchedNew.add(nIdx);
      pairs.push({ oldIdx: pick, newIdx: nIdx, order: nIdx * 2 });
    }
  });

  // Pass 1: exact block ID match for remaining (edited in-place) blocks
  newFlat.forEach((nf, nIdx) => {
    if (matchedNew.has(nIdx)) return;
    const oIdx = oldById.get(nf.block.id);
    if (oIdx !== undefined && !matchedOld.has(oIdx)) {
      const of = oldFlat[oIdx];
      if (of.block.type !== nf.block.type) return;
      const sameSec = normKey(of.sectionTitleEn) === normKey(nf.sectionTitleEn);
      const sim = jaccardSimilarity(blockPrimaryEn(of.block), blockPrimaryEn(nf.block));
      if (sameSec || sim >= 0.28 || of.block.type === 'figure') {
        matchedOld.add(oIdx);
        matchedNew.add(nIdx);
        pairs.push({ oldIdx: oIdx, newIdx: nIdx, order: nIdx * 2 });
      }
    }
  });

  // Pass 2: match remaining blocks in same section by text similarity
  newFlat.forEach((nf, nIdx) => {
    if (matchedNew.has(nIdx)) return;
    let bestOld = -1;
    let bestScore = 0.35;
    oldFlat.forEach((of, oIdx) => {
      if (matchedOld.has(oIdx)) return;
      if (of.block.type !== nf.block.type) return;
      const secBonus = normKey(of.sectionTitleEn) === normKey(nf.sectionTitleEn) ? 0.15 : 0;
      const score = jaccardSimilarity(blockPrimaryEn(of.block), blockPrimaryEn(nf.block)) + secBonus;
      if (score > bestScore) {
        bestScore = score;
        bestOld = oIdx;
      }
    });
    if (bestOld >= 0) {
      matchedOld.add(bestOld);
      matchedNew.add(nIdx);
      pairs.push({ oldIdx: bestOld, newIdx: nIdx, order: nIdx * 2 });
    }
  });

  // Pass 3: unmatched new blocks -> added
  newFlat.forEach((_nf, nIdx) => {
    if (!matchedNew.has(nIdx)) {
      pairs.push({ oldIdx: null, newIdx: nIdx, order: nIdx * 2 });
    }
  });

  // Pass 4: unmatched old blocks -> removed (insert near nearest matched neighbor)
  oldFlat.forEach((of, oIdx) => {
    if (matchedOld.has(oIdx)) return;
    let anchorOrder = -1;
    for (let k = oIdx - 1; k >= 0; k--) {
      const found = pairs.find((p) => p.oldIdx === k && p.newIdx !== null);
      if (found) {
        anchorOrder = found.order + 1;
        break;
      }
    }
    if (anchorOrder < 0) {
      // Try same section in newFlat
      const secIdx = newFlat.findIndex((nf) => normKey(nf.sectionTitleEn) === normKey(of.sectionTitleEn));
      anchorOrder = secIdx >= 0 ? secIdx * 2 - 0.5 : newFlat.length * 2 + oIdx;
    }
    pairs.push({ oldIdx: oIdx, newIdx: null, order: anchorOrder });
  });

  pairs.sort((a, b) => a.order - b.order);

  return pairs.map((p, idx) => {
    const of = p.oldIdx !== null ? oldFlat[p.oldIdx] : null;
    const nf = p.newIdx !== null ? newFlat[p.newIdx] : null;
    const ref = nf || of!;
    const oldBlk = of?.block || null;
    const newBlk = nf?.block || null;

    let status: DiffBlockPair['status'] = 'unchanged';
    let enTokens: DiffToken[] | undefined;
    let zhTokens: DiffToken[] | undefined;

    if (!oldBlk && newBlk) {
      status = 'added';
      const newEn = blockPrimaryEn(newBlk);
      const newZh = blockPrimaryZh(newBlk);
      enTokens = newEn ? [{ op: 'ins', text: newEn }] : [];
      zhTokens = newZh ? [{ op: 'ins', text: newZh }] : [];
    } else if (oldBlk && !newBlk) {
      status = 'removed';
      const oldEn = blockPrimaryEn(oldBlk);
      const oldZh = blockPrimaryZh(oldBlk);
      enTokens = oldEn ? [{ op: 'del', text: oldEn }] : [];
      zhTokens = oldZh ? [{ op: 'del', text: oldZh }] : [];
    } else if (oldBlk && newBlk) {
      const oldEn = blockPrimaryEn(oldBlk);
      const newEn = blockPrimaryEn(newBlk);
      const oldZh = blockPrimaryZh(oldBlk);
      const newZh = blockPrimaryZh(newBlk);
      const oldCmp = (oldBlk.rawTex ?? oldEn).trim();
      const newCmp = (newBlk.rawTex ?? newEn).trim();
      const textDiffers = oldEn.trim() !== newEn.trim() || oldCmp !== newCmp;
      const zhDiffers = oldZh.trim() !== newZh.trim();
      if (textDiffers || zhDiffers) {
        status = 'modified';
        enTokens = diffTextTokens(oldEn, newEn);
        if (oldZh || newZh) {
          zhTokens = diffTextTokens(oldZh, newZh);
        }
      } else {
        status = 'unchanged';
      }
    }

    return {
      key: `${newBlk?.id || oldBlk?.id || 'blk'}_${idx}`,
      sectionId: ref.sectionId,
      sectionTitleEn: ref.sectionTitleEn,
      sectionTitleZh: ref.sectionTitleZh,
      sourceFile: ref.sourceFile,
      status,
      oldBlock: oldBlk,
      newBlock: newBlk,
      enTokens,
      zhTokens,
    };
  });
}

/**
 * Produce a latexdiff-style highlighted LaTeX string (using \textcolor{blue}{...} and \sout{...})
 * while leaving pure LaTeX commands intact as much as possible.
 */
export function buildHighlightedLatexDiff(oldTex: string, newTex: string): string {
  if (oldTex === newTex) return newTex;
  const tokens = diffTextTokens(oldTex, newTex);
  const parts: string[] = [];
  for (const t of tokens) {
    if (t.op === 'eq') {
      parts.push(t.text);
    } else if (t.op === 'ins') {
      if (!t.text.trim()) {
        parts.push(t.text);
      } else {
        parts.push(`\\pradd{${t.text}}`);
      }
    } else if (t.op === 'del') {
      if (!t.text.trim()) {
        // skip pure whitespace deletions
      } else {
        parts.push(`\\prdel{${t.text}}`);
      }
    }
  }
  return parts.join('');
}

export const REVISED_TEX_PREAMBLE_MACROS = [
  '% --- Paper Reader Revised Highlight Macros ---',
  '\\usepackage{xcolor}',
  '\\usepackage[normalem]{ulem}',
  '\\providecommand{\\pradd}[1]{\\textcolor{blue}{#1}}',
  '\\providecommand{\\prdel}[1]{\\textcolor{red}{\\sout{#1}}}',
  '% -------------------------------------------',
].join('\n');
