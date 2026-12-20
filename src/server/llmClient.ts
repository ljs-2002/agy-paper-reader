import http from 'node:http';
import https from 'node:https';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { LlmProfileStored, ProxyMode } from '../shared/types.js';
import {
  DEFAULT_MAX_TOKENS,
  DEFAULT_TIMEOUT_MS,
  collectProfileSecrets,
  redactSecrets,
} from './llmProfiles.js';

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

export interface HttpRequestOptions {
  url: string;
  method: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  proxyMode: ProxyMode;
  proxyUrl?: string;
}

export interface HttpResponseResult {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  bodyText: string;
  latencyMs: number;
}

function shouldBypassProxy(targetUrl: URL, noProxyEnv?: string): boolean {
  if (!noProxyEnv) return false;
  const host = targetUrl.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const entries = noProxyEnv.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const raw of entries) {
    if (raw === '*') return true;
    const clean = raw.startsWith('*.') ? raw.slice(1) : raw;
    const hostPart = clean.split(':')[0];
    if (!hostPart) continue;
    if (hostPart === host) return true;
    if (hostPart.startsWith('.') && host.endsWith(hostPart)) return true;
    if (host.endsWith(`.${hostPart}`)) return true;
  }
  return false;
}

export function resolveEffectiveProxyUrl(
  targetUrl: URL,
  proxyMode: ProxyMode,
  customProxyUrl?: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (proxyMode === 'direct') return null;
  if (proxyMode === 'custom') {
    const trimmed = (customProxyUrl || '').trim();
    if (!trimmed) throw new Error("proxy_mode 为 'custom' 但 proxy_url 为空");
    return trimmed;
  }
  if (shouldBypassProxy(targetUrl, env.NO_PROXY || env.no_proxy)) return null;
  const isHttps = targetUrl.protocol === 'https:';
  const cand = isHttps
    ? env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy || env.HTTP_PROXY || env.http_proxy
    : env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy;
  return cand?.trim() || null;
}

function createAgent(targetUrl: URL, proxyUrl: string | null): http.Agent | https.Agent {
  const isHttps = targetUrl.protocol === 'https:';
  if (!proxyUrl) {
    return isHttps ? new https.Agent({ keepAlive: false }) : new http.Agent({ keepAlive: false });
  }
  const lower = proxyUrl.toLowerCase();
  if (/^socks[45]?h?:\/\//.test(lower)) {
    return new SocksProxyAgent(proxyUrl);
  }
  if (/^https?:\/\//.test(lower)) {
    return isHttps ? new HttpsProxyAgent(proxyUrl) : new HttpProxyAgent(proxyUrl);
  }
  throw new Error(`不支持的代理协议: ${proxyUrl}`);
}

function hasHeaderCI(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === lower);
}

export async function sendHttpRequest(options: HttpRequestOptions): Promise<HttpResponseResult> {
  const start = Date.now();
  const targetUrl = new URL(options.url);
  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    throw new Error(`Unsupported protocol: ${targetUrl.protocol}`);
  }

  const effectiveProxy = resolveEffectiveProxyUrl(targetUrl, options.proxyMode, options.proxyUrl);
  const agent = createAgent(targetUrl, effectiveProxy);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const bodyBuf = options.body !== undefined ? Buffer.from(options.body, 'utf8') : undefined;

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.headers || {}),
  };
  if (bodyBuf !== undefined && !hasHeaderCI(headers, 'content-length')) {
    headers['Content-Length'] = String(bodyBuf.byteLength);
  }

  return new Promise<HttpResponseResult>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const transport = targetUrl.protocol === 'https:' ? https : http;
    const req = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname.replace(/^\[|\]$/g, ''),
        port: targetUrl.port || undefined,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: options.method,
        headers,
        agent,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > MAX_RESPONSE_BYTES) {
            const err = new Error('HTTP response exceeded 16 MiB safety limit');
            req.destroy(err);
            finish(() => reject(err));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          finish(() =>
            resolve({
              statusCode: res.statusCode ?? 0,
              headers: res.headers,
              bodyText: Buffer.concat(chunks).toString('utf8'),
              latencyMs: Date.now() - start,
            }),
          );
        });
        res.on('error', (err) => finish(() => reject(err)));
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`请求超时 (${Math.round(timeoutMs / 1000)}s)`));
    });
    req.on('error', (err) => finish(() => reject(err)));

    if (bodyBuf !== undefined) req.write(bodyBuf);
    req.end();
  });
}

export interface LlmTextCallResult {
  text: string;
  latencyMs: number;
  model: string;
}

function joinApiPath(baseUrl: string, suffix: string): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const cleanSuffix = suffix.startsWith('/') ? suffix : `/${suffix}`;
  return `${cleanBase}${cleanSuffix}`;
}

function extractOpenAiChatText(parsed: Record<string, unknown>): string {
  const choices = parsed.choices as Array<{ message?: { content?: unknown } }> | undefined;
  const content = choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'object' && part && 'text' in part ? String((part as { text?: unknown }).text || '') : ''))
      .join('');
  }
  return '';
}

function extractOpenAiResponsesText(parsed: Record<string, unknown>): string {
  if (typeof parsed.output_text === 'string' && parsed.output_text) {
    return parsed.output_text;
  }
  const output = parsed.output as Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }> | undefined;
  if (!Array.isArray(output)) return '';
  const texts: string[] = [];
  for (const item of output) {
    if (Array.isArray(item.content)) {
      for (const c of item.content) {
        if (typeof c?.text === 'string') texts.push(c.text);
      }
    }
  }
  return texts.join('\n');
}

function extractAnthropicText(parsed: Record<string, unknown>): string {
  const content = parsed.content as Array<{ type?: string; text?: string }> | undefined;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text || '')
    .join('\n');
}

export async function callLlmText(
  profile: LlmProfileStored,
  params: {
    systemPrompt: string;
    userPrompt: string;
    maxTokens?: number;
    temperature?: number;
    jsonMode?: boolean;
  },
): Promise<LlmTextCallResult> {
  const secrets = collectProfileSecrets(profile);
  const maxTokens = params.maxTokens || profile.max_tokens || DEFAULT_MAX_TOKENS;

  try {
    const baseHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(profile.custom_headers || {}),
    };

    if (profile.protocol === 'anthropic_messages') {
      const url = joinApiPath(profile.base_url, '/messages');
      const headers: Record<string, string> = {
        ...baseHeaders,
        'anthropic-version': '2023-06-01',
      };
      if (profile.api_key) headers['x-api-key'] = profile.api_key;

      const bodyObj: Record<string, unknown> = {
        model: profile.model,
        max_tokens: maxTokens,
        system: params.systemPrompt,
        messages: [{ role: 'user', content: params.userPrompt }],
      };
      if (
        profile.thinking_budget_tokens &&
        profile.thinking_budget_tokens >= 1024 &&
        profile.reasoning_effort !== 'off'
      ) {
        bodyObj.thinking = { type: 'enabled', budget_tokens: profile.thinking_budget_tokens };
      } else if (typeof params.temperature === 'number') {
        bodyObj.temperature = params.temperature;
      }

      const res = await sendHttpRequest({
        url,
        method: 'POST',
        headers,
        body: JSON.stringify(bodyObj),
        timeoutMs: profile.timeout_ms || DEFAULT_TIMEOUT_MS,
        proxyMode: profile.proxy_mode,
        proxyUrl: profile.proxy_url,
      });
      if (res.statusCode < 200 || res.statusCode >= 300) {
        throw new Error(`HTTP ${res.statusCode}: ${res.bodyText.slice(0, 400)}`);
      }
      const parsed = JSON.parse(res.bodyText) as Record<string, unknown>;
      return { text: extractAnthropicText(parsed), latencyMs: res.latencyMs, model: profile.model };
    }

    if (profile.protocol === 'openai_responses') {
      const url = joinApiPath(profile.base_url, '/responses');
      const headers: Record<string, string> = { ...baseHeaders };
      if (profile.api_key) headers.Authorization = `Bearer ${profile.api_key}`;

      const bodyObj: Record<string, unknown> = {
        model: profile.model,
        instructions: params.systemPrompt,
        input: params.userPrompt,
        max_output_tokens: maxTokens,
      };
      if (profile.reasoning_effort && profile.reasoning_effort !== 'default' && profile.reasoning_effort !== 'off') {
        bodyObj.reasoning = { effort: profile.reasoning_effort };
      }
      if (params.jsonMode) {
        bodyObj.text = { format: { type: 'json_object' } };
      }

      const res = await sendHttpRequest({
        url,
        method: 'POST',
        headers,
        body: JSON.stringify(bodyObj),
        timeoutMs: profile.timeout_ms || DEFAULT_TIMEOUT_MS,
        proxyMode: profile.proxy_mode,
        proxyUrl: profile.proxy_url,
      });
      if (res.statusCode < 200 || res.statusCode >= 300) {
        throw new Error(`HTTP ${res.statusCode}: ${res.bodyText.slice(0, 400)}`);
      }
      const parsed = JSON.parse(res.bodyText) as Record<string, unknown>;
      return { text: extractOpenAiResponsesText(parsed), latencyMs: res.latencyMs, model: profile.model };
    }

    // Default: openai_chat
    const url = joinApiPath(profile.base_url, '/chat/completions');
    const headers: Record<string, string> = { ...baseHeaders };
    if (profile.api_key) headers.Authorization = `Bearer ${profile.api_key}`;

    const bodyObj: Record<string, unknown> = {
      model: profile.model,
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userPrompt },
      ],
      max_tokens: maxTokens,
    };
    if (typeof params.temperature === 'number' && profile.reasoning_effort === 'default') {
      bodyObj.temperature = params.temperature;
    }
    if (profile.reasoning_effort && profile.reasoning_effort !== 'default' && profile.reasoning_effort !== 'off') {
      bodyObj.reasoning_effort = profile.reasoning_effort;
    }
    if (params.jsonMode) {
      bodyObj.response_format = { type: 'json_object' };
    }

    const res = await sendHttpRequest({
      url,
      method: 'POST',
      headers,
      body: JSON.stringify(bodyObj),
      timeoutMs: profile.timeout_ms || DEFAULT_TIMEOUT_MS,
      proxyMode: profile.proxy_mode,
      proxyUrl: profile.proxy_url,
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`HTTP ${res.statusCode}: ${res.bodyText.slice(0, 400)}`);
    }
    const parsed = JSON.parse(res.bodyText) as Record<string, unknown>;
    return { text: extractOpenAiChatText(parsed), latencyMs: res.latencyMs, model: profile.model };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(redactSecrets(rawMsg, secrets));
  }
}

export async function testLlmProfile(profile: LlmProfileStored): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
}> {
  const start = Date.now();
  try {
    const res = await callLlmText(profile, {
      systemPrompt: 'Reply briefly.',
      userPrompt: 'Respond with exactly: OK',
      maxTokens: 32,
      temperature: 0,
    });
    return {
      ok: true,
      latencyMs: res.latencyMs,
      message: `连接成功 (${res.latencyMs}ms)，模型响应：${res.text.trim().slice(0, 60)}`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function fetchLlmModels(profile: LlmProfileStored): Promise<string[]> {
  const secrets = collectProfileSecrets(profile);
  try {
    const url = joinApiPath(profile.base_url, '/models');
    const headers: Record<string, string> = { ...(profile.custom_headers || {}) };
    if (profile.protocol === 'anthropic_messages') {
      headers['anthropic-version'] = '2023-06-01';
      if (profile.api_key) headers['x-api-key'] = profile.api_key;
    } else if (profile.api_key) {
      headers.Authorization = `Bearer ${profile.api_key}`;
    }

    const res = await sendHttpRequest({
      url,
      method: 'GET',
      headers,
      timeoutMs: Math.min(profile.timeout_ms || 30_000, 30_000),
      proxyMode: profile.proxy_mode,
      proxyUrl: profile.proxy_url,
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`HTTP ${res.statusCode}: ${res.bodyText.slice(0, 300)}`);
    }
    const parsed = JSON.parse(res.bodyText) as { data?: Array<{ id?: string }> };
    const ids = (parsed.data || [])
      .map((x) => (typeof x?.id === 'string' ? x.id.trim() : ''))
      .filter(Boolean);
    return Array.from(new Set(ids)).sort();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(redactSecrets(msg, secrets));
  }
}

/**
 * Extract the first valid JSON object or array from an LLM response (handles ```json fences & prose wrapping).
 */
export function extractJsonFromText<T = unknown>(raw: string): T | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;

  // 1. Direct parse
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // continue
  }

  // 2. Fenced ```json ... ```
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch) {
    try {
      return JSON.parse(fenceMatch[1].trim()) as T;
    } catch {
      // continue
    }
  }

  // 3. Outermost { ... }
  const firstObj = trimmed.indexOf('{');
  const lastObj = trimmed.lastIndexOf('}');
  if (firstObj >= 0 && lastObj > firstObj) {
    try {
      return JSON.parse(trimmed.slice(firstObj, lastObj + 1)) as T;
    } catch {
      // continue
    }
  }

  // 4. Outermost [ ... ]
  const firstArr = trimmed.indexOf('[');
  const lastArr = trimmed.lastIndexOf(']');
  if (firstArr >= 0 && lastArr > firstArr) {
    try {
      return JSON.parse(trimmed.slice(firstArr, lastArr + 1)) as T;
    } catch {
      // continue
    }
  }

  return null;
}
