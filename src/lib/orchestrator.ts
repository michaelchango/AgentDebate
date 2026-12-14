import crypto from 'node:crypto';
import { extractMessageContent } from './stance';
import { translate, type Locale } from './i18n';
import {
  estimateTokens,
  generateJson,
  generateText,
  getAuxModelConfig,
  resolveModelLimits,
  type LLMMessage,
} from './llm';
import { normalizeOutcome } from './outcome';
import { fetchUrlContent, loadScenarioUrls, webSearch } from './research';
import { loadMaterialTexts, type MaterialText } from './materials';
import { getDebate, updateDebate } from './storage';
import {
  clampScore,
  computeStanceSpread,
  computeStreamSafeEnd,
  extractMentions,
  getLatestStanceMap,
  parseAgentStreamOutput,
} from './stance';
import type {
  AgentConfig,
  AgentModelConfig,
  ChatMessage,
  DebateOutcome,
  DebateSession,
  ResearchEvent,
  ResearchResult,
  SSEEvent,
  StancePoint,
} from './types';

// Re-exported for backwards compatibility with existing imports and tests.
export {
  clampScore,
  computeStanceSpread,
  computeStreamSafeEnd,
  extractMentions,
  getLatestStanceMap,
  parseAgentStreamOutput,
} from './stance';

interface ActiveRun {
  abortController: AbortController;
  paused: boolean;
  listeners: Set<(event: SSEEvent) => void>;
  /** True while the connection that started the run is still attached. */
  primaryConnected: boolean;
  orphanTimer: ReturnType<typeof setTimeout> | null;
}

const globalForRuns = globalThis as unknown as {
  __agentDebateActiveRuns?: Map<string, ActiveRun>;
};

const activeRuns =
  globalForRuns.__agentDebateActiveRuns ??
  (globalForRuns.__agentDebateActiveRuns = new Map<string, ActiveRun>());

/**
 * How long a run keeps going after its last client disconnects. Long enough for
 * a page reload to re-attach, short enough that closing the tab still stops the
 * spend instead of leaving a debate running unattended.
 */
const ORPHAN_GRACE_MS = 20_000;

/**
 * The turn budget a discussion runs with. There is no ceiling: a discussion
 * can be continued as often as the participant wants, and each continuation
 * adds the same budget again.
 */
const DEFAULT_TURN_BUDGET = 40;

/** Turns a finished discussion gets when the participant continues it. */
const CONTINUE_TURNS = DEFAULT_TURN_BUDGET;

/**
 * Shown when a participant asks a question after the turn budget is already
 * spent: the question is kept, but no further agent turn can be scheduled.
 */

function clearOrphanTimer(run: ActiveRun): void {
  if (run.orphanTimer) {
    clearTimeout(run.orphanTimer);
    run.orphanTimer = null;
  }
}

/** Thrown when the underlying session disappears while a debate is running. */
class SessionDeletedError extends Error {
  constructor() {
    super('Debate session was deleted');
    this.name = 'SessionDeletedError';
  }
}

export function isDebateRunning(sessionId: string): boolean {
  return activeRuns.has(sessionId);
}

/**
 * Attaches an extra listener to an in-flight run so a refreshed or additional
 * browser tab can keep watching the same debate. Returns an unsubscribe
 * function, or null when no run is currently active.
 */
export function subscribeToRun(
  sessionId: string,
  listener: (event: SSEEvent) => void
): (() => void) | null {
  const run = activeRuns.get(sessionId);
  if (!run) return null;
  run.listeners.add(listener);
  clearOrphanTimer(run);
  return () => {
    run.listeners.delete(listener);
  };
}

/**
 * Schedules a pause once no client is watching any more. A reload reconnects
 * within the grace window (subscribeToRun cancels the timer), so the debate
 * survives it; closing the tab pauses it.
 */
export function markRunClientDisconnected(sessionId: string, wasPrimary: boolean): void {
  const run = activeRuns.get(sessionId);
  if (!run) return;
  if (wasPrimary) run.primaryConnected = false;

  if (run.primaryConnected || run.listeners.size > 0) return;
  if (run.orphanTimer) return;

  const timer = setTimeout(() => {
    run.orphanTimer = null;
    if (activeRuns.get(sessionId) !== run) return;
    if (run.primaryConnected || run.listeners.size > 0) return;
    run.paused = true;
    run.abortController.abort();
  }, ORPHAN_GRACE_MS);

  // Never keep the process alive just to wait out the grace period.
  (timer as unknown as { unref?: () => void }).unref?.();
  run.orphanTimer = timer;
}

export function pauseDebateRun(sessionId: string): boolean {
  const run = activeRuns.get(sessionId);
  if (!run) return false;
  run.paused = true;
  clearOrphanTimer(run);
  run.abortController.abort();
  return true;
}

/**
 * Resolves once no run is active for the given session (or the timeout
 * elapses). Lets callers wait for a paused debate to actually settle before
 * reading the final transcript.
 */
export async function waitForDebateIdle(
  sessionId: string,
  timeoutMs = 5000
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (activeRuns.has(sessionId) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !activeRuns.has(sessionId);
}

interface LLMCallSpec {
  messages: LLMMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

interface LLMFallbackCandidate {
  label: string;
  modelConfig?: AgentModelConfig;
}

/**
 * Tries each candidate model configuration in order and reports every failure
 * instead of swallowing it. A silently broken auxiliary model must never look
 * like a healthy debate.
 */
async function generateJsonWithFallback<T>(
  spec: LLMCallSpec,
  candidates: LLMFallbackCandidate[],
  locale: Locale = 'en'
): Promise<{ data: T | null; failures: string[] }> {
  const failures: string[] = [];

  for (const candidate of candidates) {
    try {
      const data = await generateJson<T>({
        ...spec,
        modelConfig: candidate.modelConfig,
        locale,
      });
      return { data, failures };
    } catch (err) {
      const message = (err as Error)?.message || translate(locale, 'unknown error');
      failures.push(
        translate(locale, '{label} call failed — {message}', {
          label: translate(locale, candidate.label),
          message: message.slice(0, 160),
        })
      );
    }
  }

  return { data: null, failures };
}

function getLanguageInstruction(session: DebateSession): string {
  if (session.scenario.language === 'zh') {
    return 'Respond strictly in Simplified Chinese (简体中文).';
  }
  if (session.scenario.language === 'en') {
    return 'Respond in clear, natural English.';
  }
  const hasCjk = /[\u4e00-\u9fff]/.test(session.scenario.topic + session.scenario.goal);
  return hasCjk
    ? 'Match the topic language (Simplified Chinese / 简体中文).'
    : 'Match the topic language (English).';
}

/**
 * Renders the tail of the transcript, dropping the oldest messages once the
 * character or token budget is exhausted so a long debate cannot overflow the
 * context window. The caller is told how much was left out.
 */
function formatRecentTranscript(
  session: DebateSession,
  limit = 10,
  maxChars = 12_000,
  maxTokens?: number
): string {
  const recent = session.messages.slice(-limit);
  if (recent.length === 0) return '(No messages yet. This is the opening turn.)';

  const lines: string[] = [];
  let used = 0;
  let usedTokens = 0;

  for (let i = recent.length - 1; i >= 0; i--) {
    const m = recent[i];
    const line =
      m.senderType === 'system'
        ? `[System · Turn ${m.turn}] ${m.content}`
        : `[Turn ${m.turn} · ${m.senderName} (${
            m.senderType === 'user' ? 'Human Participant' : m.senderRole || 'Agent'
          })]: ${m.content}`;

    const lineTokens = maxTokens === undefined ? 0 : estimateTokens(line);
    if (maxTokens !== undefined && usedTokens + lineTokens > maxTokens) {
      if (lines.length === 0) {
        // The newest message alone can be bigger than the whole budget of the
        // transcript. Sending it anyway would push the request past the
        // context window, so it is cut to what still fits.
        const fitted = truncateToTokens(line, maxTokens);
        if (fitted) {
          lines.push(fitted);
        }
      }
      break;
    }
    if (lines.length > 0 && used + line.length > maxChars) break;
    lines.push(line);
    used += line.length;
    usedTokens += lineTokens;
  }

  lines.reverse();
  const omitted = recent.length - lines.length;
  const prefix =
    omitted > 0 ? `(…${omitted} earlier message(s) omitted to fit the context window…)\n` : '';
  return prefix + lines.join('\n');
}

/**
 * Cuts a line down to the token budget that is left, so that a single
 * oversized message cannot push the request past the context window.
 */
function truncateToTokens(line: string, maxTokens: number): string {
  if (maxTokens <= 0) return '';
  if (estimateTokens(line) <= maxTokens) return line;

  let used = 0;
  let cut = 0;
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i);
    const cost =
      (code >= 0x3000 && code <= 0x9fff) || (code >= 0xff00 && code <= 0xffef) ? 1.5 : 0.25;
    if (used + cost > maxTokens) break;
    used += cost;
    cut = i + 1;
  }
  return cut > 0 ? `${line.slice(0, cut)}…` : '';
}

/**
 * Token budget left for the transcript once the fixed part of the prompt and
 * the output reserve are taken out of the model's context length. Returns
 * undefined when the profile does not declare a context length, so the fixed
 * character cap keeps applying.
 */
function transcriptTokenBudget(
  modelConfig: AgentModelConfig | undefined,
  fixedPrompt: string,
  reservedOutput: number
): number | undefined {
  const { contextWindow, maxOutputTokens } = resolveModelLimits(modelConfig);
  if (!contextWindow) return undefined;
  // The budget the request really carries is the profile's own, when it sets
  // one: the per-call default is only the fallback. Reserving the smaller of
  // the two would let the prompt overflow the context window.
  const reserve = maxOutputTokens ?? reservedOutput;
  // A floor here would push the request past the context window, so an
  // exhausted budget really means "no transcript at all".
  return Math.max(0, contextWindow - reserve - estimateTokens(fixedPrompt) - 200);
}

/**
 * The documents the participant uploaded, rendered for the prompt. They are the
 * source material of the discussion, so they stand between the background and
 * the chat history.
 */
function formatMaterialsBlock(materials: MaterialText[], locale: Locale): string {
  if (materials.length === 0) return '';
  const parts = materials.map((material) => `--- ${material.name} ---\n${material.text}`);
  return `\n${translate(
    locale,
    'Uploaded material (the source documents of this discussion):'
  )}\n${parts.join('\n\n')}\n`;
}

/**
 * The participant's steering note. It tells the panel what to dig into, so a
 * discussion can be pulled back on course without starting over.
 */
function formatFocus(session: DebateSession, locale: Locale): string {
  const focus = session.scenario.focus?.trim();
  if (!focus) return '';
  return `\n${translate(
    locale,
    'The participant asked the group to focus on: {focus}',
    { focus }
  )}\n`;
}

function formatBackgroundContext(session: DebateSession): string {
  const parts: string[] = [];
  if (session.scenario.background.trim()) {
    parts.push(`Background:\n${session.scenario.background.trim()}`);
  }
  if (session.fetchedBackgroundContext && session.fetchedBackgroundContext.length > 0) {
    parts.push(
      'Reference Documents:\n' +
        session.fetchedBackgroundContext
          .map((d) => `- ${d.title} (${d.url}): ${d.content.slice(0, 900)}`)
          .join('\n')
    );
  }
  return parts.join('\n\n') || 'No additional background provided.';
}

interface SpeakerSelection {
  nextAgent: AgentConfig;
  shouldConclude: boolean;
  concludeReason?: string;
  moderatorNote: string;
  warning?: string;
}

async function selectNextSpeaker(
  session: DebateSession,
  signal: AbortSignal,
  locale: Locale = 'en'
): Promise<SpeakerSelection> {
  const agents = session.agents;
  const lastAgentMsg = [...session.messages].reverse().find((m) => m.senderType === 'agent');
  const latestMsg = session.messages[session.messages.length - 1];

  // Respect direct @mention in the latest message if not the exact same speaker twice.
  // Checked before the opening turn so a participant can already steer who opens.
  if (latestMsg && latestMsg.mentions && latestMsg.mentions.length > 0) {
    const candidateId = latestMsg.mentions.find((id) => id !== lastAgentMsg?.senderId);
    const mentionedAgent = agents.find((a) => a.id === candidateId);
    if (mentionedAgent) {
      return {
        nextAgent: mentionedAgent,
        shouldConclude: false,
        moderatorNote: `${mentionedAgent.name} was @mentioned by ${latestMsg.senderName}`,
      };
    }
  }

  // Opening turn: pick first agent immediately without wasting an extra LLM call
  if (session.currentTurn === 0) {
    return {
      nextAgent: agents[0],
      shouldConclude: false,
      moderatorNote: `Opening statement by ${agents[0].name}`,
    };
  }

  const latestStances = getLatestStanceMap(session);
  const spreadInfo = computeStanceSpread(session);
  const eligibleAgents =
    agents.length > 1 ? agents.filter((a) => a.id !== lastAgentMsg?.senderId) : agents;

  const auxConfig = getAuxModelConfig();
  const moderatorSystem = `You are the neutral Moderator of a group debate. ${getLanguageInstruction(session)}
Return ONLY valid JSON with keys:
- "shouldConclude": boolean (true ONLY if at least 4 turns have passed AND either all agents converged within ~${session.scenario.consensusThreshold} stance points with shared agreement, OR the group is clearly deadlocked repeating the same points)
- "concludeReason": string (brief reason if shouldConclude is true)
- "nextAgentId": string (must be one of the eligible agent IDs)
- "moderatorNote": string (short 1-line reason for choosing this speaker or concluding)`;
  const moderatorUser = `Topic: ${session.scenario.topic}
Goal: ${session.scenario.goal}
${formatFocus(session, locale)}
Turn: ${session.currentTurn} / ${session.scenario.maxTurns}
Current Stance Spread: ${spreadInfo.spread} points (threshold: ${session.scenario.consensusThreshold})

Agents:
${agents
  .map(
    (a) =>
      `- id="${a.id}", name="${a.name}", role="${a.role}", currentScore=${latestStances[a.id].score}, thesis="${latestStances[a.id].thesis}"`
  )
  .join('\n')}

Eligible next speaker IDs (excluding immediate previous speaker): ${eligibleAgents
    .map((a) => `${a.id} (${a.name})`)
    .join(', ')}

Recent chat:
`;

  const spec: LLMCallSpec = {
    signal,
    temperature: 0.2,
    maxTokens: 280,
    messages: [
      { role: 'system', content: moderatorSystem },
      {
        role: 'user',
        content:
          moderatorUser +
          formatRecentTranscript(
            session,
            8,
            12_000,
            transcriptTokenBudget(auxConfig, moderatorSystem + moderatorUser, 280)
          ),
      },
    ],
  };

  const candidates: LLMFallbackCandidate[] = auxConfig
    ? [
        { label: 'aux model', modelConfig: auxConfig },
        { label: 'default model' },
      ]
    : [{ label: 'default model' }];

  const { data: decision, failures } = await generateJsonWithFallback<{
    shouldConclude?: boolean;
    concludeReason?: string;
    nextAgentId?: string;
    moderatorNote?: string;
  }>(spec, candidates, locale);

  if (!decision) {
    // Deterministic round-robin fallback, but never silently: the user is told
    // that the AI moderator is unavailable.
    const fallback = eligibleAgents[session.currentTurn % eligibleAgents.length];
    return {
      nextAgent: fallback,
      shouldConclude: false,
      moderatorNote: `Next speaker: ${fallback.name}`,
      warning: translate(
        locale,
        'AI moderator unavailable ({failures}). Falling back to automatic turn rotation.',
        { failures: failures.join('; ') }
      ),
    };
  }

  const canConclude = session.currentTurn >= Math.min(4, session.scenario.maxTurns);
  if (decision.shouldConclude && canConclude) {
    return {
      nextAgent: eligibleAgents[0],
      shouldConclude: true,
      concludeReason:
        decision.concludeReason ||
        translate(locale, 'Moderator determined discussion has reached a conclusion.'),
      moderatorNote: decision.moderatorNote || 'Concluding discussion.',
    };
  }

  const picked =
    eligibleAgents.find((a) => a.id === decision.nextAgentId) ||
    eligibleAgents[session.currentTurn % eligibleAgents.length];

  return {
    nextAgent: picked,
    shouldConclude: false,
    moderatorNote: decision.moderatorNote || `Next speaker: ${picked.name}`,
  };
}

interface ResearchPlan {
  tool: 'none' | 'web_search' | 'fetch_url';
  queryOrUrl: string;
  warning?: string;
}

async function planAgentResearch(
  session: DebateSession,
  agent: AgentConfig,
  latestStance: StancePoint,
  signal: AbortSignal,
  locale: Locale = 'en'
): Promise<ResearchPlan> {
  const auxConfig = getAuxModelConfig();
  const planSystem = `You are ${agent.name} (${agent.role}). Decide quickly if you need to look up external facts/data before replying in the group chat.
Return ONLY JSON: {"tool": "none" | "web_search" | "fetch_url", "queryOrUrl": "..."}.
Use "web_search" when citing real-world benchmarks, stats, laws, pricing, or recent events would strengthen or test an argument. Use "fetch_url" only for a specific URL mentioned in chat or background. Otherwise return "none".`;
  const planUser = `Topic: ${session.scenario.topic}
Your current stance (${latestStance.score}/100): ${latestStance.thesis}
Already researched in this session: ${
    session.researchLog.slice(-5).map((r) => r.queryOrUrl).join(' | ') || 'None'
  }
Recent chat:
`;

  const spec: LLMCallSpec = {
    signal,
    temperature: 0.2,
    maxTokens: 160,
    messages: [
      { role: 'system', content: planSystem },
      {
        role: 'user',
        content:
          planUser +
          formatRecentTranscript(
            session,
            5,
            12_000,
            transcriptTokenBudget(auxConfig || agent.modelConfig, planSystem + planUser, 160)
          ),
      },
    ],
  };

  const candidates: LLMFallbackCandidate[] = [];
  if (auxConfig) candidates.push({ label: 'aux model', modelConfig: auxConfig });
  if (agent.modelConfig) candidates.push({ label: 'agent model', modelConfig: agent.modelConfig });
  candidates.push({ label: 'default model' });

  const { data: plan, failures } = await generateJsonWithFallback<{
    tool?: 'none' | 'web_search' | 'fetch_url';
    queryOrUrl?: string;
  }>(spec, candidates, locale);

  if (!plan) {
    return {
      tool: 'none',
      queryOrUrl: '',
      warning: translate(
        locale,
        'Research planning unavailable ({failures}). Continuing without web search this turn.',
        { failures: failures.join('; ') }
      ),
    };
  }

  if (
    (plan.tool === 'web_search' || plan.tool === 'fetch_url') &&
    typeof plan.queryOrUrl === 'string' &&
    plan.queryOrUrl.trim()
  ) {
    return { tool: plan.tool, queryOrUrl: plan.queryOrUrl.trim() };
  }

  return { tool: 'none', queryOrUrl: '' };
}

/**
 * The moderator closes the discussion with a short statement, so the chat does
 * not simply stop without a word.
 */
export function buildClosingMessage(
  session: DebateSession,
  outcome: DebateOutcome,
  locale: Locale = 'en'
): ChatMessage {
  return {
    id: crypto.randomUUID(),
    turn: session.currentTurn,
    senderType: 'system',
    senderId: 'moderator',
    senderName: 'Moderator',
    content: translate(
      locale,
      'The discussion is closed after {turns} turns. {headline} — the full consensus and conflict map is in the Outcome panel.',
      { turns: session.currentTurn, headline: outcome.headline }
    ),
    systemKind: 'moderator',
    timestamp: new Date().toISOString(),
  };
}

/**
 * Builds a report straight from the transcript, used when the synthesis model
 * refuses or returns something unusable. A debate must never end without a
 * report, otherwise the whole discussion is thrown away.
 */
function buildTranscriptOutcome(
  session: DebateSession,
  latestStances: Record<string, StancePoint>,
  spreadInfo: { min: number; max: number; spread: number; average: number },
  locale: Locale = 'en'
): Record<string, unknown> {
  const agentSummary = session.agents
    .map((a) => {
      const latest = latestStances[a.id];
      return `- ${a.name} (${a.role}): ${a.initialStanceScore} → ${latest.score} — ${latest.thesis}`;
    })
    .join('\n');

  const cited = session.researchLog
    .flatMap((r) => r.results.map((res) => ({ res, agentName: r.agentName, query: r.queryOrUrl })))
    .filter((entry) => Boolean(entry.res.url))
    .slice(0, 5)
    .map((entry) => ({
      claim: translate(locale, '{agent} consulted "{query}"', {
        agent: entry.agentName,
        query: entry.query,
      }),
      sourceTitle: entry.res.title,
      sourceUrl: entry.res.url,
    }));

  return {
    reachedConsensus: spreadInfo.spread <= session.scenario.consensusThreshold,
    headline: translate(locale, 'Transcript summary (model synthesis unavailable)'),
    summary: translate(
      locale,
      'The synthesis model could not return a structured report for this debate, so this summary was derived directly from the transcript.\n\n{agents}',
      { agents: agentSummary }
    ),
    agreements: [],
    conflicts: [],
    keyEvidence: cited,
    nextSteps: [
      translate(locale, 'Review the group chat transcript for the full arguments and citations.'),
    ],
  };
}

export async function generateDebateOutcome(
  session: DebateSession,
  signal?: AbortSignal,
  locale: Locale = 'en'
): Promise<DebateOutcome> {
  const latestStances = getLatestStanceMap(session);
  const spreadInfo = computeStanceSpread(session);
  const autoConsensus = spreadInfo.spread <= session.scenario.consensusThreshold;

  const outcomeSystem = `You are an expert Synthesis Analyst concluding a multi-agent group debate. ${getLanguageInstruction(session)}
Analyze the group chat transcript, stance shifts, and external research.
Return ONLY valid JSON matching this exact structure:
{
  "reachedConsensus": boolean,
  "headline": "concise 1-line title of the outcome",
  "summary": "2-4 sentence executive synthesis",
  "consensusStatement": "unified decision/recommendation if reachedConsensus is true, otherwise omit or empty string",
  "agreements": ["shared point 1", "shared point 2"],
  "conflicts": [
    {
      "point": "core unresolved issue",
      "positions": [
        { "agentName": "Name", "stance": "summary of position", "evidence": "key argument or cited evidence" }
      ]
    }
  ],
  "keyEvidence": [
    { "claim": "verified finding used in debate", "sourceTitle": "Title", "sourceUrl": "https://..." }
  ],
  "nextSteps": ["concrete action 1", "concrete action 2"]
}`;
  const outcomeUser = `Topic: ${session.scenario.topic}
Goal: ${session.scenario.goal}
Final Stance Spread: ${spreadInfo.spread} points (min ${spreadInfo.min}, max ${spreadInfo.max}, consensus threshold ${session.scenario.consensusThreshold}, heuristicConsensus=${autoConsensus})

Agents Initial -> Final Stances:
${session.agents
  .map((a) => {
    const fin = latestStances[a.id];
    return `- ${a.name} (${a.role}): ${a.initialStanceScore} -> ${fin.score} | Thesis: "${fin.thesis}"`;
  })
  .join('\n')}

External Research Log:
${
  session.researchLog.length > 0
    ? session.researchLog
        .map(
          (r) =>
            `[${r.agentName} · ${r.tool}: ${r.queryOrUrl}] => ${r.results
              .map((res) => `${res.title} (${res.url}): ${res.snippet}`)
              .join(' ; ')}`
        )
        .join('\n')
    : 'No external research executed.'
}

Group Chat Transcript (most recent messages):
`;

  const synthesize = () =>
    generateJson<unknown>({
      signal,
      locale,
      temperature: 0.3,
      maxTokens: 3000,
      messages: [
        { role: 'system', content: outcomeSystem },
        {
          role: 'user',
          content:
            outcomeUser +
            formatRecentTranscript(
              session,
              200,
              24_000,
              transcriptTokenBudget(undefined, outcomeSystem + outcomeUser, 3000)
            ),
        },
      ],
    });

  let raw: unknown;
  try {
    raw = await synthesize();
  } catch (err) {
    // A pause or an explicit conclude aborted the synthesis: surface that
    // instead of writing a degraded report the user never asked for.
    if (signal?.aborted || (err as Error)?.name === 'AbortError') throw err;
    // The model refused, timed out, or returned something unusable. Fall back
    // to a report derived from the transcript instead of losing the debate.
    raw = buildTranscriptOutcome(session, latestStances, spreadInfo, locale);
  }

  return normalizeOutcome(raw, session.title);
}

interface PendingStream {
  messageId: string;
  agent: AgentConfig;
  turn: number;
  raw: string;
}

export async function runDebateLoop(
  sessionId: string,
  emitPrimary: (event: SSEEvent) => void,
  locale: Locale = 'en'
): Promise<void> {
  if (activeRuns.has(sessionId)) {
    throw new Error(translate(locale, 'Debate is already running'));
  }

  const run: ActiveRun = {
    abortController: new AbortController(),
    paused: false,
    listeners: new Set(),
    primaryConnected: true,
    orphanTimer: null,
  };
  activeRuns.set(sessionId, run);

  const emit = (event: SSEEvent) => {
    emitPrimary(event);
    for (const listener of run.listeners) {
      try {
        listener(event);
      } catch {
        // A detached listener must never break the debate loop
      }
    }
  };

  // Tracks the reply currently being streamed so an interrupted turn can still
  // persist whatever the model already produced.
  let pendingStream: PendingStream | null = null;

  // A single failed turn must not end the discussion, but two in a row mean the
  // model is unusable and further turns would only burn the budget.
  let consecutiveTurnFailures = 0;

  const persistPartialReply = async (): Promise<void> => {
    const partial = pendingStream?.raw.trim();
    if (!partial || !pendingStream) return;

    const content = extractMessageContent(partial);
    if (!content) return;

    const partialMsg: ChatMessage = {
      id: pendingStream.messageId,
      turn: pendingStream.turn,
      senderType: 'agent',
      senderId: pendingStream.agent.id,
      senderName: pendingStream.agent.name,
      senderRole: pendingStream.agent.role,
      avatar: pendingStream.agent.avatar,
      color: pendingStream.agent.color,
      content: `${content}\n\n${translate(locale, '_(reply interrupted before it finished)_')}`,
      timestamp: new Date().toISOString(),
    };

    const saved = await updateDebate(sessionId, (latest) => {
      if (!latest.messages.some((m) => m.id === partialMsg.id)) {
        latest.messages.push(partialMsg);
      }
    });

    if (saved) {
      emit({ type: 'message_created', message: partialMsg });
    }
  };

  try {
    let session = await getDebate(sessionId);
    if (!session) throw new Error(translate(locale, 'Debate session not found'));

    // A finished discussion is not the end of the story: continuing it gives
    // the panel a few more turns and a fresh report at the end.
    const continuing = session.status === 'completed';
    const extraTurns = continuing ? CONTINUE_TURNS : 0;

    // Load scenario reference URLs once if not yet fetched
    if (
      session.scenario.referenceUrls.length > 0 &&
      (!session.fetchedBackgroundContext || session.fetchedBackgroundContext.length === 0)
    ) {
      const fetched = await loadScenarioUrls(
        session.scenario.referenceUrls,
        run.abortController.signal,
        locale
      );
      // A new object, so the session that was read from storage is never
      // edited in place.
      session = { ...session, fetchedBackgroundContext: fetched };
    }

    const initialTimestamp = session.createdAt;
    const fetchedBackground = session.fetchedBackgroundContext;

    const initialized = await updateDebate(sessionId, (latest) => {
      if (latest.stanceHistory.length === 0) {
        latest.stanceHistory = latest.agents.map((a) => ({
          turn: 0,
          agentId: a.id,
          score: clampScore(a.initialStanceScore),
          delta: 0,
          thesis: a.initialThesis,
          shiftReason: 'Initial stance',
          timestamp: initialTimestamp,
        }));
      }
      if (fetchedBackground) {
        latest.fetchedBackgroundContext = fetchedBackground;
      }
      if (extraTurns > 0) {
        latest.scenario.maxTurns = latest.currentTurn + extraTurns;
      }
      latest.status = 'running';
      latest.lastError = undefined;
    });
    if (!initialized) throw new SessionDeletedError();
    session = initialized;


    emit({ type: 'session_snapshot', session });
    emit({ type: 'status_changed', status: 'running' });

    while (!run.paused && !run.abortController.signal.aborted) {
      // Re-load from disk before each turn so user interjections are picked up immediately
      const reloaded = await getDebate(sessionId);
      if (!reloaded) throw new SessionDeletedError();
      session = reloaded;

      // The discussion is over when the turn budget is used up or when the AI
      // moderator ended it early. A user interjection clears the latter.
      const moderatorEnded = session.moderatorConcluded === true;

      // A question that has not been answered yet earns one more turn, even
      // when the budget is already spent. Silently ignoring a participant is
      // worse than one extra turn. The budget is extended in storage so the
      // turn counter stays consistent for the client as well. The hard cap
      // matches the maximum a debate can be created with, so the budget can
      // never grow without bound.
      const lastMessage = session.messages[session.messages.length - 1];
      const participantAsked =
        lastMessage?.senderType === 'user' && session.currentTurn >= session.scenario.maxTurns;

      if (participantAsked) {
        // A question always earns a turn: the budget grows by one, however
        // long the discussion already is.
        const extended = await updateDebate(sessionId, (latest) => {
          latest.scenario.maxTurns = latest.currentTurn + 1;
        });
        if (!extended) throw new SessionDeletedError();
        session = extended;
      }

      if (session.currentTurn >= session.scenario.maxTurns || moderatorEnded) {
        const lastMessageAt = session.messages.length
          ? session.messages[session.messages.length - 1].timestamp
          : '';
        const outcomeIsFresh = Boolean(
          session.outcome && session.outcome.generatedAt >= lastMessageAt
        );

        if (outcomeIsFresh && session.outcome) {
          // The debate is over and the report already reflects the final
          // transcript: replay it instead of paying for an identical synthesis.
          await updateDebate(sessionId, (latest) => {
            latest.status = 'completed';
            latest.lastError = undefined;
          });
          emit({ type: 'outcome_generated', outcome: session.outcome });
          emit({ type: 'status_changed', status: 'completed' });
          return;
        }

        emit({
          type: 'moderator_thinking',
          turn: session.currentTurn,
          note: moderatorEnded
            ? translate(locale, 'The moderator already ended the discussion. Refreshing the final outcome...')
            : translate(locale, 'Reached max turns ({max}). Generating final outcome...', {
                max: session.scenario.maxTurns,
              }),
        });
        break;
      }

      const nextTurn = session.currentTurn + 1;
      const turnWarnings: string[] = [];

      emit({
        type: 'moderator_thinking',
        turn: nextTurn,
        note: translate(locale, 'Moderator is selecting next speaker...'),
      });

      const selection = await selectNextSpeaker(session, run.abortController.signal, locale);
      if (run.paused || run.abortController.signal.aborted) break;
      if (selection.warning) {
        turnWarnings.push(selection.warning);
        emit({ type: 'warning', message: selection.warning });
      }

      if (selection.shouldConclude) {
        const modMsg: ChatMessage = {
          id: crypto.randomUUID(),
          turn: session.currentTurn,
          senderType: 'system',
          senderId: 'moderator',
          senderName: 'Moderator',
          content: selection.concludeReason || selection.moderatorNote,
          systemKind: 'moderator',
          timestamp: new Date().toISOString(),
        };
        const updated = await updateDebate(sessionId, (latest) => {
          latest.messages.push(modMsg);
          latest.moderatorConcluded = true;
          latest.lastWarning = turnWarnings.length ? turnWarnings.join(' · ') : undefined;
        });
        if (!updated) throw new SessionDeletedError();
        session = updated;
        emit({ type: 'message_created', message: modMsg });
        break;
      }

      const agent = selection.nextAgent;
      const latestStances = getLatestStanceMap(session);
      const prevStance = latestStances[agent.id];

      emit({
        type: 'agent_thinking',
        turn: nextTurn,
        agentId: agent.id,
        agentName: agent.name,
      });

      // Step 1: Optional external research
      const researchPlan = await planAgentResearch(
        session,
        agent,
        prevStance,
        run.abortController.signal,
        locale
      );
      if (run.paused || run.abortController.signal.aborted) break;
      if (researchPlan.warning) {
        turnWarnings.push(researchPlan.warning);
        emit({ type: 'warning', message: researchPlan.warning });
      }

      let freshResearch: ResearchEvent | null = null;
      if (researchPlan.tool !== 'none' && researchPlan.queryOrUrl) {
        emit({
          type: 'research_started',
          turn: nextTurn,
          agentId: agent.id,
          agentName: agent.name,
          tool: researchPlan.tool,
          queryOrUrl: researchPlan.queryOrUrl,
        });

        try {
          let results: ResearchResult[];
          if (researchPlan.tool === 'fetch_url') {
            const doc = await fetchUrlContent(
              researchPlan.queryOrUrl,
              2500,
              run.abortController.signal,
              locale
            );
            results = [{ title: doc.title, url: doc.url, snippet: doc.content.slice(0, 500) }];
          } else {
            const search = await webSearch(researchPlan.queryOrUrl, 4, locale);
            results = search.results;
            if (search.degradedFrom) {
              const degradedWarning = translate(
                locale,
                'Web search fell back to {backend} after {failures}.',
                { backend: search.backend, failures: search.degradedFrom }
              );
              turnWarnings.push(degradedWarning);
              emit({ type: 'warning', message: degradedWarning });
            }
          }

          const researchEvent: ResearchEvent = {
            id: crypto.randomUUID(),
            turn: nextTurn,
            agentId: agent.id,
            agentName: agent.name,
            tool: researchPlan.tool,
            queryOrUrl: researchPlan.queryOrUrl,
            results,
            timestamp: new Date().toISOString(),
          };
          freshResearch = researchEvent;

          const sysResearchMsg: ChatMessage = {
            id: crypto.randomUUID(),
            turn: nextTurn,
            senderType: 'system',
            senderId: 'research',
            senderName: agent.name,
            content:
              researchPlan.tool === 'fetch_url'
                ? translate(locale, '{name} read {url} ({count} source)', {
                    name: agent.name,
                    url: researchPlan.queryOrUrl,
                    count: results.length,
                  })
                : translate(locale, '{name} searched "{query}" ({count} results)', {
                    name: agent.name,
                    query: researchPlan.queryOrUrl,
                    count: results.length,
                  }),
            researchIds: [researchEvent.id],
            systemKind: 'research',
            timestamp: new Date().toISOString(),
          };

          const updated = await updateDebate(sessionId, (latest) => {
            latest.researchLog.push(researchEvent);
            latest.messages.push(sysResearchMsg);
          });
          if (!updated) throw new SessionDeletedError();
          session = updated;

          emit({ type: 'research_completed', event: researchEvent });
          emit({ type: 'message_created', message: sysResearchMsg });
        } catch (err) {
          if (err instanceof SessionDeletedError) throw err;
          // A pause is not a research failure — let the loop wind down quietly.
          if (run.paused || run.abortController.signal.aborted) throw err;
          // Continue the debate turn even if external research fails, but say so.
          const failureWarning = translate(
            locale,
            'External research failed for "{query}" — {error}',
            {
              query: researchPlan.queryOrUrl,
              error:
                (err as Error).message?.slice(0, 140) ?? translate(locale, 'unknown error'),
            }
          );
          turnWarnings.push(failureWarning);
          emit({ type: 'warning', message: failureWarning });
        }
      }

      if (run.paused || run.abortController.signal.aborted) break;

      // Step 2: Stream WeChat-style reply + structured stance block at the end
      const streamMsgId = crypto.randomUUID();
      let streamedRaw = '';
      let emittedLength = 0;
      pendingStream = { messageId: streamMsgId, agent, turn: nextTurn, raw: '' };

      const otherParticipants = session.agents
        .filter((a) => a.id !== agent.id)
        .map((a) => `${a.name} (${a.role}, stance=${latestStances[a.id].score})`)
        .join('; ');

      const researchContext = freshResearch
        ? `\nNew Research You Just Retrieved:\n${freshResearch.results
            .map((r) => `- [${r.title}](${r.url}): ${r.snippet}`)
            .join('\n')}`
        : '';

      const agentSystem = `You are ${agent.name}, ${agent.role}, participating in a lively WeChat-style group debate.
Persona: ${agent.persona}
${getLanguageInstruction(session)}

Rules:
1. Write a sharp, natural, conversational group-chat message (2-5 sentences). Address peers with @Name when responding to their points.
2. Directly engage with new arguments, human participant comments, or evidence. If external evidence or a strong counterargument warrants updating your view, genuinely shift your stance score!
3. If citing research, include concise markdown links like [Source Title](https://...).
4. Do NOT output JSON inside the main message.
5. After your message, on a new line at the VERY END, append your updated stance metadata in this exact format:
<<<STANCE>>>{"score": <integer -100 to 100>, "thesis": "<1 concise sentence of your current view>", "shiftReason": "<short reason why your score changed or held steady>"}<<<END_STANCE>>>`;
      // The uploaded material belongs to the discussion: the agents read it
      // before they argue. The text is cached in memory, so a long upload is
      // only read once.
      const materialBlock = formatMaterialsBlock(
        await loadMaterialTexts(sessionId, session.scenario.materials),
        locale
      );

      const agentUser = `Topic: ${session.scenario.topic}
Goal: ${session.scenario.goal}
${formatBackgroundContext(session)}
${formatFocus(session, locale)}

Other participants: ${otherParticipants}
Your previous stance: score=${prevStance.score}, thesis="${prevStance.thesis}"
Moderator note: ${selection.moderatorNote}
${researchContext}

Recent Group Chat:
`;

      let rawOutput: string;
      try {
        rawOutput = await generateText({
          modelConfig: agent.modelConfig,
          signal: run.abortController.signal,
          locale,
          temperature: 0.7,
          maxTokens: 900,
          messages: [
            { role: 'system', content: agentSystem },
            {
              role: 'user',
              content:
                agentUser +
                materialBlock +
                formatRecentTranscript(
                  session,
                  10,
                  12_000,
                  transcriptTokenBudget(
                    agent.modelConfig,
                    agentSystem + agentUser + materialBlock,
                    900
                  )
                ),
            },
          ],
          onDelta: (delta) => {
            streamedRaw += delta;
            if (pendingStream) pendingStream.raw = streamedRaw;
            const safeEnd = computeStreamSafeEnd(streamedRaw);
            if (safeEnd > emittedLength) {
              const chunk = streamedRaw.slice(emittedLength, safeEnd);
              emittedLength = safeEnd;
              emit({
                type: 'message_delta',
                messageId: streamMsgId,
                agentId: agent.id,
                delta: chunk,
              });
            }
          },
        });
      } catch (err) {
        // A pause or a deleted session is not a failed turn: the outer handler
        // winds the debate down.
        if (
          err instanceof SessionDeletedError ||
          run.paused ||
          run.abortController.signal.aborted ||
          (err as Error).name === 'AbortError'
        ) {
          throw err;
        }

        // One model hiccup must not end the discussion. Whatever was already
        // streamed is kept, the failure is shown in the chat, and the turn is
        // spent so the loop cannot retry the same broken call forever.
        await persistPartialReply();
        pendingStream = null;

        const reason = (err as Error).message || translate(locale, 'unknown error');
        const failureWarning = translate(locale, '{name} could not reply this turn — {error}', {
          name: agent.name,
          error: reason.slice(0, 200),
        });
        turnWarnings.push(failureWarning);
        emit({ type: 'warning', message: failureWarning });

        const failureNotice: ChatMessage = {
          id: crypto.randomUUID(),
          turn: nextTurn,
          senderType: 'system',
          senderId: 'moderator',
          senderName: 'Moderator',
          content: translate(locale, '{name} could not reply this turn — {error}', {
            name: agent.name,
            error: reason.slice(0, 200),
          }),
          systemKind: 'status',
          timestamp: new Date().toISOString(),
        };

        const afterFailure = await updateDebate(sessionId, (latest) => {
          latest.currentTurn = nextTurn;
          latest.messages.push(failureNotice);
          latest.lastWarning = turnWarnings.length ? turnWarnings.join(' · ') : undefined;
        });
        if (!afterFailure) throw new SessionDeletedError();
        session = afterFailure;
        emit({ type: 'message_created', message: failureNotice });

        consecutiveTurnFailures += 1;
        if (consecutiveTurnFailures >= 2) throw err;
        continue;
      }

      consecutiveTurnFailures = 0;

      if (run.paused || run.abortController.signal.aborted) break;

      const parsed = parseAgentStreamOutput(rawOutput, prevStance);
      pendingStream = null;
      const delta = parsed.score - prevStance.score;
      const mentions = extractMentions(parsed.content, session.agents);

      const newStance: StancePoint = {
        turn: nextTurn,
        agentId: agent.id,
        score: parsed.score,
        delta,
        thesis: parsed.thesis,
        shiftReason: parsed.shiftReason,
        timestamp: new Date().toISOString(),
      };

      // A model that answers with nothing must not leave an empty chat bubble.
      // The turn still counts, and the gap is reported instead of hidden.
      const hasReply = parsed.content.trim().length > 0;
      let silentNotice: ChatMessage | null = null;
      if (!hasReply) {
        const emptyWarning = translate(
          locale,
          '{name} returned an empty reply; the turn was recorded without a message.',
          { name: agent.name }
        );
        turnWarnings.push(emptyWarning);
        emit({ type: 'warning', message: emptyWarning });
        silentNotice = {
          id: crypto.randomUUID(),
          turn: nextTurn,
          senderType: 'system',
          senderId: 'moderator',
          senderName: 'Moderator',
          content: translate(
            locale,
            '{name} stayed silent this turn (the model returned an empty reply).',
            { name: agent.name }
          ),
          systemKind: 'status',
          timestamp: new Date().toISOString(),
        };
      }

      const agentMsg: ChatMessage | null = hasReply
        ? {
            id: streamMsgId,
            turn: nextTurn,
            senderType: 'agent',
            senderId: agent.id,
            senderName: agent.name,
            senderRole: agent.role,
            avatar: agent.avatar,
            color: agent.color,
            content: parsed.content,
            mentions,
            stanceSnapshot: {
              score: parsed.score,
              delta,
              thesis: parsed.thesis,
              shiftReason: parsed.shiftReason,
            },
            researchIds: freshResearch ? [freshResearch.id] : undefined,
            timestamp: new Date().toISOString(),
          }
        : null;

      let shiftPill: ChatMessage | null = null;
      if (Math.abs(delta) >= 5) {
        const sign = delta > 0 ? `+${delta}` : `${delta}`;
        shiftPill = {
          id: crypto.randomUUID(),
          turn: nextTurn,
          senderType: 'system',
          senderId: 'stance_shift',
          senderName: agent.name,
          content: translate(locale, '{name} shifted stance {from} → {to} ({delta}): {reason}', {
            name: agent.name,
            from: prevStance.score,
            to: parsed.score,
            delta: sign,
            reason: parsed.shiftReason,
          }),
          systemKind: 'stance_shift',
          timestamp: new Date().toISOString(),
        };
      }

      // Applied atomically on top of the latest on-disk state, so a concurrent
      // user message can never be overwritten by this turn.
      const updated = await updateDebate(sessionId, (latest) => {
        latest.currentTurn = nextTurn;
        latest.moderatorConcluded = false;
        if (agentMsg) latest.messages.push(agentMsg);
        if (silentNotice) latest.messages.push(silentNotice);
        latest.stanceHistory.push(newStance);
        if (shiftPill) latest.messages.push(shiftPill);
        latest.lastWarning = turnWarnings.length ? turnWarnings.join(' · ') : undefined;
      });
      if (!updated) throw new SessionDeletedError();
      session = updated;

      if (agentMsg) emit({ type: 'message_created', message: agentMsg });
      if (silentNotice) emit({ type: 'message_created', message: silentNotice });
      emit({ type: 'stance_updated', stance: newStance });
      if (shiftPill) {
        emit({ type: 'message_created', message: shiftPill });
      }
    }

    if (run.paused || run.abortController.signal.aborted) {
      await persistPartialReply();
      const updated = await updateDebate(sessionId, (latest) => {
        if (latest.status !== 'completed') latest.status = 'paused';
      });
      if (updated) session = updated;
      emit({ type: 'status_changed', status: 'paused', reason: 'Paused by user' });
      return;
    }

    // Completed normally -> generate final outcome. The signal is passed on so a
    // pause (or an explicit Conclude) can abort the synthesis instead of racing
    // it and producing a second report.
    const finalSession = await getDebate(sessionId);
    if (!finalSession) throw new SessionDeletedError();
    session = finalSession;

    const outcome = await generateDebateOutcome(session, run.abortController.signal, locale);
    const closing = buildClosingMessage(session, outcome, locale);
    // The report covers the closing statement as well, so it must not look
    // stale: otherwise the next start would pay for a second synthesis.
    const reported = { ...outcome, generatedAt: closing.timestamp };
    const updated = await updateDebate(sessionId, (latest) => {
      latest.outcome = reported;
      latest.status = 'completed';
      latest.lastError = undefined;
      latest.messages.push(closing);
    });
    if (!updated) throw new SessionDeletedError();
    session = updated;

    emit({ type: 'message_created', message: closing });
    emit({ type: 'outcome_generated', outcome: reported });
    emit({ type: 'status_changed', status: 'completed' });
  } catch (err) {
    // Whatever the model already streamed is worth keeping.
    await persistPartialReply();

    if (err instanceof SessionDeletedError) {
      emit({ type: 'error', message: translate(locale, 'Debate session was deleted.') });
      return;
    }

    if (run.paused || (err as Error).name === 'AbortError') {
      await updateDebate(sessionId, (latest) => {
        if (latest.status !== 'completed') latest.status = 'paused';
      });
      emit({ type: 'status_changed', status: 'paused', reason: 'Paused' });
    } else {
      const message = (err as Error).message || translate(locale, 'Debate loop failed');
      await updateDebate(sessionId, (latest) => {
        if (latest.status === 'running') latest.status = 'paused';
        latest.lastError = message;
      });
      emit({ type: 'error', message });
    }
  } finally {
    clearOrphanTimer(run);
    activeRuns.delete(sessionId);
    try {
      // The primary connection must learn that the stream is over as well.
      emit({ type: 'stream_end' });
    } catch {
      // ignore listener errors
    }
    run.listeners.clear();
  }
}
