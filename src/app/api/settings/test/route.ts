import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isAuthorized, unauthorizedResponse } from '@/lib/auth';
import { getRequestLocale, translate } from '@/lib/i18n';
import { listModels, resolveProfileProvider, testProvider } from '@/lib/llm';
import { findProfile, getSettings } from '@/lib/settings';
import type { LLMProvider } from '@/lib/types';

export const dynamic = 'force-dynamic';

const TestSchema = z.object({
  action: z.enum(['test', 'models']),
  /** Uses the stored key when the endpoint is unchanged. */
  profileId: z.string().trim().max(64).optional(),
  model: z.string().trim().max(120).optional(),
  /** Unsaved form values; anything set here wins over the stored profile. */
  profile: z
    .object({
      provider: z.enum(['openai', 'gemini', 'anthropic']).optional(),
      baseUrl: z.string().trim().max(300).optional(),
      defaultModel: z.string().trim().max(120).optional(),
      apiKey: z.string().trim().max(400).optional(),
    })
    .optional(),
});

/**
 * Verifies a profile before it is saved, and lists the models an endpoint
 * offers so the UI does not depend on typed model names.
 */
export async function POST(req: Request) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);

  const body = await req.json().catch(() => null);
  const parsed = TestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        message: parsed.error.issues[0]?.message || translate(locale, 'Invalid request'),
      },
      { status: 400 }
    );
  }

  const { action, profileId, model, profile: draft } = parsed.data;
  const stored = findProfile(getSettings(), profileId);

  const provider: LLMProvider = draft?.provider || stored?.provider || 'openai';
  const baseUrl = draft?.baseUrl ?? stored?.baseUrl;
  const defaultModel = draft?.defaultModel || stored?.defaultModel || '';

  // The stored key only goes to the endpoint it was saved with: a draft that
  // changes the provider or the endpoint has to bring its own key.
  const sameEndpoint =
    Boolean(stored) &&
    provider === stored!.provider &&
    (baseUrl || '') === (stored!.baseUrl || '');
  const apiKey = draft?.apiKey || (sameEndpoint ? stored?.apiKey : undefined);

  if (action === 'test' && !defaultModel && !model) {
    return NextResponse.json(
      { ok: false, message: translate(locale, 'A model is required to test the connection.') },
      { status: 400 }
    );
  }

  const resolved = resolveProfileProvider(
    {
      id: stored?.id || 'draft',
      name: stored?.name || 'draft',
      provider,
      baseUrl,
      apiKey,
      defaultModel,
    },
    model || undefined
  );

  try {
    if (action === 'models') {
      const models = await listModels(resolved, locale);
      return NextResponse.json({ ok: true, models });
    }

    const reply = await testProvider(resolved, locale);
    return NextResponse.json({
      ok: true,
      message: translate(locale, 'Connected. {model} replied: {reply}', {
        model: resolved.model,
        reply: reply.trim().slice(0, 80),
      }),
    });
  } catch (err) {
    return NextResponse.json({ ok: false, message: (err as Error).message.slice(0, 400) });
  }
}
