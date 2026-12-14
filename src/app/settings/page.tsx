'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Plus,
  Trash2,
  PlugZap,
  List,
} from 'lucide-react';
import { apiFetch, getStoredToken, setStoredToken } from '@/lib/client';
import { useI18n } from '@/components/I18nProvider';
import { LOCALE_OPTIONS } from '@/lib/i18n';
import type { LLMProvider } from '@/lib/types';
import type { PublicProfile, PublicSettings, SearchProvider } from '@/lib/settings';

interface ProfileDraft {
  id: string;
  name: string;
  provider: LLMProvider;
  baseUrl: string;
  defaultModel: string;
  /** Empty means "not configured"; kept as text so a half-typed number is not lost. */
  contextWindow: string;
  maxOutputTokens: string;
  /** New key input; empty keeps whatever is stored. */
  apiKey: string;
  clearKey: boolean;
  hasKey: boolean;
  maskedKey: string;
  models: string[];
  feedback: { ok: boolean; text: string } | null;
  busy: 'test' | 'models' | null;
}

const PROVIDER_LABELS: Record<LLMProvider, string> = {
  openai: 'OpenAI-compatible (OpenAI / DeepSeek / Ollama …)',
  gemini: 'Google Gemini',
  anthropic: 'Anthropic Claude',
};

const SEARCH_LABELS: Record<SearchProvider, string> = {
  auto: 'Auto (from environment)',
  tavily: 'Tavily',
  serper: 'Serper',
  duckduckgo: 'DuckDuckGo (no key)',
};

function toDraft(profile: PublicProfile): ProfileDraft {
  return {
    id: profile.id,
    name: profile.name,
    provider: profile.provider,
    baseUrl: profile.baseUrl || '',
    defaultModel: profile.defaultModel,
    contextWindow: profile.contextWindow ? String(profile.contextWindow) : '',
    maxOutputTokens: profile.maxOutputTokens ? String(profile.maxOutputTokens) : '',
    apiKey: '',
    clearKey: false,
    hasKey: profile.hasKey,
    maskedKey: profile.maskedKey,
    models: [],
    feedback: null,
    busy: null,
  };
}

/** Empty input means "not configured"; anything else must be a positive integer. */
function parseTokenField(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? Math.round(parsed) : Number.NaN;
}

export default function SettingsPage() {
  const { t, locale, setLocale } = useI18n();
  const [loading, setLoading] = useState(true);
  const [needsToken, setNeedsToken] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [profiles, setProfiles] = useState<ProfileDraft[]>([]);
  const [defaultProfileId, setDefaultProfileId] = useState('');
  const [auxProfileId, setAuxProfileId] = useState('');
  const [auxModel, setAuxModel] = useState('');
  const [searchProvider, setSearchProvider] = useState<SearchProvider>('auto');
  const [searchKey, setSearchKey] = useState('');
  const [searchHasKey, setSearchHasKey] = useState(false);
  const [searchMasked, setSearchMasked] = useState('');
  const [searchClear, setSearchClear] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  /** The profile that was just added, so it can be scrolled to and focused. */
  const [focusProfileId, setFocusProfileId] = useState<string | null>(null);
  const profileRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const apply = useCallback((settings: PublicSettings, statusWarnings: string[]) => {
    // Newest first: the card that was just added belongs at the top, and the
    // list keeps that order instead of the order the file happens to have.
    setProfiles([...settings.profiles].reverse().map(toDraft));
    setDefaultProfileId(settings.defaultProfileId || '');
    setAuxProfileId(settings.auxProfileId || '');
    setAuxModel(settings.auxModel || '');
    setSearchProvider(settings.search.provider);
    setSearchKey('');
    setSearchHasKey(settings.search.hasKey);
    setSearchMasked(settings.search.maskedKey);
    setSearchClear(false);
    setWarnings(statusWarnings);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/settings');
      if (res.status === 401) {
        setNeedsToken(true);
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('Failed to load settings'));
      setNeedsToken(false);
      apply(data.settings, data.status?.warnings || []);
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }, [apply, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const updateProfile = (id: string, patch: Partial<ProfileDraft>) => {
    setProfiles((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const addProfile = () => {
    // The id has to be unique: deleting a profile frees its id, and the next
    // one would otherwise collide with it.
    const taken = new Set(profiles.map((profile) => profile.id));
    let index = profiles.length + 1;
    while (taken.has(`profile-${index}`)) index += 1;
    const id = `profile-${index}`;

    setProfiles((prev) => [
      {
        id,
        name: `Profile ${index}`,
        provider: 'openai',
        baseUrl: '',
        defaultModel: 'gpt-4o-mini',
        contextWindow: '',
        maxOutputTokens: '',
        apiKey: '',
        clearKey: false,
        hasKey: false,
        maskedKey: '',
        models: [],
        feedback: null,
        busy: null,
      },
      ...prev,
    ]);

    // The new card is the first one, so it is brought into view and focused
    // instead of making the user hunt for it.
    setFocusProfileId(id);
  };

  useEffect(() => {
    if (!focusProfileId) return;
    const input = profileRefs.current[focusProfileId];
    if (input) {
      input.scrollIntoView({ behavior: 'smooth', block: 'center' });
      input.focus();
      input.select();
    }
    setFocusProfileId(null);
  }, [focusProfileId, profiles]);

  const removeProfile = (id: string) => {
    setProfiles((prev) => prev.filter((p) => p.id !== id));
    if (defaultProfileId === id) setDefaultProfileId('');
    if (auxProfileId === id) setAuxProfileId('');
  };

  const runAction = async (draft: ProfileDraft, action: 'test' | 'models') => {
    updateProfile(draft.id, { busy: action, feedback: null });
    try {
      const res = await apiFetch('/api/settings/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          profileId: draft.id,
          model: draft.defaultModel.trim() || undefined,
          profile: {
            provider: draft.provider,
            baseUrl: draft.provider === 'openai' ? draft.baseUrl.trim() || undefined : undefined,
            defaultModel: draft.defaultModel.trim() || undefined,
            apiKey: draft.apiKey.trim() || undefined,
          },
        }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setNeedsToken(true);
        return;
      }

      if (action === 'models') {
        if (data.ok) {
          updateProfile(draft.id, {
            models: data.models || [],
            feedback: {
              ok: true,
              text: t('The endpoint offers {count} models.', { count: (data.models || []).length }),
            },
          });
        } else {
          updateProfile(draft.id, { feedback: { ok: false, text: data.message } });
        }
        return;
      }

      updateProfile(draft.id, { feedback: { ok: Boolean(data.ok), text: data.message } });
    } catch (err) {
      updateProfile(draft.id, { feedback: { ok: false, text: (err as Error).message } });
    } finally {
      updateProfile(draft.id, { busy: null });
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    // Saving rebuilds the drafts and can change the height of the page, so the
    // scroll position is put back afterwards instead of jumping to the top.
    const scrollBefore = typeof window === 'undefined' ? 0 : window.scrollY;
    try {
      const res = await apiFetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // The list is shown newest first; the file keeps the creation order.
          profiles: [...profiles].reverse().map((p) => ({
            id: p.id,
            name: p.name.trim(),
            provider: p.provider,
            baseUrl: p.provider === 'openai' ? p.baseUrl.trim() || undefined : undefined,
            defaultModel: p.defaultModel.trim(),
            contextWindow: parseTokenField(p.contextWindow),
            maxOutputTokens: parseTokenField(p.maxOutputTokens),
            apiKey: p.apiKey.trim() || undefined,
            clearKey: p.clearKey || undefined,
          })),
          defaultProfileId: defaultProfileId || undefined,
          auxProfileId: auxProfileId || undefined,
          auxModel: auxModel.trim() || undefined,
          search: {
            provider: searchProvider,
            apiKey: searchKey.trim() || undefined,
            clearKey: searchClear || undefined,
          },
        }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setNeedsToken(true);
        return;
      }
      if (!res.ok) throw new Error(data.error || t('Failed to save settings'));

      apply(data.settings, data.status?.warnings || []);
      requestAnimationFrame(() => window.scrollTo({ top: scrollBefore }));
      setMessage({ ok: true, text: t('Settings saved.') });
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  if (needsToken) {
    return (
      <main className="mx-auto max-w-xl px-6 py-16">
        <h1 className="text-lg font-semibold text-slate-900">{t('Access token required')}</h1>
        <p className="mt-2 text-sm text-slate-600">
          {t('This instance sets AGENT_DEBATE_ACCESS_TOKEN. Enter the token to continue.')}
        </p>
        <div className="mt-4 flex gap-2">
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder={t('Access token')}
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <button
            type="button"
            onClick={() => {
              setStoredToken(tokenInput);
              void load();
            }}
            className="rounded-lg bg-[#07C160] px-4 py-2 text-sm font-semibold text-white"
          >
            {t('Continue')}
          </button>
        </div>
        {getStoredToken() && (
          <button
            type="button"
            onClick={() => {
              setStoredToken('');
              setTokenInput('');
            }}
            className="mt-3 text-xs text-slate-500 underline"
          >
            {t('Forget the saved token')}
          </button>
        )}
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-4xl px-6 py-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">{t('Model Settings')}</h1>
          <p className="mt-1 text-xs text-slate-500">
            {t('Keys are stored in the local file')}{' '}
            <code className="font-mono">data/settings.json</code>{' '}
            {t('(plain text) and are never written into a debate record or an export.')}
          </p>
        </div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {t('Back to workspace')}
        </Link>
      </div>

      {/* 界面语言：仅保存在浏览器，切换立即生效 */}
      <section className="mt-4 rounded-xl border border-slate-200 bg-white p-3">
        <h2 className="text-sm font-semibold text-slate-800">{t('Interface language')}</h2>
        <p className="mt-1 text-xs text-slate-500">
          {t('Applies immediately and is remembered by this browser only.')}
        </p>
        <div className="mt-2 inline-flex rounded-lg bg-slate-100 p-0.5">
          {LOCALE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setLocale(option.value)}
              className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                locale === option.value
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </section>

      {warnings.length > 0 && (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          {warnings.map((warning) => (
            <div key={warning} className="flex items-start gap-1.5 py-0.5">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{warning}</span>
            </div>
          ))}
        </div>
      )}

      {loading ? (
        <div className="mt-10 flex items-center gap-2 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t('Loading…')}
        </div>
      ) : (
        <>
          {/* Defaults */}
          <section className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <h2 className="text-sm font-semibold text-slate-800">{t('Default model')}</h2>
              <p className="mt-1 text-xs text-slate-500">
                {t('Used by every agent that does not pick a profile of its own.')}
              </p>
              <select
                value={defaultProfileId}
                onChange={(e) => setDefaultProfileId(e.target.value)}
                className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
              >
                <option value="">{t('From the environment (.env.local)')}</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.defaultModel}
                  </option>
                ))}
              </select>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <h2 className="text-sm font-semibold text-slate-800">{t('Auxiliary model')}</h2>
              <p className="mt-1 text-xs text-slate-500">
                {t('Moderator routing and research planning; a cheaper model is enough.')}
              </p>
              <select
                value={auxProfileId}
                onChange={(e) => setAuxProfileId(e.target.value)}
                className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
              >
                <option value="">{t('Same as the default model')}</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.defaultModel}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={auxModel}
                onChange={(e) => setAuxModel(e.target.value)}
                placeholder={t('Optional: override the auxiliary model name')}
                className="mt-2 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
            </div>
          </section>

          {/* Search */}
          <section className="mt-6 rounded-xl border border-slate-200 bg-white p-3">
            <h2 className="text-sm font-semibold text-slate-800">{t('Web research')}</h2>
            <p className="mt-1 text-xs text-slate-500">
              {t(
                'Without a key, research falls back to DuckDuckGo/Wikipedia scraping, which is less reliable.'
              )}
            </p>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <select
                value={searchProvider}
                onChange={(e) => setSearchProvider(e.target.value as SearchProvider)}
                className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
              >
                {(Object.keys(SEARCH_LABELS) as SearchProvider[]).map((provider) => (
                  <option key={provider} value={provider}>
                    {t(SEARCH_LABELS[provider])}
                  </option>
                ))}
              </select>
              <input
                type="password"
                value={searchKey}
                onChange={(e) => setSearchKey(e.target.value)}
                placeholder={
                  searchHasKey && !searchClear
                    ? t('Saved {key} — leave blank to keep it', { key: searchMasked })
                    : t('API key')
                }
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
            </div>
            {searchHasKey && (
              <label className="mt-2 flex items-center gap-1 text-xs text-slate-500">
                <input
                  type="checkbox"
                  checked={searchClear}
                  onChange={(e) => setSearchClear(e.target.checked)}
                />
                {t('Clear the saved search key')}
              </label>
            )}
          </section>

          {/* Profiles */}
          <section className="mt-6">
            <h2 className="text-sm font-semibold text-slate-800">{t('Model profiles')}</h2>
            <p className="mt-1 text-xs text-slate-500">
              {t(
                'A profile is one endpoint + one key + a default model. Each agent picks a profile when a debate is created.'
              )}
            </p>

            {profiles.length === 0 && (
              <p className="mt-3 rounded-lg border border-dashed border-slate-300 px-3 py-6 text-center text-xs text-slate-500">
                {t(
                  'No profile yet. Add one to configure your first key, or keep using the environment variables from .env.local.'
                )}
              </p>
            )}

            <div className="mt-3 space-y-3">
              {profiles.map((draft) => (
                <div
                  key={draft.id}
                  className="rounded-xl border border-slate-200 bg-white p-2.5 shadow-2xs"
                >
                  <div className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-12">
                    <input
                      type="text"
                      ref={(el) => {
                        profileRefs.current[draft.id] = el;
                      }}
                      value={draft.name}
                      onChange={(e) => updateProfile(draft.id, { name: e.target.value })}
                      placeholder={t('Profile name, e.g. OpenAI / DeepSeek / local Ollama')}
                      className="rounded-lg border border-slate-300 px-2 py-1 text-xs sm:col-span-4"
                    />
                    <select
                      value={draft.provider}
                      onChange={(e) =>
                        updateProfile(draft.id, { provider: e.target.value as LLMProvider })
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs sm:col-span-3"
                    >
                      {(Object.keys(PROVIDER_LABELS) as LLMProvider[]).map((provider) => (
                        <option key={provider} value={provider}>
                          {t(PROVIDER_LABELS[provider])}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      list={`models-${draft.id}`}
                      value={draft.defaultModel}
                      onChange={(e) => updateProfile(draft.id, { defaultModel: e.target.value })}
                      placeholder={t('Default model, e.g. gpt-4o-mini')}
                      className="rounded-lg border border-slate-300 px-2 py-1 text-xs sm:col-span-4"
                    />
                    <datalist id={`models-${draft.id}`}>
                      {draft.models.map((model) => (
                        <option key={model} value={model} />
                      ))}
                    </datalist>
                    <button
                      type="button"
                      onClick={() => removeProfile(draft.id)}
                      className="justify-self-end rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600 sm:col-span-1"
                      title={t('Delete profile')}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="mt-1.5 grid grid-cols-1 items-center gap-1.5 sm:grid-cols-12">
                    {draft.provider === 'openai' && (
                      <input
                        type="text"
                        value={draft.baseUrl}
                        onChange={(e) => updateProfile(draft.id, { baseUrl: e.target.value })}
                        placeholder={t(
                          'Base URL (blank = official endpoint; local: http://localhost:11434/v1)'
                        )}
                        className="rounded-lg border border-slate-300 px-2 py-1 text-xs sm:col-span-6"
                      />
                    )}
                    <input
                      type="number"
                      min={1024}
                      step={1}
                      value={draft.contextWindow}
                      onChange={(e) => updateProfile(draft.id, { contextWindow: e.target.value })}
                      placeholder={t('Context length in tokens, e.g. 128000 (blank = no limit)')}
                      className="rounded-lg border border-slate-300 px-2 py-1 text-xs sm:col-span-3"
                    />
                    <input
                      type="number"
                      min={64}
                      step={1}
                      value={draft.maxOutputTokens}
                      onChange={(e) =>
                        updateProfile(draft.id, { maxOutputTokens: e.target.value })
                      }
                      placeholder={t('Max output in tokens, e.g. 4096 (blank = default)')}
                      className="rounded-lg border border-slate-300 px-2 py-1 text-xs sm:col-span-3"
                    />
                  </div>

                  {/* The key is the only field that needs a full row. */}
                  <input
                    type="password"
                    value={draft.apiKey}
                    onChange={(e) => updateProfile(draft.id, { apiKey: e.target.value })}
                    placeholder={
                      draft.hasKey && !draft.clearKey
                        ? t('Saved {key} — leave blank to keep it', { key: draft.maskedKey })
                        : t('API key')
                    }
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-2 py-1 text-xs"
                  />

                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={draft.busy !== null}
                      onClick={() => void runAction(draft, 'test')}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {draft.busy === 'test' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <PlugZap className="h-3.5 w-3.5" />
                      )}
                      {t('Test connection')}
                    </button>
                    <button
                      type="button"
                      disabled={draft.busy !== null}
                      onClick={() => void runAction(draft, 'models')}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {draft.busy === 'models' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <List className="h-3.5 w-3.5" />
                      )}
                      {t('List models')}
                    </button>

                    {draft.hasKey && (
                      <label className="flex items-center gap-1 text-xs text-slate-500">
                        <input
                          type="checkbox"
                          checked={draft.clearKey}
                          onChange={(e) => updateProfile(draft.id, { clearKey: e.target.checked })}
                        />
                        {t('Clear the saved key')}
                      </label>
                    )}

                    {draft.feedback && (
                      <span
                        className={`text-xs ${
                          draft.feedback.ok ? 'text-emerald-600' : 'text-red-600'
                        }`}
                      >
                        {draft.feedback.text}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* The actions stay on screen: the page is long, so adding or
              saving a profile must not depend on where the user scrolled to. */}
          <div className="sticky bottom-0 z-10 -mx-6 mt-6 flex flex-wrap items-center gap-3 border-t border-slate-200 bg-white/95 px-6 py-3 backdrop-blur">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {t('Back to workspace')}
            </Link>
            <button
              type="button"
              onClick={addProfile}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('Add profile')}
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#07C160] px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#06ad56] disabled:opacity-50"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t('Save settings')}
            </button>
            {message && (
              <span
                className={`inline-flex items-center gap-1 text-xs ${
                  message.ok ? 'text-emerald-600' : 'text-red-600'
                }`}
              >
                {message.ok && <CheckCircle2 className="h-3.5 w-3.5" />}
                {message.text}
              </span>
            )}
          </div>
        </>
      )}
    </main>
  );
}
