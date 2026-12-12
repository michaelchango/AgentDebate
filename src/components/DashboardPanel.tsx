'use client';

import React, { useMemo, useState } from 'react';
import {
  Activity,
  Search,
  FileCheck2,
  ExternalLink,
  Copy,
  Check,
  Download,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Loader2,
} from 'lucide-react';
import { sessionToMarkdown } from '@/lib/markdown-export';
import { toSafeExternalUrl } from '@/lib/client';
import { computeStanceSpread, getLatestStanceMap } from '@/lib/stance';
import type { DebateSession } from '@/lib/types';
import { useI18n } from './I18nProvider';
import { StanceChart } from './StanceChart';

export type DashboardTab = 'views' | 'research' | 'outcome';

interface DashboardPanelProps {
  session: DebateSession;
  activeTab: DashboardTab;
  onTabChange: (tab: DashboardTab) => void;
  isConcluding: boolean;
  onConclude: () => void;
}

export function DashboardPanel({
  session,
  activeTab,
  onTabChange,
  isConcluding,
  onConclude,
}: DashboardPanelProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  // Shared with the orchestrator so the dashboard can never disagree with
  // the server about the current stance spread.
  const latestStances = useMemo(() => getLatestStanceMap(session), [session]);

  const spread = useMemo(() => computeStanceSpread(session).spread, [session]);

  const handleCopyMarkdown = async () => {
    const md = sessionToMarkdown(session);
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard access can be denied (insecure context, permissions): the
      // export button next to it still works.
    }
  };

  const handleDownloadMarkdown = () => {
    const md = sessionToMarkdown(session);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${session.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/gi, '-')}.md`;
    a.click();
    // Revoking synchronously can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="flex h-full flex-col border-l border-slate-200 bg-slate-50">
      {/* Tabs Header */}
      <div className="flex items-center justify-between border-b border-slate-200 bg-white px-3 pt-2">
        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => onTabChange('views')}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition ${
              activeTab === 'views'
                ? 'border-[#07C160] text-[#07C160]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            {t('Live Views')}
          </button>
          <button
            type="button"
            onClick={() => onTabChange('research')}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition ${
              activeTab === 'research'
                ? 'border-[#07C160] text-[#07C160]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Search className="h-3.5 w-3.5" />
            {t('Research')}
            <span className="rounded-full bg-slate-100 px-1.5 py-0.2 text-[10px] text-slate-600">
              {session.researchLog.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange('outcome')}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition ${
              activeTab === 'outcome'
                ? 'border-[#07C160] text-[#07C160]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <FileCheck2 className="h-3.5 w-3.5" />
            {t('Outcome')}
            {session.outcome && (
              <span className="h-1.5 w-1.5 rounded-full bg-[#07C160]" />
            )}
          </button>
        </div>
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto p-3.5">
        {activeTab === 'views' && (
          <div className="space-y-3.5">
            {/* Convergence Meter */}
            <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2.5 shadow-2xs">
              <div>
                <div className="text-[11px] font-medium text-slate-500">
                  {t('Stance Spread')}
                </div>
                <div className="text-sm font-semibold text-slate-900">
                  {t('{count} pts', { count: spread })}{' '}
                  <span className="text-xs font-normal text-slate-500">
                    {t('(consensus target ≤ {threshold})', {
                      threshold: session.scenario.consensusThreshold,
                    })}
                  </span>
                </div>
              </div>
              <span
                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                  spread <= session.scenario.consensusThreshold
                    ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {spread <= session.scenario.consensusThreshold ? t('Converged') : t('Divergent')}
              </span>
            </div>

            {/* Live Opinion Shift Chart */}
            <StanceChart
              agents={session.agents}
              stanceHistory={session.stanceHistory}
              maxTurns={session.scenario.maxTurns}
            />

            {/* Per-Agent Stance Cards */}
            <div className="space-y-2.5">
              <div className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
                {t('Agent Positions')}
              </div>
              {session.agents.map((agent) => {
                const st = latestStances[agent.id];
                const pct = ((st.score + 100) / 200) * 100;
                return (
                  <div
                    key={agent.id}
                    className="rounded-xl border border-slate-200 bg-white p-3 shadow-2xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-base"
                          style={{ backgroundColor: `${agent.color}18` }}
                        >
                          {agent.avatar}
                        </span>
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-slate-900">
                              {agent.name}
                            </span>
                            {agent.modelConfig?.model && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.2 font-mono text-[10px] text-slate-500">
                                {agent.modelConfig.model}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">{agent.role}</div>
                        </div>
                      </div>

                      <div className="text-right">
                        <span className="font-mono text-xs font-bold text-slate-800">
                          {st.score > 0 ? `+${st.score}` : st.score}
                        </span>
                        {st.delta !== 0 && (
                          <span
                            className={`ml-1 font-mono text-[11px] font-semibold ${
                              st.delta > 0 ? 'text-emerald-600' : 'text-rose-600'
                            }`}
                          >
                            ({st.delta > 0 ? `+${st.delta}` : st.delta})
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Stance gauge bar */}
                    <div className="mt-2.5">
                      <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div className="absolute top-0 left-1/2 h-full w-px bg-slate-300" />
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${pct}%`,
                            backgroundColor: agent.color,
                          }}
                        />
                      </div>
                    </div>

                    <p className="mt-2 text-xs leading-snug text-slate-700">{st.thesis}</p>
                    {st.turn > 0 && st.shiftReason && (
                      <p className="mt-1 text-[11px] text-slate-400">
                        T{st.turn}: {st.shiftReason}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'research' && (
          <div className="space-y-3">
            {session.researchLog.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
                {t(
                  'No external research triggered yet. Agents automatically run web searches or read URLs when they need external facts during the debate.'
                )}
              </div>
            ) : (
              [...session.researchLog].reverse().map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-xl border border-slate-200 bg-white p-3 shadow-2xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                      <Search className="h-3.5 w-3.5 text-sky-600" />
                      {ev.agentName}
                    </span>
                    <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-700">
                      {t('Turn {turn} · {tool}', {
                        turn: ev.turn,
                        tool: t(ev.tool === 'fetch_url' ? 'URL Reader' : 'Web Search'),
                      })}
                    </span>
                  </div>
                  <div className="mt-1 rounded bg-slate-50 px-2 py-1 font-mono text-[11px] text-slate-600">
                    {ev.queryOrUrl}
                  </div>
                  <div className="mt-2 space-y-2">
                    {ev.results.length === 0 ? (
                      <p className="text-[11px] text-slate-400">{t('No results returned.')}</p>
                    ) : (
                      ev.results.map((r, idx) => {
                        const href = toSafeExternalUrl(r.url);
                        const body = (
                          <>
                            <div className="flex items-center justify-between gap-2 text-xs font-medium text-sky-700">
                              <span className="truncate">{r.title}</span>
                              {href && <ExternalLink className="h-3 w-3 shrink-0" />}
                            </div>
                            <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-600">
                              {r.snippet}
                            </p>
                          </>
                        );

                        return href ? (
                          <a
                            key={idx}
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block rounded-lg border border-slate-100 p-2 transition hover:border-sky-200 hover:bg-sky-50/40"
                          >
                            {body}
                          </a>
                        ) : (
                          <div
                            key={idx}
                            className="block rounded-lg border border-slate-100 p-2"
                          >
                            {body}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {activeTab === 'outcome' && (
          <div className="space-y-3.5">
            {!session.outcome ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center">
                <Sparkles className="mx-auto h-6 w-6 text-indigo-500" />
                <h3 className="mt-2 text-sm font-semibold text-slate-800">
                  {t('Outcome Not Generated Yet')}
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  {t(
                    'Run the debate to completion or click below to synthesize a consensus or conflict summary now.'
                  )}
                </p>
                <button
                  type="button"
                  onClick={onConclude}
                  disabled={isConcluding || session.messages.length <= 1}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
                >
                  {isConcluding && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t('Generate Outcome Now')}
                </button>
              </div>
            ) : (
              <>
                {/* Export Bar */}
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleCopyMarkdown}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {copied ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copied ? t('Copied') : t('Copy MD')}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadMarkdown}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {t('Export .md')}
                  </button>
                </div>

                {/* Consensus vs Conflict Banner */}
                <div
                  className={`rounded-xl border p-3.5 shadow-2xs ${
                    session.outcome.reachedConsensus
                      ? 'border-emerald-200 bg-emerald-50/80'
                      : 'border-amber-200 bg-amber-50/80'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {session.outcome.reachedConsensus ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
                    )}
                    <span
                      className={`text-xs font-bold uppercase tracking-wide ${
                        session.outcome.reachedConsensus ? 'text-emerald-800' : 'text-amber-800'
                      }`}
                    >
                      {session.outcome.reachedConsensus
                        ? t('Unified Consensus Reached')
                        : t('No Full Consensus · Structured Conflict Summary')}
                    </span>
                  </div>
                  <h3 className="mt-1.5 text-sm font-bold text-slate-900">
                    {session.outcome.headline}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-700">
                    {session.outcome.summary}
                  </p>
                  {session.outcome.consensusStatement && (
                    <div className="mt-2.5 rounded-lg border border-emerald-200 bg-white p-2.5 text-xs font-medium text-slate-800">
                      {session.outcome.consensusStatement}
                    </div>
                  )}
                </div>

                {/* Agreements */}
                {session.outcome.agreements.length > 0 && (
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
                    <h4 className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                      {t('Shared Agreements')}
                    </h4>
                    <ul className="mt-2 space-y-1.5 text-xs text-slate-700">
                      {session.outcome.agreements.map((item, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Conflicts & Arguments */}
                {session.outcome.conflicts.length > 0 && (
                  <div className="space-y-2.5">
                    <h4 className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
                      {t('Core Conflicts & Arguments')}
                    </h4>
                    {session.outcome.conflicts.map((conflict, idx) => (
                      <div
                        key={idx}
                        className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs"
                      >
                        <div className="text-xs font-semibold text-slate-900">
                          {conflict.point}
                        </div>
                        <div className="mt-2 space-y-2">
                          {conflict.positions.map((pos, j) => (
                            <div
                              key={j}
                              className="rounded-lg border border-slate-100 bg-slate-50 p-2 text-xs"
                            >
                              <div className="font-semibold text-slate-800">{pos.agentName}</div>
                              <div className="mt-0.5 text-slate-700">{pos.stance}</div>
                              {pos.evidence && (
                                <div className="mt-1 text-[11px] text-slate-500">
                                  {t('Evidence: {text}', { text: pos.evidence })}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Cited Evidence */}
                {session.outcome.keyEvidence.length > 0 && (
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
                    <h4 className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                      {t('Cited Evidence')}
                    </h4>
                    <ul className="mt-2 space-y-1.5 text-xs">
                      {session.outcome.keyEvidence.map((ev, i) => {
                        const href = toSafeExternalUrl(ev.sourceUrl);
                        return (
                          <li key={i} className="text-slate-700">
                            <span>{ev.claim} — </span>
                            {href ? (
                              <a
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-medium text-sky-700 underline hover:text-sky-900"
                              >
                                {ev.sourceTitle}
                              </a>
                            ) : (
                              <span className="font-medium text-slate-600">{ev.sourceTitle}</span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}

                {/* Next Steps */}
                {session.outcome.nextSteps.length > 0 && (
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
                    <h4 className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                      {t('Recommended Next Steps')}
                    </h4>
                    <ul className="mt-2 space-y-1.5 text-xs text-slate-700">
                      {session.outcome.nextSteps.map((step, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <span className="font-mono text-[11px] font-semibold text-indigo-600">
                            {i + 1}.
                          </span>
                          <span>{step}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
