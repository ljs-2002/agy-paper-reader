import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ApiProtocol,
  LlmProfilePublic,
  LlmProfileStored,
  ProxyMode,
  ReasoningEffort,
} from '../shared/types.js';

export const DEFAULT_MAX_TOKENS = 4096;
export const DEFAULT_TIMEOUT_MS = 120_000;

const SENSITIVE_HEADER_RE = /(auth|api[-_]?key|token|secret|cookie|password|credential)/i;

interface OwnProfilesFile {
  version: 1;
  profiles: LlmProfileStored[];
  updatedAt: string;
}

interface CodeReviewerConfigShape {
  active_profile_id?: string | null;
  default_profile_id?: string | null;
  profiles?: Array<Partial<LlmProfileStored>>;
}

const SENSITIVE_QUERY_KEY_RE = /^(?:api[-_]?key|key|token|access[-_]?token|secret|auth|password|sig|signature)$/i;

export function maskApiKey(key: string): string {
  const trimmed = (key || '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****`;
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function maskEndpointUrl(rawUrl?: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    let mutated = false;
    if (parsed.username || parsed.password) {
      parsed.username = '***';
      parsed.password = parsed.password ? '***' : '';
      mutated = true;
    }
    for (const [k, v] of Array.from(parsed.searchParams.entries())) {
      if (v && SENSITIVE_QUERY_KEY_RE.test(k)) {
        parsed.searchParams.set(k, '***');
        mutated = true;
      }
    }
    return mutated ? parsed.toString().replace(/\/$/, '') : trimmed;
  } catch {
    return trimmed
      .replace(/:\/\/[^/@]+@/, '://***:***@')
      .replace(/([?&](?:api[-_]?key|key|token|access[-_]?token|secret|auth|password)=)[^&#]+/gi, '$1***');
  }
}

export function maskProxyUrl(proxyUrl?: string): string {
  return maskEndpointUrl(proxyUrl);
}

export function collectProfileSecrets(
  profile: Pick<LlmProfileStored, 'api_key' | 'proxy_url' | 'custom_headers'> & { base_url?: string },
): string[] {
  const out: string[] = [];
  if (profile.api_key) out.push(profile.api_key);
  for (const urlStr of [profile.base_url, profile.proxy_url]) {
    if (!urlStr) continue;
    try {
      const u = new URL(urlStr);
      if (u.password) {
        out.push(urlStr);
        out.push(decodeURIComponent(u.password));
      }
      for (const [k, v] of u.searchParams.entries()) {
        if (v && SENSITIVE_QUERY_KEY_RE.test(k)) out.push(v);
      }
    } catch {
      // ignore
    }
  }
  if (profile.custom_headers) {
    for (const [k, v] of Object.entries(profile.custom_headers)) {
      if (v && (SENSITIVE_HEADER_RE.test(k) || v.length >= 16)) {
        out.push(v);
      }
    }
  }
  return out;
}

export function redactSecrets(text: string, extraSecrets?: Array<string | undefined>): string {
  let out = String(text || '');
  if (extraSecrets) {
    for (const s of extraSecrets) {
      const clean = (s || '').trim();
      if (clean.length >= 6) {
        out = out.split(clean).join('[REDACTED]');
      }
    }
  }
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  out = out.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, 'sk-[REDACTED]');
  out = out.replace(/(https?:\/\/[^:/\s@]+:)([^@\s/]+)(@)/gi, '$1***$3');
  return out;
}

function normalizeProtocol(v: unknown): ApiProtocol {
  if (v === 'openai_responses' || v === 'anthropic_messages') return v;
  return 'openai_chat';
}

function normalizeProxyMode(v: unknown): ProxyMode {
  if (v === 'direct' || v === 'custom') return v;
  return 'system';
}

function normalizeReasoningEffort(v: unknown): ReasoningEffort {
  const valid: ReasoningEffort[] = ['default', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  return valid.includes(v as ReasoningEffort) ? (v as ReasoningEffort) : 'default';
}

export function toPublicProfile(
  p: LlmProfileStored,
  origin: 'paper-reader' | 'code-reviewer',
): LlmProfilePublic {
  return {
    id: p.id,
    name: p.name,
    origin,
    protocol: normalizeProtocol(p.protocol),
    base_url: maskEndpointUrl(p.base_url),
    api_key_masked: maskApiKey(p.api_key),
    has_api_key: Boolean(p.api_key?.trim()),
    model: p.model,
    reasoning_effort: normalizeReasoningEffort(p.reasoning_effort),
    thinking_budget_tokens: p.thinking_budget_tokens ?? null,
    proxy_mode: normalizeProxyMode(p.proxy_mode),
    proxy_url: maskProxyUrl(p.proxy_url),
    max_tokens: p.max_tokens || DEFAULT_MAX_TOKENS,
    timeout_ms: p.timeout_ms || DEFAULT_TIMEOUT_MS,
    created_at: p.created_at || '',
    updated_at: p.updated_at || '',
  };
}

export interface SaveProfileInput {
  id?: string;
  name: string;
  protocol: ApiProtocol;
  base_url: string;
  api_key?: string;
  model: string;
  reasoning_effort?: ReasoningEffort;
  thinking_budget_tokens?: number | null;
  proxy_mode?: ProxyMode;
  proxy_url?: string;
  max_tokens?: number;
  timeout_ms?: number;
  custom_headers?: Record<string, string>;
}

export class LlmProfileManager {
  readonly ownFilePath: string;
  readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.ownFilePath = path.join(this.dataDir, 'llm-profiles.json');
  }

  resolveCodeReviewerConfigPath(): string | null {
    const candidates: string[] = [];
    if (process.env.PAPER_READER_CODE_REVIEWER_CONFIG) {
      candidates.push(path.resolve(process.env.PAPER_READER_CODE_REVIEWER_CONFIG));
    }
    // Sibling plugin-data directory: <plugin-data>/paper-reader -> <plugin-data>/code-reviewer/config.json
    candidates.push(path.resolve(this.dataDir, '..', 'code-reviewer', 'config.json'));
    // Antigravity standard plugin_data root
    candidates.push(path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'code-reviewer', 'config.json'));
    // Legacy/config plugin-data root
    candidates.push(path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'code-reviewer', 'config.json'));

    for (const fp of candidates) {
      try {
        if (fs.existsSync(fp) && fs.statSync(fp).isFile()) return fp;
      } catch {
        // ignore unreadable path
      }
    }
    return null;
  }

  private readOwnFile(): OwnProfilesFile {
    try {
      if (!fs.existsSync(this.ownFilePath)) {
        return { version: 1, profiles: [], updatedAt: new Date().toISOString() };
      }
      const parsed = JSON.parse(fs.readFileSync(this.ownFilePath, 'utf8')) as Partial<OwnProfilesFile>;
      return {
        version: 1,
        profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
        updatedAt: parsed.updatedAt || new Date().toISOString(),
      };
    } catch {
      return { version: 1, profiles: [], updatedAt: new Date().toISOString() };
    }
  }

  private writeOwnFile(data: OwnProfilesFile): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.ownFilePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.ownFilePath);
  }

  private readCodeReviewerProfiles(): {
    configPath: string | null;
    activeId: string | null;
    profiles: LlmProfileStored[];
  } {
    const cfgPath = this.resolveCodeReviewerConfigPath();
    if (!cfgPath) return { configPath: null, activeId: null, profiles: [] };
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as CodeReviewerConfigShape;
      const rawProfiles = Array.isArray(parsed.profiles) ? parsed.profiles : [];
      const out: LlmProfileStored[] = [];
      for (const raw of rawProfiles) {
        if (!raw || !raw.id || !raw.base_url || !raw.model) continue;
        out.push({
          id: `cr:${raw.id}`,
          name: raw.name || raw.model,
          protocol: normalizeProtocol(raw.protocol),
          base_url: String(raw.base_url).trim().replace(/\/+$/, ''),
          api_key: String(raw.api_key || ''),
          model: String(raw.model).trim(),
          reasoning_effort: normalizeReasoningEffort(raw.reasoning_effort),
          thinking_budget_tokens: raw.thinking_budget_tokens ?? null,
          proxy_mode: normalizeProxyMode(raw.proxy_mode),
          proxy_url: raw.proxy_url ? String(raw.proxy_url).trim() : undefined,
          max_tokens: typeof raw.max_tokens === 'number' && raw.max_tokens > 0 ? raw.max_tokens : DEFAULT_MAX_TOKENS,
          timeout_ms: typeof raw.timeout_ms === 'number' && raw.timeout_ms > 0 ? raw.timeout_ms : DEFAULT_TIMEOUT_MS,
          custom_headers: raw.custom_headers,
          created_at: raw.created_at || '',
          updated_at: raw.updated_at || '',
        });
      }
      const rawActiveId = parsed.active_profile_id || parsed.default_profile_id || null;
      return {
        configPath: cfgPath,
        activeId: rawActiveId ? `cr:${rawActiveId}` : null,
        profiles: out,
      };
    } catch {
      return { configPath: cfgPath, activeId: null, profiles: [] };
    }
  }

  listPublicProfiles(): {
    profiles: LlmProfilePublic[];
    codeReviewerSynced: boolean;
    codeReviewerConfigPath: string | null;
    codeReviewerActiveProfileId: string | null;
  } {
    const own = this.readOwnFile().profiles.map((p) => toPublicProfile(p, 'paper-reader'));
    const cr = this.readCodeReviewerProfiles();
    const synced = cr.profiles.map((p) => toPublicProfile(p, 'code-reviewer'));
    return {
      profiles: [...own, ...synced],
      codeReviewerSynced: synced.length > 0,
      codeReviewerConfigPath: cr.configPath,
      codeReviewerActiveProfileId: cr.activeId,
    };
  }

  resolveProfileById(profileId?: string | null): {
    profile: LlmProfileStored;
    origin: 'paper-reader' | 'code-reviewer';
  } | null {
    const own = this.readOwnFile().profiles;
    const cr = this.readCodeReviewerProfiles();

    if (profileId) {
      const ownHit = own.find((p) => p.id === profileId);
      if (ownHit) return { profile: ownHit, origin: 'paper-reader' };
      const crHit = cr.profiles.find((p) => p.id === profileId || p.id === `cr:${profileId}`);
      if (crHit) return { profile: crHit, origin: 'code-reviewer' };
      return null;
    }

    // Fallback order: first own profile -> code-reviewer active -> first code-reviewer profile
    if (own.length > 0) return { profile: own[0], origin: 'paper-reader' };
    if (cr.activeId) {
      const active = cr.profiles.find((p) => p.id === cr.activeId);
      if (active) return { profile: active, origin: 'code-reviewer' };
    }
    if (cr.profiles.length > 0) return { profile: cr.profiles[0], origin: 'code-reviewer' };
    return null;
  }

  saveOwnProfile(input: SaveProfileInput): LlmProfilePublic {
    const name = input.name.trim();
    const baseUrl = input.base_url.trim().replace(/\/+$/, '');
    const model = input.model.trim();
    if (!name) throw new Error('Profile 名称不能为空');
    if (!baseUrl) throw new Error('API Base URL 不能为空');
    if (!model) throw new Error('模型名称不能为空');
    if (input.id?.startsWith('cr:')) {
      throw new Error('从 Code Reviewer 自动同步的 Profile 为只读，请在 Code Reviewer 中修改，或在 Paper Reader 中新建独立 Profile');
    }

    const file = this.readOwnFile();
    const now = new Date().toISOString();
    const existingIdx = input.id ? file.profiles.findIndex((p) => p.id === input.id) : -1;
    const existing = existingIdx >= 0 ? file.profiles[existingIdx] : null;

    const resolvedBaseUrl = baseUrl.includes('***') && existing?.base_url ? existing.base_url : baseUrl;

    const apiKey =
      input.api_key !== undefined && input.api_key.trim() !== ''
        ? input.api_key.trim()
        : existing?.api_key || '';

    const proxyUrl =
      input.proxy_url !== undefined
        ? input.proxy_url.includes('***') && existing?.proxy_url
          ? existing.proxy_url
          : input.proxy_url.trim() || undefined
        : existing?.proxy_url;

    const saved: LlmProfileStored = {
      id: existing?.id || `pr_${crypto.randomBytes(5).toString('hex')}`,
      name,
      protocol: normalizeProtocol(input.protocol),
      base_url: resolvedBaseUrl,
      api_key: apiKey,
      model,
      reasoning_effort: normalizeReasoningEffort(input.reasoning_effort),
      thinking_budget_tokens: input.thinking_budget_tokens ?? existing?.thinking_budget_tokens ?? null,
      proxy_mode: normalizeProxyMode(input.proxy_mode),
      proxy_url: proxyUrl,
      max_tokens:
        typeof input.max_tokens === 'number' && input.max_tokens > 0
          ? Math.min(65536, Math.max(256, Math.round(input.max_tokens)))
          : existing?.max_tokens || DEFAULT_MAX_TOKENS,
      timeout_ms:
        typeof input.timeout_ms === 'number' && input.timeout_ms > 0
          ? Math.min(600_000, Math.max(5_000, Math.round(input.timeout_ms)))
          : existing?.timeout_ms || DEFAULT_TIMEOUT_MS,
      custom_headers: input.custom_headers ?? existing?.custom_headers,
      created_at: existing?.created_at || now,
      updated_at: now,
    };

    if (existingIdx >= 0) file.profiles[existingIdx] = saved;
    else file.profiles.push(saved);

    file.updatedAt = now;
    this.writeOwnFile(file);
    return toPublicProfile(saved, 'paper-reader');
  }

  deleteOwnProfile(profileId: string): boolean {
    if (profileId.startsWith('cr:')) {
      throw new Error('不能删除从 Code Reviewer 同步的只读 Profile');
    }
    const file = this.readOwnFile();
    const before = file.profiles.length;
    file.profiles = file.profiles.filter((p) => p.id !== profileId);
    if (file.profiles.length === before) return false;
    file.updatedAt = new Date().toISOString();
    this.writeOwnFile(file);
    return true;
  }
}
