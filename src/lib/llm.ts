import { extractJson } from './json-extract';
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
  /** Configuration warnings the UI should surface instead of failing silently. */
  warnings: string[];
}

const DEFAULT_TIMEOUT_MS = 120_000;

function getTimeoutMs(): number {
  const raw = Number(process.env.LLM_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
}

/**
 * Combines the caller's abort signal (pause / shutdown) with a per-request timeout.
 * A timeout aborts with a plain Error so callers can tell it apart from a user pause.
 */
function withTimeout(parent: AbortSignal | undefined): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const timeoutMs = getTimeoutMs();
  const timer = setTimeout(() => {
    controller.abort(new Error(`LLM request timed out after ${timeoutMs}ms`));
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
export function getAuxModelStatus(): AuxModelStatus {
  const warnings: string[] = [];
  const rawProvider = (process.env.LLM_AUX_PROVIDER || '').trim().toLowerCase();
  const model = (process.env.LLM_AUX_MODEL || '').trim();
  const rawBaseUrl = (process.env.LLM_AUX_BASE_URL || '').trim();

  const validProvider: LLMProvider | undefined =
    rawProvider === 'openai' || rawProvider === 'gemini' || rawProvider === 'anthropic'
      ? rawProvider
      : undefined;

  if (rawProvider && !validProvider) {
    warnings.push(
      `LLM_AUX_PROVIDER="${rawProvider}" is not supported (openai | gemini | anthropic); the aux model falls back to the default provider.`
    );
  }

  if (model && !validProvider) {
    warnings.push(
      `LLM_AUX_MODEL="${model}" is set without LLM_AUX_PROVIDER, so it will be sent to the default provider (${resolveProvider().provider}). Set LLM_AUX_PROVIDER if the aux model is hosted on a different provider.`
    );
  }

  let baseUrl: string | undefined;
  if (rawBaseUrl) {
    if (/^https?:\/\//i.test(rawBaseUrl)) {
      baseUrl = rawBaseUrl.replace(/\/+$/, '');
      if (!isLocalUrl(baseUrl)) {
        warnings.push(
          `LLM_AUX_BASE_URL="${baseUrl}" is not a local endpoint, so OPENAI_API_KEY is never sent to it. Use a local Ollama/vLLM server, or configure a remote provider through OPENAI_BASE_URL instead.`
        );
      }
    } else {
      warnings.push(`LLM_AUX_BASE_URL="${rawBaseUrl}" is not a valid http(s) URL and is ignored.`);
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

export function resolveProvider(override?: AgentModelConfig): {
  provider: LLMProvider;
  model: string;
  baseUrl?: string;
  apiKey?: string;
} {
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

export function getProviderStatus(): ProviderStatus {
  const openaiBase = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const openaiConfigured = Boolean(process.env.OPENAI_API_KEY) || isLocalUrl(openaiBase);
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY);
  const anthropicConfigured = Boolean(process.env.ANTHROPIC_API_KEY);

  const defaultProvider = resolveProvider().provider;
  const searchBackend = process.env.TAVILY_API_KEY
    ? 'tavily'
    : process.env.SERPER_API_KEY
      ? 'serper'
      : 'duckduckgo';

  const aux = getAuxModelStatus();
  const warnings = [...aux.warnings];
  if (searchBackend === 'duckduckgo') {
    warnings.push(
      'No TAVILY_API_KEY or SERPER_API_KEY configured: web research falls back to zero-key DuckDuckGo/Wikipedia scraping, which is less reliable.'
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
    searchBackend,
  };
}

async function callOpenAICompatible(
  resolved: ReturnType<typeof resolveProvider>,
  options: LLMCallOptions
): Promise<string> {
  if (!resolved.apiKey && !isLocalUrl(resolved.baseUrl || '')) {
    throw new Error(
      'No API key is available for this endpoint. Set OPENAI_API_KEY in .env.local, or point OPENAI_BASE_URL at a local Ollama/vLLM server. A custom per-agent or aux base URL only works for local endpoints, because the server never forwards your key to a third-party host.'
    );
  }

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
    max_tokens: options.maxTokens ?? 1400,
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
    throw new Error(`OpenAI-compatible API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  if (!stream || !res.body) {
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content ?? '';
  }

  const reader = res.body.getReader();
  let full = '';

  const sse = createSseLineReader((rawLine) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') return;
    try {
      const parsed = JSON.parse(payload) as {
        choices?: Array<{ delta?: { content?: string } }>;
      };
      const delta = parsed.choices?.[0]?.delta?.content;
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

  return full;
}

async function callGemini(
  resolved: ReturnType<typeof resolveProvider>,
  options: LLMCallOptions
): Promise<string> {
  if (!resolved.apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in .env.local.');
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
    maxOutputTokens: options.maxTokens ?? 1400,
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
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 300)}`);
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
  if (!resolved.apiKey) {
    throw new Error('ANTHROPIC_API_KEY is not configured in .env.local.');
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
      max_tokens: options.maxTokens ?? 1400,
      stream,
    }),
    signal: options.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Anthropic API error (${res.status}): ${errText.slice(0, 300)}`);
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

export async function generateText(options: LLMCallOptions): Promise<string> {
  const resolved = resolveProvider(options.modelConfig);
  const { signal, dispose } = withTimeout(options.signal);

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

export async function generateJson<T>(options: LLMCallOptions): Promise<T> {
  const raw = await generateText({ ...options, jsonMode: true, onDelta: undefined });
  return extractJson<T>(raw);
}
