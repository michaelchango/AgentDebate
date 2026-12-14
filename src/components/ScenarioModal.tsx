'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Sparkles,
  Plus,
  Trash2,
  X,
  SlidersHorizontal,
  Loader2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { apiFetch } from '@/lib/client';
import { MATERIAL_ACCEPT, uploadMaterials } from '@/lib/materials-client';
import type { PublicProfile } from '@/lib/settings';
import { AGENT_COLORS, SCENARIO_TEMPLATES } from '@/lib/templates';
import type { AgentConfig, DebateSession, ScenarioConfig } from '@/lib/types';
import { useI18n } from './I18nProvider';

interface ScenarioModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (session: DebateSession) => void;
}

const DEFAULT_TEMPLATE = SCENARIO_TEMPLATES[0];

export function ScenarioModal({ open, onClose, onCreated }: ScenarioModalProps) {
  const { t } = useI18n();
  const [title, setTitle] = useState(DEFAULT_TEMPLATE.title);
  const [scenario, setScenario] = useState<ScenarioConfig>({ ...DEFAULT_TEMPLATE.scenario });
  const [urlsText, setUrlsText] = useState('');
  const [materialFiles, setMaterialFiles] = useState<File[]>([]);
  // A failed upload must not create a second discussion on the next try.
  const createdSessionRef = useRef<DebateSession | null>(null);
  const [agents, setAgents] = useState<AgentConfig[]>(
    DEFAULT_TEMPLATE.agents.map((a) => ({ ...a }))
  );
  const [expandedModelFor, setExpandedModelFor] = useState<Record<string, boolean>>({});
  const [suggesting, setSuggesting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<PublicProfile[]>([]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiFetch('/api/settings');
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setProfiles(data.settings?.profiles || []);
      } catch {
        // The selector stays empty; agents then use the default model.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) return null;

  const applyTemplate = (tplId: string) => {
    const tpl = SCENARIO_TEMPLATES.find((t) => t.id === tplId);
    if (!tpl) return;
    setTitle(tpl.title);
    setScenario({ ...tpl.scenario });
    setUrlsText(tpl.scenario.referenceUrls.join('\n'));
    setAgents(tpl.agents.map((a) => ({ ...a })));
    setError(null);
  };

  const handleSuggestAgents = async () => {
    if (!scenario.topic.trim()) {
      setError(t('Enter a topic first so AI can suggest relevant agents.'));
      return;
    }
    setSuggesting(true);
    setError(null);
    try {
      const res = await apiFetch('/api/suggest-agents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: scenario.topic,
          goal: scenario.goal,
          background: scenario.background,
          language: scenario.language,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('Failed to suggest agents'));
      if (data.title) setTitle(data.title);
      if (Array.isArray(data.agents) && data.agents.length > 0) {
        setAgents(data.agents);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSuggesting(false);
    }
  };

  const addAgent = () => {
    if (agents.length >= 6) return;
    const idx = agents.length;
    setAgents((prev) => [
      ...prev,
      {
        id: `agent-${Date.now()}-${idx}`,
        name: `Expert ${idx + 1}`,
        role: 'Domain Analyst',
        avatar: ['🧠', '🔍', '⚖️', '💡', '🛡️', '📈'][idx % 6],
        color: AGENT_COLORS[idx % AGENT_COLORS.length],
        persona: 'Brings balanced domain analysis and empirical evidence.',
        initialStanceScore: 0,
        initialThesis: 'Neutral pending evidence from peers.',
      },
    ]);
  };

  const removeAgent = (id: string) => {
    if (agents.length <= 2) return;
    setAgents((prev) => prev.filter((a) => a.id !== id));
  };

  const updateAgent = (id: string, patch: Partial<AgentConfig>) => {
    setAgents((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const referenceUrls = urlsText
        .split(/[\n,]+/)
        .map((u) => u.trim())
        .filter(Boolean);

      let session = createdSessionRef.current;
      if (!session) {
        const res = await apiFetch('/api/debates', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: title.trim() || scenario.topic.slice(0, 60),
            scenario: {
              ...scenario,
              referenceUrls,
            },
            agents,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || t('Failed to create debate'));
        session = data.session as DebateSession;
        createdSessionRef.current = session;
      }
      if (!session) throw new Error(t('Failed to create debate'));

      // The documents are uploaded afterwards: they need the id of the
      // discussion they belong to.
      if (materialFiles.length > 0) {
        await uploadMaterials(session.id, materialFiles);
        setMaterialFiles([]);
      }

      createdSessionRef.current = null;
      onCreated(session);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-xs">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {t('Configure Debate Scenario')}
            </h2>
            <p className="text-xs text-slate-500">
              {t('Pick a template or define your topic, background, and agent personas')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Starter Templates */}
          <div>
            <div className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">
              {t('Starter Templates')}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {SCENARIO_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => applyTemplate(tpl.id)}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-left transition hover:border-emerald-400 hover:bg-emerald-50/50"
                >
                  <span className="inline-block rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-emerald-700 shadow-2xs">
                    {tpl.badge}
                  </span>
                  <div className="mt-1.5 line-clamp-2 text-xs font-medium text-slate-800">
                    {tpl.label}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          {/* Scenario Fields */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {t('Session Title')}
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                placeholder={t('e.g., Monolith vs Microservices')}
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {t('Max Turns')}
                </label>
                <input
                  type="number"
                  min={2}
                  value={scenario.maxTurns}
                  onChange={(e) =>
                    setScenario((s) => ({ ...s, maxTurns: Number(e.target.value) || 10 }))
                  }
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {t('Spread Goal')}
                </label>
                <input
                  type="number"
                  min={5}
                  max={80}
                  value={scenario.consensusThreshold}
                  onChange={(e) =>
                    setScenario((s) => ({
                      ...s,
                      consensusThreshold: Number(e.target.value) || 25,
                    }))
                  }
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {t('Language')}
                </label>
                <select
                  value={scenario.language}
                  onChange={(e) =>
                    setScenario((s) => ({
                      ...s,
                      language: e.target.value as 'auto' | 'en' | 'zh',
                    }))
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                >
                  <option value="auto">{t('Auto')}</option>
                  <option value="en">{t('English')}</option>
                  <option value="zh">{t('中文')}</option>
                </select>
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              {t('Debate Topic / Core Proposition')}
            </label>
            <textarea
              required
              rows={2}
              value={scenario.topic}
              onChange={(e) => setScenario((s) => ({ ...s, topic: e.target.value }))}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
              placeholder={t('What specific question or decision should the group debate?')}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {t('Discussion Goal')}
              </label>
              <textarea
                required
                rows={2}
                value={scenario.goal}
                onChange={(e) => setScenario((s) => ({ ...s, goal: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                placeholder={t('What outcome should the group aim for?')}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {t('Background Context (Optional)')}
              </label>
              <textarea
                rows={2}
                value={scenario.background}
                onChange={(e) => setScenario((s) => ({ ...s, background: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
                placeholder={t('Constraints, metrics, team size, budget...')}
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              {t(
                'Reference URLs (Optional, one per line — auto-fetched when debate starts)'
              )}
            </label>
            <textarea
              rows={2}
              value={urlsText}
              onChange={(e) => setUrlsText(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs focus:border-emerald-500 focus:outline-none"
              placeholder="https://example.com/article"
            />
          </div>

          {/* Local documents the agents read as material. */}
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              {t('Local material (Optional, uploaded from this computer)')}
            </label>
            <p className="mb-1.5 text-[11px] text-slate-500">
              {t('The agents read these documents as part of the discussion material.')}
            </p>
            <input
              type="file"
              multiple
              accept={MATERIAL_ACCEPT}
              onChange={(e) => setMaterialFiles(Array.from(e.target.files || []))}
              className="block w-full text-xs text-slate-600 file:mr-2 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-600 hover:file:bg-slate-200"
            />
            {materialFiles.length > 0 && (
              <p className="mt-1 text-[11px] text-slate-500">
                {t('{count} file(s) selected', { count: materialFiles.length })}
              </p>
            )}
          </div>

          {/* Agents Section */}
          <div>
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold tracking-wide text-slate-600 uppercase">
                {t('Participants ({count}/6)', { count: agents.length })}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSuggestAgents}
                  disabled={suggesting}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs font-medium text-violet-700 transition hover:bg-violet-100 disabled:opacity-50"
                >
                  {suggesting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {t('AI Suggest Agents')}
                </button>
                <button
                  type="button"
                  onClick={addAgent}
                  disabled={agents.length >= 6}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('Add Agent')}
                </button>
              </div>
            </div>

            <div className="space-y-3">
              {agents.map((agent) => {
                const showModel = Boolean(expandedModelFor[agent.id]);
                return (
                  <div
                    key={agent.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/60 p-3"
                  >
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                      <div className="flex items-center gap-2 sm:col-span-4">
                        <input
                          type="text"
                          value={agent.avatar}
                          onChange={(e) => updateAgent(agent.id, { avatar: e.target.value })}
                          className="h-9 w-10 rounded-lg border border-slate-300 bg-white text-center text-base"
                          title={t('Avatar Emoji')}
                        />
                        <input
                          type="text"
                          required
                          value={agent.name}
                          onChange={(e) => updateAgent(agent.id, { name: e.target.value })}
                          placeholder={t('Name')}
                          className="h-9 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-medium"
                        />
                      </div>

                      <div className="sm:col-span-4">
                        <input
                          type="text"
                          required
                          value={agent.role}
                          onChange={(e) => updateAgent(agent.id, { role: e.target.value })}
                          placeholder={t('Role / Title')}
                          className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-2 sm:col-span-4">
                        <div className="flex flex-1 items-center gap-2">
                          <span className="text-[11px] font-medium text-slate-500">
                            {t('Stance')}
                          </span>
                          <input
                            type="range"
                            min={-100}
                            max={100}
                            value={agent.initialStanceScore}
                            onChange={(e) =>
                              updateAgent(agent.id, {
                                initialStanceScore: Number(e.target.value),
                              })
                            }
                            className="flex-1 accent-emerald-600"
                          />
                          <span className="w-9 text-right font-mono text-xs font-semibold text-slate-700">
                            {agent.initialStanceScore > 0
                              ? `+${agent.initialStanceScore}`
                              : agent.initialStanceScore}
                          </span>
                        </div>
                        <input
                          type="color"
                          value={agent.color}
                          onChange={(e) => updateAgent(agent.id, { color: e.target.value })}
                          className="h-7 w-7 cursor-pointer rounded border border-slate-300 bg-white p-0.5"
                          title={t('Agent Color')}
                        />
                        <button
                          type="button"
                          onClick={() => removeAgent(agent.id)}
                          disabled={agents.length <= 2}
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                          title={t('Remove agent')}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        required
                        value={agent.persona}
                        onChange={(e) => updateAgent(agent.id, { persona: e.target.value })}
                        placeholder={t('Persona, biases, and debating style...')}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                      <input
                        type="text"
                        required
                        value={agent.initialThesis}
                        onChange={(e) => updateAgent(agent.id, { initialThesis: e.target.value })}
                        placeholder={t('Initial 1-sentence thesis...')}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                    </div>

                    {/* Per-agent model override */}
                    <div className="mt-2">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedModelFor((m) => ({ ...m, [agent.id]: !m[agent.id] }))
                        }
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800"
                      >
                        <SlidersHorizontal className="h-3 w-3" />
                        {t('Per-Agent Model Override')}
                        {showModel ? (
                          <ChevronUp className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        )}
                      </button>

                      {showModel && (
                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <select
                            value={agent.modelConfig?.profileId || ''}
                            onChange={(e) =>
                              updateAgent(agent.id, {
                                modelConfig: {
                                  ...agent.modelConfig,
                                  profileId: e.target.value || undefined,
                                  // The endpoint and the key live in the profile now.
                                  provider: undefined,
                                  baseUrl: undefined,
                                  // The model name belongs to the endpoint that
                                  // was just replaced, so it cannot be kept.
                                  model: undefined,
                                },
                              })
                            }
                            className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                          >
                            <option value="">{t('Default (global setting)')}</option>
                            {profiles.map((profile) => (
                              <option key={profile.id} value={profile.id}>
                                {profile.name} · {profile.defaultModel}
                                {profile.hasKey ? '' : t(' (no key)')}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={agent.modelConfig?.model || ''}
                            onChange={(e) =>
                              updateAgent(agent.id, {
                                modelConfig: {
                                  ...agent.modelConfig,
                                  model: e.target.value || undefined,
                                },
                              })
                            }
                            placeholder={t('Model override (blank = profile default)')}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          />
                          {profiles.length === 0 && (
                            <p className="text-[11px] text-slate-500 sm:col-span-2">
                              {t('No model profile is configured yet.')}{' '}
                              <a href="/settings" className="text-[#07C160] underline">
                                {t('Add an API key in Settings')}
                              </a>
                              {t(', or keep using the environment variables.')}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              {t('Cancel')}
            </button>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#07C160] px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#06ad56] disabled:opacity-50"
            >
              {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t('Create Group Chat')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
