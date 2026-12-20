import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const serverBundle = path.join(root, 'dist', 'server.cjs');

function makeTempDir(prefix = 'pr-stage2-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

class McpClient {
  constructor(dataDir, extraEnv = {}) {
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutBuf = '';
    this.stderrBuf = '';
    this.child = spawn('node', [serverBundle, '--data-dir', dataDir], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ...extraEnv },
    });

    this.child.stdout.on('data', (chunk) => {
      this.stdoutBuf += chunk.toString('utf8');
      const lines = this.stdoutBuf.split(/\r?\n/);
      this.stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined && this.pending.has(msg.id)) {
            const { resolve } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            resolve(msg);
          }
        } catch {
          // ignore non-json
        }
      }
    });
    this.child.stderr.on('data', (c) => {
      this.stderrBuf += c.toString('utf8');
    });
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout waiting for ${method} (stderr: ${this.stderrBuf})`));
      }, 15_000);
      this.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  notify(method, params) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async init() {
    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'stage2-test', version: '1.0.0' },
    });
    this.notify('notifications/initialized', {});
  }

  async callTool(name, args = {}) {
    const resp = await this.request('tools/call', { name, arguments: args });
    if (resp.error) {
      throw new Error(`RPC error on ${name}: ${JSON.stringify(resp.error)}`);
    }
    if (resp.result?.isError) {
      const text = resp.result.content?.map((c) => c.text).join('\n') || 'Unknown tool error';
      throw new Error(`Tool ${name} error: ${text}`);
    }
    return resp.result?.structuredContent || {};
  }

  async close() {
    this.child.stdin.end();
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try {
          this.child.kill();
        } catch {
          // ignore
        }
        resolve();
      }, 1200);
      this.child.once('close', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}

function createMockHttpServer() {
  const state = {
    reviewCalls: 0,
    translateCalls: 0,
    paperReviewCalls: 0,
    lastAuthHeader: '',
    lastReviewSystemPrompt: '',
  };

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      const url = req.url || '/';
      state.lastAuthHeader = String(req.headers.authorization || '');

      // 1. Mock OpenAI /models
      if (req.method === 'GET' && url.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'mock-fast-translator' }, { id: 'mock-strict-reviewer' }] }));
        return;
      }

      // 2. Mock OpenAI /chat/completions
      if (req.method === 'POST' && url.endsWith('/chat/completions')) {
        const parsed = JSON.parse(body || '{}');
        const userText = String(parsed.messages?.find((m) => m.role === 'user')?.content || '');
        const sysText = String(parsed.messages?.find((m) => m.role === 'system')?.content || '');

        let content = 'OK';
        if (userText.includes('Reply with exactly: OK')) {
          content = 'OK';
        } else if (sysText.includes('academic translator')) {
          state.translateCalls++;
          const jsonStart = userText.indexOf('{');
          const reqPayload = jsonStart >= 0 ? JSON.parse(userText.slice(jsonStart)) : { blocks: {} };
          const translations = {};
          for (const [k, v] of Object.entries(reqPayload.blocks || {})) {
            translations[k] = `[中译] ${String(v).slice(0, 40)}`;
          }
          const sectionTitles = {};
          for (const [k, v] of Object.entries(reqPayload.sectionTitles || {})) {
            sectionTitles[k] = `[节译] ${String(v)}`;
          }
          content = JSON.stringify({ translations, sectionTitles });
        } else {
          state.reviewCalls++;
          state.lastReviewSystemPrompt = sysText;
          // Pick the Introduction block ID (skip abstract) from scoped paper content
          const allBlocks = [...userText.matchAll(/\[block_id=([^\s\]]+)/g)].map((m) => m[1]);
          const firstBlockId = allBlocks.find((id) => !id.includes('abstract')) || allBlocks[0] || 'sec_1_b1';
          content = JSON.stringify({
            overallScore: '6/10 (Borderline Accept)',
            items: [
              {
                category: 'strength',
                severity: 'note',
                title: '清晰的图推理建模',
                content: '论文提出的分块推理思路简洁清晰，工程价值较好。',
                blockId: firstBlockId,
              },
              {
                category: 'weakness',
                severity: 'major',
                title: '缺少对内存开销的定量分析',
                content: '实验部分仅报告了延迟加速，未给出显存峰值与通信开销对比。',
                blockId: firstBlockId,
              },
            ],
            proposals: [
              {
                blockId: firstBlockId,
                reason: '补充关于显存与延迟权衡的严谨表述',
                proposedTex:
                  'Modern web graphs require scalable reasoning methods \\cite{smith2025fast} that balance latency and peak memory footprint.',
                proposedZh: '现代网页图需要能够在延迟与显存峰值之间取得平衡的可扩展推理方法。',
              },
            ],
          });
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl_mock',
            choices: [{ index: 0, message: { role: 'assistant', content } }],
          }),
        );
        return;
      }

      // 3. Mock PaperReview.ai /api/review/<token>
      if (req.method === 'GET' && url.includes('/api/review/')) {
        state.paperReviewCalls++;
        if (state.paperReviewCalls === 1) {
          res.writeHead(202, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'processing', message: 'Still reviewing' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            score: '7/10',
            summary: 'Solid contribution to scalable web graph inference.',
            strengths: ['Well-motivated architecture', 'Strong empirical speedup'],
            weaknesses: ['Limited ablation on depth hyperparameter k'],
            questions: ['How does the method behave on dynamic graphs?'],
          }),
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        state,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

function createLintableLatexProject(dir) {
  fs.mkdirSync(path.join(dir, 'sections'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'refs.bib'),
    `@inproceedings{smith2025fast,
  title={Fast Graph Reasoning},
  author={Alice Smith},
  booktitle={WWW},
  year={2025}
}
`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, 'main.tex'),
    `\\documentclass{article}
\\title{Scalable Web Graph Reasoning}
\\begin{document}
\\begin{abstract}
We present ModularGraph for scalable web graph inference.
\\end{abstract}
\\input{sections/intro}
\\bibliography{refs}
\\end{document}
`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, 'sections', 'intro.tex'),
    `\\section{Introduction}
Modern web graphs require scalable reasoning methods \\cite{smith2025fast} and see \\cite{missing2026}.

As shown in Fig.~\\ref{fig:nonexistent} and Figure~2, our method is fast. TODO: verify ?? and \\textcolor{red}{draft text}.
`,
    'utf8',
  );
}

test('Stage 2 E2E: code-reviewer sync, external fast translate, external peer review + proposals, PaperReview.ai poller, Rebuttal/Changelog, and static LaTeX linter', async () => {
  const tmpRoot = makeTempDir();
  const dataDir = path.join(tmpRoot, 'data');
  const projectDir = path.join(tmpRoot, 'paper');
  const extraSkillsDir = path.join(tmpRoot, 'extra-skills');
  const crConfigPath = path.join(tmpRoot, 'code-reviewer-config.json');
  fs.mkdirSync(projectDir, { recursive: true });
  createLintableLatexProject(projectDir);

  // Create mock project skill (.agents/skills/academic-polish/SKILL.md) with YAML multiline description
  const agentSkillDir = path.join(projectDir, '.agents', 'skills', 'academic-polish');
  fs.mkdirSync(agentSkillDir, { recursive: true });
  fs.writeFileSync(
    path.join(agentSkillDir, 'SKILL.md'),
    `---
name: academic-polish
description: >-
  Tighten academic prose and eliminate vague claims
  for top-tier web and ML conferences.
---
# Academic Polish Rules
AGENT_ONLY_SENTINEL_RULE_991: Prefer active voice and concrete complexity bounds.
`,
    'utf8',
  );

  // Create mock extra skill (strict-methodology/SKILL.md) to bind ONLY to External LLM review
  const extSkillDir = path.join(extraSkillsDir, 'strict-methodology');
  fs.mkdirSync(extSkillDir, { recursive: true });
  fs.writeFileSync(
    path.join(extSkillDir, 'SKILL.md'),
    `---
name: strict-methodology
description: Audit baselines, ablation completeness, and memory footprints rigorously.
---
# Strict Methodology Review Spec
EXTERNAL_ONLY_SENTINEL_RULE_772: Always verify peak memory and fairness of baselines.
`,
    'utf8',
  );

  const mock = await createMockHttpServer();

  // Write a realistic sibling code-reviewer config.json with two profiles,
  // testing default_profile_id priority and URL query-param secret masking
  fs.writeFileSync(
    crConfigPath,
    JSON.stringify({
      version: 1,
      default_profile_id: 'prof_cr_strong',
      profiles: [
        {
          id: 'prof_cr_secondary',
          name: 'CR Secondary',
          protocol: 'openai_chat',
          base_url: `${mock.baseUrl}/v1?api_key=url-secret-xyz999`,
          api_key: 'sk-secondary-key-123456',
          model: 'mock-fast-translator',
          proxy_mode: 'direct',
        },
        {
          id: 'prof_cr_strong',
          name: 'CR Strong Reviewer',
          protocol: 'openai_chat',
          base_url: `${mock.baseUrl}/v1`,
          api_key: 'sk-super-secret-cr-key-987654321',
          model: 'mock-strict-reviewer',
          proxy_mode: 'direct',
        },
      ],
    }),
    'utf8',
  );

  const client = new McpClient(dataDir, {
    PAPER_READER_CODE_REVIEWER_CONFIG: crConfigPath,
    PAPER_READER_PAPERREVIEW_BASE_URL: mock.baseUrl,
    PAPER_READER_EXTRA_SKILLS_DIRS: extraSkillsDir,
  });

  try {
    await client.init();

    // 1. Verify read-only auto-sync of sibling code-reviewer config + secret masking + default_profile_id ordering
    const list1 = await client.callTool('app_list_llm_profiles');
    assert.equal(list1.codeReviewerSynced, true);
    assert.equal(list1.profiles.length, 2);
    const crProf = list1.profiles.find((p) => p.id === 'cr:prof_cr_strong');
    const crSec = list1.profiles.find((p) => p.id === 'cr:prof_cr_secondary');
    assert.ok(crProf && crSec);
    assert.equal(
      list1.codeReviewerActiveProfileId,
      'cr:prof_cr_strong',
      'default_profile_id must be resolved as codeReviewerActiveProfileId',
    );
    assert.equal(crProf.origin, 'code-reviewer');
    assert.equal(crProf.has_api_key, true);
    assert.ok(!crProf.api_key_masked.includes('987654321'), 'API key must be masked');
    assert.ok(!crSec.base_url.includes('url-secret-xyz999'), 'Sensitive query param in base_url must be masked');
    assert.equal('api_key' in crProf, false, 'Raw api_key must never leak to UI');
    assert.ok(list1.venues.includes('WWW (The Web Conference)'));
    assert.ok(list1.templates.length >= 4);

    // Deleting a synced code-reviewer profile must be rejected (read-only)
    await assert.rejects(
      () => client.callTool('app_delete_llm_profile', { profile_id: 'cr:prof_cr_strong' }),
      /只读/,
    );

    // 2. Save standalone fast translation profile, test connectivity, and fetch models
    const saveFast = await client.callTool('app_save_llm_profile', {
      profile: {
        name: 'Fast Translator',
        protocol: 'openai_chat',
        base_url: `${mock.baseUrl}/v1`,
        api_key: 'sk-fast-translate-secret-1111',
        model: 'mock-fast-translator',
        proxy_mode: 'direct',
      },
    });
    assert.equal(saveFast.profiles.length, 3);
    const fastId = saveFast.saved.id;

    const testConn = await client.callTool('app_test_llm_profile', { profile_id: fastId });
    assert.equal(testConn.ok, true);

    const modelsRes = await client.callTool('app_fetch_llm_models', { profile_id: fastId });
    assert.ok(modelsRes.models.includes('mock-fast-translator'));

    // Save custom review template & verify persistence
    const saveTpl = await client.callTool('app_save_review_template', {
      action: 'save',
      template: {
        name: 'Ablation Skeptic',
        venue: 'WWW / TheWebConf',
        style: 'Skeptical',
        systemPrompt: 'Focus heavily on ablation studies and memory overhead.',
      },
    });
    assert.ok(saveTpl.templates.some((t) => t.name === 'Ablation Skeptic' && t.builtIn === false));

    // Configure separate translation vs review profiles
    const savedSettings = await client.callTool('app_save_settings', {
      settings: {
        translationEngine: 'external_api',
        reviewProfileId: 'cr:prof_cr_strong',
        translationProfileId: fastId,
      },
    });
    assert.equal(savedSettings.settings.translationEngine, 'external_api');
    assert.equal(savedSettings.settings.reviewProfileId, 'cr:prof_cr_strong');
    assert.equal(savedSettings.settings.translationProfileId, fastId);

    // 3. Import LaTeX project & run zero-LLM static linter
    const imported = await client.callTool('app_import_latex_project', { project_dir: projectDir });
    const paperId = imported.paper.paperId;

    const lintRes = await client.callTool('app_run_lint', { paper_id: paperId });
    const rules = new Set(lintRes.issues.map((i) => i.rule));
    assert.ok(rules.has('broken_ref'), 'should catch \\ref{fig:nonexistent}');
    assert.ok(rules.has('broken_cite'), 'should catch \\cite{missing2026}');
    assert.ok(rules.has('inconsistent_abbrev'), 'should catch Fig. + Figure mix');
    assert.ok(rules.has('todo_marker'), 'should catch TODO / ??');
    assert.ok(rules.has('red_draft'), 'should catch \\textcolor{red}');

    // 4. Dedicated external fast translation (progressive chunked JSON write-back)
    const transRes = await client.callTool('app_run_external_translate', { paper_id: paperId });
    assert.ok(transRes.translatedCount >= 2, `Expected >=2 translated items, got ${transRes.translatedCount}`);
    assert.equal(transRes.failedChunks, 0);
    assert.equal(transRes.model, 'mock-fast-translator');
    const introSec = transRes.paper.sections.find((s) => s.titleEn.includes('Introduction'));
    assert.ok(introSec.blocks[0].zh.startsWith('[中译]'));

    // Create a baseline version before edits so we can test changelog later
    const v1 = await client.callTool('app_create_version', { paper_id: paperId, tag_name: 'v1.0-draft' });
    assert.ok(v1.version.id);

    // 4.5 Local skill discovery + separate Main-Agent vs External-LLM skill bindings + reload persistence
    const discoveredSkills = await client.callTool('app_list_local_skills', { paper_id: paperId });
    const polishSkill = discoveredSkills.skills.find((s) => s.name === 'academic-polish');
    const methodSkill = discoveredSkills.skills.find((s) => s.name === 'strict-methodology');
    assert.ok(polishSkill, 'Should discover project .agents/skills/academic-polish/SKILL.md');
    assert.ok(
      polishSkill.description.includes('Tighten academic prose') &&
        polishSkill.description.includes('top-tier web and ML conferences'),
      'Should parse YAML folded multiline description',
    );
    assert.ok(methodSkill, 'Should discover extra skill strict-methodology');

    const savedBindings = await client.callTool('app_save_skill_bindings', {
      paper_id: paperId,
      skill_bindings: {
        agentSkills: [{ name: polishSkill.name, skillMdPath: polishSkill.skillMdPath }],
        externalSkills: [{ name: methodSkill.name, skillMdPath: methodSkill.skillMdPath }],
      },
    });
    assert.equal(savedBindings.bindings.agentSkills.length, 1);
    assert.equal(savedBindings.bindings.externalSkills.length, 1);
    assert.equal(savedBindings.settings.skillBindings.agentSkills[0].name, 'academic-polish');
    assert.equal(savedBindings.settings.skillBindings.externalSkills[0].name, 'strict-methodology');

    // Save global glossary/style rules + per-paper supplemental term lock
    const savedGlobalGlossary = await client.callTool('app_save_settings', {
      settings: {
        globalGlossary: {
          rules: [{ id: 'g1', term: '图引用', preferred: 'Fig.', avoid: 'Figure' }],
          styleNotes: 'GLOBAL_STYLE_SENTINEL_404: Always use American English.',
        },
      },
    });
    assert.equal(savedGlobalGlossary.settings.globalGlossary.rules.length, 1);

    await client.callTool('app_save_glossary', {
      paper_id: paperId,
      glossary: {
        rules: [{ id: 'p1', term: 'Method', preferred: 'PAPER_TERM_SENTINEL_505' }],
        styleNotes: '',
      },
    });

    // Verify global skill bindings & global glossary survive across bootstrap and LaTeX disk reload
    await client.callTool('app_reload_latex', { paper_id: paperId });
    const bootAfter = await client.callTool('app_get_bootstrap');
    assert.equal(bootAfter.settings.skillBindings.agentSkills.length, 1);
    assert.equal(bootAfter.settings.skillBindings.agentSkills[0].name, 'academic-polish');
    assert.equal(bootAfter.settings.skillBindings.externalSkills.length, 1);
    assert.equal(bootAfter.settings.skillBindings.externalSkills[0].name, 'strict-methodology');
    assert.ok(bootAfter.settings.globalGlossary.styleNotes.includes('GLOBAL_STYLE_SENTINEL_404'));

    // 5. External LLM peer review using synced code-reviewer profile WITH inline proposals enabled
    const startRev = await client.callTool('app_run_external_review', {
      paper_id: paperId,
      venue: 'WWW / TheWebConf',
      scope: 'whole_paper',
      include_proposals: true,
    });
    assert.equal(startRev.run.status, 'running');

    // Poll until background review finishes
    let finalReviews = null;
    let finalProposals = null;
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((r) => setTimeout(r, 120));
      const polled = await client.callTool('app_poll_updates', {
        paper_id: paperId,
        known_paper_rev: 0,
        known_notes_rev: 0,
        known_proposals_rev: 0,
        known_history_rev: 0,
        known_reviews_rev: 0,
      });
      const run = polled.reviews?.runs?.find((r) => r.id === startRev.run.id);
      if (run && run.status !== 'running') {
        finalReviews = polled.reviews;
        finalProposals = polled.proposals;
        break;
      }
    }
    assert.ok(finalReviews, 'External review should complete');
    const completedRun = finalReviews.runs.find((r) => r.id === startRev.run.id);
    assert.equal(completedRun.status, 'done');
    assert.equal(completedRun.overallScore, '6/10 (Borderline Accept)');
    assert.ok(mock.state.lastAuthHeader.includes('sk-super-secret-cr-key-987654321'));
    assert.ok(
      mock.state.lastReviewSystemPrompt.includes('EXTERNAL_ONLY_SENTINEL_RULE_772'),
      'External review prompt MUST inject skills checked for External Model',
    );
    assert.ok(
      !mock.state.lastReviewSystemPrompt.includes('AGENT_ONLY_SENTINEL_RULE_991'),
      'External review prompt MUST NOT inject skills checked only for Main Agent',
    );
    assert.ok(
      mock.state.lastReviewSystemPrompt.includes('GLOBAL_STYLE_SENTINEL_404'),
      'External review prompt MUST inject global glossary/style rules',
    );
    assert.ok(
      mock.state.lastReviewSystemPrompt.includes('PAPER_TERM_SENTINEL_505'),
      'External review prompt MUST merge per-paper supplemental glossary terms',
    );

    const weaknessItem = finalReviews.items.find((i) => i.category === 'weakness');
    assert.ok(weaknessItem, 'Should parse weakness item');
    assert.equal(weaknessItem.disposition, 'proposal_linked');
    assert.ok(weaknessItem.linkedProposalIds.length >= 1);
    assert.ok(finalProposals.length >= 1, 'Should auto-create inline ProposalBatch');

    // Accept the external proposal hunk -> updates .tex on disk!
    const batch = finalProposals[0];
    const variant = batch.variants[0];
    const hunk = variant.hunks[0];
    const accepted = await client.callTool('app_accept_proposal_hunk', {
      paper_id: paperId,
      batch_id: batch.id,
      variant_id: variant.id,
      hunk_id: hunk.id,
    });
    assert.ok(accepted.paper.sections.some((s) => s.blocks.some((b) => b.en.includes('peak memory footprint'))));

    // 6. PaperReview.ai persistent poller (202 -> polling -> 200 -> parsed items! + masked token)
    const prJob = await client.callTool('app_add_paperreview_token', {
      paper_id: paperId,
      token_or_url: 'https://paperreview.ai/review/tok_demo_2026',
    });
    assert.ok(!prJob.job.token.includes('tok_demo_2026'), 'PaperReview.ai token must be masked in public UI response');
    // Wait briefly for initial immediate poll (returns 202)
    await new Promise((r) => setTimeout(r, 250));
    const checkNow = await client.callTool('app_check_paperreview_now', {
      paper_id: paperId,
      job_id: prJob.job.id,
    });
    assert.equal(checkNow.job.status, 'done');
    assert.ok(!checkNow.job.token.includes('tok_demo_2026'), 'Masked token must persist across status responses');
    assert.ok(checkNow.reviews.items.some((i) => i.source === 'paperreview_ai'));

    // 7. Manual paste review import + Disposition tracking + Rebuttal + Version Changelog
    const pasted = await client.callTool('app_import_pasted_review', {
      paper_id: paperId,
      title: 'OpenReview Reviewer #3',
      venue: 'WWW 2026',
      raw_text: `## Summary\nGood paper on web graphs.\n\n## Weaknesses\n1. Missing scalability curve beyond 1B edges.\n\n## Questions\nCan this extend to heterogeneous graphs?`,
    });
    assert.ok(pasted.reviews.items.some((i) => i.source === 'imported'));

    // Mark weakness item resolved
    const dispRes = await client.callTool('app_update_review_disposition', {
      paper_id: paperId,
      item_id: weaknessItem.id,
      disposition: 'resolved',
      disposition_note: 'Added peak memory discussion in Section 1.',
    });
    const updatedWeakness = dispRes.reviews.items.find((i) => i.id === weaknessItem.id);
    assert.equal(updatedWeakness.disposition, 'resolved');

    // Model tool list_review_items should return structured items
    const listedForModel = await client.callTool('list_review_items', { paper_id: paperId });
    assert.ok(listedForModel.items.length >= 4);

    // One-click Rebuttal generation
    const rebuttal = await client.callTool('app_generate_rebuttal', { paper_id: paperId });
    assert.ok(rebuttal.markdown.includes('Response to Reviewers'));
    assert.ok(rebuttal.markdown.includes('缺少对内存开销的定量分析'));
    assert.ok(rebuttal.reports.some((r) => r.id === rebuttal.reportId && r.kind === 'rebuttal'));

    // One-click Version Changelog generation (comparing v1.0-draft vs working after accepting proposal)
    const changelog = await client.callTool('app_generate_changelog', {
      paper_id: paperId,
      base_ref: v1.version.id,
      target_ref: 'working',
    });
    assert.ok(changelog.markdown.includes('Version Revision Changelog'));
    assert.ok(changelog.markdown.includes('peak memory footprint'));
    assert.ok(changelog.reports.some((r) => r.id === changelog.reportId && r.kind === 'changelog'));
  } finally {
    await client.close();
    mock.server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
