import { NextResponse } from 'next/server';
import { isAuthorized, unauthorizedResponse } from '@/lib/auth';
import { getRequestLocale, translate } from '@/lib/i18n';
import {
  buildClosingMessage,
  generateDebateOutcome,
  pauseDebateRun,
  waitForDebateIdle,
} from '@/lib/orchestrator';
import { getDebate, updateDebate } from '@/lib/storage';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);

  try {
    const { id } = await context.params;
    pauseDebateRun(id);

    // Let the aborted run settle first, so the report covers every message
    // that was produced before the pause landed.
    await waitForDebateIdle(id);

    const session = await getDebate(id);
    if (!session) {
      return NextResponse.json(
        { error: translate(locale, 'Debate session not found') },
        { status: 404 }
      );
    }

    // Nothing to synthesize yet: only the "discussion created" notice exists.
    if (!session.messages.some((m) => m.senderType !== 'system')) {
      return NextResponse.json(
        {
          error: translate(
            locale,
            'The debate has no agent or participant messages to synthesize yet.'
          ),
        },
        { status: 400 }
      );
    }

    // The run may have finished on its own while the request was in flight and
    // already written a report that covers the whole transcript.
    const lastMessageAt = session.messages.length
      ? session.messages[session.messages.length - 1].timestamp
      : '';
    if (session.outcome && session.outcome.generatedAt >= lastMessageAt) {
      const completed = await updateDebate(id, (latest) => {
        latest.status = 'completed';
        latest.lastError = undefined;
      });
      return NextResponse.json({ outcome: session.outcome, session: completed ?? session });
    }

    const outcome = await generateDebateOutcome(session, undefined, locale);
    // The moderator closes the discussion with a statement, so the chat does
    // not stop without a word.
    const closing = buildClosingMessage(session, outcome, locale);
    // The report covers the closing statement as well, so it must not look stale.
    const reported = { ...outcome, generatedAt: closing.timestamp };
    const saved = await updateDebate(id, (latest) => {
      latest.outcome = reported;
      latest.status = 'completed';
      latest.lastError = undefined;
      latest.messages.push(closing);
    });

    return NextResponse.json({ outcome: reported, session: saved ?? session });
  } catch (err) {
    return NextResponse.json(
      { error: (err as Error).message || translate(locale, 'Failed to generate outcome') },
      { status: 500 }
    );
  }
}
