'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Flag,
  Send,
  Search,
  TrendingUp,
  Info,
  Loader2,
  BookOpen,
  Users,
  SlidersHorizontal,
} from 'lucide-react';
import type { AgentConfig, ChatMessage, DebateSession } from '@/lib/types';
import { AgentConfigModal } from './AgentConfigModal';
import { useI18n } from './I18nProvider';
import { ScenarioConfigModal } from './ScenarioConfigModal';

interface StreamingDraft {
  messageId: string;
  agent: AgentConfig;
  content: string;
}

interface WeChatPanelProps {
  session: DebateSession;
  isRunning: boolean;
  isConcluding: boolean;
  activityText: string | null;
  streamingDraft: StreamingDraft | null;
  onStartOrResume: () => void;
  onPause: () => void;
  onConclude: () => void;
  onSendUserMessage: (content: string) => Promise<void>;
  onJumpToResearch: () => void;
  onSessionUpdated: (session: DebateSession) => void;
}

/**
 * Builds the @mention matcher from the actual participant names, so the
 * highlight matches exactly what the server routes on and never swallows the
 * words that happen to follow a name.
 */
function buildMentionRegex(agents: AgentConfig[]): RegExp | null {
  const names = new Set<string>();
  for (const agent of agents) {
    const full = agent.name.trim();
    if (!full) continue;
    names.add(full);
    const firstWord = full.split(/\s+/)[0];
    if (firstWord) names.add(firstWord);
  }
  if (names.size === 0) return null;

  const alternatives = [...names]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

  // The lookbehind keeps e-mail addresses such as a@b.com from being highlighted.
  return new RegExp(`(?<![\\w.@-])@(?:${alternatives.join('|')})(?![\\w-])`, 'gi');
}

function renderRichText(text: string, mentionRe: RegExp | null): React.ReactNode[] {
  // Markdown links [label](url) are rendered as real links (http/https only,
  // so no XSS), @mentions as highlighted spans.
  const parts: React.ReactNode[] = [];
  const linkRe = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;

  const pushMentions = (segment: string, keyPrefix: string) => {
    if (!mentionRe) {
      if (segment) parts.push(segment);
      return;
    }

    mentionRe.lastIndex = 0;
    let last = 0;
    let mention: RegExpExecArray | null;
    while ((mention = mentionRe.exec(segment)) !== null) {
      if (mention.index > last) parts.push(segment.slice(last, mention.index));
      parts.push(
        <span key={`${keyPrefix}-m${mention.index}`} className="font-semibold text-emerald-700">
          {mention[0]}
        </span>
      );
      last = mentionRe.lastIndex;
    }
    if (last < segment.length) parts.push(segment.slice(last));
  };

  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(text)) !== null) {
    if (match.index > cursor) pushMentions(text.slice(cursor, match.index), `s${cursor}`);
    parts.push(
      <a
        key={`s${match.index}-link`}
        href={match[2]}
        target="_blank"
        rel="noopener noreferrer"
        className="mx-0.5 inline-flex items-center gap-0.5 font-medium text-sky-700 underline decoration-sky-400/70 underline-offset-2 hover:text-sky-900"
      >
        {match[1]}
      </a>
    );
    cursor = linkRe.lastIndex;
  }

  if (cursor < text.length) pushMentions(text.slice(cursor), `s${cursor}`);
  return parts;
}

export function WeChatPanel({
  session,
  isRunning,
  isConcluding,
  activityText,
  streamingDraft,
  onStartOrResume,
  onPause,
  onConclude,
  onSendUserMessage,
  onJumpToResearch,
  onSessionUpdated,
}: WeChatPanelProps) {
  const { t } = useI18n();
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [showBrief, setShowBrief] = useState(false);
  const [showAgents, setShowAgents] = useState(false);
  const [showSetup, setShowSetup] = useState<'edit' | 'continue' | null>(null);
  const [stickToBottom, setStickToBottom] = useState(true);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const mentionRe = useMemo(() => buildMentionRegex(session.agents), [session.agents]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setStickToBottom(distance < 80);
  };

  // Switching sessions always starts pinned to the newest message.
  useEffect(() => {
    setStickToBottom(true);
  }, [session.id]);

  useEffect(() => {
    if (stickToBottom) {
      feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [session.messages.length, streamingDraft?.content, activityText, stickToBottom]);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setInput('');
    try {
      await onSendUserMessage(trimmed);
    } finally {
      setSending(false);
    }
  };

  const insertMention = (name: string) => {
    setInput((prev) => (prev ? `${prev.trimEnd()} @${name} ` : `@${name} `));
  };

  const statusBadge = (() => {
    if (isRunning) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-600" />
          {t('Live')}
        </span>
      );
    }
    if (session.status === 'completed') {
      return (
        <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700">
          {t('Completed')}
        </span>
      );
    }
    if (session.status === 'paused') {
      return (
        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
          {t('Paused')}
        </span>
      );
    }
    return (
      <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-700">
        {t('Ready')}
      </span>
    );
  })();

  return (
    <div className="flex h-full flex-col bg-[#EDEDED]">
      {/* Top WeChat Header */}
      <div className="border-b border-slate-300/70 bg-[#F5F5F5] px-4 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-sm font-semibold text-slate-900">
                {session.title} ({session.agents.length + 1})
              </h1>
              {statusBadge}
              <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                {t('Turn {current}/{max}', {
                  current: session.currentTurn,
                  max: session.scenario.maxTurns,
                })}
              </span>
            </div>
            <p className="mt-0.5 truncate text-xs text-slate-500">{session.scenario.topic}</p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowBrief((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                showBrief
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
              title={t('Toggle Scenario Brief')}
            >
              <Info className="h-3.5 w-3.5" />
              {t('Brief')}
            </button>

            <button
              type="button"
              onClick={() => setShowSetup('edit')}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                showSetup === 'edit'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
              title={t('View and edit the topic, goal and turn settings')}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {t('Setup')}
            </button>

            <button
              type="button"
              onClick={() => setShowAgents(true)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                showAgents
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
              title={t('View and edit the agents of this discussion')}
            >
              <Users className="h-3.5 w-3.5" />
              {t('Agents')}
            </button>

            {isRunning ? (
              <button
                type="button"
                onClick={onPause}
                className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-amber-600"
              >
                <Pause className="h-3.5 w-3.5" />
                {t('Pause')}
              </button>
            ) : (
              <button
                type="button"
                onClick={
                  session.currentTurn > 0 && session.status === 'completed'
                    ? () => setShowSetup('continue')
                    : onStartOrResume
                }
                disabled={isConcluding}
                className="inline-flex items-center gap-1 rounded-lg bg-[#07C160] px-3 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-[#06ad56] disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                {session.currentTurn === 0
                  ? t('Start Debate')
                  : session.status === 'completed'
                    ? t('Continue discussion')
                    : t('Resume')}
              </button>
            )}

            <button
              type="button"
              onClick={onConclude}
              disabled={isConcluding || session.messages.length <= 1}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-2xs transition hover:bg-slate-50 disabled:opacity-40"
              title={t('Stop and synthesize final consensus or conflict summary')}
            >
              {isConcluding ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Flag className="h-3.5 w-3.5 text-indigo-600" />
              )}
              {t('Conclude')}
            </button>
          </div>
        </div>

        {/* Collapsible Scenario Brief */}
        {showBrief && (
          <div className="mt-2.5 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700 shadow-2xs">
            <div>
              <span className="font-semibold text-slate-900">{t('Topic: ')}</span>
              {session.scenario.topic}
            </div>
            <div className="mt-1">
              <span className="font-semibold text-slate-900">{t('Goal: ')}</span>
              {session.scenario.goal}
            </div>
            {session.scenario.background && (
              <div className="mt-1 text-slate-600">
                <span className="font-semibold text-slate-900">{t('Background: ')}</span>
                {session.scenario.background}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Chat Message Stream */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 space-y-3.5 overflow-y-auto px-4 py-4"
      >
        {session.messages.map((msg: ChatMessage) => {
          if (msg.senderType === 'system') {
            const isResearch = msg.systemKind === 'research';
            const isShift = msg.systemKind === 'stance_shift';
            const pillClass = `inline-flex max-w-[85%] items-center gap-1.5 rounded-full px-3 py-1 text-[11px] ${
              isResearch
                ? 'cursor-pointer bg-sky-100/90 text-sky-800 hover:bg-sky-200/80'
                : isShift
                  ? 'bg-amber-100/90 text-amber-900'
                  : 'bg-black/8 text-slate-600'
            }`;
            const pillBody = (
              <>
                {isResearch && <Search className="h-3 w-3 shrink-0" />}
                {isShift && <TrendingUp className="h-3 w-3 shrink-0" />}
                <span className="text-left leading-snug">{msg.content}</span>
              </>
            );

            return (
              <div key={msg.id} className="flex justify-center">
                {isResearch ? (
                  <button type="button" onClick={onJumpToResearch} className={pillClass}>
                    {pillBody}
                  </button>
                ) : (
                  <span className={pillClass}>{pillBody}</span>
                )}
              </div>
            );
          }

          if (msg.senderType === 'user') {
            return (
              <div key={msg.id} className="flex items-start justify-end gap-2.5">
                <div className="flex max-w-[78%] flex-col items-end">
                  <div className="mb-1 flex items-center gap-1.5 text-[11px] text-slate-500">
                    <span>{t('You (Participant)')}</span>
                  </div>
                  <div className="relative rounded-xl rounded-tr-xs bg-[#95EC69] px-3.5 py-2.5 text-[13.5px] leading-relaxed text-slate-900 shadow-2xs">
                    <div className="whitespace-pre-wrap">
                      {renderRichText(msg.content, mentionRe)}
                    </div>
                  </div>
                </div>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-emerald-700 text-base text-white shadow-2xs">
                  👤
                </div>
              </div>
            );
          }

          // Agent Bubble (Left-aligned)
          const score = msg.stanceSnapshot?.score;
          return (
            <div key={msg.id} className="flex items-start gap-2.5">
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-black/5 text-lg shadow-2xs"
                style={{ backgroundColor: `${msg.color || '#07C160'}18` }}
              >
                {msg.avatar || '🤖'}
              </div>
              <div className="min-w-0 max-w-[80%]">
                <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="font-semibold text-slate-700">{msg.senderName}</span>
                  {msg.senderRole && <span className="text-slate-500">· {msg.senderRole}</span>}
                  {typeof score === 'number' && (
                    <span
                      className={`rounded px-1.5 py-0.2 font-mono text-[10px] font-semibold ${
                        score > 15
                          ? 'bg-emerald-100 text-emerald-700'
                          : score < -15
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      {score > 0 ? `+${score}` : score}
                    </span>
                  )}
                  {msg.researchIds && msg.researchIds.length > 0 && (
                    <button
                      type="button"
                      onClick={onJumpToResearch}
                      className="inline-flex items-center gap-0.5 rounded bg-sky-50 px-1.5 py-0.2 text-[10px] font-medium text-sky-700 hover:bg-sky-100"
                    >
                      <BookOpen className="h-2.5 w-2.5" />
                      {t('Cited data')}
                    </button>
                  )}
                </div>

                <div className="rounded-xl rounded-tl-xs border border-slate-200/80 bg-white px-3.5 py-2.5 text-[13.5px] leading-relaxed text-slate-900 shadow-2xs">
                  <div className="whitespace-pre-wrap">
                    {renderRichText(msg.content, mentionRe)}
                  </div>
                </div>
              </div>
            </div>
          );
        })}

        {/* Live Streaming Agent Bubble */}
        {streamingDraft && (
          <div className="flex items-start gap-2.5">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-black/5 text-lg shadow-2xs"
              style={{ backgroundColor: `${streamingDraft.agent.color}18` }}
            >
              {streamingDraft.agent.avatar}
            </div>
            <div className="min-w-0 max-w-[80%]">
              <div className="mb-1 flex items-center gap-1.5 text-[11px]">
                <span className="font-semibold text-slate-700">{streamingDraft.agent.name}</span>
                <span className="text-slate-500">· {streamingDraft.agent.role}</span>
                <span className="text-emerald-600">{t('typing…')}</span>
              </div>
              <div className="rounded-xl rounded-tl-xs border border-emerald-200 bg-white px-3.5 py-2.5 text-[13.5px] leading-relaxed text-slate-900 shadow-2xs">
                <div className="whitespace-pre-wrap">
                  {streamingDraft.content
                    ? renderRichText(streamingDraft.content, mentionRe)
                    : '…'}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Live Activity Pill */}
        {activityText && !streamingDraft && (
          <div className="flex justify-center">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-white/85 px-3 py-1 text-[11px] font-medium text-slate-600 shadow-2xs">
              <Loader2 className="h-3 w-3 animate-spin text-emerald-600" />
              <span>{activityText}</span>
            </div>
          </div>
        )}

        <div ref={feedEndRef} />
      </div>

      {/* Bottom WeChat Input Bar */}
      <div className="border-t border-slate-300/70 bg-[#F5F5F5] px-3 py-2.5">
        {/* Quick @mention chips */}
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-400">{t('Mention:')}</span>
          {session.agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              onClick={() => insertMention(agent.name)}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700 transition hover:border-emerald-400 hover:text-emerald-700"
            >
              <span>{agent.avatar}</span>
              <span>@{agent.name}</span>
            </button>
          ))}
        </div>

        <form onSubmit={handleSend} className="flex items-end gap-2">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={t(
              'Interject in the group chat (use @Name to direct the next speaker)...'
            )}
            className="flex-1 resize-none rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!input.trim() || sending}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#07C160] px-4 text-xs font-semibold text-white shadow-2xs transition hover:bg-[#06ad56] disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
            {t('Send')}
          </button>
        </form>
      </div>

      <AgentConfigModal
        open={showAgents}
        session={session}
        onClose={() => setShowAgents(false)}
        onSaved={onSessionUpdated}
      />

      <ScenarioConfigModal
        open={showSetup !== null}
        mode={showSetup === 'continue' ? 'continue' : 'edit'}
        session={session}
        onClose={() => setShowSetup(null)}
        onSaved={onSessionUpdated}
        onContinue={onStartOrResume}
      />
    </div>
  );
}
