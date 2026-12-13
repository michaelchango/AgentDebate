import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toSafeExternalUrl } from '../client';
import { extractJson } from '../json-extract';
import { sessionToMarkdown } from '../markdown-export';
import { normalizeOutcome, sanitizeStoredOutcome } from '../outcome';
import {
  clampScore,
  computeStanceSpread,
  computeStreamSafeEnd,
  extractMentions,
  parseAgentStreamOutput,
} from '../orchestrator';
import { estimateTokens, getAuxModelStatus, getProviderStatus, resolveProvider } from '../llm';
import {
  getSettings,
  resolveSearchConfig,
  saveSettings,
  SettingsInputSchema,
  toPublicSettings,
} from '../settings';
import { parseDuckDuckGoHtml, resolvePublicAddresses, validatePublicUrl } from '../research';
import { deleteDebate, getDebate, listDebates, saveDebate, updateDebate } from '../storage';
import type { ChatMessage, DebateSession } from '../types';

const tempDirs: string[] = [];

afterEach(async () => {
  delete process.env.AGENT_DEBATE_DATA_DIR;
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('extractJson', () => {
  it('parses fenced and prose-wrapped JSON cleanly', () => {
    const raw = 'Sure, here is the response:\n```json\n{"score": 42, "ok": true}\n```\nHope that helps!';
    expect(extractJson<{ score: number; ok: boolean }>(raw)).toEqual({ score: 42, ok: true });
  });

  it('extracts balanced JSON object from raw text', () => {
    const raw = 'Prefix {"nested": {"a": [1, 2]}, "name": "test"} trailing';
    expect(extractJson(raw)).toEqual({ nested: { a: [1, 2] }, name: 'test' });
  });

  it('repairs JSON that was cut off mid-structure', () => {
    expect(extractJson('{"score": 42, "thesis": "cut')).toEqual({ score: 42, thesis: 'cut' });
    expect(extractJson('{"score": 42, "thesis": "cut off here')).toEqual({
      score: 42,
      thesis: 'cut off here',
    });
    expect(extractJson('{"agreements": ["a", "b')).toEqual({ agreements: ['a', 'b'] });
    expect(extractJson('{"a": {"b": [1, 2')).toEqual({ a: { b: [1, 2] } });
  });

  it('drops dangling keys and partial literals when repairing', () => {
    expect(extractJson('{"score": 42, "thesis": tru')).toEqual({ score: 42 });
    expect(extractJson('{"score": 42, "the')).toEqual({ score: 42 });
    expect(extractJson('[{"a": 1}, {"b": fal')).toEqual([{ a: 1 }, {}]);
  });

  it('still rejects output that is not JSON at all', () => {
    expect(() => extractJson('the model refused to answer')).toThrow();
    expect(() => extractJson('I cannot help with that request.')).toThrow();
  });
});

describe('orchestrator helpers', () => {
  const sampleSession: DebateSession = {
    id: 'test-1',
    title: 'Test Debate',
    status: 'draft',
    scenario: {
      topic: 'Should we adopt TypeScript strict mode?',
      goal: 'Decide policy',
      background: '',
      referenceUrls: [],
      maxTurns: 8,
      language: 'en',
      consensusThreshold: 25,
    },
    agents: [
      {
        id: 'a1',
        name: 'Alex Chen',
        role: 'Architect',
        avatar: '🏗️',
        color: '#2563EB',
        persona: 'Strict typing advocate',
        initialStanceScore: 70,
        initialThesis: 'Strict mode prevents bugs.',
      },
      {
        id: 'a2',
        name: '林远',
        role: 'Delivery Lead',
        avatar: '🚀',
        color: '#07C160',
        persona: 'Pragmatist',
        initialStanceScore: -30,
        initialThesis: 'Gradual adoption is safer.',
      },
    ],
    messages: [],
    stanceHistory: [],
    researchLog: [],
    currentTurn: 0,
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
  };

  it('estimates tokens for latin and CJK text', () => {
    expect(estimateTokens('')).toBe(0);
    // Four latin characters are about one token.
    expect(estimateTokens('a'.repeat(400))).toBe(100);
    // A CJK character costs about one and a half tokens.
    expect(estimateTokens('\u4e2d'.repeat(100))).toBe(150);
  });

  it('clamps scores to [-100, 100]', () => {
    expect(clampScore(150)).toBe(100);
    expect(clampScore(-180)).toBe(-100);
    expect(clampScore(12.6)).toBe(13);
  });

  it('extracts full and first-name @mentions', () => {
    expect(extractMentions('I agree with @Alex on this, @林远 thoughts?', sampleSession.agents)).toEqual([
      'a1',
      'a2',
    ]);
  });

  it('parses streamed output with <<<STANCE>>> metadata and falls back safely', () => {
    const fallback = {
      turn: 0,
      agentId: 'a1',
      score: 70,
      delta: 0,
      thesis: 'Old thesis',
      shiftReason: 'Init',
      timestamp: '',
    };

    const parsed = parseAgentStreamOutput(
      'Good point @林远, let us phase it per package.\n<<<STANCE>>>{"score": 45, "thesis": "Adopt strict mode per new module.", "shiftReason": "Agreed with gradual rollout"}<<<END_STANCE>>>',
      fallback
    );
    expect(parsed.content).toBe('Good point @林远, let us phase it per package.');
    expect(parsed.score).toBe(45);
    expect(parsed.thesis).toBe('Adopt strict mode per new module.');

    const noTag = parseAgentStreamOutput('Plain reply without marker', fallback);
    expect(noTag.score).toBe(70);
    expect(noTag.content).toBe('Plain reply without marker');
  });

  it('computes stance spread accurately', () => {
    expect(computeStanceSpread(sampleSession)).toEqual({
      min: -30,
      max: 70,
      spread: 100,
      average: 20,
    });
  });

  it('streams prose containing <<< but holds back partial and full stance tags', () => {
    expect(computeStreamSafeEnd('a <<< b is fine')).toBe('a <<< b is fine'.length);
    expect(computeStreamSafeEnd('hello <<<STAN')).toBe('hello '.length);
    expect(computeStreamSafeEnd('hello <<<STANCE>>>{"score": 1}')).toBe('hello '.length);
  });

  it('exports session to clean markdown', () => {
    const md = sessionToMarkdown(sampleSession);
    expect(md).toContain('# Test Debate');
    expect(md).toContain('Alex Chen (Architect)');
  });
});

describe('outcome normalization', () => {
  it('coerces a malformed model report into a shape the dashboard can render', () => {
    const outcome = normalizeOutcome(
      {
        reachedConsensus: 'yes',
        headline: { text: 'not a string' },
        summary: 42,
        consensusStatement: 7,
        agreements: [{ point: 'not a string' }],
        conflicts: [{ point: 'positions missing' }],
        keyEvidence: [{ claim: 1, sourceTitle: null, sourceUrl: 5 }],
        nextSteps: 'not an array',
      },
      'Fallback title'
    );

    expect(outcome.reachedConsensus).toBe(false);
    expect(outcome.headline).toBe('Fallback title');
    expect(outcome.summary).toBe('Discussion concluded.');
    expect(outcome.consensusStatement).toBeUndefined();
    expect(outcome.agreements).toEqual([]);
    expect(outcome.conflicts[0].point).toBe('positions missing');
    expect(outcome.conflicts[0].positions).toEqual([]);
    expect(outcome.keyEvidence[0]).toEqual({ claim: '', sourceTitle: '', sourceUrl: '' });
    expect(outcome.nextSteps).toEqual([]);
  });

  it('keeps a well-formed report untouched', () => {
    const outcome = normalizeOutcome(
      {
        reachedConsensus: true,
        headline: 'Ship on Tuesday',
        summary: 'Everyone agreed.',
        consensusStatement: 'Ship on Tuesday behind a flag.',
        agreements: ['Tests pass'],
        conflicts: [{ point: 'Rollout', positions: [{ agentName: 'Maya', stance: 'Slow', evidence: 'SLA' }] }],
        keyEvidence: [{ claim: 'CI is green', sourceTitle: 'CI', sourceUrl: 'https://example.com' }],
        nextSteps: ['Flip the flag'],
      },
      'Fallback title'
    );

    expect(outcome.reachedConsensus).toBe(true);
    expect(outcome.headline).toBe('Ship on Tuesday');
    expect(outcome.agreements).toEqual(['Tests pass']);
    expect(outcome.conflicts[0].positions[0].agentName).toBe('Maya');
    expect(outcome.keyEvidence[0].sourceUrl).toBe('https://example.com');
  });

  it('repairs a legacy stored outcome and drops an unusable one', () => {
    const repaired = sanitizeStoredOutcome({
      headline: 'Legacy report',
      agreements: [{ broken: true }],
      generatedAt: '2026-01-01T00:00:00.000Z',
    });

    expect(repaired?.headline).toBe('Legacy report');
    expect(repaired?.agreements).toEqual([]);
    expect(repaired?.generatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(sanitizeStoredOutcome('not an object')).toBeUndefined();
    expect(sanitizeStoredOutcome(null)).toBeUndefined();
  });
});

describe('external link safety', () => {
  it('only keeps http(s) links so model and search output cannot inject scripts', () => {
    expect(toSafeExternalUrl('https://example.com/a')).toBe('https://example.com/a');
    expect(toSafeExternalUrl('http://example.com')).toBe('http://example.com/');
    expect(toSafeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(toSafeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(toSafeExternalUrl('not a url')).toBeNull();
    expect(toSafeExternalUrl('')).toBeNull();
    expect(toSafeExternalUrl(undefined)).toBeNull();
  });
});

describe('research helpers', () => {
  it('blocks private/local URLs to prevent SSRF', () => {
    expect(() => validatePublicUrl('http://127.0.0.1:3000/secret')).toThrow();
    expect(() => validatePublicUrl('http://localhost:8080')).toThrow();
    expect(() => validatePublicUrl('http://192.168.1.1')).toThrow();
    expect(validatePublicUrl('https://example.com/docs').hostname).toBe('example.com');
  });

  it('blocks IPv6 loopback, unique-local, link-local and IPv4-mapped addresses', () => {
    expect(() => validatePublicUrl('http://[::1]/')).toThrow();
    expect(() => validatePublicUrl('http://[fc00::1]/')).toThrow();
    expect(() => validatePublicUrl('http://[fd12:3456::1]/')).toThrow();
    expect(() => validatePublicUrl('http://[fe80::1]/')).toThrow();
    expect(() => validatePublicUrl('http://[::ffff:127.0.0.1]/')).toThrow();
  });

  it('blocks numeric, octal and hex IPv4 encodings of private hosts', () => {
    expect(() => validatePublicUrl('http://2130706433/')).toThrow();
    expect(() => validatePublicUrl('http://0177.0.0.1/')).toThrow();
    expect(() => validatePublicUrl('http://0x7f.0.0.1/')).toThrow();
  });

  it('still allows public IPv4 and IPv6 hosts', () => {
    expect(validatePublicUrl('https://93.184.216.34/docs').hostname).toBe('93.184.216.34');
    expect(validatePublicUrl('https://[2606:2800:220:1:248:1893:25c8:1946]/').hostname).toBe(
      '[2606:2800:220:1:248:1893:25c8:1946]'
    );
  });

  it('blocks 6to4, Teredo and local-use NAT64 addresses that embed a private IPv4', () => {
    expect(() => validatePublicUrl('http://[2002:7f00:1::]/')).toThrow(); // 6to4 of 127.0.0.1
    expect(() => validatePublicUrl('http://[2002:c0a8:101::]/')).toThrow(); // 6to4 of 192.168.1.1
    expect(() => validatePublicUrl('http://[2001:0:0:0:0:0:80ff:fffe]/')).toThrow(); // Teredo client 127.0.0.1
    expect(() => validatePublicUrl('http://[64:ff9b:1::7f00:1]/')).toThrow(); // local-use NAT64
    expect(validatePublicUrl('http://[2002:5db8:d822::]/').hostname).toBe('[2002:5db8:d822::]');
  });

  it('resolves only public addresses and rejects private literals', async () => {
    await expect(resolvePublicAddresses('93.184.216.34')).resolves.toEqual(['93.184.216.34']);
    await expect(resolvePublicAddresses('127.0.0.1')).rejects.toThrow();
    await expect(resolvePublicAddresses('169.254.169.254')).rejects.toThrow();
  });

  it('parses DuckDuckGo HTML results and decodes uddg links', () => {
    const html = `
      <div class="result">
        <a class="result__a" href="/l/?uddg=https%3A%2F%2Fexample.org%2Fguide">Example Guide</a>
        <div class="result__snippet">A concise snippet about architecture.</div>
      </div>
    `;
    const parsed = parseDuckDuckGoHtml(html, 4);
    expect(parsed).toEqual([
      {
        title: 'Example Guide',
        url: 'https://example.org/guide',
        snippet: 'A concise snippet about architecture.',
      },
    ]);
  });
});

describe('provider and aux model configuration', () => {
  beforeEach(() => {
    // Never pick up a developer's real settings file.
    process.env.AGENT_DEBATE_SETTINGS_FILE = path.join(
      os.tmpdir(),
      'agent-debate-no-such-settings.json'
    );
  });

  afterEach(() => {
    delete process.env.LLM_AUX_PROVIDER;
    delete process.env.LLM_AUX_MODEL;
    delete process.env.LLM_AUX_BASE_URL;
    delete process.env.AGENT_DEBATE_SETTINGS_FILE;
  });

  it('reports an aux model that has no provider instead of failing silently', () => {
    process.env.LLM_AUX_MODEL = 'gemini-2.0-flash';
    const status = getAuxModelStatus();
    expect(status.configured).toBe(true);
    expect(status.warnings.join(' ')).toMatch(/LLM_AUX_PROVIDER/);
  });

  it('reports an unsupported aux provider', () => {
    process.env.LLM_AUX_PROVIDER = 'mistral';
    process.env.LLM_AUX_MODEL = 'small';
    const status = getAuxModelStatus();
    expect(status.warnings.join(' ')).toMatch(/not supported/);
  });

  it('accepts a complete aux configuration without warnings', () => {
    process.env.LLM_AUX_PROVIDER = 'gemini';
    process.env.LLM_AUX_MODEL = 'gemini-2.5-flash';
    const status = getAuxModelStatus();
    expect(status.provider).toBe('gemini');
    expect(status.warnings).toHaveLength(0);
  });

  it('surfaces the zero-key search limitation through the provider status', () => {
    const status = getProviderStatus();
    expect(status.warnings.join(' ')).toMatch(/TAVILY_API_KEY|SERPER_API_KEY/);
  });
});

describe('model settings', () => {
  let tmpDir: string;

  const baseProfile = {
    id: 'p1',
    name: 'OpenAI',
    provider: 'openai' as const,
    defaultModel: 'gpt-4o-mini',
  };

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-settings-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_SETTINGS_FILE = path.join(tmpDir, 'settings.json');
  });

  afterEach(() => {
    delete process.env.AGENT_DEBATE_SETTINGS_FILE;
    delete process.env.OPENAI_API_KEY;
    delete process.env.TAVILY_API_KEY;
  });

  it('stores a profile, masks its key, and keeps the key when it is not re-entered', async () => {
    await saveSettings({
      profiles: [{ ...baseProfile, apiKey: 'sk-secret-value' }],
      defaultProfileId: 'p1',
      search: { provider: 'auto' },
    });

    const view = toPublicSettings(getSettings());
    expect(view.profiles[0].hasKey).toBe(true);
    expect(JSON.stringify(view)).not.toContain('sk-secret-value');

    await saveSettings({
      profiles: [{ ...baseProfile, name: 'Renamed' }],
      defaultProfileId: 'p1',
      search: { provider: 'auto' },
    });

    const reloaded = getSettings();
    expect(reloaded.profiles[0].name).toBe('Renamed');
    expect(reloaded.profiles[0].apiKey).toBe('sk-secret-value');
  });

  it('clears a stored key on request', async () => {
    await saveSettings({
      profiles: [{ ...baseProfile, apiKey: 'sk-secret-value' }],
      search: { provider: 'auto' },
    });
    await saveSettings({
      profiles: [{ ...baseProfile, clearKey: true }],
      search: { provider: 'auto' },
    });

    expect(getSettings().profiles[0].apiKey).toBeUndefined();
  });

  it('resolves a profile reference to its endpoint, model and key', async () => {
    await saveSettings({
      profiles: [
        {
          ...baseProfile,
          baseUrl: 'https://api.deepseek.com/v1',
          defaultModel: 'deepseek-chat',
          apiKey: 'sk-deepseek',
        },
      ],
      defaultProfileId: 'p1',
      search: { provider: 'auto' },
    });

    const resolved = resolveProvider({ profileId: 'p1' });
    expect(resolved.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(resolved.model).toBe('deepseek-chat');
    expect(resolved.apiKey).toBe('sk-deepseek');

    // The default profile answers an agent that does not name one.
    expect(resolveProvider().apiKey).toBe('sk-deepseek');
  });

  it('never falls back to the server key for a remote profile endpoint', async () => {
    process.env.OPENAI_API_KEY = 'sk-server-key';
    await saveSettings({
      profiles: [{ ...baseProfile, baseUrl: 'https://api.deepseek.com/v1' }],
      defaultProfileId: 'p1',
      search: { provider: 'auto' },
    });

    expect(resolveProvider({ profileId: 'p1' }).apiKey).toBeUndefined();
  });

  it('keeps a legacy per-agent endpoint away from the profile key', async () => {
    await saveSettings({
      profiles: [{ ...baseProfile, apiKey: 'sk-profile' }],
      defaultProfileId: 'p1',
      search: { provider: 'auto' },
    });

    const resolved = resolveProvider({ baseUrl: 'https://third-party.example/v1', model: 'x' });
    expect(resolved.apiKey).toBeUndefined();
    expect(resolved.baseUrl).toBe('https://third-party.example/v1');
  });

  it('prefers the configured search backend over the environment', async () => {
    process.env.TAVILY_API_KEY = 'tvly-env';
    await saveSettings({ profiles: [], search: { provider: 'serper', apiKey: 'serper-key' } });
    expect(resolveSearchConfig()).toEqual({ backend: 'serper', apiKey: 'serper-key' });

    await saveSettings({ profiles: [], search: { provider: 'duckduckgo' } });
    expect(resolveSearchConfig()).toEqual({ backend: null });
  });

  it('rejects a payload that points at an unknown profile or misuses a base URL', () => {
    expect(
      SettingsInputSchema.safeParse({
        profiles: [{ ...baseProfile }],
        defaultProfileId: 'missing',
        search: { provider: 'auto' },
      }).success
    ).toBe(false);

    expect(
      SettingsInputSchema.safeParse({
        profiles: [{ ...baseProfile, provider: 'gemini', baseUrl: 'https://example.com/v1' }],
        search: { provider: 'auto' },
      }).success
    ).toBe(false);
  });
});

describe('local JSON storage', () => {
  it('saves, lists, retrieves, and deletes debate sessions on disk', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    const session: DebateSession = {
      id: 'session-abc',
      title: 'Storage Test',
      status: 'draft',
      scenario: {
        topic: 'Test persistence',
        goal: 'Verify disk roundtrip',
        background: '',
        referenceUrls: [],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 0,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    };

    await saveDebate(session);
    const loaded = await getDebate('session-abc');
    expect(loaded?.title).toBe('Storage Test');

    const summaries = await listDebates();
    expect(summaries).toHaveLength(1);
    expect(summaries[0].id).toBe('session-abc');

    const removed = await deleteDebate('session-abc');
    expect(removed).toBe(true);
    expect(await getDebate('session-abc')).toBeNull();
  });

  it('appends new entries instead of rewriting the whole transcript', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    const session: DebateSession = {
      id: 'session-append',
      title: 'Append Test',
      status: 'running',
      scenario: {
        topic: 'Appending',
        goal: 'Stay linear',
        background: '',
        referenceUrls: [],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 0,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    };

    await saveDebate(session);

    const logPath = path.join(tmpDir, 'session-append.log.jsonl');
    const metaPath = path.join(tmpDir, 'session-append.meta.json');

    const message = (id: string): ChatMessage => ({
      id,
      turn: 0,
      senderType: 'user',
      senderId: 'user',
      senderName: 'You',
      content: id,
      timestamp: '2026-12-11T00:00:00.000Z',
    });

    // A long message makes a whole-file rewrite obviously expensive.
    const filler = 'x'.repeat(5000);
    for (let i = 0; i < 10; i++) {
      await updateDebate('session-append', (s) => {
        s.messages.push({ ...message(`m-${i}`), content: filler });
      });
    }

    const logLines = (await fs.readFile(logPath, 'utf-8')).trim().split('\n');
    expect(logLines).toHaveLength(10);
    for (const line of logLines) {
      expect(JSON.parse(line).k).toBe('m');
    }

    // The meta file stays small: it never carries the transcript.
    const metaRaw = await fs.readFile(metaPath, 'utf-8');
    expect(metaRaw.length).toBeLessThan(2000);
    expect(metaRaw).not.toContain(filler);

    const loaded = await getDebate('session-append');
    expect(loaded?.messages).toHaveLength(10);
    expect(loaded?.messages[9].content).toBe(filler);

    const summaries = await listDebates();
    expect(summaries[0].id).toBe('session-append');
  });

  it('reads a session written in the legacy single-file layout', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    const legacy = {
      id: 'legacy-session',
      title: 'Legacy',
      status: 'paused',
      scenario: {
        topic: 'Old format',
        goal: 'still readable',
        background: '',
        referenceUrls: [],
        maxTurns: 4,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [
        {
          id: 'old-1',
          turn: 1,
          senderType: 'agent',
          senderId: 'a1',
          senderName: 'Old Agent',
          content: 'Legacy message',
          timestamp: '2026-12-11T00:00:00.000Z',
        },
      ],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 1,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    };

    await fs.writeFile(
      path.join(tmpDir, 'legacy-session.json'),
      JSON.stringify(legacy, null, 2),
      'utf-8'
    );

    const loaded = await getDebate('legacy-session');
    expect(loaded?.title).toBe('Legacy');
    expect(loaded?.messages[0].content).toBe('Legacy message');

    const summaries = await listDebates();
    expect(summaries.map((s) => s.id)).toContain('legacy-session');

    // The next write migrates the session to the new layout.
    await updateDebate('legacy-session', (s) => {
      s.messages.push({
        id: 'new-1',
        turn: 2,
        senderType: 'user',
        senderId: 'user',
        senderName: 'You',
        content: 'migrated',
        timestamp: '2026-12-11T00:00:00.000Z',
      });
    });

    const migrated = await getDebate('legacy-session');
    expect(migrated?.messages).toHaveLength(2);
    expect(migrated?.messages[1].content).toBe('migrated');
  });

  it('rebuilds the transcript when a mutation rewrites it', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    await saveDebate({
      id: 'session-rewrite',
      title: 'Rewrite',
      status: 'running',
      scenario: {
        topic: 'Rewrite',
        goal: 'rebuild',
        background: '',
        referenceUrls: [],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [
        {
          id: 'a',
          turn: 1,
          senderType: 'agent',
          senderId: 'a1',
          senderName: 'Agent',
          content: 'first',
          timestamp: '2026-12-11T00:00:00.000Z',
        },
      ],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 1,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    });

    await updateDebate('session-rewrite', (s) => {
      s.messages = [];
      s.messages.push({
        id: 'b',
        turn: 2,
        senderType: 'agent',
        senderId: 'a1',
        senderName: 'Agent',
        content: 'replaced',
        timestamp: '2026-12-11T00:00:00.000Z',
      });
    });

    const loaded = await getDebate('session-rewrite');
    expect(loaded?.messages).toHaveLength(1);
    expect(loaded?.messages[0].content).toBe('replaced');
  });

  it('serializes concurrent updates so no write is lost', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    const session: DebateSession = {
      id: 'session-lock',
      title: 'Lock Test',
      status: 'running',
      scenario: {
        topic: 'Concurrency',
        goal: 'No lost writes',
        background: '',
        referenceUrls: [],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 0,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    };

    await saveDebate(session);

    const msg = (id: string): ChatMessage => ({
      id,
      turn: 0,
      senderType: 'user',
      senderId: 'user',
      senderName: 'You',
      content: id,
      timestamp: '2026-12-11T00:00:00.000Z',
    });

    await Promise.all([
      updateDebate('session-lock', (s) => {
        s.messages.push(msg('a'));
      }),
      updateDebate('session-lock', (s) => {
        s.messages.push(msg('b'));
      }),
    ]);

    const final = await getDebate('session-lock');
    expect(final?.messages.map((m) => m.id).sort()).toEqual(['a', 'b']);
    expect(await updateDebate('missing-session', () => {})).toBeNull();
  });

  it('repairs an outcome that was persisted in an unrenderable shape', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    const legacy = {
      id: 'session-legacy',
      title: 'Legacy',
      status: 'completed',
      scenario: {
        topic: 'Legacy data',
        goal: 'Keep the dashboard alive',
        background: '',
        referenceUrls: [],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 6,
      outcome: {
        reachedConsensus: true,
        headline: 'Old report',
        summary: 'Old summary',
        agreements: [{ broken: true }],
        conflicts: [{}],
        keyEvidence: 'not an array',
        nextSteps: [],
        generatedAt: '2026-01-01T00:00:00.000Z',
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    await fs.writeFile(
      path.join(tmpDir, 'session-legacy.json'),
      JSON.stringify(legacy),
      'utf-8'
    );

    const session = await getDebate('session-legacy');
    expect(session?.outcome?.headline).toBe('Old report');
    expect(session?.outcome?.agreements).toEqual([]);
    expect(session?.outcome?.conflicts[0].positions).toEqual([]);
    expect(session?.outcome?.keyEvidence).toEqual([]);
  });

  it('hands out an isolated copy so a reader cannot corrupt the stored session', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    await saveDebate({
      id: 'session-copy',
      title: 'Copy Test',
      status: 'running',
      scenario: {
        topic: 'Isolation',
        goal: 'no shared state',
        background: '',
        referenceUrls: [],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [
        {
          id: 'm1',
          turn: 1,
          senderType: 'agent',
          senderId: 'a1',
          senderName: 'Agent',
          content: 'first',
          timestamp: '2026-12-11T00:00:00.000Z',
        },
      ],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 1,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    });

    const first = await getDebate('session-copy');
    expect(first).not.toBeNull();
    first!.messages.push({
      id: 'injected',
      turn: 2,
      senderType: 'user',
      senderId: 'user',
      senderName: 'You',
      content: 'injected',
      timestamp: '2026-12-11T00:00:00.000Z',
    });
    first!.messages[0].content = 'tampered';
    first!.scenario.maxTurns = 999;
    first!.status = 'draft';

    const second = await getDebate('session-copy');
    expect(second?.messages.map((m) => m.id)).toEqual(['m1']);
    expect(second?.messages[0].content).toBe('first');
    expect(second?.scenario.maxTurns).toBe(6);
    expect(second?.status).toBe('running');
  });

  it('persists an entry that was edited in place instead of silently dropping it', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    const message = (id: string, content: string, turn: number) => ({
      id,
      turn,
      senderType: 'agent' as const,
      senderId: 'a1',
      senderName: 'Agent',
      content,
      timestamp: '2026-12-11T00:00:00.000Z',
    });

    await saveDebate({
      id: 'session-inplace',
      title: 'In place',
      status: 'running',
      scenario: {
        topic: 'In place edits',
        goal: 'must reach the disk',
        background: '',
        referenceUrls: [],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [message('a', 'first', 1)],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 1,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    });

    await updateDebate('session-inplace', (s) => {
      s.messages[0].content = 'edited';
      s.messages.push(message('b', 'second', 2));
    });

    const loaded = await getDebate('session-inplace');
    expect(loaded?.messages.map((m) => m.content)).toEqual(['edited', 'second']);

    // The edit has to be in the transcript file, not only in the in-memory copy.
    const log = await fs.readFile(path.join(tmpDir, 'session-inplace.log.jsonl'), 'utf-8');
    expect(log).toContain('"edited"');
    expect(log).toContain('"second"');
  });

  it('migrates a legacy session to disk without dropping its transcript', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    const legacy = {
      id: 'legacy-migrate',
      title: 'Legacy',
      status: 'paused',
      scenario: {
        topic: 'Old format',
        goal: 'migrate without loss',
        background: '',
        referenceUrls: [],
        maxTurns: 4,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [
        {
          id: 'old-1',
          turn: 1,
          senderType: 'agent',
          senderId: 'a1',
          senderName: 'Old Agent',
          content: 'Legacy message',
          timestamp: '2026-12-11T00:00:00.000Z',
        },
      ],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 1,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    };

    await fs.writeFile(
      path.join(tmpDir, 'legacy-migrate.json'),
      JSON.stringify(legacy, null, 2),
      'utf-8'
    );

    await updateDebate('legacy-migrate', (s) => {
      s.messages.push({
        id: 'new-1',
        turn: 2,
        senderType: 'user',
        senderId: 'user',
        senderName: 'You',
        content: 'migrated',
        timestamp: '2026-12-11T00:00:00.000Z',
      });
    });

    // The transcript on disk has to hold the old message too, not only the new one.
    const logRaw = await fs.readFile(path.join(tmpDir, 'legacy-migrate.log.jsonl'), 'utf-8');
    const lines = logRaw.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]).d.content).toBe('Legacy message');
    expect(JSON.parse(lines[1]).d.content).toBe('migrated');

    // The stale single-file version is gone.
    const legacyStillThere = await fs
      .access(path.join(tmpDir, 'legacy-migrate.json'))
      .then(() => true, () => false);
    expect(legacyStillThere).toBe(false);
  });

  it('keeps a message that follows a torn transcript line', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    await saveDebate({
      id: 'session-torn',
      title: 'Torn Test',
      status: 'running',
      scenario: {
        topic: 'Torn',
        goal: 'keep going',
        background: '',
        referenceUrls: [],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [
        {
          id: 'm1',
          turn: 1,
          senderType: 'agent',
          senderId: 'a1',
          senderName: 'Agent',
          content: 'first',
          timestamp: '2026-12-11T00:00:00.000Z',
        },
      ],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 1,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    });

    // Simulate an append that was cut off in the middle of a line.
    const logPath = path.join(tmpDir, 'session-torn.log.jsonl');
    const raw = await fs.readFile(logPath, 'utf-8');
    await fs.writeFile(logPath, raw + '{"k":"m","d":{"id":"broken"', 'utf-8');

    await updateDebate('session-torn', (s) => {
      s.messages.push({
        id: 'm2',
        turn: 2,
        senderType: 'user',
        senderId: 'user',
        senderName: 'You',
        content: 'after the tear',
        timestamp: '2026-12-11T00:00:00.000Z',
      });
    });

    const loaded = await getDebate('session-torn');
    expect(loaded?.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('lists a session without reading its transcript', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    await saveDebate({
      id: 'session-list',
      title: 'List Test',
      status: 'draft',
      scenario: {
        topic: 'Listing',
        goal: 'meta only',
        background: '',
        referenceUrls: [],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 0,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    });

    // The summary only needs the meta file, so a missing transcript is fine.
    await fs.rm(path.join(tmpDir, 'session-list.log.jsonl'));
    const summaries = await listDebates();
    expect(summaries.map((s) => s.id)).toContain('session-list');
  });

  it('reports a session as deleted when it disappears while it is being read', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    await saveDebate({
      id: 'session-vanish',
      title: 'Vanish Test',
      status: 'running',
      scenario: {
        topic: 'Vanishing',
        goal: 'deleted mid-read',
        background: '',
        referenceUrls: [],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [
        {
          id: 'm1',
          turn: 1,
          senderType: 'agent',
          senderId: 'a1',
          senderName: 'Agent',
          content: 'first',
          timestamp: '2026-12-11T00:00:00.000Z',
        },
      ],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 1,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    });

    const metaPath = path.join(tmpDir, 'session-vanish.meta.json');

    // Touch the meta file so the cached copy is stale and the next read
    // really goes to the files.
    const metaRaw = await fs.readFile(metaPath, 'utf-8');
    await fs.writeFile(metaPath, metaRaw.replace('Vanish Test', 'Vanish Test!'), 'utf-8');

    const realReadFile = fs.readFile;
    // The session is deleted right after its transcript was read, which is
    // exactly the race the meta-last read order has to survive.
    const spy = vi.spyOn(fs, 'readFile').mockImplementation(((
      file: string,
      options?: BufferEncoding
    ) => {
      return (async () => {
        const content = await realReadFile(file, options);
        if (file.endsWith('.log.jsonl')) {
          await fs.unlink(metaPath);
        }
        return content;
      })();
    }) as unknown as typeof fs.readFile);

    try {
      expect(await getDebate('session-vanish')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('removes a stale single-file version left behind by an interrupted migration', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-test-'));
    tempDirs.push(tmpDir);
    process.env.AGENT_DEBATE_DATA_DIR = tmpDir;

    await saveDebate({
      id: 'session-stale',
      title: 'Stale Test',
      status: 'running',
      scenario: {
        topic: 'Stale',
        goal: 'clean up the leftover',
        background: '',
        referenceUrls: [],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 20,
      },
      agents: [],
      messages: [],
      stanceHistory: [],
      researchLog: [],
      currentTurn: 0,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    });

    // A migration that was interrupted between writing the meta file and
    // removing the old one leaves the single-file version behind.
    const legacyPath = path.join(tmpDir, 'session-stale.json');
    await fs.writeFile(legacyPath, JSON.stringify({ id: 'session-stale', messages: [] }), 'utf-8');

    await updateDebate('session-stale', (s) => {
      s.currentTurn = 1;
    });

    const stillThere = await fs
      .access(legacyPath)
      .then(() => true, () => false);
    expect(stillThere).toBe(false);
  });
});
