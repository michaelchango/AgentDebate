import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isAuthorized, unauthorizedResponse } from '@/lib/auth';
import { getRequestLocale, translate, type Locale } from '@/lib/i18n';
import { updateDebate } from '@/lib/storage';

export const dynamic = 'force-dynamic';

const requiredText = (max: number) => z.string().trim().min(1).max(max);

/** The scenario fields the creation dialog collects, so they can be reviewed and adjusted later. */
function buildScenarioSchema(locale: Locale) {
  const t = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars);

  return z.object({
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
      maxTurns: z.number().int().min(2),
      language: z.enum(['auto', 'en', 'zh']),
      consensusThreshold: z.number().int().min(5).max(80),
      focus: z.string().trim().max(2000).optional(),
    }),
  });
}

/**
 * Updates the scenario of an existing discussion. The change applies from the
 * next turn; reference URLs added here are fetched the next time the debate
 * starts from a state that has not fetched them yet.
 */
export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);
  const { id } = await context.params;

  const body = await req.json().catch(() => null);
  const parsed = buildScenarioSchema(locale).safeParse(body);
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

  const { title, scenario } = parsed.data;
  const updated = await updateDebate(id, (latest) => {
    latest.title = title.trim();

    const referenceUrls = scenario.referenceUrls.map((url) => url.trim()).filter(Boolean);
    const previousUrls = latest.scenario.referenceUrls;
    const urlsChanged =
      referenceUrls.length !== previousUrls.length ||
      referenceUrls.some((url, index) => url !== previousUrls[index]);

    latest.scenario = {
      ...latest.scenario,
      ...scenario,
      referenceUrls,
    };

    if (urlsChanged) {
      // The fetched documents belong to the previous list. Dropping them makes
      // the next run fetch the new ones instead of silently ignoring them.
      latest.fetchedBackgroundContext = undefined;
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
