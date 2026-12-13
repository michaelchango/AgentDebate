import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { translate, type Locale } from './i18n';
import type { LLMProvider } from './types';

/**
 * Global model configuration: named profiles (endpoint + key + default model),
 * which profile the auxiliary calls use, and the web-search backend.
 *
 * Keys live in a local file next to the debates and are never written into a
 * session, so they cannot leak into an exported transcript. The file is read
 * once and cached, because `resolveProvider` has to stay synchronous.
 */

export interface ModelProfile {
  id: string;
  name: string;
  provider: LLMProvider;
  /** OpenAI-compatible endpoint. Ignored for Gemini and Anthropic. */
  baseUrl?: string;
  apiKey?: string;
  defaultModel: string;
  /** Total context length of the model, in tokens. Used to trim the history sent to it. */
  contextWindow?: number;
  /** Output budget per call, in tokens. Overrides the built-in per-call defaults. */
  maxOutputTokens?: number;
}

export type SearchProvider = 'auto' | 'tavily' | 'serper' | 'duckduckgo';

export interface AppSettings {
  profiles: ModelProfile[];
  defaultProfileId?: string;
  auxProfileId?: string;
  /** Model override for the auxiliary profile (moderator routing, research planning). */
  auxModel?: string;
  search: {
    provider: SearchProvider;
    apiKey?: string;
  };
}

const PROVIDERS = ['openai', 'gemini', 'anthropic'] as const;
const SEARCH_PROVIDERS = ['auto', 'tavily', 'serper', 'duckduckgo'] as const;

const optionalText = (max: number) => z.string().trim().max(max).optional();

/**
 * The input schema carries user-facing validation messages, so it is built per
 * request language. The default export stays English for existing callers.
 */
export function buildSettingsInputSchema(locale: Locale = 'en') {
  const t = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars);

  const baseUrlSchema = z
    .string()
    .trim()
    .max(300)
    .regex(/^https?:\/\/\S+$/i, t('Base URL must start with http:// or https://'))
    .optional();

  // 留空表示沿用内置默认值，因此两个字段都是可选的。
  const optionalTokens = (min: number, max: number, label: string) =>
    z
      .number()
      .int(t('{label} must be a whole number of tokens', { label }))
      .min(min, t('{label} must be at least {min}', { label, min }))
      .max(max, t('{label} must be at most {max}', { label, max }))
      .optional();

  const ProfileInputSchema = z.object({
    id: z
      .string()
      .trim()
      .regex(
        /^[a-zA-Z0-9_-]{1,64}$/,
        t('Profile id may only contain letters, digits, "-" and "_"')
      ),
    name: z.string().trim().min(1, t('Profile name is required')).max(60),
    provider: z.enum(PROVIDERS),
    baseUrl: baseUrlSchema,
    defaultModel: z.string().trim().min(1, t('Default model is required')).max(120),
    contextWindow: optionalTokens(1024, 2_000_000, t('Context length')),
    maxOutputTokens: optionalTokens(64, 200_000, t('Max output')),
    /** A non-empty value replaces the stored key. */
    apiKey: optionalText(400),
    /** Removes the stored key. */
    clearKey: z.boolean().optional(),
  });

  return z
    .object({
      profiles: z.array(ProfileInputSchema).max(20),
      defaultProfileId: optionalText(64),
      auxProfileId: optionalText(64),
      auxModel: optionalText(120),
      search: z.object({
        provider: z.enum(SEARCH_PROVIDERS),
        apiKey: optionalText(400),
        clearKey: z.boolean().optional(),
      }),
    })
    .superRefine((value, ctx) => {
      const ids = new Set<string>();
      for (const profile of value.profiles) {
        if (ids.has(profile.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['profiles'],
            message: t('Duplicate profile id "{id}".', { id: profile.id }),
          });
        }
        ids.add(profile.id);

        if (profile.provider !== 'openai' && profile.baseUrl) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['profiles'],
            message: t('Profile "{name}": a base URL only applies to OpenAI-compatible profiles.', {
              name: profile.name,
            }),
          });
        }

        if (
          profile.contextWindow &&
          profile.maxOutputTokens &&
          profile.maxOutputTokens >= profile.contextWindow
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['profiles'],
            message: t('Profile "{name}": max output must be smaller than the context length.', {
              name: profile.name,
            }),
          });
        }
      }

      for (const [field, id] of [
        ['defaultProfileId', value.defaultProfileId],
        ['auxProfileId', value.auxProfileId],
      ] as const) {
        if (id && !ids.has(id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: t('{field} refers to an unknown profile "{id}".', { field, id }),
          });
        }
      }
    });
}

export const SettingsInputSchema = buildSettingsInputSchema();

export type SettingsInput = z.infer<typeof SettingsInputSchema>;

/** Tolerantly reads what is on disk; a damaged file must not break startup. */
const StoredSchema = z.object({
  profiles: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        provider: z.enum(PROVIDERS),
        baseUrl: z.string().optional(),
        apiKey: z.string().optional(),
        defaultModel: z.string(),
        // 老配置没有这两个字段：缺省即沿用内置默认值。
        contextWindow: z.number().optional(),
        maxOutputTokens: z.number().optional(),
      })
    )
    .catch([]),
  defaultProfileId: z.string().optional(),
  auxProfileId: z.string().optional(),
  auxModel: z.string().optional(),
  search: z
    .object({
      provider: z.enum(SEARCH_PROVIDERS).catch('auto'),
      apiKey: z.string().optional(),
    })
    .catch({ provider: 'auto' as const }),
});

function emptySettings(): AppSettings {
  return { profiles: [], search: { provider: 'auto' } };
}

export function getSettingsPath(): string {
  return (
    process.env.AGENT_DEBATE_SETTINGS_FILE || path.join(process.cwd(), 'data', 'settings.json')
  );
}

/**
 * The current settings. Synchronous on purpose: provider resolution runs deep
 * inside the orchestrator and cannot await. The file is tiny and is re-read on
 * every call — Next.js bundles each route separately, so a module-level cache
 * would stay stale in routes that were loaded before a save.
 */
export function getSettings(): AppSettings {
  try {
    const raw = fs.readFileSync(getSettingsPath(), 'utf-8');
    const parsed = StoredSchema.safeParse(JSON.parse(raw));
    return parsed.success ? (parsed.data as AppSettings) : emptySettings();
  } catch {
    // Missing or unreadable file: fall back to environment-only configuration.
    return emptySettings();
  }
}

export function findProfile(settings: AppSettings, id: string | undefined): ModelProfile | undefined {
  if (!id) return undefined;
  return settings.profiles.find((profile) => profile.id === id);
}

export interface ResolvedSearch {
  backend: 'tavily' | 'serper' | null;
  apiKey?: string;
}

/**
 * Which paid search backend to use and with which key. An explicit choice
 * wins; `auto` keeps the previous behaviour of using whatever the environment
 * provides. A missing key is reported by the caller, not silently ignored.
 */
export function resolveSearchConfig(): ResolvedSearch {
  const { provider, apiKey } = getSettings().search;

  if (provider === 'duckduckgo') return { backend: null };
  if (provider === 'tavily') {
    return { backend: 'tavily', apiKey: apiKey || process.env.TAVILY_API_KEY };
  }
  if (provider === 'serper') {
    return { backend: 'serper', apiKey: apiKey || process.env.SERPER_API_KEY };
  }

  if (process.env.TAVILY_API_KEY) {
    return { backend: 'tavily', apiKey: process.env.TAVILY_API_KEY };
  }
  if (process.env.SERPER_API_KEY) {
    return { backend: 'serper', apiKey: process.env.SERPER_API_KEY };
  }
  return { backend: null };
}

function mergeSecret(
  previous: string | undefined,
  input: { apiKey?: string; clearKey?: boolean }
): string | undefined {
  if (input.clearKey) return undefined;
  const next = input.apiKey?.trim();
  return next ? next : previous;
}

/**
 * Validates and stores the settings. Secrets are merged by profile id: an
 * omitted key keeps the stored one, so the UI never has to round-trip it.
 */
export async function saveSettings(input: SettingsInput): Promise<AppSettings> {
  const previous = getSettings();

  const profiles: ModelProfile[] = input.profiles.map((profile) => {
    const old = previous.profiles.find((candidate) => candidate.id === profile.id);
    return {
      id: profile.id,
      name: profile.name,
      provider: profile.provider,
      baseUrl: profile.baseUrl || undefined,
      defaultModel: profile.defaultModel,
      contextWindow: profile.contextWindow,
      maxOutputTokens: profile.maxOutputTokens,
      apiKey: mergeSecret(old?.apiKey, profile),
    };
  });

  const next: AppSettings = {
    profiles,
    defaultProfileId: input.defaultProfileId || undefined,
    auxProfileId: input.auxProfileId || undefined,
    auxModel: input.auxModel || undefined,
    search: {
      provider: input.search.provider,
      apiKey: mergeSecret(previous.search.apiKey, input.search),
    },
  };

  const target = getSettingsPath();
  await fsPromises.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp`;
  await fsPromises.writeFile(temp, JSON.stringify(next, null, 2), 'utf-8');
  await fsPromises.rename(temp, target);

  return next;
}

export interface PublicProfile {
  id: string;
  name: string;
  provider: LLMProvider;
  baseUrl?: string;
  defaultModel: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  hasKey: boolean;
  maskedKey: string;
}

export interface PublicSettings {
  profiles: PublicProfile[];
  defaultProfileId?: string;
  auxProfileId?: string;
  auxModel?: string;
  search: {
    provider: SearchProvider;
    hasKey: boolean;
    maskedKey: string;
  };
}

export function maskSecret(secret: string | undefined): string {
  const trimmed = (secret || '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/** The shape the browser may see: keys are masked and never sent back. */
export function toPublicSettings(settings: AppSettings): PublicSettings {
  return {
    profiles: settings.profiles.map((profile) => ({
      id: profile.id,
      name: profile.name,
      provider: profile.provider,
      baseUrl: profile.baseUrl,
      defaultModel: profile.defaultModel,
      contextWindow: profile.contextWindow,
      maxOutputTokens: profile.maxOutputTokens,
      hasKey: Boolean(profile.apiKey),
      maskedKey: maskSecret(profile.apiKey),
    })),
    defaultProfileId: settings.defaultProfileId,
    auxProfileId: settings.auxProfileId,
    auxModel: settings.auxModel,
    search: {
      provider: settings.search.provider,
      hasKey: Boolean(settings.search.apiKey),
      maskedKey: maskSecret(settings.search.apiKey),
    },
  };
}
