import { extractJson } from './json-extract';
import { translate, type Locale } from './i18n';
import {
  findProfile,
  getSettings,
  resolveSearchConfig,
  type AppSettings,
  type ModelProfile,
} from './settings';
import type { AgentModelConfig, LLMProvider } from './types';

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMCallOptions {
  messages: LLMMessage[];
  modelConfig?: AgentModelConfig;
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
  /** Language of the errors this call may surface to the user. */
  locale?: Locale;
}

export interface ProviderStatus {
  defaultProvider: LLMProvider;
  providers: Record<
    LLMProvider,
    {
      configured: boolean;
      defaultModel: string;
      baseUrl?: string;
    }
  >;
  searchBackend: 'tavily' | 'serper' | 'duckduckgo';
  aux: {
    configured: boolean;
    provider?: LLMProvider;
    model?: string;
    baseUrl?: string;
  };
  /** Configured model profiles, without their keys. */
  profiles: Array<{
    id: string;
    name: string;
    provider: LLMProvider;
    defaultModel: string;
    baseUrl?: string;
    configured: boolean;
  }>;
  defaultProfileId?: string;
  auxProfileId?: string;
  auxModel?: string;
  /** Configuration warnings the UI should surface instead of failing silently. */
  warnings: string[];
}

export interface ResolvedProvider {
  provider: LLMProvider;
  model: string;
  baseUrl?: string;
  apiKey?: string;
  /** Context length of the profile, in tokens. Absent when not configured. */
  contextWindow?: number;
  /** Output budget of the profile, in tokens. Absent when not configured. */
  maxOutputTokens?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;

/** Built-in output budget when the profile does not configure one. */
const DEFAULT_MAX_TOKENS = 1400;

/**
 * Ceiling for the one automatic retry that happens when a reasoning model
 * spends its whole output budget thinking and returns no visible reply.
 */
const MAX_RETRY_TOKENS = 16_384;

/**
 * Rough token estimate for trimming the history: CJK characters cost about
 * 1.5 tokens, everything else about 4 characters per token. It only has to be
 * good enough to keep a long debate inside the model's context window.
 */
export function estimateTokens(text: string): number {
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // CJK ideographs, kana and full-width forms. Checking the code point keeps
    // a long transcript from paying for a regular expression per character.
    if ((code >= 0x3000 && code <= 0x9fff) || (code >= 0xff00 && code <= 0xffef)) {
      cjk += 1;
    }
  }
  return Math.ceil(cjk * 1.5 + (text.length - cjk) / 4);
}

/** The limits of the profile a call would use, without resolving any secret. */
export function resolveModelLimits(override?: AgentModelConfig): {
  contextWindow?: number;
  maxOutputTokens?: number;
} {
  const profile = selectProfile(override, getSettings());
  return {
    contextWindow: profile?.contextWindow,
    maxOutputTokens: profile?.maxOutputTokens,
  };
}

function getTimeoutMs(): number {
  const raw = Number(process.env.LLM_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
}

/**
 * Combines the caller's abort signal (pause / shutdown) with a per-request timeout.
 * A timeout aborts with a plain Error so callers can tell it apart from a user pause.
 */
function withTimeout(
  parent: AbortSignal | undefined,
  locale: Locale = 'en'
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const timeoutMs = getTimeoutMs();
  const timer = setTimeout(() => {
    controller.abort(
      new Error(translate(locale, 'LLM request timed out after {ms}ms', { ms: timeoutMs }))
    );
  }, timeoutMs);

  const onParentAbort = () => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) {
      onParentAbort();
    } else {
      parent.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}

export interface AuxModelStatus {
  configured: boolean;
  provider?: LLMProvider;
  model?: string;
  baseUrl?: string;
  /** Human-readable misconfiguration notices, surfaced through /api/health. */
  warnings: string[];
}

/**
 * Resolves the optional cheaper model used for auxiliary calls (moderator
 * routing, research planning). Misconfigurations are reported instead of
 * silently sending a model name to the wrong provider.
 */
export function getAuxModelStatus(locale: Locale = 'en'): AuxModelStatus {
  const settings = getSettings();
  const warnings: string[] = [];

  const auxProfile = findProfile(settings, settings.auxProfileId);
  if (settings.auxProfileId && !auxProfile) {
    warnings.push(
      translate(
        locale,
        'The auxiliary model profile "{id}" no longer exists, so auxiliary calls use the default model.',
        { id: settings.auxProfileId }
      )
    );
  }

  if (auxProfile) {
    const resolved = resolveProfileProvider(auxProfile, settings.auxModel);
    if (
      !resolved.apiKey &&
      !(resolved.provider === 'openai' && isLocalUrl(resolved.baseUrl || ''))
    ) {
      warnings.push(
        translate(
          locale,
          'The auxiliary profile "{name}" has no usable API key, so moderator routing and research planning fail until one is configured.',
          { name: auxProfile.name }
        )
      );
    }
    return {
      configured: true,
      provider: resolved.provider,
      model: resolved.model,
      baseUrl: resolved.baseUrl,
      warnings,
    };
  }

  const rawProvider = (process.env.LLM_AUX_PROVIDER || '').trim().toLowerCase();
  const model = (process.env.LLM_AUX_MODEL || '').trim();
  const rawBaseUrl = (process.env.LLM_AUX_BASE_URL || '').trim();

  const validProvider: LLMProvider | undefined =
    rawProvider === 'openai' || rawProvider === 'gemini' || rawProvider === 'anthropic'
      ? rawProvider
      : undefined;

  if (rawProvider && !validProvider) {
    warnings.push(
      translate(
        locale,
        'LLM_AUX_PROVIDER="{value}" is not supported (openai | gemini | anthropic); the aux model falls back to the default provider.',
        { value: rawProvider }
      )
    );
  }

  if (model && !validProvider) {
    warnings.push(
      translate(
        locale,
        'LLM_AUX_MODEL="{model}" is set without LLM_AUX_PROVIDER, so it will be sent to the default provider ({provider}). Set LLM_AUX_PROVIDER if the aux model is hosted on a different provider.',
        { model, provider: resolveProvider().provider }
      )
    );
  }

  let baseUrl: string | undefined;
  if (rawBaseUrl) {
    if (/^https?:\/\//i.test(rawBaseUrl)) {
      baseUrl = rawBaseUrl.replace(/\/+$/, '');
      if (!isLocalUrl(baseUrl)) {
        warnings.push(
          translate(
            locale,
            'LLM_AUX_BASE_URL="{url}" is not a local endpoint, so OPENAI_API_KEY is never sent to it. Use a local Ollama/vLLM server, or configure a remote provider through OPENAI_BASE_URL instead.',
            { url: baseUrl }
          )
        );
      }
    } else {
      warnings.push(
        translate(locale, 'LLM_AUX_BASE_URL="{url}" is not a valid http(s) URL and is ignored.', {
          url: rawBaseUrl,
        })
      );
    }
  }

  return {
    configured: Boolean(validProvider || model || baseUrl),
    provider: validProvider,
    model: model || undefined,
    baseUrl,
    warnings,
  };
}

/**
 * Optional cheaper model for auxiliary calls (moderator routing, research planning).
 * Falls back to the default provider/model when unset.
 */
export function getAuxModelConfig(): AgentModelConfig | undefined {
  const settings = getSettings();
  const auxProfile = findProfile(settings, settings.auxProfileId);
  if (auxProfile) {
    // Only the reference travels with the call: the key stays in the settings file.
    return { profileId: auxProfile.id, model: settings.auxModel || undefined };
  }

  const status = getAuxModelStatus();
  if (!status.configured) return undefined;

  const config: AgentModelConfig = {};
  if (status.provider) config.provider = status.provider;
  if (status.model) config.model = status.model;
  if (status.baseUrl) config.baseUrl = status.baseUrl;
  return config;
}

/**
 * Reads an SSE byte stream and hands complete lines to the callback.
 *
 * The leftover buffer is flushed when the stream ends, so a final frame that
 * does not end with a newline is still delivered instead of being dropped.
 */
function createSseLineReader(onLine: (line: string) => void): {
  push: (chunk: Uint8Array) => void;
  flush: () => void;
} {
  const decoder = new TextDecoder();
  let buffer = '';

  return {
    push(chunk: Uint8Array) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) onLine(line);
    },
    flush() {
      buffer += decoder.decode();
      if (buffer.length > 0) onLine(buffer);
      buffer = '';
    },
  };
}

function isLocalUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(url.trim());
}

function envDefaultModel(provider: LLMProvider): string {
  if (provider === 'gemini') return process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  if (provider === 'anthropic') {
    return process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-20250514';
  }
  return process.env.OPENAI_MODEL || 'gpt-4o-mini';
}

function envKeyFor(provider: LLMProvider): string | undefined {
  if (provider === 'gemini') return process.env.GEMINI_API_KEY;
  if (provider === 'anthropic') return process.env.ANTHROPIC_API_KEY;
  return process.env.OPENAI_API_KEY;
}

/**
 * Resolves a profile into a concrete endpoint, model and key. A key is only
 * ever sent to the endpoint it belongs to: a profile that points at a remote
 * OpenAI-compatible host never falls back to the server's OPENAI_API_KEY.
 */
export function resolveProfileProvider(
  profile: ModelProfile,
  modelOverride?: string
): ResolvedProvider {
  const model = modelOverride || profile.defaultModel || envDefaultModel(profile.provider);
  const limits = {
    contextWindow: profile.contextWindow,
    maxOutputTokens: profile.maxOutputTokens,
  };

  if (profile.provider !== 'openai') {
    return {
      provider: profile.provider,
      model,
      apiKey: profile.apiKey || envKeyFor(profile.provider),
      ...limits,
    };
  }

  const baseUrl = (
    profile.baseUrl ||
    process.env.OPENAI_BASE_URL ||
    'https://api.openai.com/v1'
  ).replace(/\/+$/, '');

  // The environment's key belongs to the environment's endpoint, so it may
  // only stand in when the profile does not define an endpoint of its own.
  const mayUseEnvKey = !profile.baseUrl || isLocalUrl(baseUrl);

  return {
    provider: 'openai',
    model,
    baseUrl,
    apiKey: profile.apiKey || (mayUseEnvKey ? process.env.OPENAI_API_KEY : undefined),
    ...limits,
  };
}

function selectProfile(
  override: AgentModelConfig | undefined,
  settings: AppSettings
): ModelProfile | undefined {
  if (override?.profileId) return findProfile(settings, override.profileId);

  // A legacy per-agent endpoint is an explicit choice: keep resolving it from
  // the environment instead of silently redirecting it to a profile.
  if (override?.baseUrl?.trim()) return undefined;

  if (override?.provider) {
    // An older session only knows the provider, so reuse a profile for it.
    const preferred = findProfile(settings, settings.defaultProfileId);
    if (preferred && preferred.provider === override.provider) return preferred;
    return settings.profiles.find((profile) => profile.provider === override.provider);
  }

  return findProfile(settings, settings.defaultProfileId);
}

export function resolveProvider(override?: AgentModelConfig): ResolvedProvider {
  const settings = getSettings();
  const profile = selectProfile(override, settings);

  if (profile) {
    const resolved = resolveProfileProvider(profile, override?.model);
    const legacyBaseUrl = override?.baseUrl?.trim().replace(/\/+$/, '');

    // An old session may still carry its own endpoint. Never send the profile
    // key to an endpoint the profile was not configured with.
    if (legacyBaseUrl && legacyBaseUrl !== (resolved.baseUrl || '')) {
      return {
        ...resolved,
        baseUrl: legacyBaseUrl,
        apiKey: isLocalUrl(legacyBaseUrl) ? resolved.apiKey : undefined,
      };
    }

    return resolved;
  }

  const envDefault = (process.env.LLM_DEFAULT_PROVIDER || '').toLowerCase() as LLMProvider;
  let provider: LLMProvider = override?.provider || envDefault || 'openai';

  if (!override?.provider && !envDefault) {
    if (process.env.OPENAI_API_KEY) provider = 'openai';
    else if (process.env.GEMINI_API_KEY) provider = 'gemini';
    else if (process.env.ANTHROPIC_API_KEY) provider = 'anthropic';
  }

  if (provider === 'gemini') {
    return {
      provider: 'gemini',
      model: override?.model || process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      apiKey: process.env.GEMINI_API_KEY,
    };
  }

  if (provider === 'anthropic') {
    return {
      provider: 'anthropic',
      model: override?.model || process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-20250514',
      apiKey: process.env.ANTHROPIC_API_KEY,
    };
  }

  const customBaseUrl = override?.baseUrl?.trim();
  const baseUrl = (
    customBaseUrl ||
    process.env.OPENAI_BASE_URL ||
    'https://api.openai.com/v1'
  ).replace(/\/+$/, '');

  // A per-call base URL comes from the UI (per-agent override) or from
  // LLM_AUX_BASE_URL. The server key is never forwarded to a host it was not
  // configured for, so a remote override has to be authenticated some other
  // way — in practice, custom base URLs are for local Ollama/vLLM servers.
  const apiKey =
    customBaseUrl && !isLocalUrl(baseUrl) ? undefined : process.env.OPENAI_API_KEY;

  return {
    provider: 'openai',
    model: override?.model || process.env.OPENAI_MODEL || 'gpt-4o-mini',
    baseUrl,
    apiKey,
  };
}

export function getProviderStatus(locale: Locale = 'en'): ProviderStatus {
  const settings = getSettings();
  const openaiBase = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const openaiConfigured = Boolean(process.env.OPENAI_API_KEY) || isLocalUrl(openaiBase);
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY);
  const anthropicConfigured = Boolean(process.env.ANTHROPIC_API_KEY);

  const defaultProvider = resolveProvider().provider;
  const search = resolveSearchConfig();
  const searchBackend = search.backend ?? 'duckduckgo';

  const profiles = settings.profiles.map((profile) => {
    const resolved = resolveProfileProvider(profile);
    return {
      id: profile.id,
      name: profile.name,
      provider: profile.provider,
      defaultModel: profile.defaultModel,
      baseUrl: profile.baseUrl,
      configured:
        Boolean(resolved.apiKey) ||
        (resolved.provider === 'openai' && isLocalUrl(resolved.baseUrl || '')),
    };
  });

  const aux = getAuxModelStatus(locale);
  const warnings = [...aux.warnings];
  if (searchBackend === 'duckduckgo') {
    warnings.push(
      translate(
        locale,
        'No search API key is configured: web research falls back to zero-key DuckDuckGo/Wikipedia scraping, which is less reliable. Add a Tavily or Serper key in Settings, or set TAVILY_API_KEY / SERPER_API_KEY.'
      )
    );
  } else if (!search.apiKey) {
    warnings.push(
      translate(
        locale,
        'A {backend} search backend is selected but no API key is configured, so research falls back to DuckDuckGo.',
        { backend: search.backend || searchBackend }
      )
    );
  }

  // “完全没有配置模型”由工作区顶部的引导条负责展示，这里不再重复推送。
  if (settings.defaultProfileId && !findProfile(settings, settings.defaultProfileId)) {
    warnings.push(
      translate(
        locale,
        'The default model profile "{id}" no longer exists, so calls fall back to the environment configuration.',
        { id: settings.defaultProfileId }
      )
    );
  }

  return {
    defaultProvider,
    aux: {
      configured: aux.configured,
      provider: aux.provider,
      model: aux.model,
      baseUrl: aux.baseUrl,
    },
    warnings,
    providers: {
      openai: {
        configured: openaiConfigured,
        defaultModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        baseUrl: openaiBase,
      },
      gemini: {
        configured: geminiConfigured,
        defaultModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      },
      anthropic: {
        configured: anthropicConfigured,
        defaultModel: process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-20250514',
      },
    },
    profiles,
    defaultProfileId: settings.defaultProfileId,
    auxProfileId: settings.auxProfileId,
    auxModel: settings.auxModel,
    searchBackend,
  };
}

interface Completion {
  text: string;
  /** The model stopped because it ran out of output budget. */
  truncated: boolean;
}

async function requestOpenAICompatible(
  resolved: ResolvedProvider,
  options: LLMCallOptions,
  maxTokens: number
): Promise<Completion> {
  const locale = options.locale;
  const url = `${resolved.baseUrl}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (resolved.apiKey) {
    headers.Authorization = `Bearer ${resolved.apiKey}`;
  }

  const stream = Boolean(options.onDelta);
  const body: Record<string, unknown> = {
    model: resolved.model,
    messages: options.messages,
    temperature: options.temperature ?? 0.6,
    max_tokens: maxTokens,
    stream,
  };

  if (options.jsonMode && !stream) {
    body.response_format = { type: 'json_object' };
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: options.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    const detail = errText.slice(0, 300);
    // 401 几乎总是密钥问题，直接告诉用户去哪里改，而不是只丢一段接口原文。
    throw new Error(
      res.status === 401
        ? translate(
            locale ?? 'en',
            'The endpoint rejected the API key (401): {detail}. Check the key of the model profile used by this call in Settings.',
            { detail }
          )
        : translate(locale ?? 'en', 'OpenAI-compatible API error ({status}): {detail}', {
            status: res.status,
            detail,
          })
    );
  }

  if (!stream || !res.body) {
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
    };
    const choice = data.choices?.[0];
    return {
      text: choice?.message?.content ?? '',
      truncated: choice?.finish_reason === 'length',
    };
  }

  const reader = res.body.getReader();
  let full = '';
  let truncated = false;

  const sse = createSseLineReader((rawLine) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') return;
    try {
      const parsed = JSON.parse(payload) as {
        choices?: Array<{ delta?: { content?: string }; finish_reason?: string }>;
      };
      const choice = parsed.choices?.[0];
      if (choice?.finish_reason === 'length') truncated = true;
      const delta = choice?.delta?.content;
      if (delta) {
        full += delta;
        options.onDelta?.(delta);
      }
    } catch {
      // Ignore partial chunk JSON
    }
  });

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    sse.push(value);
  }
  sse.flush();

  return { text: full, truncated };
}

async function callOpenAICompatible(
  resolved: ReturnType<typeof resolveProvider>,
  options: LLMCallOptions
): Promise<string> {
  const locale = options.locale ?? 'en';
  if (!resolved.apiKey && !isLocalUrl(resolved.baseUrl || '')) {
    throw new Error(
      translate(
        locale,
        'No API key is available for this endpoint. Add a model profile with a key in Settings, or point the endpoint at a local Ollama/vLLM server. A custom per-agent or aux base URL only works for local endpoints, because the server never forwards your key to a third-party host.'
      )
    );
  }

  // 档案里配置的「最大输出」优先于内置的按调用类型默认值：推理模型需要更大的预算。
  const budget = resolved.maxOutputTokens ?? options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const completion = await requestOpenAICompatible(resolved, options, budget);

  if (completion.text.trim() || !completion.truncated) return completion.text;

  // 正文为空且被 length 截断：推理模型把预算全用在思考上了。
  // 推理长度不可控，所以这里一律加大预算重试一次（包括档案显式配置的预算），
  // 否则一次截断就会让整场讨论停下来。
  const retryTokens = Math.min(budget * 3, MAX_RETRY_TOKENS);
  if (retryTokens > budget) {
    try {
      const retry = await requestOpenAICompatible(resolved, options, retryTokens);
      if (retry.text.trim() || !retry.truncated) return retry.text;
    } catch (err) {
      // The bigger budget may be above the model's own limit. Explain that
      // instead of handing the raw interface error to the user.
      throw new Error(
        translate(
          locale,
          'The model "{model}" did not answer within its output budget ({tokens} tokens), and the retry with a bigger budget failed as well: {error}. Raise "Max output" for this profile in Settings, or pick a model that does not spend its budget on reasoning.',
          {
            model: resolved.model,
            tokens: budget,
            error: (err as Error).message?.slice(0, 200),
          }
        ),
        { cause: err }
      );
    }
  }

  throw new Error(
    translate(
      locale,
      'The model "{model}" used its whole output budget ({tokens} tokens) without producing a reply. Raise "Max output" for this profile in Settings, or pick a model that does not spend its budget on reasoning.',
      { model: resolved.model, tokens: retryTokens > budget ? retryTokens : budget }
    )
  );
}

async function callGemini(
  resolved: ReturnType<typeof resolveProvider>,
  options: LLMCallOptions
): Promise<string> {
  const locale = options.locale;
  if (!resolved.apiKey) {
    throw new Error(translate(locale ?? 'en', 'GEMINI_API_KEY is not configured in .env.local.'));
  }

  const systemParts = options.messages
    .filter((m) => m.role === 'system')
    .map((m) => ({ text: m.content }));

  const contents = options.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  const endpoint = options.onDelta ? 'streamGenerateContent?alt=sse' : 'generateContent';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(resolved.model)}:${endpoint}`;

  const generationConfig: Record<string, unknown> = {
    temperature: options.temperature ?? 0.6,
    maxOutputTokens: resolved.maxOutputTokens ?? options.maxTokens ?? DEFAULT_MAX_TOKENS,
  };
  if (options.jsonMode) {
    generationConfig.responseMimeType = 'application/json';
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig,
  };
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: systemParts };
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': resolved.apiKey,
    },
    body: JSON.stringify(body),
    signal: options.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      translate(locale ?? 'en', 'Gemini API error ({status}): {detail}', {
        status: res.status,
        detail: errText.slice(0, 300),
      })
    );
  }

  if (!options.onDelta || !res.body) {
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return (
      data.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || '')
        .join('') ?? ''
    );
  }

  const reader = res.body.getReader();
  let full = '';

  const sse = createSseLineReader((rawLine) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    try {
      const parsed = JSON.parse(payload) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const chunk =
        parsed.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') ?? '';
      if (chunk) {
        full += chunk;
        options.onDelta?.(chunk);
      }
    } catch {
      // Ignore partial SSE chunk
    }
  });

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    sse.push(value);
  }
  sse.flush();

  return full;
}

async function callAnthropic(
  resolved: ReturnType<typeof resolveProvider>,
  options: LLMCallOptions
): Promise<string> {
  const locale = options.locale;
  if (!resolved.apiKey) {
    throw new Error(
      translate(locale ?? 'en', 'ANTHROPIC_API_KEY is not configured in .env.local.')
    );
  }

  const systemText = options.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');

  const messages = options.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    }));

  const stream = Boolean(options.onDelta);
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': resolved.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: resolved.model,
      system: systemText || undefined,
      messages,
      temperature: options.temperature ?? 0.6,
      max_tokens: resolved.maxOutputTokens ?? options.maxTokens ?? DEFAULT_MAX_TOKENS,
      stream,
    }),
    signal: options.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      translate(locale ?? 'en', 'Anthropic API error ({status}): {detail}', {
        status: res.status,
        detail: errText.slice(0, 300),
      })
    );
  }

  if (!stream || !res.body) {
    const data = (await res.json()) as {
      content?: Array<{ type: string; text?: string }>;
    };
    return (
      data.content
        ?.filter((c) => c.type === 'text')
        .map((c) => c.text || '')
        .join('') ?? ''
    );
  }

  const reader = res.body.getReader();
  let full = '';

  const sse = createSseLineReader((rawLine) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload) return;
    try {
      const parsed = JSON.parse(payload) as {
        type?: string;
        delta?: { type?: string; text?: string };
      };
      if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
        full += parsed.delta.text;
        options.onDelta?.(parsed.delta.text);
      }
    } catch {
      // Ignore partial chunk
    }
  });

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    sse.push(value);
  }
  sse.flush();

  return full;
}

/** Runs a call against an already resolved endpoint, key and model. */
export async function callResolved(
  resolved: ResolvedProvider,
  options: LLMCallOptions
): Promise<string> {
  const { signal, dispose } = withTimeout(options.signal, options.locale);

  try {
    const callOptions: LLMCallOptions = { ...options, signal };

    if (resolved.provider === 'gemini') {
      return await callGemini(resolved, callOptions);
    }
    if (resolved.provider === 'anthropic') {
      return await callAnthropic(resolved, callOptions);
    }
    return await callOpenAICompatible(resolved, callOptions);
  } finally {
    dispose();
  }
}

export async function generateText(options: LLMCallOptions): Promise<string> {
  return callResolved(resolveProvider(options.modelConfig), options);
}

export async function generateJson<T>(options: LLMCallOptions): Promise<T> {
  const raw = await generateText({ ...options, jsonMode: true, onDelta: undefined });
  return extractJson<T>(raw);
}

/** Minimal round-trip that verifies an endpoint, key and model actually work. */
export async function testProvider(
  resolved: ResolvedProvider,
  locale: Locale = 'en'
): Promise<string> {
  return callResolved(resolved, {
    messages: [{ role: 'user', content: 'Reply with the single word: OK' }],
    temperature: 0,
    maxTokens: 16,
    locale,
  });
}

/** Lists the models an endpoint offers, so the UI does not rely on typed names. */
export async function listModels(
  resolved: ResolvedProvider,
  locale: Locale = 'en'
): Promise<string[]> {
  if (resolved.provider === 'gemini') {
    const res = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100',
      {
        headers: { 'x-goog-api-key': resolved.apiKey || '' },
        signal: AbortSignal.timeout(15_000),
      }
    );
    if (!res.ok) {
      throw new Error(
        translate(locale, 'Gemini API error ({status}): {detail}', {
          status: res.status,
          detail: (await res.text()).slice(0, 200),
        })
      );
    }
    const data = (await res.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    return (data.models || [])
      .filter(
        (model) =>
          !model.supportedGenerationMethods ||
          model.supportedGenerationMethods.includes('generateContent')
      )
      .map((model) => (model.name || '').replace(/^models\//, ''))
      .filter(Boolean);
  }

  if (resolved.provider === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/models?limit=100', {
      headers: {
        'x-api-key': resolved.apiKey || '',
        'anthropic-version': '2023-06-01',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(
        translate(locale, 'Anthropic API error ({status}): {detail}', {
          status: res.status,
          detail: (await res.text()).slice(0, 200),
        })
      );
    }
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    return (data.data || []).map((model) => model.id || '').filter(Boolean);
  }

  const headers: Record<string, string> = {};
  if (resolved.apiKey) headers.Authorization = `Bearer ${resolved.apiKey}`;
  const res = await fetch(`${resolved.baseUrl}/models`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(
      translate(locale, 'Endpoint error ({status}): {detail}', {
        status: res.status,
        detail: (await res.text()).slice(0, 200),
      })
    );
  }
  const data = (await res.json()) as { data?: Array<{ id?: string }> };
  return (data.data || []).map((model) => model.id || '').filter(Boolean);
}
