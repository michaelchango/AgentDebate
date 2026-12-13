import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isAuthorized, unauthorizedResponse } from '@/lib/auth';
import { getRequestLocale, translate, type Locale } from '@/lib/i18n';
import { findProfile, getSettings, type AppSettings } from '@/lib/settings';
import { getDebate, updateDebate } from '@/lib/storage';
import type { AgentModelConfig } from '@/lib/types';

export const dynamic = 'force-dynamic';

const requiredText = (max: number) => z.string().trim().min(1).max(max);

/**
 * Only the presentation and model fields can change here. The id and the set
 * of agents are fixed, because the stance history is keyed by agent id.
 * Note that @mentions are matched by name, so renaming an agent changes which
 * messages address it.
 */
function buildPatchAgentsSchema(locale: Locale) {
  const t = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars);

  return z.object({
    agents: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(64),
          name: requiredText(80),
          role: requiredText(120),
          avatar: z.string().trim().max(16).optional().default('🤖'),
          color: z
            .string()
            .trim()
            .regex(/^#[0-9a-fA-F]{3,8}$/, t('Agent color must be a hex value such as #07C160')),
          persona: requiredText(2000),
          initialThesis: requiredText(1000),
          modelConfig: z
            .object({
              profileId: z.string().trim().max(64).optional(),
              provider: z.enum(['openai', 'gemini', 'anthropic']).optional(),
              model: z.string().trim().max(200).optional(),
              baseUrl: z
                .string()
                .trim()
                .regex(/^https?:\/\/\S+$/i, t('Model base URL must start with http:// or https://'))
                .optional(),
            })
            .optional(),
        })
      )
      .min(1)
      .max(6)
      .superRefine((agents, ctx) => {
        const ids = new Set<string>();
        const names = new Set<string>();
        agents.forEach((agent, index) => {
          if (ids.has(agent.id)) {
            // Two entries for the same agent would overwrite each other and
            // leave the other agent untouched.
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [index, 'id'],
              message: t('Duplicate agent id "{id}"', { id: agent.id }),
            });
          }
          ids.add(agent.id);

          const name = agent.name.toLowerCase();
          if (names.has(name)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [index, 'name'],
              message: t('Duplicate agent name "{name}"', { name: agent.name }),
            });
          }
          names.add(name);
        });
      }),
  });
}

/**
 * Keeps a model override that still names the previous profile's default
 * model from being sent to the new endpoint, where that model does not exist.
 * The editor clears the override when the profile changes; the server drops it
 * as well, so a hand-made request cannot silently break the agent.
 */
function normalizeModelConfig(
  previous: AgentModelConfig | undefined,
  next: AgentModelConfig | undefined,
  settings: AppSettings
): AgentModelConfig | undefined {
  if (!next) return undefined;
  if (!(next.profileId || next.provider || next.model || next.baseUrl)) return undefined;

  const previousProfileId = previous?.profileId;
  const nextProfileId = next.profileId;
  if (previousProfileId && nextProfileId && previousProfileId !== nextProfileId && next.model) {
    const previousProfile = findProfile(settings, previousProfileId);
    if (previousProfile && previousProfile.defaultModel === next.model) {
      return { ...next, model: undefined };
    }
  }

  return next;
}

/**
 * Updates the agents of an existing discussion. The change applies from the
 * next turn: a turn that is already in flight keeps the agent it started with.
 */
export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);
  const { id } = await context.params;

  const session = await getDebate(id);
  if (!session) {
    return NextResponse.json(
      { error: translate(locale, 'Debate session not found') },
      { status: 404 }
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = buildPatchAgentsSchema(locale).safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return NextResponse.json(
      {
        error: first?.message || translate(locale, 'Invalid payload'),
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const existing = new Set(session.agents.map((agent) => agent.id));
  const unknown = parsed.data.agents.find((agent) => !existing.has(agent.id));
  if (unknown || parsed.data.agents.length !== existing.size) {
    return NextResponse.json(
      {
        error: translate(
          locale,
          'Agents can be edited but not added or removed. Unknown agent: "{id}".',
          { id: unknown?.id || '' }
        ),
      },
      { status: 400 }
    );
  }

  // A profile reference is resolved when the debate runs, so an unknown id has
  // to be rejected here instead of failing halfway through a turn.
  const settings = getSettings();
  const unknownProfile = parsed.data.agents
    .map((agent) => agent.modelConfig?.profileId)
    .find((profileId) => profileId && !findProfile(settings, profileId));
  if (unknownProfile) {
    return NextResponse.json(
      {
        error: translate(locale, 'Model profile "{id}" does not exist. Pick one in Settings.', {
          id: unknownProfile,
        }),
      },
      { status: 400 }
    );
  }

  const updated = await updateDebate(id, (latest) => {
    for (const patch of parsed.data.agents) {
      const agent = latest.agents.find((candidate) => candidate.id === patch.id);
      if (!agent) continue;
      agent.name = patch.name.trim();
      agent.role = patch.role.trim();
      agent.avatar = patch.avatar || '🤖';
      agent.color = patch.color;
      agent.persona = patch.persona.trim();
      agent.initialThesis = patch.initialThesis.trim();
      agent.modelConfig = normalizeModelConfig(agent.modelConfig, patch.modelConfig, settings);
    }
  });

  if (!updated) {
    return NextResponse.json(
      { error: translate(locale, 'Debate session not found') },
      { status: 404 }
    );
  }

  return NextResponse.json({ session: updated });
}
