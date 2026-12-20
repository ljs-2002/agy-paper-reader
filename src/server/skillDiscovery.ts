import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BoundSkillRef, InstalledSkillInfo } from '../shared/types.js';

const MAX_EXTERNAL_SKILL_CHARS = 14_000;
const MAX_EXTERNAL_SKILLS_TOTAL_CHARS = 28_000;

interface ParsedSkillMd {
  name: string;
  description: string;
  body: string;
}

interface SkillsJsonEntry {
  path?: string;
  include_only?: string[];
  exclude?: string[];
}

interface SkillsJsonFile {
  entries?: SkillsJsonEntry[];
  inherits?: string[];
}

function normalizePathKey(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function parseSkillMarkdown(rawContent: string, fallbackName: string): ParsedSkillMd {
  const content = rawContent.replace(/^\uFEFF/, '');
  const fmMatch = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
  if (!fmMatch) {
    return {
      name: fallbackName,
      description: '',
      body: content.trim(),
    };
  }

  const fmBlock = fmMatch[1];
  const body = content.slice(fmMatch[0].length).trim();
  const lines = fmBlock.split(/\r?\n/);

  let name = '';
  let description = '';

  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx];
    const keyMatch = /^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/.exec(line);
    if (!keyMatch) {
      idx++;
      continue;
    }
    const key = keyMatch[1].toLowerCase();
    const rest = keyMatch[2].trim();

    if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') {
      const folded = rest.startsWith('>');
      idx++;
      const blockLines: string[] = [];
      let baseIndent: number | null = null;
      while (idx < lines.length) {
        const cur = lines[idx];
        if (!cur.trim()) {
          blockLines.push('');
          idx++;
          continue;
        }
        const indentMatch = /^([ \t]+)/.exec(cur);
        if (!indentMatch) break;
        const indentLen = indentMatch[1].length;
        if (baseIndent === null) baseIndent = indentLen;
        blockLines.push(cur.slice(Math.min(baseIndent, indentLen)));
        idx++;
      }
      const joined = folded
        ? blockLines
            .join('\n')
            .replace(/\n{2,}/g, '\u0000')
            .replace(/\n/g, ' ')
            .replace(/\u0000/g, '\n')
            .trim()
        : blockLines.join('\n').trim();
      if (key === 'name' && joined) name = joined;
      else if (key === 'description' && joined) description = joined;
      continue;
    }

    const val = unquoteYamlScalar(rest);
    if (key === 'name' && val) name = val;
    else if (key === 'description' && val) description = val;
    idx++;
  }

  return {
    name: name || fallbackName,
    description,
    body,
  };
}

function safeIsDir(p: string): boolean {
  try {
    return fs.existsSync(p) && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function safeIsFile(p: string): boolean {
  try {
    return fs.existsSync(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function resolveUserPath(rawPath: string, baseDir: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(baseDir, trimmed);
}

function readDisabledPluginNames(geminiConfigDir: string): Set<string> {
  const disabled = new Set<string>();
  const cfgPath = path.join(geminiConfigDir, 'plugins.json');
  if (!safeIsFile(cfgPath)) return disabled;
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Record<string, unknown>;
    const pluginsObj = (raw?.plugins && typeof raw.plugins === 'object' ? raw.plugins : raw) as Record<string, unknown>;
    for (const [k, v] of Object.entries(pluginsObj || {})) {
      if (v && typeof v === 'object' && (v as Record<string, unknown>).enabled === false) {
        disabled.add(k.toLowerCase());
      }
    }
  } catch {
    // ignore malformed plugins.json
  }
  return disabled;
}

export function discoverLocalSkills(projectDir?: string | null): InstalledSkillInfo[] {
  const results: InstalledSkillInfo[] = [];
  const seenPaths = new Set<string>();
  const seenNames = new Set<string>();
  const visitedSkillsJson = new Set<string>();

  const registerSkillFile = (
    skillMdPath: string,
    scope: InstalledSkillInfo['scope'],
    sourceLabel: string,
    filter?: { includeOnly?: Set<string>; exclude?: Set<string> },
  ) => {
    const resolved = path.resolve(skillMdPath);
    const pathKey = normalizePathKey(resolved);
    if (seenPaths.has(pathKey) || !safeIsFile(resolved)) return;

    const folderName = path.basename(path.dirname(resolved));
    let raw = '';
    try {
      raw = fs.readFileSync(resolved, 'utf-8');
    } catch {
      return;
    }
    const parsed = parseSkillMarkdown(raw, folderName);
    const nameKey = parsed.name.trim().toLowerCase();
    const folderKey = folderName.trim().toLowerCase();

    if (filter?.includeOnly && filter.includeOnly.size > 0) {
      if (!filter.includeOnly.has(nameKey) && !filter.includeOnly.has(folderKey)) return;
    }
    if (filter?.exclude && filter.exclude.size > 0) {
      if (filter.exclude.has(nameKey) || filter.exclude.has(folderKey)) return;
    }

    if (seenNames.has(nameKey)) return;
    seenPaths.add(pathKey);
    seenNames.add(nameKey);

    results.push({
      id: pathKey,
      name: parsed.name.trim(),
      description: parsed.description.trim(),
      skillMdPath: resolved,
      scope,
      sourceLabel,
    });
  };

  const scanSkillsContainer = (
    dirPath: string,
    scope: InstalledSkillInfo['scope'],
    sourceLabel: string,
    filter?: { includeOnly?: Set<string>; exclude?: Set<string> },
  ) => {
    if (!safeIsDir(dirPath)) return;

    // Direct skill folder containing SKILL.md
    const directSkill = path.join(dirPath, 'SKILL.md');
    if (safeIsFile(directSkill)) {
      registerSkillFile(directSkill, scope, sourceLabel, filter);
      return;
    }

    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
      const candidate = path.join(dirPath, ent.name, 'SKILL.md');
      if (safeIsFile(candidate)) {
        registerSkillFile(candidate, scope, sourceLabel, filter);
      }
    }
  };

  const scanPluginsDir = (
    pluginsDir: string,
    scope: InstalledSkillInfo['scope'],
    labelPrefix: string,
    disabledPlugins?: Set<string>,
  ) => {
    if (!safeIsDir(pluginsDir)) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      const pluginName = ent.name;
      const lower = pluginName.toLowerCase();
      // Skip paper-reader's own internal import skill to avoid self-referential confusion
      if (lower === 'paper-reader') continue;
      if (disabledPlugins?.has(lower)) continue;
      const skillsDir = path.join(pluginsDir, pluginName, 'skills');
      if (safeIsDir(skillsDir)) {
        scanSkillsContainer(skillsDir, scope, `${labelPrefix}: ${pluginName}`);
      }
    }
  };

  const scanSkillsJson = (jsonPath: string, scope: InstalledSkillInfo['scope'], sourceLabel: string) => {
    const resolved = path.resolve(jsonPath);
    const key = normalizePathKey(resolved);
    if (visitedSkillsJson.has(key) || !safeIsFile(resolved)) return;
    visitedSkillsJson.add(key);

    let parsed: SkillsJsonFile;
    try {
      parsed = JSON.parse(fs.readFileSync(resolved, 'utf-8')) as SkillsJsonFile;
    } catch {
      return;
    }

    const baseDir = path.dirname(resolved);
    if (Array.isArray(parsed.entries)) {
      for (const entry of parsed.entries) {
        if (!entry || typeof entry.path !== 'string' || !entry.path.trim()) continue;
        const target = resolveUserPath(entry.path, baseDir);
        const includeOnly = Array.isArray(entry.include_only)
          ? new Set(entry.include_only.map((s) => String(s).trim().toLowerCase()).filter(Boolean))
          : undefined;
        const exclude = Array.isArray(entry.exclude)
          ? new Set(entry.exclude.map((s) => String(s).trim().toLowerCase()).filter(Boolean))
          : undefined;
        scanSkillsContainer(target, scope, sourceLabel, { includeOnly, exclude });
      }
    }

    if (Array.isArray(parsed.inherits)) {
      for (const inh of parsed.inherits) {
        if (typeof inh !== 'string' || !inh.trim()) continue;
        const nextJson = resolveUserPath(inh, baseDir);
        scanSkillsJson(nextJson, scope, sourceLabel);
      }
    }
  };

  // 1. Optional test / custom extra skill dirs via env var
  const extraDirsRaw = process.env.PAPER_READER_EXTRA_SKILLS_DIRS || '';
  if (extraDirsRaw.trim()) {
    for (const seg of extraDirsRaw.split(path.delimiter)) {
      const cleaned = seg.trim();
      if (!cleaned) continue;
      scanSkillsContainer(path.resolve(cleaned), 'workspace', '自定义目录');
    }
  }

  // 2. Project & Workspace hierarchical discovery (walking up to .git root or max 6 levels)
  const startDirs: Array<{ dir: string; prefix: string }> = [];
  if (projectDir && safeIsDir(projectDir)) {
    startDirs.push({ dir: path.resolve(projectDir), prefix: '项目' });
  }
  const cwd = path.resolve(process.cwd());
  if (!startDirs.some((d) => normalizePathKey(d.dir) === normalizePathKey(cwd))) {
    startDirs.push({ dir: cwd, prefix: '工作区' });
  }

  const scannedWorkspaceRoots = new Set<string>();
  const homeKey = normalizePathKey(os.homedir());

  for (const start of startDirs) {
    let cur = start.dir;
    for (let depth = 0; depth < 6; depth++) {
      const curKey = normalizePathKey(cur);
      if (curKey === homeKey) break;
      if (!scannedWorkspaceRoots.has(curKey)) {
        scannedWorkspaceRoots.add(curKey);
        for (const folder of ['.agents', '.agent', '_agents', '_agent']) {
          const base = path.join(cur, folder);
          scanSkillsContainer(path.join(base, 'skills'), 'workspace', `${start.prefix} ${folder}`);
          scanPluginsDir(path.join(base, 'plugins'), 'plugin', `${start.prefix}插件`);
          scanSkillsJson(path.join(base, 'skills.json'), 'workspace', `${start.prefix} ${folder}/skills.json`);
        }
      }
      if (fs.existsSync(path.join(cur, '.git'))) break;
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  // 3. Global Antigravity user customizations (~/.gemini/config/* & ~/.agents/skills)
  const home = os.homedir();
  const geminiConfigDir = path.join(home, '.gemini', 'config');
  const disabledPlugins = readDisabledPluginNames(geminiConfigDir);

  scanSkillsContainer(path.join(geminiConfigDir, 'skills'), 'global', '全局 skills');
  scanSkillsJson(path.join(geminiConfigDir, 'skills.json'), 'global', '全局 skills.json');
  scanSkillsContainer(path.join(home, '.gemini', 'antigravity', 'skills'), 'global', '全局 antigravity');
  scanSkillsContainer(path.join(home, '.agents', 'skills'), 'global', '全局 ~/.agents');
  scanPluginsDir(path.join(geminiConfigDir, 'plugins'), 'plugin', '插件', disabledPlugins);

  // Sort cleanly: workspace first, then global, then plugin; alphabetical by name within each scope
  const scopeRank: Record<InstalledSkillInfo['scope'], number> = {
    workspace: 0,
    global: 1,
    plugin: 2,
  };
  results.sort((a, b) => {
    const r = scopeRank[a.scope] - scopeRank[b.scope];
    if (r !== 0) return r;
    return a.name.localeCompare(b.name);
  });

  return results;
}

/**
 * Load author-selected external review skills as a bounded prompt section for external LLM APIs.
 * Only reads SKILL.md files that are present in the locally discovered skill registry.
 */
export function loadExternalSkillsPromptBlock(
  boundSkills: BoundSkillRef[] | undefined,
  projectDir?: string | null,
): string {
  if (!boundSkills || boundSkills.length === 0) return '';

  const discovered = discoverLocalSkills(projectDir);
  const allowedByPath = new Map<string, InstalledSkillInfo>();
  const allowedByName = new Map<string, InstalledSkillInfo>();
  for (const s of discovered) {
    allowedByPath.set(normalizePathKey(s.skillMdPath), s);
    allowedByName.set(s.name.toLowerCase(), s);
  }

  const sections: string[] = [];
  let totalChars = 0;

  for (const ref of boundSkills) {
    if (!ref || (!ref.skillMdPath && !ref.name)) continue;
    const match =
      (ref.skillMdPath ? allowedByPath.get(normalizePathKey(ref.skillMdPath)) : undefined) ||
      (ref.name ? allowedByName.get(ref.name.trim().toLowerCase()) : undefined);
    if (!match || !safeIsFile(match.skillMdPath)) continue;

    let raw = '';
    try {
      raw = fs.readFileSync(match.skillMdPath, 'utf-8');
    } catch {
      continue;
    }

    const parsed = parseSkillMarkdown(raw, match.name);
    let body = parsed.body.trim();
    if (!body) continue;

    if (body.length > MAX_EXTERNAL_SKILL_CHARS) {
      body = body.slice(0, MAX_EXTERNAL_SKILL_CHARS) + '\n[... skill text truncated ...]';
    }
    const remaining = MAX_EXTERNAL_SKILLS_TOTAL_CHARS - totalChars;
    if (remaining <= 200) break;
    if (body.length > remaining) {
      body = body.slice(0, remaining) + '\n[... total skill budget reached ...]';
    }

    totalChars += body.length;
    sections.push(`### Skill: ${match.name}${match.description ? ` (${match.description})` : ''}\n${body}`);
  }

  if (sections.length === 0) return '';

  return [
    '【Author-Selected Writing / Review Skill Guidelines】',
    'In addition to standard venue criteria, strictly evaluate the manuscript against these author-attached skill specifications (and follow them if generating proposals):',
    '',
    ...sections,
  ].join('\n\n');
}
