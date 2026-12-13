'use client';

import React, { useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { apiFetch } from '@/lib/client';
import type { PublicProfile } from '@/lib/settings';
import type { AgentConfig, DebateSession } from '@/lib/types';
import { useI18n } from './I18nProvider';

interface AgentConfigModalProps {
  open: boolean;
  session: DebateSession;
  onClose: () => void;
  onSaved: (session: DebateSession) => void;
}

/**
 * Lets the user review and adjust the agents of a discussion that already
 * exists. Only the presentation and model fields are editable: the id, the
 * stance score and the set of agents stay untouched so the stance history and
 * @mention routing keep working.
 */
export function AgentConfigModal({ open, session, onClose, onSaved }: AgentConfigModalProps) {
  const { t } = useI18n();
  const [agents, setAgents] = useState<AgentConfig[]>(session.agents);
  const [profiles, setProfiles] = useState<PublicProfile[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setAgents(session.agents.map((agent) => ({ ...agent })));
    setError(null);
  }, [open, session.agents]);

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

  const updateAgent = (id: string, patch: Partial<AgentConfig>) => {
    setAgents((prev) => prev.map((agent) => (agent.id === id ? { ...agent, ...patch } : agent)));
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/debates/${encodeURIComponent(session.id)}/agents`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agents: agents.map((agent) => ({
            id: agent.id,
            name: agent.name,
            role: agent.role,
            avatar: agent.avatar,
            color: agent.color,
            persona: agent.persona,
            initialThesis: agent.initialThesis,
            modelConfig: agent.modelConfig,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('Failed to update agents'));
      onSaved(data.session);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">{t('Agents')}</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {t('Changes apply from the next turn. The stance score and the agent list are fixed. Renaming an agent changes how @mentions are matched.')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            title={t('Cancel')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {agents.map((agent) => (
            <div key={agent.id} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
              <div className="mb-2 flex items-center justify-between text-[11px] text-slate-500">
                <span className="font-mono">{agent.id}</span>
                <span>
                  {t('Stance')}{' '}
                  <span className="font-mono font-semibold text-slate-700">
                    {agent.initialStanceScore > 0
                      ? `+${agent.initialStanceScore}`
                      : agent.initialStanceScore}
                  </span>
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <input
                  type="text"
                  maxLength={16}
                  value={agent.avatar}
                  onChange={(e) => updateAgent(agent.id, { avatar: e.target.value })}
                  placeholder={t('Avatar')}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-center text-sm sm:col-span-1"
                />
                <input
                  type="text"
                  value={agent.name}
                  onChange={(e) => updateAgent(agent.id, { name: e.target.value })}
                  placeholder={t('Name')}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm sm:col-span-5"
                />
                <input
                  type="text"
                  value={agent.role}
                  onChange={(e) => updateAgent(agent.id, { role: e.target.value })}
                  placeholder={t('Role / Title')}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm sm:col-span-5"
                />
                <input
                  type="color"
                  value={agent.color}
                  onChange={(e) => updateAgent(agent.id, { color: e.target.value })}
                  className="h-9 w-full cursor-pointer rounded-lg border border-slate-300 bg-white p-1 sm:col-span-1"
                  title={t('Agent Color')}
                />
              </div>

              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <textarea
                  rows={2}
                  value={agent.persona}
                  onChange={(e) => updateAgent(agent.id, { persona: e.target.value })}
                  placeholder={t('Persona, biases, and debating style...')}
                  className="resize-none rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <textarea
                  rows={2}
                  value={agent.initialThesis}
                  onChange={(e) => updateAgent(agent.id, { initialThesis: e.target.value })}
                  placeholder={t('Initial 1-sentence thesis...')}
                  className="resize-none rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>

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
                        // The model name belongs to the endpoint that was
                        // just replaced, so it cannot be kept.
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
              </div>
            </div>
          ))}

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            {t('Cancel')}
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#07C160] px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-[#06ad56] disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t('Save changes')}
          </button>
        </div>
      </div>
    </div>
  );
}
