'use client';

import React, { useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { apiFetch } from '@/lib/client';
import type { DebateSession, ScenarioConfig } from '@/lib/types';
import { useI18n } from './I18nProvider';

interface ScenarioConfigModalProps {
  open: boolean;
  session: DebateSession;
  onClose: () => void;
  onSaved: (session: DebateSession) => void;
}

/**
 * Shows everything the creation dialog collected for a discussion that already
 * exists, and lets the user adjust it. Changes apply from the next turn.
 */
export function ScenarioConfigModal({
  open,
  session,
  onClose,
  onSaved,
}: ScenarioConfigModalProps) {
  const { t } = useI18n();
  const [title, setTitle] = useState(session.title);
  const [scenario, setScenario] = useState<ScenarioConfig>(session.scenario);
  const [urlsText, setUrlsText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTitle(session.title);
    setScenario(session.scenario);
    setUrlsText(session.scenario.referenceUrls.join('\n'));
    setError(null);
  }, [open, session]);

  if (!open) return null;

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/debates/${encodeURIComponent(session.id)}/scenario`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          scenario: {
            ...scenario,
            referenceUrls: urlsText
              .split('\n')
              .map((url) => url.trim())
              .filter(Boolean),
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('Failed to update the discussion setup'));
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
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">{t('Discussion setup')}</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {t('Changes apply from the next turn.')}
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
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              {t('Session Title')}
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
              placeholder={t('e.g., Monolith vs Microservices')}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              {t('Debate Topic / Core Proposition')}
            </label>
            <textarea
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
              {t('Reference URLs (Optional, one per line — auto-fetched when debate starts)')}
            </label>
            <textarea
              rows={2}
              value={urlsText}
              onChange={(e) => setUrlsText(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs focus:border-emerald-500 focus:outline-none"
              placeholder="https://example.com/article"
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
                max={40}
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
