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

test('ACM front-matter metadata extraction, CCSXML/keywords/author filtering, verbatim/acks handling, and skipTranslation guard', async () => {
  const dataDir = makeTempDir('pr-data-acm-meta-');
  const projDir = makeTempDir('pr-latex-acm-meta-');
  try {
    fs.writeFileSync(
      path.join(projDir, 'main.tex'),
      `\\DocumentMetadata{pdfversion=2.0, pdfstandard=ua-2, tagging=on}
\\documentclass[sigconf]{acmart}
\\begin{document}
\\title[Short Title]{Full Title}

\\author{Anonymous Author(s)}
\\affiliation{
  \\institution{Anonymous Institution}
  \\country{Anonymous}
}
\\renewcommand{\\shortauthors}{Anonymous Author(s)}

\\begin{abstract}
We tackle website fingerprinting drift using online test-time adaptation.
\\end{abstract}

\\begin{CCSXML}
<ccs2012>
  <concept>
    <concept_id>10002978.10002991.10002994</concept_id>
    <concept_desc>Security and privacy~Pseudonymity, anonymity and untraceability</concept_desc>
    <concept_significance>500</concept_significance>
  </concept>
</ccs2012>
\\end{CCSXML}

\\ccsdesc[500]{Security and privacy~Pseudonymity, anonymity and untraceability}
\\ccsdesc[300]{Computing methodologies~Machine learning}

\\keywords{Website Fingerprinting, Traffic Drift, Online Test-Time Adaptation}

\\maketitle

\\section{Introduction}
\\noindent This introductory paragraph starts with noindent and must remain in the paper.

\\begin{verbatim}
python run.py --adapt online
\\end{verbatim}

\\begin{acks}
We thank the anonymous reviewers for their constructive feedback.
\\end{acks}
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

    const paper = s1.get(2).result.structuredContent.paper;
    assert.equal(paper.titleEn, 'Full Title');
    assert.ok(paper.authors?.includes('Anonymous Author(s)'), `Unexpected authors: ${paper.authors}`);
    assert.deepEqual(paper.keywords, [
      'Website Fingerprinting',
      'Traffic Drift',
      'Online Test-Time Adaptation',
    ]);
    assert.equal(paper.ccsConcepts?.length, 2);
    assert.deepEqual(paper.ccsConcepts[0], {
      significance: '500',
      desc: 'Security and privacy → Pseudonymity, anonymity and untraceability',
    });
    assert.deepEqual(paper.ccsConcepts[1], {
      significance: '300',
      desc: 'Computing methodologies → Machine learning',
    });

    // No Front Matter section leaked
    assert.equal(
      paper.sections.some((s) => s.id === 'sec_preamble_body' || s.titleEn === 'Front Matter'),
      false,
      'Front Matter section must not be created from title/author/affiliation/renewcommand commands',
    );

    // Abstract section has ONLY the abstract text (no CCSXML, ccsdesc, or keywords blocks)
    const absSec = paper.sections.find((s) => s.id === 'sec_abstract');
    assert.ok(absSec, 'Abstract section must exist');
    assert.equal(absSec.blocks.length, 1, `Expected 1 block in Abstract, got ${absSec.blocks.length}`);

    // Introduction keeps \noindent prose and marks verbatim block as non-translatable code
    const introSec = paper.sections.find((s) => s.titleEn.includes('Introduction'));
    assert.ok(introSec, 'Introduction section must exist');
    assert.ok(
      introSec.blocks.some((b) => b.en.includes('This introductory paragraph starts with noindent')),
      'Prose starting with \\noindent must be preserved',
    );
    const codeBlk = introSec.blocks.find((b) => b.meta?.isCode === true);
    assert.ok(codeBlk, 'verbatim block must be flagged with meta.isCode = true');
    assert.equal(codeBlk.meta?.nonTranslatable, true);
    assert.ok(codeBlk.en.includes('python run.py --adapt online'));

    // Acknowledgments section created cleanly from \begin{acks}
    const ackSec = paper.sections.find((s) => s.titleEn === 'Acknowledgments');
    assert.ok(ackSec, 'Acknowledgments section must be created from \\begin{acks}');
    assert.ok(ackSec.blocks[0]?.en.includes('anonymous reviewers'));

    // Verify get_paper_context sets skipTranslation: true on code block only
    const s2 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_paper_context', arguments: { paper_id: paper.paperId } },
      },
    ]);
    const ctx = JSON.parse(s2.get(2).result.content[0].text);
    const ctxIntro = ctx.sections.find((s) => s.titleEn.includes('Introduction'));
    const ctxProse = ctxIntro.blocks.find((b) => b.en.includes('introductory paragraph'));
    const ctxCode = ctxIntro.blocks.find((b) => b.id === codeBlk.id);
    assert.equal(ctxProse.skipTranslation, undefined, 'Normal prose must not have skipTranslation');
    assert.equal(ctxCode.skipTranslation, true, 'Code block must be marked skipTranslation: true');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

test('Direct-chat linkage: get_paper_context(project_dir) returns boundAgentSkills & merged glossary, plus insert_in_section and insert_after proposals with ZH sync & undo/redo', async () => {
  const dataDir = makeTempDir('pr-data-direct-chat-');
  const projDir = makeTempDir('pr-latex-direct-chat-');
  const skillPath = path.join(projDir, 'custom-style', 'SKILL.md');
  try {
    fs.mkdirSync(path.dirname(skillPath), { recursive: true });
    fs.writeFileSync(skillPath, '---\nname: custom-style\ndescription: Test style\n---\nKeep prose concise.\n', 'utf8');
    fs.writeFileSync(
      path.join(projDir, 'main.tex'),
      `\\documentclass{article}
\\title{Direct Chat Drafting}
\\begin{document}
\\section{Introduction}
We motivate online adaptation under traffic drift.

\\section{Methodology}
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
        params: {
          name: 'app_save_settings',
          arguments: {
            settings: {
              globalGlossary: {
                rules: [{ id: 'g1', term: '图引用', preferred: 'Fig.', avoid: 'Figure' }],
                styleNotes: 'Prefer active voice.',
              },
              skillBindings: {
                agentSkills: [{ name: 'custom-style', skillMdPath: skillPath }],
                externalSkills: [],
              },
            },
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'app_import_latex_project', arguments: { project_dir: projDir } },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'get_paper_context', arguments: { project_dir: projDir } },
      },
    ]);

    const imported = s1.get(3).result.structuredContent.paper;
    const paperId = imported.paperId;
    const ctx = JSON.parse(s1.get(4).result.content[0].text);
    assert.equal(ctx.paperId, paperId, 'get_paper_context(project_dir) must auto-locate imported paper');
    assert.equal(ctx.boundAgentSkills.length, 1);
    assert.equal(ctx.boundAgentSkills[0].name, 'custom-style');
    assert.equal(ctx.boundAgentSkills[0].skillMdPath, path.resolve(skillPath));
    assert.equal(ctx.boundAgentSkills[0].content, undefined, 'boundAgentSkills must be lightweight references only');
    assert.equal(ctx.glossary.rules[0].preferred, 'Fig.');
    assert.ok(ctx.glossary.styleNotes.includes('active voice'));

    const introSec = ctx.sections.find((s) => s.titleEn.includes('Introduction'));
    const methodSec = ctx.sections.find((s) => s.titleEn.includes('Methodology'));
    assert.ok(introSec && methodSec);
    assert.equal(methodSec.blocks.length, 0, 'Methodology section must start empty');

    // Propose insert_in_section into empty Methodology section
    const s2 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'propose_revisions',
          arguments: {
            paper_id: paperId,
            title: '起草 Methodology 初稿',
            variants: [
              {
                id: 'v1',
                label: '方案 A',
                hunks: [
                  {
                    operation: 'insert_in_section',
                    section_id: methodSec.id,
                    proposed_tex: 'We update batch-norm statistics online using uncertainty weights.',
                    proposed_zh: '我们使用不确定性权重在线更新批归一化统计量。',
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
        params: { name: 'list_proposals', arguments: { paper_id: paperId } },
      },
    ]);

    const batch = s2.get(3).result.structuredContent.batches[0];
    assert.equal(batch.variants[0].hunks[0].operation, 'insert_in_section');
    const hunkId = batch.variants[0].hunks[0].id;

    // Accept insert_in_section -> verify .tex updated & ZH synced -> undo -> redo
    const s3 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'app_accept_proposal_hunk',
          arguments: { paper_id: paperId, batch_id: batch.id, variant_id: 'v1', hunk_id: hunkId },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'app_undo_edit', arguments: { paper_id: paperId } },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'app_redo_edit', arguments: { paper_id: paperId } },
      },
    ]);

    const afterInsert = s3.get(2).result.structuredContent.paper;
    const methodAfter = afterInsert.sections.find((s) => s.id === methodSec.id);
    assert.equal(methodAfter.blocks.length, 1);
    assert.ok(methodAfter.blocks[0].en.includes('uncertainty weights'));
    assert.equal(methodAfter.blocks[0].zh, '我们使用不确定性权重在线更新批归一化统计量。');

    const afterUndo = s3.get(3).result.structuredContent.paper;
    assert.equal(afterUndo.sections.find((s) => s.id === methodSec.id).blocks.length, 0);

    const afterRedo = s3.get(4).result.structuredContent.paper;
    assert.equal(afterRedo.sections.find((s) => s.id === methodSec.id).blocks.length, 1);

    // Propose insert_after on Introduction's first block & accept
    const introBlkId = introSec.blocks[0].id;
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
            title: '在引言后追加贡献段落',
            variants: [
              {
                id: 'v1',
                label: '方案 A',
                hunks: [
                  {
                    operation: 'insert_after',
                    block_id: introBlkId,
                    proposed_tex: 'Our key contributions are threefold and validated across four drift scenarios.',
                    proposed_zh: '我们的主要贡献有三个方面，并在四种漂移场景下完成验证。',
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
        params: { name: 'list_proposals', arguments: { paper_id: paperId } },
      },
    ]);
    const batch2 = s4.get(3).result.structuredContent.batches.find((b) => b.title === '在引言后追加贡献段落');
    const hunk2Id = batch2.variants[0].hunks[0].id;

    const s5 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'app_accept_proposal_hunk',
          arguments: { paper_id: paperId, batch_id: batch2.id, variant_id: 'v1', hunk_id: hunk2Id },
        },
      },
    ]);
    const afterInsertAfter = s5.get(2).result.structuredContent.paper;
    const introAfter = afterInsertAfter.sections.find((s) => s.id === introSec.id);
    assert.equal(introAfter.blocks.length, 2);
    assert.ok(introAfter.blocks[1].en.includes('key contributions are threefold'));
    assert.equal(introAfter.blocks[1].zh, '我们的主要贡献有三个方面，并在四种漂移场景下完成验证。');

    // Test 1-block -> 3-paragraph replace proposal syncing 3 ZH paragraphs 1-to-1
    const s6 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'propose_revisions',
          arguments: {
            paper_id: paperId,
            title: '扩写为三段式正文',
            variants: [
              {
                id: 'v1',
                label: '方案 A',
                hunks: [
                  {
                    operation: 'replace',
                    block_id: introBlkId,
                    proposed_tex: [
                      'Paragraph one defines the threat model clearly.',
                      'Paragraph two characterizes real-world traffic drift.',
                      'Paragraph three previews our online adaptation framework.',
                    ].join('\n\n'),
                    proposed_zh: [
                      '第一段清晰定义了威胁模型。',
                      '第二段刻画了真实世界的流量漂移。',
                      '第三段概述了我们的在线适应框架。',
                    ].join('\n\n'),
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
        params: { name: 'list_proposals', arguments: { paper_id: paperId } },
      },
    ]);
    const batch3 = s6.get(3).result.structuredContent.batches.find((b) => b.title === '扩写为三段式正文');
    const hunk3Id = batch3.variants[0].hunks[0].id;

    const s7 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'app_accept_proposal_hunk',
          arguments: { paper_id: paperId, batch_id: batch3.id, variant_id: 'v1', hunk_id: hunk3Id },
        },
      },
    ]);
    const introExpanded = s7.get(2).result.structuredContent.paper.sections.find((s) => s.id === introSec.id);
    assert.equal(introExpanded.blocks.length, 4);
    assert.equal(introExpanded.blocks[0].zh, '第一段清晰定义了威胁模型。');
    assert.equal(introExpanded.blocks[1].zh, '第二段刻画了真实世界的流量漂移。');
    assert.equal(introExpanded.blocks[2].zh, '第三段概述了我们的在线适应框架。');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

test('Block-ID shift ghost prevention, partial multi-paragraph ZH sync, reload auto-repair, and extended BibTeX fields', async () => {
  const dataDir = makeTempDir('pr-data-shift-repair-');
  const projDir = makeTempDir('pr-latex-shift-repair-');
  try {
    fs.writeFileSync(
      path.join(projDir, 'refs.bib'),
      `@inproceedings{demo2025vega,
  title={Online Adaptation Under Real-World Traffic Drift},
  author={Alice Smith and Bob Lee},
  booktitle={Proceedings of CCS},
  year={2025},
  pages={101--118},
  doi={10.1145/1234567.1234568},
  abstract={We study label-free online adaptation for website fingerprinting.}
}
`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(projDir, 'main.tex'),
      `\\documentclass{article}
\\title{Shift Repair Test}
\\begin{document}
\\section{Introduction}
In summary, our contributions are fourfold \\cite{demo2025vega}.

First contribution is our adaptive normalization framework for streaming drift.
\\bibliographystyle{plain}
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
    const paper = s1.get(2).result.structuredContent.paper;
    const paperId = paper.paperId;

    // Extended BibTeX fields extracted
    const bib = paper.bibEntries.demo2025vega;
    assert.ok(bib, 'BibTeX entry demo2025vega must be parsed');
    assert.equal(bib.pages, '101--118');
    assert.equal(bib.doi, '10.1145/1234567.1234568');
    assert.ok(bib.abstract?.includes('label-free online adaptation'));

    const intro = paper.sections.find((s) => s.titleEn.includes('Introduction'));
    const b1 = intro.blocks[0];
    const b2 = intro.blocks[1];

    // Translate existing b1 and b2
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
              [b1.id]: '综上所述，本文的主要贡献有四个方面。',
              [b2.id]: '第一项贡献是我们面向流式漂移的自适应归一化框架。',
            },
          },
        },
      },
      // Propose 3-paragraph replace on b1 (2 new + original b1), supplying ONLY 2 new ZH paragraphs
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'propose_revisions',
          arguments: {
            paper_id: paperId,
            title: '补全前两段引言',
            variants: [
              {
                id: 'v1',
                label: '方案 A',
                hunks: [
                  {
                    operation: 'replace',
                    block_id: b1.id,
                    proposed_tex: [
                      'Website fingerprinting attacks infer visited websites over Tor.',
                      'Real-world traffic drift continuously degrades static classifiers.',
                      'In summary, our contributions are fourfold \\cite{demo2025vega}.',
                    ].join('\n\n'),
                    proposed_zh: [
                      '网站指纹攻击可推断用户在 Tor 上访问的网站。',
                      '真实世界的流量漂移会持续降低静态分类器性能。',
                    ].join('\n\n'),
                  },
                ],
              },
            ],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'list_proposals', arguments: { paper_id: paperId } },
      },
    ]);

    const batch = s2.get(4).result.structuredContent.batches[0];
    const s3 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'app_accept_proposal_hunk',
          arguments: {
            paper_id: paperId,
            batch_id: batch.id,
            variant_id: 'v1',
            hunk_id: batch.variants[0].hunks[0].id,
          },
        },
      },
    ]);

    const introAfter = s3.get(2).result.structuredContent.paper.sections.find((s) => s.id === intro.id);
    assert.equal(introAfter.blocks.length, 4);
    assert.equal(introAfter.blocks[0].zh, '网站指纹攻击可推断用户在 Tor 上访问的网站。');
    assert.equal(introAfter.blocks[1].zh, '真实世界的流量漂移会持续降低静态分类器性能。');
    assert.equal(introAfter.blocks[2].zh, '综上所述，本文的主要贡献有四个方面。');
    assert.equal(introAfter.blocks[3].zh, '第一项贡献是我们面向流式漂移的自适应归一化框架。');
    assert.ok(introAfter.blocks.every((b) => !b.zhStale), 'No shifted or new block should be falsely marked stale');

    // Simulate legacy corrupted paper.json (crammed multi-para b0.zh + stale duplicated ghost on b1.zh matching b3.zh)
    const pjPath = path.join(dataDir, 'papers', paperId, 'paper.json');
    const zhCachePath = path.join(dataDir, 'papers', paperId, 'zh-by-hash.json');
    const corrupted = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
    const cIntro = corrupted.sections.find((s) => s.id === intro.id);
    cIntro.blocks[0].zh = '网站指纹攻击可推断用户在 Tor 上访问的网站。\n\n真实世界的流量漂移会持续降低静态分类器性能。';
    cIntro.blocks[1].zh = '第一项贡献是我们面向流式漂移的自适应归一化框架。';
    cIntro.blocks[1].zhForEnHash = cIntro.blocks[3].enHash;
    cIntro.blocks[1].zhStale = true;
    fs.writeFileSync(pjPath, JSON.stringify(corrupted, null, 2), 'utf8');
    // Clear hash cache for new b0/b1 so reload exercises self-heal directly
    const zhMap = JSON.parse(fs.readFileSync(zhCachePath, 'utf8'));
    delete zhMap[cIntro.blocks[0].enHash];
    delete zhMap[cIntro.blocks[1].enHash];
    fs.writeFileSync(zhCachePath, JSON.stringify(zhMap, null, 2), 'utf8');

    const s4 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_reload_latex', arguments: { paper_id: paperId } },
      },
    ]);
    const repairedIntro = s4.get(2).result.structuredContent.paper.sections.find((s) => s.id === intro.id);
    assert.equal(repairedIntro.blocks[0].zh, '网站指纹攻击可推断用户在 Tor 上访问的网站。');
    assert.equal(repairedIntro.blocks[1].zh, '真实世界的流量漂移会持续降低静态分类器性能。');
    assert.equal(repairedIntro.blocks[1].zhStale, false);
    assert.equal(repairedIntro.blocks[3].zh, '第一项贡献是我们面向流式漂移的自适应归一化框架。');

    // Now test auto-heal on app_get_paper (NO manual reload needed!):
    // Case 1: crammed b0.zh + non-matching stale b1.zh
    const c2 = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
    const c2Intro = c2.sections.find((s) => s.id === intro.id);
    c2Intro.blocks[0].zh = '网站指纹攻击可推断用户在 Tor 上访问的网站。\n\n真实世界的流量漂移会持续降低静态分类器性能。';
    c2Intro.blocks[1].zh = '旧的无关过期译文，不应该阻止自动拆分。';
    c2Intro.blocks[1].zhStale = true;
    fs.writeFileSync(pjPath, JSON.stringify(c2, null, 2), 'utf8');

    const s5 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_get_paper', arguments: { paper_id: paperId } },
      },
    ]);
    const autoHealed1 = s5.get(2).result.structuredContent.paper.sections.find((s) => s.id === intro.id);
    assert.equal(autoHealed1.blocks[0].zh, '网站指纹攻击可推断用户在 Tor 上访问的网站。');
    assert.equal(autoHealed1.blocks[1].zh, '真实世界的流量漂移会持续降低静态分类器性能。');
    assert.equal(autoHealed1.blocks[1].zhStale, false);

    // Case 2: crammed b0.zh + already matching non-stale b1.zh -> trim b0.zh while preserving b1.zh
    const c3 = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
    const c3Intro = c3.sections.find((s) => s.id === intro.id);
    c3Intro.blocks[0].zh = '网站指纹攻击可推断用户在 Tor 上访问的网站。\n\n真实世界的流量漂移会持续降低静态分类器性能。';
    c3Intro.blocks[1].zh = '真实世界的流量漂移会持续降低静态分类器性能。';
    c3Intro.blocks[1].zhStale = false;
    fs.writeFileSync(pjPath, JSON.stringify(c3, null, 2), 'utf8');

    const s6 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_get_paper', arguments: { paper_id: paperId } },
      },
    ]);
    const autoHealed2 = s6.get(2).result.structuredContent.paper.sections.find((s) => s.id === intro.id);
    assert.equal(autoHealed2.blocks[0].zh, '网站指纹攻击可推断用户在 Tor 上访问的网站。');
    assert.equal(autoHealed2.blocks[1].zh, '真实世界的流量漂移会持续降低静态分类器性能。');
    assert.equal(autoHealed2.blocks[1].zhStale, false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

test('Batch notes upsert, multi-note proposal linkage, auto-clear on accept, preserve on dismiss, and bulk delete', async () => {
  const dataDir = makeTempDir('pr-batch-notes-data-');
  const projDir = makeTempDir('pr-batch-notes-proj-');
  try {
    createSampleLatexProject(projDir, false);
    const s1 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'import_latex_project', arguments: { project_dir: projDir } },
      },
    ]);
    const imported = s1.get(2).result.structuredContent;
    const paperId = imported.paperId;

    const s1b = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_get_paper', arguments: { paper_id: paperId } },
      },
    ]);
    const paper = s1b.get(2).result.structuredContent.paper;
    const intro = paper.sections.find((s) => s.titleEn.includes('Introduction'));
    const b0 = intro.blocks[0];
    const b1 = intro.blocks[1];
    const now = new Date().toISOString();

    const makeNote = (id, blockId, comment, status = 'draft') => ({
      id,
      type: 'section',
      targetKind: 'block',
      targetId: blockId,
      sectionId: intro.id,
      sectionLabel: 'Introduction',
      tagId: 'revise',
      highlights: [],
      comment,
      messages: [],
      status,
      createdAt: now,
      updatedAt: now,
    });

    const n1 = makeNote('n_batch_1', b0.id, 'Refine first sentence.');
    const n2 = makeNote('n_batch_2', b1.id, 'Tighten latency claim.');
    const n3 = makeNote('n_batch_3', b0.id, 'Keep this draft note.');

    const s2 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_save_notes_batch', arguments: { paper_id: paperId, notes: [n1, n2, n3] } },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'propose_revisions',
          arguments: {
            paper_id: paperId,
            title: 'Batch revision for n1 and n2',
            note_ids: [n1.id, n2.id],
            variants: [
              {
                id: 'v1',
                label: 'Plan A',
                hunks: [
                  {
                    block_id: b0.id,
                    note_id: n1.id,
                    proposed_tex: 'Modern web graphs demand scalable reasoning \\cite{smith2025fast}.',
                    proposed_zh: '现代网页图需要可扩展的推理方法 \\cite{smith2025fast}。',
                  },
                  {
                    block_id: b1.id,
                    note_id: n2.id,
                    proposed_tex: 'ModularGraph lowers latency by 3x on billion-edge graphs.',
                    proposed_zh: 'ModularGraph 在十亿边图上将延迟降低 3 倍。',
                  },
                ],
              },
            ],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'propose_revisions',
          arguments: {
            paper_id: paperId,
            title: 'Dismissed proposal for n3',
            note_id: n3.id,
            variants: [
              {
                id: 'v1',
                label: 'Plan B',
                hunks: [
                  {
                    block_id: b0.id,
                    proposed_tex: 'Dismissed wording.',
                    proposed_zh: '被放弃的改写。',
                  },
                ],
              },
            ],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'list_paper_notes', arguments: { paper_id: paperId } },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'list_proposals', arguments: { paper_id: paperId } },
      },
    ]);

    const notesAfterProp = JSON.parse(s2.get(5).result.content[0].text).notes;
    assert.equal(notesAfterProp.find((x) => x.id === n1.id).status, 'answered');
    assert.equal(notesAfterProp.find((x) => x.id === n2.id).status, 'answered');
    assert.equal(notesAfterProp.find((x) => x.id === n3.id).status, 'answered');

    const props = s2.get(6).result.structuredContent.batches;
    const acceptBatch = props.find((b) => b.title.includes('n1 and n2'));
    const dismissBatch = props.find((b) => b.title.includes('Dismissed'));

    // Dismissing a proposal must NOT delete its linked note
    const s3 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_dismiss_proposal_batch', arguments: { paper_id: paperId, batch_id: dismissBatch.id } },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'list_paper_notes', arguments: { paper_id: paperId } },
      },
    ]);
    const notesAfterDismiss = JSON.parse(s3.get(3).result.content[0].text).notes;
    assert.ok(notesAfterDismiss.some((x) => x.id === n3.id), 'Dismissing a proposal must keep n3');

    // Accepting the batch proposal MUST automatically clear n1 and n2 from notes.json
    const s4 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_accept_proposal_batch', arguments: { paper_id: paperId, batch_id: acceptBatch.id } },
      },
    ]);
    const acceptRes = s4.get(2).result.structuredContent;
    assert.deepEqual([...acceptRes.clearedNoteIds].sort(), [n1.id, n2.id].sort());
    assert.equal(acceptRes.notes.length, 1);
    assert.equal(acceptRes.notes[0].id, n3.id);

    // Add a fresh draft note n4, then bulk-delete answered note n3 while preserving draft n4
    const n4 = makeNote('n_batch_4', b0.id, 'Fresh draft note.');
    const s5 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_save_note', arguments: { paper_id: paperId, note: n4 } },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'app_delete_notes', arguments: { paper_id: paperId, note_ids: [n3.id] } },
      },
    ]);
    const delRes = s5.get(3).result.structuredContent;
    assert.deepEqual(delRes.deletedIds, [n3.id]);
    assert.equal(delRes.notes.length, 1);
    assert.equal(delRes.notes[0].id, n4.id);
    assert.equal(delRes.notes[0].status, 'draft');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

test('Direct-write auto_apply mode: empty section draft with equation skips equation ZH, zero open cards, Ctrl+Z undo, and note auto-clear', async () => {
  const dataDir = makeTempDir('pr-autoapply-data-');
  const projDir = makeTempDir('pr-autoapply-proj-');
  try {
    createSampleLatexProject(projDir, false);
    // Add an empty Discussion section into main.tex
    const discFile = path.join(projDir, 'sections', 'discussion.tex');
    fs.writeFileSync(discFile, '\\section{Discussion}\n', 'utf8');
    const mainPath = path.join(projDir, 'main.tex');
    const mainTex = fs.readFileSync(mainPath, 'utf8');
    fs.writeFileSync(
      mainPath,
      mainTex.replace('\\include{sections/method}', '\\include{sections/method}\n\\input{sections/discussion}'),
      'utf8',
    );

    const s1 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'import_latex_project', arguments: { project_dir: projDir } },
      },
    ]);
    const paperId = s1.get(2).result.structuredContent.paperId;

    const s1b = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_get_paper', arguments: { paper_id: paperId } },
      },
    ]);
    const paper = s1b.get(2).result.structuredContent.paper;
    const disc = paper.sections.find((s) => s.titleEn.includes('Discussion'));
    const intro = paper.sections.find((s) => s.titleEn.includes('Introduction'));
    assert.ok(disc, 'Discussion section should exist');
    assert.equal(disc.blocks.length, 0, 'Discussion section should start empty');

    const draftTex = [
      'First discussion paragraph analyzes the latency bound \\cite{smith2025fast}.',
      '\\begin{equation}\n\\alpha = \\beta + 1\n\\label{eq:disc}\n\\end{equation}',
      'Second discussion paragraph summarizes practical limitations.',
    ].join('\n\n');
    const draftZh = [
      '第一段讨论分析延迟上界 \\cite{smith2025fast}。',
      '第二段讨论总结实际部署局限。',
    ].join('\n\n');

    const s2 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'propose_revisions',
          arguments: {
            paper_id: paperId,
            title: 'Direct draft Discussion',
            auto_apply: true,
            variants: [
              {
                id: 'v1',
                label: 'Draft',
                hunks: [
                  {
                    operation: 'insert_in_section',
                    section_id: disc.id,
                    proposed_tex: draftTex,
                    proposed_zh: draftZh,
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
        params: { name: 'list_proposals', arguments: { paper_id: paperId, status: 'open' } },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'app_get_paper', arguments: { paper_id: paperId } },
      },
    ]);

    const applyRes = s2.get(2).result.structuredContent;
    assert.equal(applyRes.autoApplied, true);
    assert.equal(s2.get(3).result.structuredContent.batches.length, 0, 'No pending proposal cards should remain open');

    const discOnDisk = fs.readFileSync(discFile, 'utf8');
    assert.ok(discOnDisk.includes('First discussion paragraph'));
    assert.ok(discOnDisk.includes('\\alpha = \\beta + 1'));
    assert.ok(discOnDisk.includes('Second discussion paragraph'));

    const discAfter = s2.get(4).result.structuredContent.paper.sections.find((s) => s.id === disc.id);
    assert.equal(discAfter.blocks.length, 3);
    assert.equal(discAfter.blocks[0].type, 'paragraph');
    assert.equal(discAfter.blocks[0].zh, '第一段讨论分析延迟上界 \\cite{smith2025fast}。');
    assert.equal(discAfter.blocks[0].zhStale, false);
    assert.equal(discAfter.blocks[1].type, 'equation');
    assert.ok(!discAfter.blocks[1].zh, 'Equation block must NOT steal a Chinese paragraph');
    assert.equal(discAfter.blocks[2].type, 'paragraph');
    assert.equal(discAfter.blocks[2].zh, '第二段讨论总结实际部署局限。');
    assert.equal(discAfter.blocks[2].zhStale, false);

    // Undo in 1 step restores empty Discussion section on disk
    const s3 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_undo_edit', arguments: { paper_id: paperId } },
      },
    ]);
    const discUndone = fs.readFileSync(discFile, 'utf8');
    assert.ok(!discUndone.includes('First discussion paragraph'), 'Undo must remove drafted text');
    assert.equal(
      s3.get(2).result.structuredContent.paper.sections.find((s) => s.id === disc.id).blocks.length,
      0,
    );

    // Also test auto_apply replace clears linked note immediately
    const b0 = intro.blocks[0];
    const now = new Date().toISOString();
    const n1 = {
      id: 'n_auto_1',
      type: 'section',
      targetKind: 'block',
      targetId: b0.id,
      sectionId: intro.id,
      sectionLabel: 'Introduction',
      tagId: 'revise',
      highlights: [],
      comment: 'Tighten intro directly.',
      messages: [],
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    };
    const s4 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_save_note', arguments: { paper_id: paperId, note: n1 } },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'propose_revisions',
          arguments: {
            paper_id: paperId,
            title: 'Auto-apply intro tweak',
            auto_apply: true,
            note_ids: [n1.id],
            variants: [
              {
                id: 'v1',
                label: 'Direct',
                hunks: [
                  {
                    block_id: b0.id,
                    note_id: n1.id,
                    proposed_tex: 'Web graphs demand scalable reasoning \\cite{smith2025fast}.',
                    proposed_zh: '网页图需要可扩展推理方法 \\cite{smith2025fast}。',
                  },
                ],
              },
            ],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'list_paper_notes', arguments: { paper_id: paperId } },
      },
    ]);
    assert.deepEqual(s4.get(3).result.structuredContent.clearedNoteIds, [n1.id]);
    assert.equal(JSON.parse(s4.get(4).result.content[0].text).notes.length, 0);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

test('LaTeX table nested \\input expansion, prose insert never steals table ZH, and Pass C auto-heal rescues misassigned prose', async () => {
  const dataDir = makeTempDir('pr-table-data-');
  const projDir = makeTempDir('pr-table-proj-');
  try {
    createSampleLatexProject(projDir, false);
    fs.mkdirSync(path.join(projDir, 'tables'), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, 'tables', 'tbl_body.tex'),
      `\\begin{tabular}{lcc}
\\toprule
Method & Macro-F1 & Gain \\\\
\\midrule
Baseline & 67.61\\% & -- \\\\
\\textbf{Ours} & \\textbf{77.06\\%} & +9.45\\% \\\\
\\bottomrule
\\end{tabular}
`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(projDir, 'sections', 'eval.tex'),
      `\\section{Evaluation}
\\begin{table*}[t]
\\caption{Closed-world Macro-F1 (\\%) across six heterogeneous backbones.}
\\label{tab:tbl3}
\\input{tables/tbl_body}
\\end{table*}
`,
      'utf8',
    );
    const mainPath = path.join(projDir, 'main.tex');
    fs.writeFileSync(
      mainPath,
      fs.readFileSync(mainPath, 'utf8').replace('\\include{sections/method}', '\\include{sections/method}\n\\input{sections/eval}'),
      'utf8',
    );

    const s1 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'import_latex_project', arguments: { project_dir: projDir } },
      },
    ]);
    const paperId = s1.get(2).result.structuredContent.paperId;

    const s1b = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_get_paper', arguments: { paper_id: paperId } },
      },
    ]);
    const evalSec = s1b.get(2).result.structuredContent.paper.sections.find((s) => s.titleEn.includes('Evaluation'));
    const tblBlk = evalSec.blocks[0];
    assert.equal(tblBlk.type, 'table');
    assert.ok(tblBlk.meta?.expandedTableTex?.includes('\\begin{tabular}'), 'Nested \\input table body must be expanded in meta.expandedTableTex');

    // Insert prose paragraph right after the table via auto_apply -> table block must NOT receive prose ZH
    const s2 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'propose_revisions',
          arguments: {
            paper_id: paperId,
            title: 'Add eval prose citing tab:tbl3',
            auto_apply: true,
            variants: [
              {
                id: 'v1',
                label: 'Draft',
                hunks: [
                  {
                    operation: 'insert_after',
                    block_id: tblBlk.id,
                    proposed_tex: 'We evaluate online adaptation in Table~\\ref{tab:tbl3}, improving Macro-F1 by 9.45\\%.',
                    proposed_zh: '我们在表~\\ref{tab:tbl3}中评估在线适应，将 Macro-F1 提升 9.45\\%。',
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
    const evalAfter = s2.get(3).result.structuredContent.paper.sections.find((s) => s.id === evalSec.id);
    assert.equal(evalAfter.blocks.length, 2);
    assert.equal(evalAfter.blocks[0].type, 'table');
    assert.ok(!evalAfter.blocks[0].zh, 'Table block must NOT steal prose Chinese');
    assert.equal(evalAfter.blocks[1].type, 'paragraph');
    assert.ok(evalAfter.blocks[1].zh.includes('tab:tbl3'));

    // Simulate legacy corrupted paper.json where prose ZH ended up on tblBlk.zh while evalAfter.blocks[1].zh is empty
    const pjPath = path.join(dataDir, 'papers', paperId, 'paper.json');
    const corrupted = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
    const cEval = corrupted.sections.find((s) => s.id === evalSec.id);
    const rescuedZh = cEval.blocks[1].zh;
    cEval.blocks[0].zh = rescuedZh;
    cEval.blocks[1].zh = undefined;
    fs.writeFileSync(pjPath, JSON.stringify(corrupted, null, 2), 'utf8');

    const s3 = await runMcpSessionSequential(dataDir, [
      ...initSteps(),
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'app_get_paper', arguments: { paper_id: paperId } },
      },
    ]);
    const healedEval = s3.get(2).result.structuredContent.paper.sections.find((s) => s.id === evalSec.id);
    assert.ok(!healedEval.blocks[0].zh, 'Pass C must clear misassigned prose from table block');
    assert.equal(healedEval.blocks[1].zh, rescuedZh, 'Pass C must move rescued prose onto matching paragraph citing tab:tbl3');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});
