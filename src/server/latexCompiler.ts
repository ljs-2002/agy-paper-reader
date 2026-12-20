import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PaperReaderStore } from '../shared/store.js';
import {
  COMPILE_RECIPE_LABELS,
  CompileJobState,
  CompileLogIssue,
  CompileRecipeId,
  CustomCompileChain,
} from '../shared/types.js';
import { readPdfPageCount } from './pdfImporter.js';

interface CompileStepSpec {
  label: string;
  cmd: string;
  args: string[];
  cwd?: string;
  shell?: boolean;
  optional?: boolean;
  isBibStep?: boolean;
}

// Unambiguously temporary LaTeX build outputs (never delete authored .ist or submission .bbl)
const UNCONDITIONAL_AUX_EXTENSIONS = [
  '.aux',
  '.blg',
  '.bcf',
  '.run.xml',
  '.toc',
  '.lof',
  '.lot',
  '.fls',
  '.fdb_latexmk',
  '.synctex.gz',
  '.synctex(busy)',
  '.nav',
  '.snm',
  '.vrb',
  '.idx',
  '.ilg',
  '.ind',
  '.acn',
  '.acr',
  '.alg',
  '.glg',
  '.glo',
  '.gls',
];

// Only delete .log / .out when their basename stem matches a .tex file in the project
const STEM_SCOPED_AUX_EXTENSIONS = ['.log', '.out'];

function tokenizeShellArgs(raw: string): string[] {
  const args: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      hasToken = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      hasToken = true;
      continue;
    }
    if (ch === '\\' && inDouble && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === '"' || next === '\\' || next === '$') {
        cur += next;
        i++;
        hasToken = true;
        continue;
      }
    }
    if (/\s/.test(ch) && !inSingle && !inDouble) {
      if (hasToken) {
        args.push(cur);
        cur = '';
        hasToken = false;
      }
      continue;
    }
    cur += ch;
    hasToken = true;
  }
  if (hasToken) args.push(cur);
  return args;
}

function expandPlaceholders(
  raw: string,
  ctx: { mainRel: string; mainBase: string; baseNoExt: string; mainRelNoExt: string; projectDir: string },
  shellDefaultMainBase: boolean,
): string {
  return raw
    .replace(/\{main_rel\}/g, ctx.mainRel)
    .replace(/\{main_base\}/g, ctx.mainBase)
    .replace(/\{main_noext\}/g, shellDefaultMainBase ? ctx.baseNoExt : ctx.mainRelNoExt)
    .replace(/\{main\}/g, shellDefaultMainBase ? ctx.mainBase : ctx.mainRel)
    .replace(/\{dir\}/g, ctx.projectDir);
}

export function buildStepsForRecipe(
  recipe: CompileRecipeId,
  mainTexRel: string,
  projectDir: string,
  options?: { customCommand?: string; customChain?: CustomCompileChain },
): { compileCwd: string; pdfAbs: string; pdfRel: string; steps: CompileStepSpec[] } {
  const mainAbs = path.resolve(projectDir, mainTexRel);
  const compileCwd = path.dirname(mainAbs);
  const mainBase = path.basename(mainAbs);
  const baseNoExt = mainBase.replace(/\.tex$/i, '');
  const mainRelNoExt = mainTexRel.replace(/\.tex$/i, '');
  const pdfAbs = path.join(compileCwd, `${baseNoExt}.pdf`);
  const pdfRel = path.relative(projectDir, pdfAbs).replace(/\\/g, '/');
  const texFlags = ['-interaction=nonstopmode', '-file-line-error', '-synctex=1'];
  const placeholderCtx = { mainRel: mainTexRel, mainBase, baseNoExt, mainRelNoExt, projectDir };

  let steps: CompileStepSpec[];
  switch (recipe) {
    case 'pdflatex':
      steps = [{ label: 'pdflatex', cmd: 'pdflatex', args: [...texFlags, mainBase], cwd: compileCwd }];
      break;
    case 'lualatex':
      steps = [{ label: 'lualatex', cmd: 'lualatex', args: [...texFlags, mainBase], cwd: compileCwd }];
      break;
    case 'xelatex':
      steps = [{ label: 'xelatex', cmd: 'xelatex', args: [...texFlags, mainBase], cwd: compileCwd }];
      break;
    case 'bibtex':
      steps = [{ label: 'bibtex', cmd: 'bibtex', args: [baseNoExt], cwd: compileCwd, isBibStep: true }];
      break;
    case 'latexmk':
      steps = [
        {
          label: 'latexmk -pdf',
          cmd: 'latexmk',
          args: ['-pdf', '-interaction=nonstopmode', '-file-line-error', '-synctex=1', mainBase],
          cwd: compileCwd,
        },
      ];
      break;
    case 'pdflatex_bibtex':
      steps = [
        { label: 'pdflatex (1/3)', cmd: 'pdflatex', args: [...texFlags, mainBase], cwd: compileCwd },
        { label: 'bibtex', cmd: 'bibtex', args: [baseNoExt], cwd: compileCwd, isBibStep: true },
        { label: 'pdflatex (2/3)', cmd: 'pdflatex', args: [...texFlags, mainBase], cwd: compileCwd },
        { label: 'pdflatex (3/3)', cmd: 'pdflatex', args: [...texFlags, mainBase], cwd: compileCwd },
      ];
      break;
    case 'lualatex_bibtex':
      steps = [
        { label: 'lualatex (1/3)', cmd: 'lualatex', args: [...texFlags, mainBase], cwd: compileCwd },
        { label: 'bibtex', cmd: 'bibtex', args: [baseNoExt], cwd: compileCwd, isBibStep: true },
        { label: 'lualatex (2/3)', cmd: 'lualatex', args: [...texFlags, mainBase], cwd: compileCwd },
        { label: 'lualatex (3/3)', cmd: 'lualatex', args: [...texFlags, mainBase], cwd: compileCwd },
      ];
      break;
    case 'xelatex_bibtex':
      steps = [
        { label: 'xelatex (1/3)', cmd: 'xelatex', args: [...texFlags, mainBase], cwd: compileCwd },
        { label: 'bibtex', cmd: 'bibtex', args: [baseNoExt], cwd: compileCwd, isBibStep: true },
        { label: 'xelatex (2/3)', cmd: 'xelatex', args: [...texFlags, mainBase], cwd: compileCwd },
        { label: 'xelatex (3/3)', cmd: 'xelatex', args: [...texFlags, mainBase], cwd: compileCwd },
      ];
      break;
    case 'pdflatex_biber':
      steps = [
        { label: 'pdflatex (1/3)', cmd: 'pdflatex', args: [...texFlags, mainBase], cwd: compileCwd },
        { label: 'biber', cmd: 'biber', args: [baseNoExt], cwd: compileCwd, isBibStep: true },
        { label: 'pdflatex (2/3)', cmd: 'pdflatex', args: [...texFlags, mainBase], cwd: compileCwd },
        { label: 'pdflatex (3/3)', cmd: 'pdflatex', args: [...texFlags, mainBase], cwd: compileCwd },
      ];
      break;
    case 'custom_chain': {
      const chain = options?.customChain;
      if (!chain || !Array.isArray(chain.steps) || chain.steps.length === 0) {
        throw new Error('未找到指定的自定义编译链，请重新选择或配置');
      }
      const totals = new Map<string, number>();
      for (const s of chain.steps) {
        totals.set(s.tool, (totals.get(s.tool) || 0) + 1);
      }
      const seen = new Map<string, number>();
      steps = chain.steps.map((s) => {
        const occ = (seen.get(s.tool) || 0) + 1;
        seen.set(s.tool, occ);
        const total = totals.get(s.tool) || 1;
        const defaultLabel = total > 1 ? `${s.tool} (${occ}/${total})` : s.tool;
        const rawArgs = (s.args || '').trim();
        if (s.tool === 'shell') {
          if (!rawArgs) throw new Error('自定义编译链中的 shell 命令不能为空');
          const expanded = expandPlaceholders(rawArgs, placeholderCtx, true);
          return {
            label: s.label || expanded.slice(0, 48),
            cmd: expanded,
            args: [],
            cwd: compileCwd,
            shell: true,
          };
        }
        if (s.tool === 'bibtex' || s.tool === 'biber') {
          const hasMainNoExt = /\{main_noext\}/.test(rawArgs);
          const extraArgs = rawArgs ? tokenizeShellArgs(expandPlaceholders(rawArgs, placeholderCtx, true)) : [];
          return {
            label: s.label || defaultLabel,
            cmd: s.tool,
            args: hasMainNoExt ? extraArgs : [...extraArgs, baseNoExt],
            cwd: compileCwd,
            isBibStep: true,
          };
        }
        if (s.tool === 'latexmk') {
          if (!rawArgs) {
            return {
              label: s.label || 'latexmk -pdf',
              cmd: 'latexmk',
              args: ['-pdf', ...texFlags, mainBase],
              cwd: compileCwd,
            };
          }
          const hasTarget = /\{(?:main|main_base|main_rel)\}/.test(rawArgs);
          const extraArgs = tokenizeShellArgs(expandPlaceholders(rawArgs, placeholderCtx, true));
          return {
            label: s.label || defaultLabel,
            cmd: 'latexmk',
            args: hasTarget ? extraArgs : [...extraArgs, mainBase],
            cwd: compileCwd,
          };
        }
        // pdflatex / xelatex / lualatex
        const hasTarget = /\{(?:main|main_base|main_rel)\}/.test(rawArgs);
        const extraArgs = rawArgs ? tokenizeShellArgs(expandPlaceholders(rawArgs, placeholderCtx, true)) : [];
        const hasFlag = (prefix: string) => extraArgs.some((a) => a.startsWith(prefix));
        const filteredFlags = texFlags.filter((f) => {
          if (f.startsWith('-interaction=')) return !hasFlag('-interaction=');
          if (f === '-file-line-error') return !hasFlag('-file-line-error');
          if (f.startsWith('-synctex=')) return !hasFlag('-synctex=');
          return true;
        });
        return {
          label: s.label || defaultLabel,
          cmd: s.tool,
          args: hasTarget ? [...filteredFlags, ...extraArgs] : [...filteredFlags, ...extraArgs, mainBase],
          cwd: compileCwd,
        };
      });
      break;
    }
    case 'custom': {
      const raw = (options?.customCommand || '').trim();
      if (!raw) throw new Error('请先在编译设置中填写自定义编译命令');
      const lines = raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => Boolean(l) && !l.startsWith('#'));
      if (lines.length === 0) throw new Error('请先在编译设置中填写自定义编译命令');
      steps = lines.map((line, idx) => {
        const expanded = expandPlaceholders(line, placeholderCtx, false);
        const prefix = lines.length > 1 ? `(${idx + 1}/${lines.length}) ` : '';
        return { label: `${prefix}${expanded.slice(0, 44)}`, cmd: expanded, args: [], cwd: projectDir, shell: true };
      });
      break;
    }
  }
  return { compileCwd, pdfAbs, pdfRel, steps };
}

export function parseLatexLogIssues(logText: string): CompileLogIssue[] {
  const issues: CompileLogIssue[] = [];
  const seen = new Set<string>();
  const lines = logText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // -file-line-error format: ./sections/method.tex:42: Undefined control sequence.
    const flMatch = /^(?:\.\/)?([^\s:]+\.tex):(\d+):\s*(.+)$/.exec(line.trim());
    if (flMatch) {
      const key = `err:${flMatch[1]}:${flMatch[2]}:${flMatch[3]}`;
      if (!seen.has(key)) {
        seen.add(key);
        issues.push({
          severity: 'error',
          file: flMatch[1].replace(/\\/g, '/'),
          line: Number(flMatch[2]),
          message: flMatch[3].trim(),
        });
      }
      continue;
    }

    // Classic TeX error: ! Undefined control sequence.
    if (line.startsWith('! ')) {
      const msg = line.slice(2).trim();
      let lineNum: number | undefined;
      for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
        const lm = /^l\.(\d+)\b/.exec(lines[j]);
        if (lm) {
          lineNum = Number(lm[1]);
          break;
        }
      }
      const key = `bang:${lineNum || 0}:${msg}`;
      if (!seen.has(key)) {
        seen.add(key);
        issues.push({ severity: 'error', line: lineNum, message: msg });
      }
      continue;
    }

    // LaTeX / Package Warning
    const warnMatch = /^(?:LaTeX|Package\s+\w+|BibTeX)\s+Warning:\s*(.+)$/i.exec(line.trim());
    if (warnMatch) {
      const msg = warnMatch[1].trim();
      const lm = /input line (\d+)/i.exec(msg);
      const key = `warn:${msg}`;
      if (!seen.has(key)) {
        seen.add(key);
        issues.push({
          severity: 'warning',
          line: lm ? Number(lm[1]) : undefined,
          message: msg,
        });
      }
    }
  }

  return issues.slice(0, 60);
}

export class LatexCompileManager {
  private states = new Map<string, CompileJobState>();
  private activeProcs = new Map<string, { proc: ChildProcess; cancelled: boolean }>();

  constructor(
    private readonly store: PaperReaderStore,
    private readonly pluginRoot: string,
  ) {}

  getState(paperId: string): CompileJobState | null {
    return this.states.get(paperId) || null;
  }

  startCompile(
    paperId: string,
    options?: { recipe?: CompileRecipeId; customChainId?: string; customCommand?: string },
  ): CompileJobState {
    const paper = this.store.getPaper(paperId);
    if (!paper || !paper.latex?.projectDir) {
      throw new Error(`Paper ${paperId} is not a LaTeX project`);
    }

    const existing = this.states.get(paperId);
    if (existing?.running) {
      return existing;
    }

    const recipe = options?.recipe || paper.latex.compile?.recipe || 'pdflatex_bibtex';
    const customChainId =
      options?.customChainId ?? (recipe === 'custom_chain' ? paper.latex.compile?.customChainId : undefined);
    const customCommand = options?.customCommand ?? paper.latex.compile?.customCommand;
    const customChain =
      recipe === 'custom_chain'
        ? this.store.getSettings().customCompileChains.find((c) => c.id === customChainId)
        : undefined;
    const plan = buildStepsForRecipe(recipe, paper.latex.mainTexRelPath, paper.latex.projectDir, {
      customCommand,
      customChain,
    });
    const { steps } = plan;

    // Save selected recipe as project's remembered default
    this.store.updatePaperMetadata(paperId, {
      compileConfig: {
        recipe,
        customChainId: recipe === 'custom_chain' ? customChainId : undefined,
        customCommand,
      },
    });

    const recipeLabel = customChain
      ? `${customChain.name} (${customChain.steps.map((s) => s.label || s.tool).join(' → ')})`
      : COMPILE_RECIPE_LABELS[recipe] || recipe;

    const jobState: CompileJobState = {
      running: true,
      recipe,
      ...(customChain ? { customChainId: customChain.id } : {}),
      recipeLabel,
      stepIndex: 0,
      stepTotal: steps.length,
      currentStep: `准备运行 ${steps[0].label}...`,
      startedAt: new Date().toISOString(),
      issues: [],
      logTail: '',
    };
    this.states.set(paperId, jobState);

    void this.runStepsAsync(paperId, paper.latex.projectDir, plan.pdfAbs, plan.pdfRel, steps, jobState);
    return jobState;
  }

  private async runStepsAsync(
    paperId: string,
    projectDir: string,
    pdfAbs: string,
    pdfRel: string,
    steps: CompileStepSpec[],
    jobState: CompileJobState,
  ): Promise<void> {
    let combinedLog = '';
    let allOk = true;
    let lastExitCode: number | null = 0;
    const extraIssues: CompileLogIssue[] = [];

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      jobState.stepIndex = i + 1;
      jobState.currentStep = `Step ${i + 1}/${steps.length}: ${step.label}`;
      combinedLog += `\n===== [${jobState.currentStep}] =====\n`;

      const result = await this.execStep(paperId, step.cwd || projectDir, step);
      combinedLog += result.output;
      jobState.logTail = combinedLog.slice(-12000);
      jobState.issues = [...extraIssues, ...parseLatexLogIssues(combinedLog)];
      lastExitCode = result.exitCode;

      if (result.cancelled) {
        allOk = false;
        combinedLog += '\n[已手动终止 LaTeX 编译进程]\n';
        jobState.logTail = combinedLog.slice(-12000);
        break;
      }

      if (result.spawnError) {
        allOk = false;
        extraIssues.unshift({
          severity: 'error',
          message: `无法启动编译器 "${step.cmd}"（请确认 TeX Live / MiKTeX 已加入 PATH）：${result.spawnError}`,
        });
        jobState.issues = [...extraIssues, ...parseLatexLogIssues(combinedLog)];
        break;
      }

      if (result.exitCode !== 0) {
        if (step.isBibStep) {
          const ignorableNoCites =
            /I found no \\citation commands|no \\bibdata|no \\bibstyle|No citations|Empty bibliography/i.test(
              result.output,
            );
          if (!ignorableNoCites) {
            allOk = false;
            extraIssues.push({
              severity: 'error',
              message: `参考文献步骤 "${step.label}" 执行失败（退出码 ${result.exitCode}），请检查 .bib 语法或引用条目。`,
            });
            jobState.issues = [...extraIssues, ...parseLatexLogIssues(combinedLog)];
          }
        } else if (!step.optional) {
          allOk = false;
          break;
        }
      }
    }

    let pageCount: number | null = null;
    if (fs.existsSync(pdfAbs)) {
      pageCount = await readPdfPageCount(this.pluginRoot, pdfAbs);
    }

    jobState.running = false;
    jobState.finishedAt = new Date().toISOString();
    jobState.ok = allOk;
    jobState.exitCode = lastExitCode;
    jobState.pageCount = pageCount;
    jobState.pdfPath = fs.existsSync(pdfAbs) ? pdfAbs : undefined;
    jobState.currentStep = allOk
      ? `编译成功${pageCount ? `（共 ${pageCount} 页）` : ''}`
      : `编译结束（存在错误或已终止）`;

    try {
      this.store.updatePaperMetadata(paperId, {
        compiledPageCount: pageCount,
        compileConfig: {
          lastCompiledAt: jobState.finishedAt,
          lastCompileOk: allOk,
          lastPageCount: pageCount,
          outputPdfRelPath: pdfRel,
        },
      });
    } catch {
      // ignore if paper deleted mid-compile
    }
  }

  private execStep(
    paperId: string,
    cwd: string,
    step: CompileStepSpec,
  ): Promise<{ exitCode: number | null; output: string; cancelled: boolean; spawnError?: string }> {
    return new Promise((resolve) => {
      let output = '';
      let settled = false;
      const done = (res: { exitCode: number | null; output: string; cancelled: boolean; spawnError?: string }) => {
        if (settled) return;
        settled = true;
        this.activeProcs.delete(paperId);
        resolve(res);
      };

      let proc: ChildProcess;
      try {
        proc = spawn(step.cmd, step.args, {
          cwd,
          shell: Boolean(step.shell),
          detached: process.platform !== 'win32',
          windowsHide: true,
        });
      } catch (err) {
        done({
          exitCode: null,
          output,
          cancelled: false,
          spawnError: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      const tracker = { proc, cancelled: false };
      this.activeProcs.set(paperId, tracker);

      proc.stdout?.on('data', (d) => {
        output += d.toString('utf8');
        if (output.length > 200_000) output = output.slice(-120_000);
      });
      proc.stderr?.on('data', (d) => {
        output += d.toString('utf8');
        if (output.length > 200_000) output = output.slice(-120_000);
      });

      proc.on('error', (err) => {
        done({ exitCode: null, output, cancelled: tracker.cancelled, spawnError: err.message });
      });

      proc.on('close', (code) => {
        done({ exitCode: code, output, cancelled: tracker.cancelled });
      });
    });
  }

  cancelCompile(paperId: string): { cancelled: boolean; state: CompileJobState | null } {
    const tracker = this.activeProcs.get(paperId);
    if (!tracker) {
      return { cancelled: false, state: this.states.get(paperId) || null };
    }
    tracker.cancelled = true;
    try {
      if (process.platform === 'win32' && tracker.proc.pid) {
        const killer = spawn('taskkill', ['/pid', String(tracker.proc.pid), '/T', '/F'], { windowsHide: true });
        killer.on('error', () => {
          try {
            tracker.proc.kill('SIGTERM');
          } catch {
            // ignore
          }
        });
      } else if (tracker.proc.pid) {
        try {
          process.kill(-tracker.proc.pid, 'SIGTERM');
        } catch {
          tracker.proc.kill('SIGTERM');
        }
      } else {
        tracker.proc.kill('SIGTERM');
      }
    } catch {
      // ignore
    }
    return { cancelled: true, state: this.states.get(paperId) || null };
  }

  cleanAuxFiles(paperId: string): { removed: string[] } {
    const paper = this.store.getPaper(paperId);
    if (!paper || !paper.latex?.projectDir) {
      throw new Error(`Paper ${paperId} is not a LaTeX project`);
    }
    const root = path.resolve(paper.latex.projectDir);
    const knownTexStems = new Set<string>();
    for (const rel of [paper.latex.mainTexRelPath, ...(paper.latex.chapterFiles || [])]) {
      if (!rel) continue;
      const stem = path.basename(rel).replace(/\.tex$/i, '').toLowerCase();
      if (stem) knownTexStems.add(stem);
    }
    const removed: string[] = [];

    const walk = (dir: string, depth: number) => {
      if (depth > 4) return;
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
          const lower = ent.name.toLowerCase();
          const matchUncond = UNCONDITIONAL_AUX_EXTENSIONS.some((ext) => lower.endsWith(ext));
          const matchStemScoped = STEM_SCOPED_AUX_EXTENSIONS.some((ext) => {
            if (!lower.endsWith(ext)) return false;
            const stem = lower.slice(0, -ext.length);
            return knownTexStems.has(stem);
          });
          if (matchUncond || matchStemScoped) {
            try {
              fs.unlinkSync(full);
              removed.push(path.relative(root, full).replace(/\\/g, '/'));
            } catch {
              // ignore locked aux file
            }
          }
        }
      }
    };

    walk(root, 0);
    return { removed };
  }

  openCompiledPdf(paperId: string): { opened: boolean; pdfPath: string } {
    const paper = this.store.getPaper(paperId);
    if (!paper) throw new Error(`Paper not found: ${paperId}`);
    const pdfPath = paper.latex
      ? path.resolve(
          paper.latex.projectDir,
          paper.latex.compile?.outputPdfRelPath || paper.latex.mainTexRelPath.replace(/\.tex$/i, '.pdf'),
        )
      : paper.sourcePdfPath || '';

    if (!pdfPath || !fs.existsSync(pdfPath)) {
      throw new Error(`未找到编译产物 PDF：${pdfPath || '(空)'}，请先运行编译`);
    }

    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', pdfPath], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [pdfPath], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [pdfPath], { detached: true, stdio: 'ignore' }).unref();
    }

    return { opened: true, pdfPath };
  }
}
