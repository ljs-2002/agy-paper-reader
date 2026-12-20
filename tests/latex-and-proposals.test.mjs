import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync, spawn } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const serverBundle = path.join(root, 'dist', 'server.cjs');

// Minimal valid 1x1 PNG bytes
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2mAAAAAASUVORK5CYII=',
  'base64',
);

function makeTempDir(prefix = 'pr-v2-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createSampleLatexProject(dir, withGit = false) {
  fs.mkdirSync(path.join(dir, 'sections'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'figs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'figs', 'arch.png'), TINY_PNG);

  fs.writeFileSync(
    path.join(dir, 'refs.bib'),
    `@inproceedings{smith2025fast,
  title={Fast Graph Reasoning at Scale},
  author={Alice Smith and Bob Lee},
  booktitle={Proceedings of WWW},
  year={2025}
}
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(dir, 'main.tex'),
    `\\documentclass[sigconf]{acmart}
\\graphicspath{{figs/}}
\\title{Modular Reasoning for Web Graphs}
\\begin{document}
\\maketitle
\\begin{abstract}
We present ModularGraph, a fast reasoning framework for large web graphs.
\\end{abstract}
\\input{sections/intro}
\\include{sections/method}
\\bibliographystyle{ACM-Reference-Format}
\\bibliography{refs}
\\end{document}
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(dir, 'sections', 'intro.tex'),
    `\\section{Introduction}
Modern web graphs require scalable reasoning methods \\cite{smith2025fast}.

Our proposed ModularGraph system reduces latency by 3x on billion-edge graphs.
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(dir, 'sections', 'method.tex'),
    `\\section{Methodology}
\\subsection{Core Architecture}
In ModularGraph, each node aggregates neighbor messages with bounded depth $k = 3$.

\\begin{equation}
\\mathcal{L} = \\sum_{v \\in V} \\| h_v - y_v \\|_2^2
\\label{eq:loss}
\\end{equation}

\\begin{figure}[t]
\\centering
\\includegraphics[width=0.9\\linewidth]{arch}
\\caption{Overview of the ModularGraph pipeline.}
\\label{fig:arch}
\\end{figure}
`,
    'utf8',
  );

  if (withGit) {
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test Author'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['add', 'main.tex', 'refs.bib', 'sections/intro.tex', 'sections/method.tex'], {
      cwd: dir,
      stdio: 'ignore',
    });
    execFileSync('git', ['commit', '-m', 'initial draft'], { cwd: dir, stdio: 'ignore' });
    // Unrelated untracked file that must NOT be committed by version tagging
    fs.writeFileSync(path.join(dir, 'scratch_notes.txt'), 'do not commit me', 'utf8');
  }
}

async function runMcpSessionSequential(dataDir, steps) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [serverBundle, '--data-dir', dataDir], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const responses = new Map();
    let stdoutBuf = '';
    let stderrBuf = '';
    let idx = 0;

    function sendNext() {
      while (idx < steps.length) {
        const req = steps[idx++];
        child.stdin.write(JSON.stringify(req) + '\n');
        if (req.id !== undefined) return;
      }
      child.stdin.end();
    }

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined) {
            responses.set(msg.id, msg);
            sendNext();
          }
        } catch {
          // ignore non-json
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0 && responses.size === 0) {
        reject(new Error(`Server exited with ${code}: ${stderrBuf}`));
      } else {
        resolve(responses);
      }
    });

    sendNext();
  });
}

function initSteps() {
  return [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'stage1-test', version: '1.0.0' },
      },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
  ];
}

test('Multi-file LaTeX import, Git-first versioning, diff + zh-cache, revised .tex export, proposals, and persistent undo across restarts', async () => {
  const dataDir = makeTempDir('pr-data-');
  const projDir = makeTempDir('pr-latex-git-');
  try {
    createSampleLatexProject(projDir, true);

    // On Windows, exercise 8.3 short paths (e.g., C:\Users\RUNNER~1\... on GitHub Actions) end-to-end
    let importProjDir = projDir;
    if (process.platform === 'win32') {
      try {
        const shortOut = execFileSync('cmd.exe', ['/d', '/c', `for %I in ("${projDir}") do @echo %~sI`], {
          encoding: 'utf8',
          windowsHide: true,
          windowsVerbatimArguments: true,
        }).trim();
        if (shortOut && fs.existsSync(shortOut)) {
          importProjDir = shortOut;
        }
      } catch {
        // fallback to projDir
      }
    }

    // Session 1: Import LaTeX project, verify structure & figure loading
    const s1 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'app_import_latex_project',
          arguments: { project_dir: importProjDir },
        },
      },
    ]);

    const imported = s1.get(2).result.structuredContent;
    assert.equal(imported.paper.sourceType, 'latex');
    assert.equal(imported.paper.titleEn, 'Modular Reasoning for Web Graphs');
    assert.ok(imported.chapterFiles.includes('sections/intro.tex'));
    assert.ok(imported.chapterFiles.includes('sections/method.tex'));
    assert.ok(imported.paper.bibEntries.smith2025fast);
    assert.equal(imported.paper.bibEntries.smith2025fast.year, '2025');

    const paperId = imported.paper.paperId;
    const introSec = imported.paper.sections.find((s) => s.sourceFile === 'sections/intro.tex');
    const methodSubSec = imported.paper.sections.find((s) => s.sourceFile === 'sections/method.tex' && s.level === 2);
    assert.ok(introSec && methodSubSec, 'Should parse sections from both intro.tex and method.tex');

    const introPara2 = introSec.blocks[1];
    const methodPara1 = methodSubSec.blocks[0];
    const figBlock = methodSubSec.blocks.find((b) => b.type === 'figure');
    assert.ok(figBlock?.figureFile?.startsWith('latex-fig:'), 'Should resolve local PNG figure');

    // Session 2: Translate, create Git version v1.0, submit 2-variant proposal with ripple edit, switch variant, accept batch
    const s2 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'app_get_figure',
          arguments: { paper_id: paperId, image_file: figBlock.figureFile },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'update_translations',
          arguments: {
            paper_id: paperId,
            paragraphs: {
              [introPara2.id]: '我们提出的 ModularGraph 系统在十亿边图上将延迟降低了 3 倍。',
              [methodPara1.id]: '在 ModularGraph 中，每个节点以有界深度 k=3 聚合邻居消息。',
            },
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'app_create_version',
          arguments: { paper_id: paperId, tag_name: 'v1.0', message: 'Baseline draft' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'propose_revisions',
          arguments: {
            paper_id: paperId,
            title: 'Rename system & sharpen latency claim',
            source: 'agent',
            variants: [
              {
                id: 'var_a',
                label: '方案 A（保守）',
                hunks: [
                  {
                    block_id: introPara2.id,
                    role: 'primary',
                    proposed_tex: 'Our ModularGraph framework lowers end-to-end latency by 3.2x on billion-edge web graphs.',
                    proposed_zh: '我们的 ModularGraph 框架在十亿边网络图上将端到端延迟降低了 3.2 倍。',
                  },
                ],
              },
              {
                id: 'var_b',
                label: '方案 B（同步更名 + 联动）',
                hunks: [
                  {
                    block_id: introPara2.id,
                    role: 'primary',
                    reason: 'Highlight real speedup',
                    proposed_tex: 'Our proposed HyperGraphEngine reduces end-to-end latency by 4x on billion-edge graphs.',
                    proposed_zh: '我们提出的 HyperGraphEngine 在十亿边图上将端到端延迟降低了 4 倍。',
                  },
                  {
                    block_id: methodPara1.id,
                    role: 'ripple',
                    reason: 'Keep system name consistent across Method chapter',
                    proposed_tex: 'In HyperGraphEngine, each node aggregates neighbor messages with bounded depth $k = 3$.',
                    proposed_zh: '在 HyperGraphEngine 中，每个节点以有界深度 k=3 聚合邻居消息。',
                  },
                ],
              },
            ],
          },
        },
      },
    ]);

    assert.ok(s2.get(2).result.structuredContent.dataUrl.startsWith('data:image/png;base64,'));
    const verRes = s2.get(4).result.structuredContent;
    assert.equal(verRes.mode, 'git');
    assert.equal(verRes.version.id, 'git:v1.0');

    // Verify scratch_notes.txt was NOT committed into Git and no zh-cache polluted the repo
    const gitStatus = execFileSync('git', ['status', '--porcelain'], { cwd: projDir, encoding: 'utf8' });
    assert.ok(gitStatus.includes('?? scratch_notes.txt'), 'Unrelated untracked files must remain untouched');
    assert.ok(!fs.existsSync(path.join(projDir, 'zh-cache')), 'zh-cache must stay in plugin dataDir, never Git repo');

    const batchId = s2.get(5).result.structuredContent.batchId;

    // Session 3: Select var_b, accept batch atomically, compare tag:v1.0 vs working, export revised .tex
    const s3 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'app_select_proposal_variant',
          arguments: { paper_id: paperId, batch_id: batchId, variant_id: 'var_b' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'app_accept_proposal_batch',
          arguments: { paper_id: paperId, batch_id: batchId },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'app_compare_versions',
          arguments: { paper_id: paperId, base_ref: 'git:v1.0', target_ref: 'working' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'app_export_revised_latex',
          arguments: { paper_id: paperId, base_ref: 'git:v1.0', target_ref: 'working' },
        },
      },
    ]);

    const accepted = s3.get(3).result.structuredContent;
    assert.equal(accepted.undoCount, 1);
    const diskIntroAfter = fs.readFileSync(path.join(projDir, 'sections', 'intro.tex'), 'utf8');
    const diskMethodAfter = fs.readFileSync(path.join(projDir, 'sections', 'method.tex'), 'utf8');
    assert.ok(diskIntroAfter.includes('HyperGraphEngine reduces end-to-end latency by 4x'));
    assert.ok(diskMethodAfter.includes('In HyperGraphEngine, each node aggregates'));

    // Check synced proposedZh immediately applied
    const updatedIntroBlk = accepted.paper.sections
      .flatMap((s) => s.blocks)
      .find((b) => b.id === introPara2.id);
    assert.equal(updatedIntroBlk.zh, '我们提出的 HyperGraphEngine 在十亿边图上将端到端延迟降低了 4 倍。');
    assert.equal(updatedIntroBlk.zhStale, false);

    // Verify Diff pairs contain both English diff tokens AND old/new Chinese translations!
    assert.ok(
      !s3.get(4).result.isError,
      `app_compare_versions failed: ${JSON.stringify(s3.get(4).result.content)}`,
    );
    const diffRes = s3.get(4).result.structuredContent;
    assert.equal(diffRes.stats.modified, 2);
    const modPair = diffRes.pairs.find((p) => p.status === 'modified' && p.newBlock?.id === introPara2.id);
    assert.ok(modPair, 'Should find modified intro paragraph pair');
    assert.ok(modPair.enTokens.some((t) => t.op === 'del') && modPair.enTokens.some((t) => t.op === 'ins'));
    assert.equal(modPair.oldBlock.zh, '我们提出的 ModularGraph 系统在十亿边图上将延迟降低了 3 倍。');
    assert.equal(modPair.newBlock.zh, '我们提出的 HyperGraphEngine 在十亿边图上将端到端延迟降低了 4 倍。');
    assert.ok(modPair.zhTokens.some((t) => t.op === 'ins'));

    // Verify Revised Highlight .tex export
    const revExport = s3.get(5).result.structuredContent;
    assert.ok(fs.existsSync(revExport.exportDir));
    const revisedMain = fs.readFileSync(path.join(revExport.exportDir, 'main.tex'), 'utf8');
    const revisedIntro = fs.readFileSync(path.join(revExport.exportDir, 'sections', 'intro.tex'), 'utf8');
    assert.ok(revisedMain.includes('\\providecommand{\\pradd}'));
    assert.ok(revisedIntro.includes('\\pradd{') && revisedIntro.includes('\\prdel{'));

    // Session 4 (FRESH SERVER PROCESS RESTART!): Verify persistent Undo & Redo across restarts!
    const s4 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_undo_edit', arguments: { paper_id: paperId } },
      },
    ]);

    const undone = s4.get(2).result.structuredContent;
    assert.equal(undone.undoCount, 0);
    assert.equal(undone.redoCount, 1);
    assert.ok(
      fs.readFileSync(path.join(projDir, 'sections', 'intro.tex'), 'utf8').includes('ModularGraph system reduces latency by 3x'),
      'Persistent undo across process restart must revert intro.tex on disk',
    );
    assert.ok(
      fs.readFileSync(path.join(projDir, 'sections', 'method.tex'), 'utf8').includes('In ModularGraph, each node'),
      'Persistent undo across process restart must revert ripple edit in method.tex',
    );

    // Redo in Session 5 (must also return updated proposals with re-accepted status)
    const s5 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_redo_edit', arguments: { paper_id: paperId } },
      },
    ]);
    const redone = s5.get(2).result.structuredContent;
    assert.equal(redone.undoCount, 1);
    assert.ok(Array.isArray(redone.proposals));
    const redoneBatch = redone.proposals.find((b) => b.id === batchId);
    assert.equal(redoneBatch?.status, 'resolved');
    const redoneVar = redoneBatch.variants.find((v) => v.id === 'var_b');
    assert.ok(redoneVar?.hunks.every((h) => h.status === 'accepted'), 'Redo must re-mark variant hunks as accepted');
    assert.ok(fs.readFileSync(path.join(projDir, 'sections', 'intro.tex'), 'utf8').includes('HyperGraphEngine'));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

test('Non-Git LaTeX snapshot fallback, manual .tex edit, deadlines/glossary persistence, and aux cleanup', async () => {
  const dataDir = makeTempDir('pr-data-nogit-');
  const projDir = makeTempDir('pr-latex-nogit-');
  try {
    createSampleLatexProject(projDir, false);
    // Drop temporary LaTeX aux files + files that MUST NOT be deleted (.bbl, .ist, unrelated train.log)
    fs.writeFileSync(path.join(projDir, 'main.aux'), 'aux', 'utf8');
    fs.writeFileSync(path.join(projDir, 'main.log'), 'log', 'utf8');
    fs.writeFileSync(path.join(projDir, 'sections', 'intro.aux'), 'aux', 'utf8');
    fs.writeFileSync(path.join(projDir, 'main.bbl'), 'bbl keep', 'utf8');
    fs.writeFileSync(path.join(projDir, 'custom.ist'), 'ist keep', 'utf8');
    fs.writeFileSync(path.join(projDir, 'train.log'), 'training log keep', 'utf8');

    const s1 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_import_latex_project', arguments: { project_dir: projDir } },
      },
    ]);
    const paper = s1.get(2).result.structuredContent.paper;
    const paperId = paper.paperId;
    const introBlk = paper.sections.find((s) => s.sourceFile === 'sections/intro.tex').blocks[0];

    const s2 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'app_create_version',
          arguments: { paper_id: paperId, tag_name: 'snap-1', message: 'Before manual edit' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'app_edit_block_tex',
          arguments: {
            paper_id: paperId,
            block_id: introBlk.id,
            new_raw_tex: 'Modern large-scale web graphs urgently require scalable reasoning methods \\cite{smith2025fast}.',
            new_zh: '现代大规模网络图迫切需要可扩展的推理方法。',
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'app_save_deadlines',
          arguments: {
            paper_id: paperId,
            deadlines: {
              venueName: 'WWW 2027',
              fullPaperDeadline: {
                label: 'Full Paper',
                rawInput: '2027-10-15 23:59',
                inputMode: 'aoe',
                isoUtc: '2027-10-16T11:59:00.000Z',
              },
            },
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'app_save_glossary',
          arguments: {
            paper_id: paperId,
            glossary: {
              rules: [{ id: 'g1', term: 'ModularGraph', preferred: 'ModularGraph', avoid: 'modular graph' }],
              styleNotes: 'Use American English consistently.',
            },
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'app_clean_aux', arguments: { paper_id: paperId } },
      },
    ]);

    const snapRes = s2.get(2).result.structuredContent;
    assert.equal(snapRes.mode, 'snapshot');
    assert.ok(snapRes.version.id.startsWith('snap:'));

    const editRes = s2.get(3).result.structuredContent;
    assert.equal(editRes.undoCount, 1);
    assert.ok(fs.readFileSync(path.join(projDir, 'sections', 'intro.tex'), 'utf8').includes('urgently require'));

    assert.equal(s2.get(4).result.structuredContent.paper.deadlines.venueName, 'WWW 2027');
    assert.equal(s2.get(5).result.structuredContent.paper.glossary.rules[0].preferred, 'ModularGraph');

    const cleanRes = s2.get(6).result.structuredContent;
    assert.equal(cleanRes.removed.length, 3);
    assert.ok(!fs.existsSync(path.join(projDir, 'main.aux')));
    assert.ok(!fs.existsSync(path.join(projDir, 'main.log')));
    assert.ok(fs.existsSync(path.join(projDir, 'main.bbl')), '.bbl must be preserved');
    assert.ok(fs.existsSync(path.join(projDir, 'custom.ist')), '.ist must be preserved');
    assert.ok(fs.existsSync(path.join(projDir, 'train.log')), 'unrelated train.log must be preserved');
    assert.ok(fs.existsSync(path.join(projDir, 'main.tex')));

    // Compare local snapshot vs working
    const s3 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'app_compare_versions',
          arguments: { paper_id: paperId, base_ref: snapRes.version.id, target_ref: 'working' },
        },
      },
    ]);
    assert.equal(s3.get(2).result.structuredContent.stats.modified, 1);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

test('Cross-review regressions: parser center-env prose, stale proposal guard, zh-cache CJK tags, revised main.tex macros, zhStale persistence, and upsert_paper guard', async () => {
  const dataDir = makeTempDir('pr-data-reg-');
  const projDir = makeTempDir('pr-latex-reg-');
  try {
    createSampleLatexProject(projDir, false);
    // Add a direct paragraph + \begin{center} in main.tex to test both prose preservation and main.tex revised export macro injection
    fs.writeFileSync(
      path.join(projDir, 'main.tex'),
      `\\documentclass[sigconf]{acmart}
\\graphicspath{{figs/}}
\\title{Modular Reasoning for Web Graphs}
\\begin{document}
\\maketitle
\\begin{abstract}
We present ModularGraph, a fast reasoning framework for large web graphs.
\\end{abstract}
\\section{Preface}
Important prose right before a centered block must never be dropped.
\\begin{center}
Centered callout line.
\\end{center}
\\input{sections/intro}
\\include{sections/method}
\\bibliographystyle{ACM-Reference-Format}
\\bibliography{refs}
\\end{document}
`,
      'utf8',
    );

    const s1 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_import_latex_project', arguments: { project_dir: projDir } },
      },
    ]);
    const imported = s1.get(2).result.structuredContent;
    const paperId = imported.paper.paperId;

    // 1. Verify paragraph right before \begin{center} was preserved
    const prefaceSec = imported.paper.sections.find((s) => s.titleEn.includes('Preface'));
    assert.ok(prefaceSec, 'Should parse Preface section in main.tex');
    assert.ok(
      prefaceSec.blocks.some((b) => b.en.includes('Important prose right before a centered block')),
      'Prose preceding \\begin{center} must not be dropped',
    );
    const prefaceBlk = prefaceSec.blocks.find((b) => b.en.includes('Important prose right before'));
    const introBlk = imported.paper.sections.find((s) => s.sourceFile === 'sections/intro.tex').blocks[0];

    // 2. Test CJK version tags do NOT collide in zh-cache, AND revised export injects \providecommand{\pradd} when main.tex itself changed!
    const s2 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'update_translations',
          arguments: {
            paper_id: paperId,
            paragraphs: {
              [prefaceBlk.id]: '初稿前言中文。',
              [introBlk.id]: '初稿引言中文。',
            },
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'app_create_version', arguments: { paper_id: paperId, tag_name: '初稿' } },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'app_edit_block_tex',
          arguments: {
            paper_id: paperId,
            block_id: prefaceBlk.id,
            new_raw_tex: 'Updated preface prose right before a centered block.',
            new_zh: '终稿前言中文。',
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'app_create_version', arguments: { paper_id: paperId, tag_name: '终稿' } },
      },
    ]);

    const cjkVer1 = s2.get(3).result.structuredContent.version.id;
    const cjkVer2 = s2.get(5).result.structuredContent.version.id;
    // Compare using actual returned snapshot IDs in a clean call to verify separate zh-cache files
    const s2b = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'app_compare_versions',
          arguments: { paper_id: paperId, base_ref: cjkVer1, target_ref: cjkVer2 },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'app_export_revised_latex',
          arguments: { paper_id: paperId, base_ref: cjkVer1, target_ref: cjkVer2 },
        },
      },
    ]);
    const cjkDiff = s2b.get(2).result.structuredContent;
    const prefacePair = cjkDiff.pairs.find((p) => p.status === 'modified' && p.newBlock?.id === prefaceBlk.id);
    assert.ok(prefacePair, 'Should find modified preface pair');
    assert.equal(prefacePair.oldBlock.zh, '初稿前言中文。', 'CJK tag 初稿 zh-cache must not be overwritten by 终稿');
    assert.equal(prefacePair.newBlock.zh, '终稿前言中文。');

    const revDir = s2b.get(3).result.structuredContent.exportDir;
    const revisedMainTex = fs.readFileSync(path.join(revDir, 'main.tex'), 'utf8');
    assert.ok(revisedMainTex.includes('\\pradd{'), 'Modified main.tex should contain \\pradd markup');
    assert.ok(
      revisedMainTex.includes('\\providecommand{\\pradd}'),
      'Preamble must still inject \\providecommand{\\pradd} even when main.tex body already contains \\pradd',
    );

    // 3. Test zhStale stays true across TWO consecutive disk reparses when English changes externally
    const introPath = path.join(projDir, 'sections', 'intro.tex');
    fs.writeFileSync(
      introPath,
      fs.readFileSync(introPath, 'utf8').replace('Modern web graphs', 'Contemporary web graphs'),
      'utf8',
    );
    const s3 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_reload_latex', arguments: { paper_id: paperId } },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'app_reload_latex', arguments: { paper_id: paperId } },
      },
    ]);
    const blkAfter1 = s3.get(2).result.structuredContent.paper.sections
      .flatMap((s) => s.blocks)
      .find((b) => b.id === introBlk.id);
    const blkAfter2 = s3.get(3).result.structuredContent.paper.sections
      .flatMap((s) => s.blocks)
      .find((b) => b.id === introBlk.id);
    assert.equal(blkAfter1.zhStale, true, '1st reparse after EN change should set zhStale=true');
    assert.equal(blkAfter2.zhStale, true, '2nd reparse must NOT clear zhStale');

    // 4. Test stale proposal rejection AND upsert_paper guard on live LaTeX papers
    const s4 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'propose_revisions',
          arguments: {
            paper_id: paperId,
            title: 'Stale test proposal',
            variants: [
              {
                id: 'v1',
                label: 'v1',
                hunks: [
                  {
                    block_id: introBlk.id,
                    proposed_tex: 'Proposed overwrite text.',
                    proposed_zh: '提议覆盖文本。',
                  },
                ],
              },
            ],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'app_get_paper', arguments: { paper_id: paperId } },
      },
    ]);
    const staleBatchId = s4.get(2).result.structuredContent.batchId;
    const staleBatch = s4.get(3).result.structuredContent.proposals.find((b) => b.id === staleBatchId);
    assert.ok(staleBatch, 'Should find newly created proposal batch');
    // Now modify intro.tex externally BEFORE accepting the proposal
    fs.writeFileSync(
      introPath,
      fs.readFileSync(introPath, 'utf8').replace('Contemporary web graphs', 'Brand new manual edit on web graphs'),
      'utf8',
    );
    const s5 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_reload_latex', arguments: { paper_id: paperId } },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'app_accept_proposal_hunk',
          arguments: {
            paper_id: paperId,
            batch_id: staleBatch.id,
            variant_id: staleBatch.variants[0].id,
            hunk_id: staleBatch.variants[0].hunks[0].id,
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'upsert_paper',
          arguments: {
            paper: {
              paperId,
              titleEn: 'Accidental overwrite',
              sections: [],
            },
          },
        },
      },
    ]);
    assert.equal(s5.get(3).result.isError, true, 'Accepting a stale proposal after external edit must fail safely');
    assert.ok(
      fs.readFileSync(introPath, 'utf8').includes('Brand new manual edit on web graphs'),
      'Newer manual edit must remain intact when stale proposal is rejected',
    );
    assert.equal(s5.get(4).result.isError, true, 'upsert_paper must refuse to overwrite a live LaTeX project');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

test('LuaLaTeX / DocumentMetadata auto-detection, global customCompileChains persistence, and multi-step custom_chain execution', async () => {
  const dataDir = makeTempDir('pr-data-lualatex-');
  const projDir = makeTempDir('pr-latex-acmart-');
  try {
    fs.writeFileSync(
      path.join(projDir, 'sigconf.tex'),
      `\\DocumentMetadata{pdfversion=2.0, pdfstandard=ua-2, testphase=latest, tagging=on, tagging-setup={math/setup=mathml-SE}, lang=en}
\\documentclass[sigconf]{acmart}
\\title{Accessible Web Systems}
\\begin{document}
\\maketitle
\\section{Intro}
Hello world.
\\end{document}
`,
      'utf8',
    );

    const runInteractive = async (fn) => {
      const child = spawn('node', [serverBundle, '--data-dir', dataDir], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdoutBuf = '';
      let nextId = 1;
      const pending = new Map();
      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const msg = JSON.parse(line);
            if (msg.id !== undefined && pending.has(msg.id)) {
              const { resolve } = pending.get(msg.id);
              pending.delete(msg.id);
              resolve(msg);
            }
          } catch {}
        }
      });
      const req = (method, params) => {
        const id = nextId++;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`timeout on ${method}`)), 10_000);
          pending.set(id, {
            resolve: (msg) => {
              clearTimeout(timer);
              resolve(msg);
            },
          });
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        });
      };
      try {
        await req('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'compile-chain-test', version: '1.0.0' },
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        return await fn((name, args) => req('tools/call', { name, arguments: args }));
      } finally {
        try {
          child.stdin.end();
          child.kill();
        } catch {}
      }
    };

    const chainId = 'chain_test_node_2step';
    let paperId = '';

    await runInteractive(async (callTool) => {
      // 1. Auto-detect lualatex_bibtex for acmart v2.22+ \DocumentMetadata
      const imp = await callTool('app_import_latex_project', { project_dir: projDir });
      const paper = imp.result.structuredContent.paper;
      paperId = paper.paperId;
      assert.equal(
        paper.latex.compile.recipe,
        'lualatex_bibtex',
        'Projects with \\DocumentMetadata must default to lualatex_bibtex',
      );

      // 2. Save reusable global customCompileChains
      const savedRes = await callTool('app_save_settings', {
        settings: {
          customCompileChains: [
            {
              id: chainId,
              name: 'Two-Step Test Chain',
              steps: [
                { tool: 'shell', args: 'node -e "console.log(\'STEP1 {main_base}\')"' },
                { tool: 'shell', args: 'node -e "console.log(\'STEP2 {main_noext}\')"' },
              ],
            },
          ],
        },
      });
      assert.equal(savedRes.result.structuredContent.settings.customCompileChains.length, 1);

      // 3. Execute multi-step custom_chain and poll until done
      const started = await callTool('app_start_compile', {
        paper_id: paperId,
        recipe: 'custom_chain',
        custom_chain_id: chainId,
      });
      assert.equal(started.result.structuredContent.compileState.recipe, 'custom_chain');
      assert.equal(started.result.structuredContent.compileState.customChainId, chainId);
      assert.equal(started.result.structuredContent.compileState.stepTotal, 2);

      let finalState = started.result.structuredContent.compileState;
      for (let i = 0; i < 40 && finalState.running; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const st = await callTool('app_get_compile_status', { paper_id: paperId });
        finalState = st.result.structuredContent.compileState;
      }
      assert.equal(finalState.running, false, 'Custom chain compile must complete');
      assert.equal(finalState.ok, true, `Custom chain failed: ${finalState.logTail}`);
      assert.equal(finalState.stepTotal, 2);
      assert.ok(finalState.logTail.includes('STEP1 sigconf.tex'), 'Placeholder {main_base} must expand');
      assert.ok(finalState.logTail.includes('STEP2 sigconf'), 'Placeholder {main_noext} must expand');
    });

    // 4. Verify persistence across MCP restart + lualatex_bibtex 4-step dispatch
    await runInteractive(async (callTool) => {
      const boot = await callTool('app_get_bootstrap', {});
      const chains = boot.result.structuredContent.settings.customCompileChains;
      assert.equal(chains.length, 1, 'customCompileChains must persist across restarts');
      assert.equal(chains[0].id, chainId);

      const loaded = await callTool('app_get_paper', { paper_id: paperId });
      assert.equal(loaded.result.structuredContent.paper.latex.compile.recipe, 'custom_chain');
      assert.equal(loaded.result.structuredContent.paper.latex.compile.customChainId, chainId);

      const luaStart = await callTool('app_start_compile', {
        paper_id: paperId,
        recipe: 'lualatex_bibtex',
      });
      const luaState = luaStart.result.structuredContent.compileState;
      assert.equal(luaState.recipe, 'lualatex_bibtex');
      assert.equal(luaState.stepTotal, 4, 'lualatex_bibtex must run 4 passes (lualatex -> bibtex -> lualatex x2)');
      await callTool('app_cancel_compile', { paper_id: paperId });
    });

    const paperJson = JSON.parse(fs.readFileSync(path.join(dataDir, 'papers', paperId, 'paper.json'), 'utf8'));
    assert.equal(paperJson.latex.compile.recipe, 'lualatex_bibtex');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});
