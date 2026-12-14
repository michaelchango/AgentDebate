import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PATCH as patchAgents } from '@/app/api/debates/[id]/agents/route';
import { PATCH as patchScenario } from '@/app/api/debates/[id]/scenario/route';
import { POST as createDebate } from '@/app/api/debates/route';
import {
  DELETE as deleteMaterials,
  POST as postMaterials,
} from '@/app/api/debates/[id]/materials/route';
import { readMaterialText } from '../materials';
import { getDebate, saveDebate } from '../storage';
import type { DebateSession } from '../types';

/**
 * Tests for the routes that edit a running discussion. They are called the
 * way the client calls them, so the status codes and the stored result are
 * covered together.
 */

const tempDirs: string[] = [];

afterEach(async () => {
  delete process.env.AGENT_DEBATE_DATA_DIR;
  delete process.env.AGENT_DEBATE_SETTINGS_FILE;
  delete process.env.AGENT_DEBATE_UPLOADS_DIR;
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function makeAgent(id: string, name: string, modelConfig?: DebateSession['agents'][number]['modelConfig']) {
  return {
    id,
    name,
    role: 'Role ' + id,
    avatar: name[0],
    color: '#111111',
    persona: 'Persona ' + name,
    initialStanceScore: 10,
    initialThesis: 'Thesis ' + name,
    modelConfig,
  };
}

async function setupSession(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-debate-api-'));
  tempDirs.push(dir);
  process.env.AGENT_DEBATE_DATA_DIR = dir;
  process.env.AGENT_DEBATE_SETTINGS_FILE = path.join(dir, 'settings.json');
  process.env.AGENT_DEBATE_UPLOADS_DIR = path.join(dir, 'uploads');
  await fs.writeFile(
    process.env.AGENT_DEBATE_SETTINGS_FILE,
    JSON.stringify({
      profiles: [
        { id: 'p1', name: 'One', provider: 'openai', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k1', defaultModel: 'model-one' },
        { id: 'p2', name: 'Two', provider: 'openai', baseUrl: 'http://127.0.0.1:2/v1', apiKey: 'k2', defaultModel: 'model-two' },
      ],
      defaultProfileId: 'p1',
      search: { provider: 'auto' },
    }),
    'utf-8'
  );

  const session: DebateSession = {
    id: 'api-session',
    title: 'API Session',
    status: 'paused',
    scenario: {
      topic: 'API topic',
      goal: 'API goal',
      background: '',
      referenceUrls: ['https://example.com/first'],
      maxTurns: 6,
      language: 'en',
      consensusThreshold: 25,
    },
    agents: [
      makeAgent('agent-1', 'Alex', { profileId: 'p1', model: 'model-one' }),
      makeAgent('agent-2', 'Maya', { profileId: 'p1', model: 'model-one' }),
    ],
    messages: [],
    stanceHistory: [],
    researchLog: [],
    currentTurn: 1,
    fetchedBackgroundContext: [
      { url: 'https://example.com/first', title: 'First', content: 'body' },
    ],
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
  };

  await saveDebate(session);
  return session.id;
}

function agentsRequest(id: string, agents: unknown[]): Request {
  return new Request(`http://localhost/api/debates/${id}/agents`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agents }),
  });
}

function scenarioRequest(id: string, scenario: Record<string, unknown>): Request {
  return new Request(`http://localhost/api/debates/${id}/scenario`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'API Session', scenario }),
  });
}

const context = (id: string) => ({ params: Promise.resolve({ id }) });

describe('editing a running discussion', () => {
  it('refuses a payload that names the same agent twice', async () => {
    const id = await setupSession();

    const res = await patchAgents(
      agentsRequest(id, [
        makeAgent('agent-1', 'Alex Renamed', { profileId: 'p1' }),
        makeAgent('agent-1', 'Maya', { profileId: 'p1' }),
      ]),
      context(id)
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(String(body.error)).toMatch(/duplicate agent id/i);

    // Nothing was written: both agents keep their old values.
    const session = await getDebate(id);
    expect(session?.agents[0].name).toBe('Alex');
    expect(session?.agents[1].name).toBe('Maya');
  });

  it('drops a model override that still names the previous profile', async () => {
    const id = await setupSession();

    const res = await patchAgents(
      agentsRequest(id, [
        makeAgent('agent-1', 'Alex', { profileId: 'p2', model: 'model-one' }),
        makeAgent('agent-2', 'Maya', { profileId: 'p2', model: 'model-one' }),
      ]),
      context(id)
    );

    expect(res.status).toBe(200);
    const session = await getDebate(id);
    // The new endpoint does not know "model-one": the override is gone, so
    // the profile's own default model is used.
    expect(session?.agents[0].modelConfig?.profileId).toBe('p2');
    expect(session?.agents[0].modelConfig?.model).toBeUndefined();
  });

  it('keeps a model override that was chosen on purpose', async () => {
    const id = await setupSession();

    const res = await patchAgents(
      agentsRequest(id, [
        makeAgent('agent-1', 'Alex', { profileId: 'p2', model: 'model-two-mini' }),
        makeAgent('agent-2', 'Maya', { profileId: 'p2', model: 'model-two-mini' }),
      ]),
      context(id)
    );

    expect(res.status).toBe(200);
    const session = await getDebate(id);
    expect(session?.agents[0].modelConfig?.model).toBe('model-two-mini');
  });

  it('drops the fetched documents when the reference list changes', async () => {
    const id = await setupSession();

    const res = await patchScenario(
      scenarioRequest(id, {
        topic: 'API topic',
        goal: 'API goal',
        background: '',
        referenceUrls: ['https://example.com/second'],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 25,
      }),
      context(id)
    );

    expect(res.status).toBe(200);
    const session = await getDebate(id);
    expect(session?.scenario.referenceUrls).toEqual(['https://example.com/second']);
    // The documents belonged to the old list, so the next run fetches the new
    // ones instead of silently keeping the old ones.
    expect(session?.fetchedBackgroundContext).toBeUndefined();
  });

  it('keeps the fetched documents when the reference list stays the same', async () => {
    const id = await setupSession();

    const res = await patchScenario(
      scenarioRequest(id, {
        topic: 'New topic',
        goal: 'API goal',
        background: '',
        referenceUrls: ['https://example.com/first'],
        maxTurns: 6,
        language: 'en',
        consensusThreshold: 25,
      }),
      context(id)
    );

    expect(res.status).toBe(200);
    const session = await getDebate(id);
    expect(session?.scenario.topic).toBe('New topic');
    expect(session?.fetchedBackgroundContext).toHaveLength(1);
  });

  it('stores an uploaded document and attaches it to the discussion', async () => {
    const id = await setupSession();
    const form = new FormData();
    form.append(
      'files',
      new File(['The launch date is the 5th of May.'], 'brief.md', { type: 'text/markdown' })
    );

    const res = await postMaterials(
      new Request(`http://localhost/api/debates/${id}/materials`, { method: 'POST', body: form }),
      { params: Promise.resolve({ id }) }
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.materials).toHaveLength(1);
    expect(body.materials[0].name).toBe('brief.md');

    const session = await getDebate(id);
    expect(session?.scenario.materials?.[0]?.id).toBe(body.materials[0].id);

    const text = await readMaterialText(id, body.materials[0]);
    expect(text).toContain('The launch date is the 5th of May.');
  });

  it('refuses a file type it cannot read', async () => {
    const id = await setupSession();
    const form = new FormData();
    form.append('files', new File(['%PDF-1.7'], 'report.pdf', { type: 'application/pdf' }));

    const res = await postMaterials(
      new Request(`http://localhost/api/debates/${id}/materials`, { method: 'POST', body: form }),
      { params: Promise.resolve({ id }) }
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(String(body.error)).toMatch(/unsupported file type/i);
  });

  it('removes an uploaded document again', async () => {
    const id = await setupSession();
    const form = new FormData();
    form.append(
      'files',
      new File(['The launch date is the 5th of May.'], 'brief.md', { type: 'text/markdown' })
    );
    const uploaded = await postMaterials(
      new Request(`http://localhost/api/debates/${id}/materials`, { method: 'POST', body: form }),
      { params: Promise.resolve({ id }) }
    );
    const material = (await uploaded.json()).materials[0];

    const res = await deleteMaterials(
      new Request(`http://localhost/api/debates/${id}/materials?id=${material.id}`, {
        method: 'DELETE',
      }),
      { params: Promise.resolve({ id }) }
    );

    expect(res.status).toBe(200);
    expect((await res.json()).materials).toHaveLength(0);
    const session = await getDebate(id);
    expect(session?.scenario.materials ?? []).toHaveLength(0);
  });

  it('creates a discussion with the default turn budget', async () => {
    await setupSession();

    const res = await createDebate(
      new Request('http://localhost/api/debates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Defaults',
          scenario: {
            topic: 'Default budget',
            goal: 'Check the default number of turns',
            background: '',
            referenceUrls: [],
            language: 'en',
            consensusThreshold: 25,
          },
          agents: [
            {
              id: 'agent-1',
              name: 'Alex',
              role: 'Architect',
              avatar: 'A',
              color: '#111111',
              persona: 'Pragmatic',
              initialStanceScore: 60,
              initialThesis: 'Ship it',
            },
            {
              id: 'agent-2',
              name: 'Maya',
              role: 'PM',
              avatar: 'M',
              color: '#222222',
              persona: 'Cautious',
              initialStanceScore: -60,
              initialThesis: 'Never ship on Friday',
            },
          ],
        }),
      })
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    // No cap and a default of forty turns.
    expect(body.session.scenario.maxTurns).toBe(40);
  });

  it('answers 404 when the discussion is gone', async () => {
    await setupSession();

    const res = await patchAgents(
      agentsRequest('missing-session', [makeAgent('agent-1', 'Alex')]),
      context('missing-session')
    );

    expect(res.status).toBe(404);
  });
});
