import http from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pauseDebateRun, runDebateLoop } from '../orchestrator';
import { saveMaterialText } from '../materials';
import { getDebate, saveDebate, updateDebate } from '../storage';
import type { DebateSession, SSEEvent } from '../types';

/**
 * Integration tests for the debate engine.
 *
 * A stub LLM server lets the orchestrator run end to end without touching a
 * real provider, so the degradation paths (aux model down, moderator down,
 * research planner down, interrupted stream) can be asserted deterministically.
 */

const AGENT_REPLY =
  'Point taken, @Alex.\n<<<STANCE>>>{"score": 40, "thesis": "Moved to 40", "shiftReason": "Convinced"}<<<END_STANCE>>>';

interface StubOptions {
  /** Model names that always answer with a 404. */
  failModels?: string[];
  /** System-prompt fragments that always answer with a 500. */
  failPrompts?: string[];
  /** Stream one chunk for the agent reply and then hang forever. */
  hangAgentStream?: boolean;
  /** Send the last SSE frame without a trailing newline. */
  noTrailingNewline?: boolean;
  /** Answer the synthesis call with JSON that was cut off mid-structure. */
  truncateOutcome?: boolean;
  /** Answer the synthesis call with something that is not JSON at all. */
  refuseOutcome?: boolean;
  /** Accept the synthesis request and then never answer it. */
  hangSynthesis?: boolean;
  /** Refuse requests whose prompt plus output would not fit this window. */
  contextWindow?: number;
  /** The output budget the profile configures. */
  maxOutputTokens?: number;
  /** Answer the agent call with an empty reply that was cut off, then refuse the retry. */
  emptyThenReject?: boolean;
}

interface Stub {
  baseUrl: string;
  close: () => Promise<void>;
  calls: { model: string; kind: string }[];
  /** The prompt of every call, so a test can check what the model saw. */
  prompts: string[];
  synthesisCalls: () => number;
}

function classify(systemPrompt: string): string {
  if (systemPrompt.includes('neutral Moderator')) return 'moderator';
  if (systemPrompt.includes('Decide quickly if you need to look up')) return 'research';
  if (systemPrompt.includes('Synthesis Analyst')) return 'outcome';
  return 'agent';
}

async function startStub(options: StubOptions = {}): Promise<Stub> {
  const failModels = new Set(options.failModels ?? []);
  const failPrompts = options.failPrompts ?? [];
  const calls: { model: string; kind: string }[] = [];
  const prompts: string[] = [];
  let agentCalls = 0;

  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;

    let payload: {
      model?: string;
      stream?: boolean;
      max_tokens?: number;
      messages?: { content?: string }[];
    };
    try {
      payload = JSON.parse(body || '{}');
    } catch {
      payload = {};
    }

    const model = String(payload.model || '');
    const systemPrompt = (payload.messages || [])
      .map((m) => m.content || '')
      .join('\n');
    const kind = classify(systemPrompt);
    calls.push({ model, kind });
    prompts.push(systemPrompt);

    if (failPrompts.some((needle) => systemPrompt.includes(needle))) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `stub failure for ${kind}` } }));
      return;
    }

    if (failModels.has(model)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `model ${model} not found` } }));
      return;
    }

    if (options.hangSynthesis && kind === 'outcome') {
      // Headers only: the request hangs until the client aborts it.
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return;
    }

    if (options.contextWindow) {
      // Behave like a provider that refuses a request that does not fit.
      const prompt = (payload.messages || []).map((m) => m.content || '').join('\n');
      const promptTokens = Math.ceil(prompt.length / 4);
      const maxTokens = Number(payload.max_tokens || 0);
      if (promptTokens + maxTokens > options.contextWindow) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: `This model's maximum context length is ${options.contextWindow} tokens, however you requested ${promptTokens + maxTokens} tokens.`,
            },
          })
        );
        return;
      }
    }

    if (options.emptyThenReject && kind === 'agent') {
      agentCalls += 1;
      if (agentCalls === 1) {
        // An empty answer that ran out of the output budget.
        if (payload.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            'data: ' +
              JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] }) +
              '\n\n'
          );
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'length' }] })
          );
        }
        return;
      }
      // The retry with a bigger budget is refused by the provider.
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'max_tokens is too large: 16384' } }));
      return;
    }

    const reply = (() => {
      if (kind === 'moderator') {
        return JSON.stringify({
          shouldConclude: false,
          nextAgentId: 'agent-2',
          moderatorNote: 'handing over to agent-2',
        });
      }
      if (kind === 'research') {
        return JSON.stringify({ tool: 'none', queryOrUrl: '' });
      }
      if (kind === 'outcome') {
        if (options.refuseOutcome) {
          return 'I am sorry, I cannot produce that summary.';
        }
        if (options.truncateOutcome) {
          return '{"reachedConsensus": false, "headline": "Truncated", "summary": "cut off here';
        }
        return JSON.stringify({
          reachedConsensus: false,
          headline: 'Stub headline',
          summary: 'Stub summary',
          agreements: [],
          conflicts: [],
          keyEvidence: [],
          nextSteps: [],
        });
      }
      return AGENT_REPLY;
    })();

    if (!payload.stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const push = (content: string) =>
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');

    if (options.hangAgentStream && kind === 'agent') {
      push('This reply never finishes');
      return;
    }

    const half = Math.floor(reply.length / 2);
    push(reply.slice(0, half));
    if (options.noTrailingNewline) {
      // The final frame arrives without a terminating newline.
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: reply.slice(half) } }] }));
      res.end();
      return;
    }
    push(reply.slice(half));
    res.write('data: [DONE]\n\n');
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    calls,
    prompts,
    synthesisCalls: () => calls.filter((c) => c.kind === 'outcome').length,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function makeSession(id: string, agentModel?: string): DebateSession {
  const now = '2026-12-11T00:00:00.000Z';
  return {
    id,
    title: 'Integration Debate',
    status: 'draft',
    scenario: {
      topic: 'Should we ship on Friday?',
      goal: 'Reach a decision',
      background: '',
      referenceUrls: [],
      maxTurns: 2,
      language: 'en',
      consensusThreshold: 25,
    },
    agents: [
      {
        id: 'agent-1',
        name: 'Alex Chen',
        role: 'Architect',
        avatar: 'A',
        color: '#111111',
        persona: 'Pragmatic',
        initialStanceScore: 60,
        initialThesis: 'Ship it',
        modelConfig: agentModel ? { provider: 'openai', model: agentModel } : undefined,
      },
      {
        id: 'agent-2',
        name: 'Maya Patel',
        role: 'PM',
        avatar: 'M',
        color: '#222222',
        persona: 'Cautious',
        initialStanceScore: -60,
        initialThesis: 'Never ship on Friday',
        modelConfig: agentModel ? { provider: 'openai', model: agentModel } : undefined,
      },
    ],
    messages: [],
    stanceHistory: [],
    researchLog: [],
    currentTurn: 0,
    createdAt: now,
    updatedAt: now,
  };
}

const tempDirs: string[] = [];
const stubs: Stub[] = [];

async function setup(
  id: string,
  stubOptions: StubOptions = {},
  agentModel?: string
): Promise<{ stub: Stub; dir: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-it-'));
  tempDirs.push(dir);
  process.env.AGENT_DEBATE_DATA_DIR = dir;
  // Never pick up a developer's real settings file.
  process.env.AGENT_DEBATE_SETTINGS_FILE = path.join(dir, 'settings.json');
  process.env.AGENT_DEBATE_UPLOADS_DIR = path.join(dir, 'uploads');

  const stub = await startStub(stubOptions);
  stubs.push(stub);
  process.env.OPENAI_BASE_URL = stub.baseUrl;
  process.env.OPENAI_API_KEY = 'stub-key';
  process.env.OPENAI_MODEL = 'default-model';

  if (stubOptions.contextWindow) {
    // A profile with a small window: the calls have to be trimmed to fit it.
    await fs.writeFile(
      process.env.AGENT_DEBATE_SETTINGS_FILE,
      JSON.stringify({
        profiles: [
          {
            id: 'p1',
            name: 'Small window',
            provider: 'openai',
            baseUrl: stub.baseUrl,
            apiKey: 'stub-key',
            defaultModel: 'stub-model',
            contextWindow: stubOptions.contextWindow,
            maxOutputTokens: stubOptions.maxOutputTokens ?? 3000,
          },
        ],
        defaultProfileId: 'p1',
        search: { provider: 'auto' },
      }),
      'utf-8'
    );
  }

  await saveDebate(makeSession(id, agentModel));
  return { stub, dir };
}

afterEach(async () => {
  delete process.env.AGENT_DEBATE_DATA_DIR;
  delete process.env.AGENT_DEBATE_SETTINGS_FILE;
  delete process.env.AGENT_DEBATE_UPLOADS_DIR;
  delete process.env.LLM_AUX_MODEL;
  delete process.env.LLM_AUX_PROVIDER;
  delete process.env.LLM_AUX_BASE_URL;
  delete process.env.LLM_TIMEOUT_MS;

  for (const stub of stubs.splice(0)) {
    await stub.close();
  }
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('debate engine integration', () => {
  it('falls back to the default model when the aux model is broken, without warnings', async () => {
    await setup('it-aux-fallback', { failModels: ['aux-model'] }, 'agent-model');
    process.env.LLM_AUX_PROVIDER = 'openai';
    process.env.LLM_AUX_MODEL = 'aux-model';

    const events: SSEEvent[] = [];
    await runDebateLoop('it-aux-fallback', (e) => events.push(e));

    const types = events.map((e) => e.type);
    expect(types).not.toContain('warning');

    const session = await getDebate('it-aux-fallback');
    expect(session?.status).toBe('completed');
    expect(session?.messages.length).toBeGreaterThan(0);
    expect(session?.lastWarning).toBeUndefined();
  }, 30000);

  it('reports a visible warning when the AI moderator cannot be reached at all', async () => {
    await setup('it-moderator-down', { failPrompts: ['neutral Moderator'] }, 'agent-model');

    const events: SSEEvent[] = [];
    await runDebateLoop('it-moderator-down', (e) => events.push(e));

    const warnings = events.filter((e) => e.type === 'warning');
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0].message).toMatch(/moderator/i);

    const session = await getDebate('it-moderator-down');
    expect(session?.status).toBe('completed');
    expect(session?.lastWarning).toMatch(/moderator/i);
  }, 30000);

  it('reports a visible warning when research planning fails', async () => {
    await setup('it-research-down', { failPrompts: ['Decide quickly if you need to look up'] }, 'agent-model');

    const events: SSEEvent[] = [];
    await runDebateLoop('it-research-down', (e) => events.push(e));

    const warnings = events.filter((e) => e.type === 'warning');
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0].message).toMatch(/research planning/i);
  }, 30000);

  it('keeps the partial reply when a stream times out mid-answer', async () => {
    await setup('it-timeout', { hangAgentStream: true }, 'agent-model');
    process.env.LLM_TIMEOUT_MS = '600';

    const events: SSEEvent[] = [];
    await runDebateLoop('it-timeout', (e) => events.push(e));

    const session = await getDebate('it-timeout');
    const partial = session?.messages.find((m) => m.content.includes('never finishes'));
    expect(partial).toBeDefined();
    expect(partial?.content).toContain('reply interrupted before it finished');
    expect(session?.lastError).toMatch(/timed out/i);
  }, 30000);

  it('delivers stream_end to the primary emitter', async () => {
    await setup('it-stream-end', {}, 'agent-model');

    const events: SSEEvent[] = [];
    await runDebateLoop('it-stream-end', (e) => events.push(e));

    expect(events.map((e) => e.type)).toContain('stream_end');
  }, 30000);

  it('continues a finished discussion with new turns and a fresh report', async () => {
    const { stub } = await setup('it-replay', {}, 'agent-model');

    const first: SSEEvent[] = [];
    await runDebateLoop('it-replay', (e) => first.push(e));
    const synthesisAfterFirst = stub.synthesisCalls();
    expect(synthesisAfterFirst).toBe(1);
    const afterFirst = await getDebate('it-replay');
    expect(afterFirst?.status).toBe('completed');

    const second: SSEEvent[] = [];
    await runDebateLoop('it-replay', (e) => second.push(e));

    const afterSecond = await getDebate('it-replay');
    // The panel gets more turns and the report is written again.
    expect(afterSecond?.currentTurn).toBeGreaterThan(afterFirst?.currentTurn ?? 0);
    expect(afterSecond?.messages.filter((m) => m.senderType === 'agent').length).toBeGreaterThan(
      afterFirst?.messages.filter((m) => m.senderType === 'agent').length ?? 0
    );
    expect(stub.synthesisCalls()).toBeGreaterThan(synthesisAfterFirst);
    expect(second.map((e) => e.type)).toContain('outcome_generated');
  }, 30000);

  it('gives the agents the focus the participant asked for', async () => {
    const { stub } = await setup('it-focus', {}, 'agent-model');

    await updateDebate('it-focus', (session) => {
      session.scenario.focus = 'Compare the two rollout strategies on cost and risk.';
    });

    const events: SSEEvent[] = [];
    await runDebateLoop('it-focus', (e) => events.push(e));

    // Both the moderator and the agents have to know what to dig into.
    const agentPrompt = stub.prompts.find((prompt) =>
      prompt.includes('participating in a lively WeChat-style group debate')
    );
    expect(agentPrompt).toBeDefined();
    expect(agentPrompt).toContain('Compare the two rollout strategies on cost and risk.');

    const moderatorPrompt = stub.prompts.find((prompt) =>
      prompt.includes('neutral Moderator')
    );
    expect(moderatorPrompt).toBeDefined();
    expect(moderatorPrompt).toContain('Compare the two rollout strategies on cost and risk.');
  }, 30000);
  it('closes the discussion with a moderator statement', async () => {
    await setup('it-closing', {}, 'agent-model');

    const events: SSEEvent[] = [];
    await runDebateLoop('it-closing', (e) => events.push(e));

    const session = await getDebate('it-closing');
    const closing = session?.messages.find((m) => m.systemKind === 'moderator');
    expect(closing).toBeDefined();
    expect(closing?.content).toMatch(/closed/i);
    // The statement reaches the chat as well.
    expect(
      events.filter((e) => e.type === 'message_created').some((e) => e.message.id === closing?.id)
    ).toBe(true);
  }, 30000);

  it('continues a discussion that already used its whole budget', async () => {
    const { stub } = await setup('it-continue-cap', {}, 'agent-model');

    const first: SSEEvent[] = [];
    await runDebateLoop('it-continue-cap', (e) => first.push(e));
    const synthesisAfterFirst = stub.synthesisCalls();

    // The discussion used its whole budget.
    await updateDebate('it-continue-cap', (session) => {
      session.currentTurn = 40;
      session.scenario.maxTurns = 40;
    });

    const second: SSEEvent[] = [];
    await runDebateLoop('it-continue-cap', (e) => second.push(e));

    const afterSecond = await getDebate('it-continue-cap');
    // There is no ceiling: the discussion simply continues with a new budget.
    expect(afterSecond?.currentTurn).toBeGreaterThan(40);
    expect(afterSecond?.scenario.maxTurns).toBeGreaterThan(40);
    expect(stub.synthesisCalls()).toBeGreaterThan(synthesisAfterFirst);
  }, 30000);

  it('keeps the final SSE frame when the provider omits the trailing newline', async () => {
    await setup('it-trailing-frame', { noTrailingNewline: true }, 'agent-model');

    const events: SSEEvent[] = [];
    await runDebateLoop('it-trailing-frame', (e) => events.push(e));

    const session = await getDebate('it-trailing-frame');
    const reply = session?.messages.find((m) => m.senderType === 'agent');
    // The stance tag lives in the final frame. Receiving it means the frame was
    // parsed; dropping it would leave the agent on its initial score of 60.
    expect(reply?.stanceSnapshot?.score).toBe(40);
  }, 30000);

  it('still produces a report when the synthesis output was truncated', async () => {
    await setup('it-truncated-report', { truncateOutcome: true }, 'agent-model');

    const events: SSEEvent[] = [];
    await runDebateLoop('it-truncated-report', (e) => events.push(e));

    const session = await getDebate('it-truncated-report');
    expect(session?.outcome).toBeDefined();
    expect(session?.outcome?.headline).toBeTruthy();
    expect(session?.status).toBe('completed');
  }, 30000);

  it('falls back to a transcript summary when the model refuses to synthesize', async () => {
    await setup('it-refused-report', { refuseOutcome: true }, 'agent-model');

    const events: SSEEvent[] = [];
    await runDebateLoop('it-refused-report', (e) => events.push(e));

    const session = await getDebate('it-refused-report');
    expect(session?.outcome).toBeDefined();
    expect(session?.outcome?.summary).toContain('derived directly from the transcript');
    expect(session?.status).toBe('completed');
  }, 30000);

  it('gives the panel one more turn when a human asks a question after the budget is spent', async () => {
    await setup('it-human-turn', {}, 'agent-model');

    const first: SSEEvent[] = [];
    await runDebateLoop('it-human-turn', (e) => first.push(e));
    const afterFirst = await getDebate('it-human-turn');
    expect(afterFirst?.currentTurn).toBe(afterFirst?.scenario.maxTurns);

    // The participant asks a question once the debate is already over.
    await updateDebate('it-human-turn', (session) => {
      session.status = 'paused';
      session.messages.push({
        id: 'human-1',
        turn: session.currentTurn,
        senderType: 'user',
        senderId: 'user',
        senderName: 'You',
        content: 'One more question please.',
        timestamp: new Date(Date.now() + 5000).toISOString(),
      });
    });

    const second: SSEEvent[] = [];
    await runDebateLoop('it-human-turn', (e) => second.push(e));

    const afterSecond = await getDebate('it-human-turn');
    expect(second.filter((e) => e.type === 'agent_thinking')).toHaveLength(1);
    expect(afterSecond?.currentTurn).toBe((afterFirst?.currentTurn ?? 0) + 1);
    expect(afterSecond?.messages.filter((m) => m.senderType === 'agent').length).toBeGreaterThan(
      afterFirst?.messages.filter((m) => m.senderType === 'agent').length ?? 0
    );
  }, 30000);

  it('always gives a participant question a turn, however long the discussion is', async () => {
    await setup('it-budget-ceiling', {}, 'agent-model');

    // The debate already used a long budget, but a question still earns a turn.
    await updateDebate('it-budget-ceiling', (session) => {
      session.currentTurn = 100;
      session.scenario.maxTurns = 100;
      session.status = 'paused';
      session.messages.push({
        id: 'human-1',
        turn: 100,
        senderType: 'user',
        senderId: 'user',
        senderName: 'You',
        content: 'One more question please.',
        timestamp: new Date().toISOString(),
      });
    });

    const events: SSEEvent[] = [];
    await runDebateLoop('it-budget-ceiling', (e) => events.push(e));

    const session = await getDebate('it-budget-ceiling');
    // The question is answered: the budget grew by one and an agent replied.
    expect(session?.messages.filter((m) => m.senderType === 'agent').length).toBeGreaterThan(0);
    expect(session?.currentTurn).toBeGreaterThan(100);
    expect(session?.scenario.maxTurns).toBeGreaterThan(100);
  }, 30000);

  it('gives the agents the material the participant uploaded', async () => {
    const { stub } = await setup('it-materials', {}, 'agent-model');

    // The upload route stores the text and attaches it to the discussion.
    const ref = await saveMaterialText(
      'it-materials',
      'material-1',
      'brief.md',
      'The launch date is the 5th of May.'
    );
    await updateDebate('it-materials', (session) => {
      session.scenario.materials = [ref];
    });

    const events: SSEEvent[] = [];
    await runDebateLoop('it-materials', (e) => events.push(e));

    // The agent prompt has to carry the material, otherwise the discussion
    // ignores the document the participant provided.
    const agentPrompt = stub.prompts.find((prompt) =>
      prompt.includes('participating in a lively WeChat-style group debate')
    );
    expect(agentPrompt).toBeDefined();
    expect(agentPrompt).toContain('The launch date is the 5th of May.');
    expect(agentPrompt).toContain('brief.md');
  }, 30000);
  it('stops the synthesis when the debate is paused instead of writing a fallback report', async () => {
    const { stub } = await setup('it-pause-synthesis', { hangSynthesis: true }, 'agent-model');

    const events: SSEEvent[] = [];
    const run = runDebateLoop('it-pause-synthesis', (e) => events.push(e));

    for (let i = 0; i < 300 && stub.synthesisCalls() === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(stub.synthesisCalls()).toBeGreaterThan(0);

    expect(pauseDebateRun('it-pause-synthesis')).toBe(true);
    await run;

    const session = await getDebate('it-pause-synthesis');
    // Pausing must win: no degraded report, and the debate is not marked done.
    expect(session?.outcome).toBeUndefined();
    expect(session?.status).toBe('paused');
  }, 30000);

  it('fits every request into the context window of the profile', async () => {
    await setup(
      'it-context-window',
      { contextWindow: 4096, maxOutputTokens: 3000 },
      'agent-model'
    );

    // The agents use the profile, and the transcript is long enough that the
    // trimming decides what fits into the window.
    await updateDebate('it-context-window', (session) => {
      for (const agent of session.agents) {
        agent.modelConfig = { profileId: 'p1' };
      }
      for (let i = 0; i < 6; i++) {
        session.messages.push({
          id: 'long-' + i,
          turn: i,
          senderType: 'user',
          senderId: 'user',
          senderName: 'You',
          content: 'x'.repeat(3000),
          timestamp: new Date().toISOString(),
        });
      }
    });

    const events: SSEEvent[] = [];
    await runDebateLoop('it-context-window', (e) => events.push(e));

    const session = await getDebate('it-context-window');
    const agentReplies = session?.messages.filter((m) => m.senderType === 'agent').length ?? 0;
    // Every call has to fit: a rejected request would leave no reply at all.
    expect(agentReplies).toBeGreaterThan(0);
    expect(session?.lastError).toBeUndefined();
    expect(events.filter((e) => e.type === 'warning')).toHaveLength(0);
  }, 30000);

  it('explains a failed retry instead of passing the raw interface error on', async () => {
    await setup('it-retry-refused', { emptyThenReject: true }, 'agent-model');

    const events: SSEEvent[] = [];
    await runDebateLoop('it-retry-refused', (e) => events.push(e));

    const warnings = events.filter((e) => e.type === 'warning');
    expect(warnings.length).toBeGreaterThan(0);
    // The message has to name the output budget, not only the raw API error.
    expect(warnings[0].message).toMatch(/output budget/i);
  }, 30000);
});
