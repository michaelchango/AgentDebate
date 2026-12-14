import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isAuthorized, unauthorizedResponse } from '@/lib/auth';
import { getRequestLocale, translate, type Locale } from '@/lib/i18n';
import { findProfile, getSettings } from '@/lib/settings';
import { listDebates, saveDebate } from '@/lib/storage';
import { AGENT_COLORS } from '@/lib/templates';
import type { DebateSession } from '@/lib/types';

export const dynamic = 'force-dynamic';

/** Trims first, so a whitespace-only value can never pass `min(1)`. */
const requiredText = (max: number) => z.string().trim().min(1).max(max);

/** Validation messages are user-facing, so the schema is built per request language. */
function buildCreateDebateSchema(locale: Locale) {
  const t = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars);

  const AgentSchema = z.object({
    id: z
      .string()
      .trim()
      .regex(
        /^[a-zA-Z0-9_-]{1,64}$/,
        t('Agent id may only contain letters, digits, "-" and "_"')
      )
      .optional(),
    name: requiredText(80),
    role: requiredText(120),
    avatar: z.string().trim().max(16).optional().default('🤖'),
    color: z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{3,8}$/, t('Agent color must be a hex value such as #07C160'))
      .optional(),
    persona: requiredText(2000),
    initialStanceScore: z.number().min(-100).max(100),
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
  });

  return z
    .object({
      title: requiredText(200),
      scenario: z.object({
        topic: z.string().trim().min(3).max(4000),
        goal: requiredText(2000),
        background: z.string().trim().max(8000).optional().default(''),
        referenceUrls: z
          .array(
            z
              .string()
              .trim()
              .regex(/^https?:\/\/\S+$/i, t('Reference URLs must start with http:// or https://'))
          )
          .max(20)
          .optional()
          .default([]),
        maxTurns: z.number().int().min(2).optional().default(40),
        language: z.enum(['auto', 'en', 'zh']).optional().default('auto'),
        consensusThreshold: z.number().int().min(5).max(80).optional().default(25),
        focus: z.string().trim().max(2000).optional(),
      }),
      agents: z.array(AgentSchema).min(2).max(6),
    })
    .superRefine((value, ctx) => {
      // Two agents sharing an id collapse into one in the stance map and break
      // @mention routing, so duplicates are rejected up front.
      const ids = new Set<string>();
      const names = new Set<string>();

      value.agents.forEach((agent, index) => {
        const id = agent.id || `agent-${index + 1}`;
        if (ids.has(id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['agents', index, 'id'],
            message: t('Duplicate agent id "{id}"', { id }),
          });
        }
        ids.add(id);

        const name = agent.name.toLowerCase();
        if (names.has(name)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['agents', index, 'name'],
            message: t('Duplicate agent name "{name}"', { name: agent.name }),
          });
        }
        names.add(name);
      });
    });
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  try {
    const debates = await listDebates();
    return NextResponse.json({ debates });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);
  try {
    const input = buildCreateDebateSchema(locale).parse(await req.json());
    const now = new Date().toISOString();
    const id = `debate-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;

    // A profile reference is resolved when the debate runs, so an unknown id
    // has to be rejected here instead of failing halfway through a turn.
    const settings = getSettings();
    const unknownProfile = input.agents
      .map((a) => a.modelConfig?.profileId)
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

    const agents = input.agents.map((a, idx) => ({
      id: a.id || `agent-${idx + 1}`,
      name: a.name.trim(),
      role: a.role.trim(),
      avatar: a.avatar || '🤖',
      color: a.color || AGENT_COLORS[idx % AGENT_COLORS.length],
      persona: a.persona.trim(),
      initialStanceScore: Math.round(a.initialStanceScore),
      initialThesis: a.initialThesis.trim(),
      modelConfig:
        a.modelConfig &&
        (a.modelConfig.profileId ||
          a.modelConfig.provider ||
          a.modelConfig.model ||
          a.modelConfig.baseUrl)
          ? a.modelConfig
          : undefined,
    }));

    const session: DebateSession = {
      id,
      title: input.title.trim(),
      status: 'draft',
      scenario: {
        ...input.scenario,
        referenceUrls: input.scenario.referenceUrls.map((u) => u.trim()).filter(Boolean),
      },
      agents,
      messages: [
        {
          id: crypto.randomUUID(),
          turn: 0,
          senderType: 'system',
          senderId: 'moderator',
          senderName: 'Moderator',
          content: translate(locale, 'Discussion created: "{title}" · {count} participants', {
            title: input.title.trim(),
            count: agents.length,
          }),
          systemKind: 'status',
          timestamp: now,
        },
      ],
      stanceHistory: agents.map((a) => ({
        turn: 0,
        agentId: a.id,
        score: a.initialStanceScore,
        delta: 0,
        thesis: a.initialThesis,
        shiftReason: 'Initial stance',
        timestamp: now,
      })),
      researchLog: [],
      currentTurn: 0,
      createdAt: now,
      updatedAt: now,
    };

    const saved = await saveDebate(session);
    return NextResponse.json({ session: saved }, { status: 201 });
  } catch (err) {
    const message =
      err instanceof z.ZodError
        ? err.issues.map((i) => `${i.path.join('.') || 'payload'}: ${i.message}`).join('; ')
        : (err as Error).message || translate(locale, 'Invalid payload');
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
