'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  MessageSquareText,
  Plus,
  PanelLeftClose,
  PanelLeftOpen,
  Trash2,
  Cpu,
  AlertCircle,
  Sparkles,
  KeyRound,
  Settings,
  Loader2,
  CheckCircle2,
  PauseCircle,
  Circle,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { apiFetch, getStoredToken, setStoredToken } from '@/lib/client';
import type { ProviderStatus } from '@/lib/llm';
import { SCENARIO_TEMPLATES } from '@/lib/templates';
import type {
  AgentConfig,
  DebateSession,
  DebateStatus,
  DebateSummary,
  SSEEvent,
} from '@/lib/types';
import { DashboardPanel, type DashboardTab } from './DashboardPanel';
import { useI18n } from './I18nProvider';
import { ScenarioModal } from './ScenarioModal';
import { WeChatPanel } from './WeChatPanel';

interface HealthStatus extends ProviderStatus {
  authRequired: boolean;
}

/** The status badge of a saved discussion; the colour says what is going on. */
const STATUS_STYLES: Record<DebateStatus, string> = {
  running: 'bg-emerald-100 text-emerald-800',
  completed: 'bg-sky-100 text-sky-800',
  paused: 'bg-amber-100 text-amber-800',
  draft: 'bg-slate-100 text-slate-600',
};


/** An icon says the state in a few pixels, so the row still fits on one line. */
const STATUS_ICONS: Record<DebateStatus, LucideIcon> = {
  running: Loader2,
  completed: CheckCircle2,
  paused: PauseCircle,
  draft: Circle,
};

/**
 * 服务端“没有可用密钥”的错误文案（中英文都由 i18n 固定生成）。
 * 当引导条已经说明“尚未配置模型”时，这条错误与它同根，不再重复展示。
 */
const NO_KEY_ERROR_RE = /No API key is available for this endpoint|没有可用的 API 密钥/;

export function DebateWorkspace() {
  const { t } = useI18n();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobilePane, setMobilePane] = useState<'chat' | 'dashboard'>('chat');
  const [dashboardTab, setDashboardTab] = useState<DashboardTab>('views');
  const [modalOpen, setModalOpen] = useState(false);

  const [debates, setDebates] = useState<DebateSummary[]>([]);
  const [activeSession, setActiveSession] = useState<DebateSession | null>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [loadingList, setLoadingList] = useState(true);

  const [isRunning, setIsRunning] = useState(false);
  const [isConcluding, setIsConcluding] = useState(false);
  const [activityText, setActivityText] = useState<string | null>(null);
  const [streamingDraft, setStreamingDraft] = useState<{
    messageId: string;
    agent: AgentConfig;
    content: string;
  } | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [warningBanner, setWarningBanner] = useState<string | null>(null);

  const [authRequired, setAuthRequired] = useState(false);
  const [authPassed, setAuthPassed] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(false);

  const sseAbortRef = useRef<AbortController | null>(null);
  const sessionRef = useRef<DebateSession | null>(null);
  const isConcludingRef = useRef(false);
  const startStreamRef = useRef<(sessionId: string) => Promise<void> | void>(() => {});

  useEffect(() => {
    sessionRef.current = activeSession;
  }, [activeSession]);

  const refreshList = useCallback(async () => {
    try {
      const res = await apiFetch('/api/debates');
      if (res.status === 401) {
        setAuthPassed(false);
        setAuthError(t('Access token required.'));
        return [];
      }
      const data = await res.json();
      if (Array.isArray(data.debates)) {
        setDebates(data.debates);
        return data.debates as DebateSummary[];
      }
    } catch {
      // ignore
    }
    return [];
  }, [t]);

  const loadSession = useCallback(async (id: string, autoAttach = true) => {
    setErrorBanner(null);
    const res = await apiFetch(`/api/debates/${encodeURIComponent(id)}`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.session) {
      sessionRef.current = data.session;
      setActiveSession(data.session);
      setDashboardTab(data.session.outcome ? 'outcome' : 'views');
      setErrorBanner(data.session.lastError ?? null);
      setWarningBanner(data.session.lastWarning ?? null);
      // Re-attach to a debate still running on the server (e.g. after a page refresh).
      if (autoAttach && data.session.status === 'running') {
        void startStreamRef.current(data.session.id);
      }
    }
  }, []);

  const bootstrap = useCallback(async () => {
    setLoadingList(true);
    try {
      const healthRes = await apiFetch('/api/health');
      const healthData = (await healthRes.json()) as HealthStatus;
      setHealth(healthData);

      const needsToken = Boolean(healthData.authRequired);
      setAuthRequired(needsToken);

      if (needsToken && !getStoredToken()) {
        setAuthPassed(false);
        setAuthError(t('Enter the access token to continue.'));
        return;
      }

      if (needsToken) {
        const probe = await apiFetch('/api/debates');
        if (probe.status === 401) {
          setAuthPassed(false);
          setAuthError(t('That access token was rejected.'));
          setStoredToken('');
          return;
        }
      }

      setAuthPassed(true);
      setAuthError(null);

      const list = await refreshList();
      if (list.length > 0) {
        await loadSession(list[0].id);
      }
    } finally {
      setLoadingList(false);
    }
  }, [refreshList, loadSession, t]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const handleTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCheckingAuth(true);
    setAuthError(null);
    setStoredToken(tokenInput);
    try {
      const probe = await apiFetch('/api/debates');
      if (!probe.ok) {
        setAuthPassed(false);
        setAuthError(t('That access token was rejected.'));
        setStoredToken('');
        return;
      }
      setAuthPassed(true);
      setTokenInput('');
      await bootstrap();
    } finally {
      setCheckingAuth(false);
    }
  };

  const handleQuickCreateTemplate = async (templateIndex = 0) => {
    const tpl = SCENARIO_TEMPLATES[templateIndex] || SCENARIO_TEMPLATES[0];
    setErrorBanner(null);
    const res = await apiFetch('/api/debates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: tpl.title,
        scenario: tpl.scenario,
        agents: tpl.agents,
      }),
    });
    const data = await res.json();
    if (res.ok && data.session) {
      setActiveSession(data.session);
      setDashboardTab('views');
      await refreshList();
    } else {
      setErrorBanner(data.error || t('Failed to create starter debate'));
    }
  };

  const handleDeleteDebate = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const res = await apiFetch(`/api/debates/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setErrorBanner(data.error || t('Could not delete debate'));
      return;
    }
    const list = await refreshList();
    if (activeSession?.id === id) {
      if (list.length > 0) {
        await loadSession(list[0].id);
      } else {
        setActiveSession(null);
      }
    }
  };

  const handlePause = async () => {
    if (!activeSession) return;
    sseAbortRef.current?.abort();
    await apiFetch(`/api/debates/${encodeURIComponent(activeSession.id)}/pause`, {
      method: 'POST',
    });
    setIsRunning(false);
    setActivityText(null);
    setStreamingDraft(null);
    await loadSession(activeSession.id, false);
    await refreshList();
  };

  const startStream = async (sessionId: string) => {
    if (sseAbortRef.current) return;
    setErrorBanner(null);
    setIsRunning(true);
    setActivityText(t('Connecting to debate engine...'));
    setStreamingDraft(null);

    const abortController = new AbortController();
    sseAbortRef.current = abortController;
    let hadError = false;

    try {
      const res = await apiFetch(`/api/debates/${encodeURIComponent(sessionId)}/run`, {
        method: 'POST',
        signal: abortController.signal,
      });

      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(
          errData.error || t('Failed to start debate ({status})', { status: res.status })
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          const dataLine = frame
            .split('\n')
            .find((line) => line.startsWith('data:'));
          if (!dataLine) continue;

          let event: SSEEvent;
          try {
            event = JSON.parse(dataLine.slice(5).trim()) as SSEEvent;
          } catch {
            continue;
          }

          if (event.type === 'session_snapshot') {
            sessionRef.current = event.session;
            setActiveSession(event.session);
            setWarningBanner(event.session.lastWarning ?? null);
          } else if (event.type === 'moderator_thinking') {
            setStreamingDraft(null);
            setActivityText(event.note);
          } else if (event.type === 'agent_thinking') {
            setActivityText(t('{name} is evaluating arguments...', { name: event.agentName }));
          } else if (event.type === 'research_started') {
            setActivityText(
              t('{name} is researching: {query}', {
                name: event.agentName,
                query: event.queryOrUrl,
              })
            );
          } else if (event.type === 'research_completed') {
            setActiveSession((prev) => {
              if (!prev) return prev;
              if (prev.researchLog.some((r) => r.id === event.event.id)) return prev;
              return { ...prev, researchLog: [...prev.researchLog, event.event] };
            });
          } else if (event.type === 'message_delta') {
            setActivityText(null);
            // Resolve the agent outside the updater: state updaters must stay pure,
            // otherwise React re-invoking them would duplicate streamed text.
            const agent = sessionRef.current?.agents.find((a) => a.id === event.agentId);
            if (agent) {
              setStreamingDraft((draft) =>
                draft && draft.messageId === event.messageId
                  ? { ...draft, content: draft.content + event.delta }
                  : { messageId: event.messageId, agent, content: event.delta }
              );
            }
          } else if (event.type === 'message_created') {
            setStreamingDraft((draft) =>
              draft && draft.messageId === event.message.id ? null : draft
            );
            setActivityText(null);
            setActiveSession((prev) => {
              if (!prev) return prev;
              const exists = prev.messages.some((m) => m.id === event.message.id);
              const nextMessages = exists
                ? prev.messages
                : [...prev.messages, event.message];
              return {
                ...prev,
                currentTurn: Math.max(prev.currentTurn, event.message.turn),
                messages: nextMessages,
              };
            });
          } else if (event.type === 'stance_updated') {
            setActiveSession((prev) => {
              if (!prev) return prev;
              const exists = prev.stanceHistory.some(
                (s) =>
                  s.agentId === event.stance.agentId &&
                  s.turn === event.stance.turn &&
                  s.timestamp === event.stance.timestamp
              );
              if (exists) return prev;
              return { ...prev, stanceHistory: [...prev.stanceHistory, event.stance] };
            });
          } else if (event.type === 'status_changed') {
            setActiveSession((prev) =>
              prev ? { ...prev, status: event.status } : prev
            );
            if (event.status === 'paused' || event.status === 'completed') {
              setIsRunning(false);
              setActivityText(null);
              setStreamingDraft(null);
            }
          } else if (event.type === 'outcome_generated') {
            setActiveSession((prev) =>
              prev ? { ...prev, outcome: event.outcome, status: 'completed' } : prev
            );
            setDashboardTab('outcome');
          } else if (event.type === 'warning') {
            setWarningBanner(event.message);
          } else if (event.type === 'error') {
            hadError = true;
            setErrorBanner(event.message);
            setIsRunning(false);
            setActivityText(null);
            setStreamingDraft(null);
          } else if (event.type === 'stream_end') {
            setIsRunning(false);
            setActivityText(null);
            setStreamingDraft(null);
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        hadError = true;
        setErrorBanner((err as Error).message || t('Stream interrupted'));
      }
    } finally {
      // A session switch released the ref before aborting, so this stream was
      // superseded; its cleanup must not touch the session the user moved to.
      const superseded = sseAbortRef.current !== abortController;

      setIsRunning(false);
      // A conclude request that aborted this stream owns the activity text now.
      if (!isConcludingRef.current) setActivityText(null);
      setStreamingDraft(null);
      // Only release the ref when it still points at this stream: a newer
      // stream may already have taken over after a session switch.
      if (!superseded) {
        sseAbortRef.current = null;
      }
      // The server persists the failure reason and the paused status; reload the
      // session so the header and turn counter stop showing the stale state.
      if (hadError && !superseded) await loadSession(sessionId, false);
      await refreshList();
    }
  };

  useEffect(() => {
    startStreamRef.current = startStream;
  });

  const handleStartOrResume = () => {
    if (!activeSession || isRunning) return;
    void startStream(activeSession.id);
  };

  /**
   * Switching to another session must not require killing the debate that is
   * currently running. The server keeps the run alive while any client is
   * watching, so the discussion continues in the background and re-attaches
   * when the user comes back to it. Nobody watching means it pauses on its own
   * after the server-side grace period.
   */
  const handleSelectSession = async (id: string) => {
    if (id === activeSession?.id) return;

    const controller = sseAbortRef.current;
    sseAbortRef.current = null;
    controller?.abort();

    setIsRunning(false);
    setActivityText(null);
    setStreamingDraft(null);

    await loadSession(id);
  };

  const handleConclude = async () => {
    if (!activeSession || isConcluding) return;
    setErrorBanner(null);
    isConcludingRef.current = true;
    if (isRunning) {
      sseAbortRef.current?.abort();
    }
    setIsRunning(false);
    setIsConcluding(true);
    setActivityText(t('Synthesizing final consensus & conflict report...'));

    try {
      const res = await apiFetch(`/api/debates/${encodeURIComponent(activeSession.id)}/conclude`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('Failed to conclude debate'));
      if (data.session) {
        setActiveSession(data.session);
        setDashboardTab('outcome');
      }
      await refreshList();
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      isConcludingRef.current = false;
      setIsConcluding(false);
      setActivityText(null);
    }
  };

  const handleSendUserMessage = async (content: string) => {
    if (!activeSession) return;
    setErrorBanner(null);
    const res = await apiFetch(`/api/debates/${encodeURIComponent(activeSession.id)}/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner(data.error || t('Failed to send message'));
      return;
    }
    if (data.message) {
      setActiveSession((prev) =>
        prev
          ? {
              ...prev,
              messages: prev.messages.some((m) => m.id === data.message.id)
                ? prev.messages
                : [...prev.messages, data.message],
            }
          : prev
      );
    }
  };

  const anyProviderConfigured =
    health &&
    (health.providers.openai.configured ||
      health.providers.gemini.configured ||
      health.providers.anthropic.configured ||
      health.profiles.some((profile) => profile.configured));

  const defaultProfile = health?.profiles.find(
    (profile) => profile.id === health.defaultProfileId
  );

  // 完全没有可用模型时，“没有可用密钥”的运行错误（例如上次失败落盘的 lastError）
  // 与下方的配置引导条讲的是同一件事，只保留引导条，避免重复提示。
  const suppressNoKeyError =
    health !== null &&
    !anyProviderConfigured &&
    errorBanner !== null &&
    NO_KEY_ERROR_RE.test(errorBanner);

  if (authRequired && !authPassed) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-100 p-6">
        <form
          onSubmit={handleTokenSubmit}
          className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
        >
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-100 text-indigo-600">
            <KeyRound className="h-5 w-5" />
          </div>
          <h2 className="mt-3 text-center text-base font-bold text-slate-900">
            {t('Access token required')}
          </h2>
          <p className="mt-1 text-center text-xs leading-relaxed text-slate-500">
            {t(
              'This instance requires the AGENT_DEBATE_ACCESS_TOKEN value before it can serve any debate data.'
            )}
          </p>
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder={t('Access token')}
            autoFocus
            className="mt-4 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
          />
          {authError && (
            <div className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {authError}
            </div>
          )}
          <button
            type="submit"
            disabled={checkingAuth || !tokenInput.trim()}
            className="mt-3 w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-50"
          >
            {checkingAuth ? t('Checking…') : t('Unlock')}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-100">
      {/* Left Sidebar: Sessions & Config */}
      <aside
        className={`${
          sidebarOpen ? 'w-72' : 'w-0 overflow-hidden border-r-0 lg:w-12 lg:border-r'
        } flex shrink-0 flex-col border-r border-slate-200 bg-white transition-all duration-200`}
      >
        <div
          className={`flex items-center border-b border-slate-200 py-3 ${
            sidebarOpen ? 'justify-between px-3.5' : 'flex-col gap-2 px-0'
          }`}
        >
          {sidebarOpen && (
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#07C160] text-white shadow-2xs">
                <MessageSquareText className="h-4 w-4" />
              </div>
              <div>
                <div className="text-sm font-bold tracking-tight text-slate-900">AgentDebate</div>
                <div className="text-[10px] text-slate-400">
                  {t('Lightweight Multi-Agent Chat')}
                </div>
              </div>
            </div>
          )}
          <div className={`flex items-center ${sidebarOpen ? 'gap-1' : 'flex-col gap-2'}`}>
            <a
              href="/settings"
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              title={t('Model settings')}
            >
              <Settings className="h-4 w-4" />
            </a>
            {sidebarOpen ? (
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                title={t('Collapse sidebar')}
              >
                <PanelLeftClose className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                title={t('Expand sidebar')}
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        <div className={sidebarOpen ? 'p-3' : 'px-1.5 py-3'}>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className={`flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#07C160] text-xs font-semibold text-white shadow-xs transition hover:bg-[#06ad56] ${
              sidebarOpen ? 'px-3 py-2' : 'p-2'
            }`}
            title={sidebarOpen ? undefined : t('New Debate Scenario')}
          >
            <Plus className="h-4 w-4" />
            {sidebarOpen && t('New Debate Scenario')}
          </button>
        </div>

        {/* Provider / Search Status */}
        {health && sidebarOpen && (
          <div className="mx-3 mb-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px]">
            <div className="flex items-center justify-between text-slate-600">
              <span className="inline-flex items-center gap-1 font-medium">
                <Cpu className="h-3 w-3 text-slate-400" />
                {defaultProfile
                  ? `${defaultProfile.name} · ${defaultProfile.defaultModel}`
                  : `${health.defaultProvider} · ${health.providers[health.defaultProvider].defaultModel}`}
              </span>
              <span
                className={`h-2 w-2 rounded-full ${
                  anyProviderConfigured ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
                title={
                  anyProviderConfigured ? t('A model is configured') : t('No model configured')
                }
              />
            </div>
            <div className="mt-0.5 text-[10px] text-slate-400">
              {t('Search: {backend} · Storage: local JSON', { backend: health.searchBackend })}
            </div>
            {health.aux.configured && (
              <div className="mt-0.5 text-[10px] text-slate-400">
                {t('Aux model: {provider} · {model}', {
                  provider: health.aux.provider || health.defaultProvider,
                  model: health.aux.model ?? '',
                })}
              </div>
            )}
            {health.warnings.length > 0 && (
              <ul className="mt-1.5 space-y-1 border-t border-slate-200 pt-1.5">
                {health.warnings.map((warning) => (
                  <li key={warning} className="flex items-start gap-1 text-[10px] text-amber-700">
                    <AlertCircle className="mt-px h-3 w-3 shrink-0" />
                    <span>{warning}</span>
                  </li>
                ))}
              </ul>
            )}
            <a
              href="/settings"
              className="mt-1.5 flex items-center gap-1 border-t border-slate-200 pt-1.5 text-[10px] font-medium text-slate-500 hover:text-slate-800"
            >
              <Settings className="h-3 w-3" />
              {t('Model settings')}
            </a>
          </div>
        )}

        {/* Saved Debate List */}
        <div className={sidebarOpen ? 'flex-1 space-y-1 overflow-y-auto px-2.5 pb-3' : 'hidden'}>
          <div className="px-1.5 py-1 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
            {t('Saved Discussions ({count})', { count: debates.length })}
          </div>
          {loadingList ? (
            <div className="px-2 py-4 text-xs text-slate-400">{t('Loading sessions...')}</div>
          ) : debates.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-400">
              {t('No debates yet.')}
            </div>
          ) : (
            debates.map((item) => {
              const selected = activeSession?.id === item.id;
              const StatusIcon = STATUS_ICONS[item.status] ?? STATUS_ICONS.draft;
              return (
                <div
                  key={item.id}
                  onClick={() => {
                    void handleSelectSession(item.id);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSelectSession(item.id);
                  }}
                  className={`group flex cursor-pointer items-start justify-between gap-2 rounded-xl px-2.5 py-2 transition ${
                    selected
                      ? 'bg-emerald-50 text-emerald-950 ring-1 ring-emerald-200'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold">{item.title}</div>
                    {/* One line only: the tags shrink instead of wrapping. */}
                    <div className="mt-1 flex items-center gap-1 overflow-hidden whitespace-nowrap">
                      <span
                        title={t(item.status)}
                        className={`inline-flex shrink-0 items-center rounded-md px-1 py-0.5 ${
                          STATUS_STYLES[item.status] ?? STATUS_STYLES.draft
                        }`}
                      >
                        <StatusIcon
                          className={`h-3 w-3 ${item.status === 'running' ? 'animate-spin' : ''}`}
                        />
                      </span>
                      <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                        T{item.currentTurn}/{item.maxTurns}
                      </span>
                      <span
                        title={t('{count} agents', { count: item.agentCount })}
                        className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600"
                      >
                        <Users className="h-3 w-3" />
                        {item.agentCount}
                      </span>
                      {item.reachedConsensus !== undefined && (
                        <span
                          className={`min-w-0 truncate rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                            item.reachedConsensus
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-rose-50 text-rose-600'
                          }`}
                        >
                          {item.reachedConsensus ? t('Consensus') : t('Conflict')}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => handleDeleteDebate(item.id, e)}
                    className="rounded p-1 text-slate-400 opacity-0 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100"
                    title={t('Delete debate')}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex min-w-0 flex-1 flex-col">
        {/* Top Utility Bar (Sidebar Toggle + Mobile Switch) */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-white px-3 py-1.5 lg:hidden">
          <div className="flex items-center gap-2">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            )}
            <span className="text-xs font-semibold text-slate-800">AgentDebate</span>
            <a
              href="/settings"
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
              title={t('Model settings')}
            >
              <Settings className="h-4 w-4" />
            </a>
          </div>
          {activeSession && (
            <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMobilePane('chat')}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  mobilePane === 'chat' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'
                }`}
              >
                {t('Group Chat')}
              </button>
              <button
                type="button"
                onClick={() => setMobilePane('dashboard')}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  mobilePane === 'dashboard' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'
                }`}
              >
                {t('Dashboard')}
              </button>
            </div>
          )}
        </div>

        {/* Warnings (degradation notices) */}
        {warningBanner && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />
                <span>{warningBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setWarningBanner(null)}
                className="font-medium underline"
              >
                {t('Dismiss')}
              </button>
            </div>
          </div>
        )}

        {/* Errors */}
        {errorBanner && !suppressNoKeyError && (
          <div className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-900">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                <span>{errorBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                className="font-medium underline"
              >
                {t('Dismiss')}
              </button>
            </div>
          </div>
        )}

        {/* Provider warnings */}
        {!anyProviderConfigured && health && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />
              <span>
                {t('No model is configured.')}{' '}
                <a href="/settings" className="font-semibold underline">
                  {t('Add a model profile in Settings')}
                </a>
              </span>
            </div>
          </div>
        )}

        {/* Active Debate Split Workspace OR Empty Welcome Screen */}
        {!activeSession ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="max-w-xl rounded-2xl border border-slate-200 bg-white p-7 text-center shadow-sm">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#07C160]/15 text-[#07C160]">
                <Sparkles className="h-6 w-6" />
              </div>
              <h2 className="mt-4 text-xl font-bold text-slate-900">
                {t('Welcome to AgentDebate')}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                {t(
                  'Spin up a lightweight WeChat-style group discussion where AI personas debate, research live web sources, shift their stances dynamically, and synthesize a clear consensus or conflict map.'
                )}
              </p>

              <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#07C160] px-4 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-[#06ad56]"
                >
                  <Plus className="h-4 w-4" />
                  {t('Custom Debate Setup')}
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickCreateTemplate(0)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  {t('Try: Monolith vs Microservices')}
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickCreateTemplate(1)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  试用：企业 AI 开源 vs 闭源
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
            {/* Center: WeChat Group Chat */}
            <section
              className={`min-h-0 lg:col-span-7 ${
                mobilePane === 'chat' ? 'flex flex-col' : 'hidden lg:flex lg:flex-col'
              }`}
            >
              <WeChatPanel
                session={activeSession}
                isRunning={isRunning}
                isConcluding={isConcluding}
                activityText={activityText}
                streamingDraft={streamingDraft}
                onStartOrResume={handleStartOrResume}
                onPause={handlePause}
                onConclude={handleConclude}
                onSendUserMessage={handleSendUserMessage}
                onJumpToResearch={() => {
                  setDashboardTab('research');
                  setMobilePane('dashboard');
                }}
                onSessionUpdated={(session) => {
                  sessionRef.current = session;
                  setActiveSession(session);
                }}
              />
            </section>

            {/* Right: Real-time Dashboard & Outcome */}
            <aside
              className={`min-h-0 lg:col-span-5 ${
                mobilePane === 'dashboard' ? 'flex flex-col' : 'hidden lg:flex lg:flex-col'
              }`}
            >
              <DashboardPanel
                session={activeSession}
                activeTab={dashboardTab}
                onTabChange={setDashboardTab}
                isConcluding={isConcluding}
                onConclude={handleConclude}
              />
            </aside>
          </div>
        )}
      </main>

      <ScenarioModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onCreated={async (session) => {
          setActiveSession(session);
          setDashboardTab('views');
          await refreshList();
        }}
      />
    </div>
  );
}
