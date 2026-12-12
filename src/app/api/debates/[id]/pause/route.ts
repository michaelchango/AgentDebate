import { NextResponse } from 'next/server';
import { isAuthorized, unauthorizedResponse } from '@/lib/auth';
import { getRequestLocale, translate } from '@/lib/i18n';
import { pauseDebateRun, waitForDebateIdle } from '@/lib/orchestrator';
import { updateDebate } from '@/lib/storage';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);
  const { id } = await context.params;
  pauseDebateRun(id);

  // Wait for the aborted run to settle so a reply that was cut in half is
  // already persisted when the client reloads the session.
  await waitForDebateIdle(id);

  const session = await updateDebate(id, (latest) => {
    if (latest.status === 'running') {
      latest.status = 'paused';
    }
  });

  if (!session) {
    return NextResponse.json(
      { error: translate(locale, 'Debate session not found') },
      { status: 404 }
    );
  }

  return NextResponse.json({ status: session.status });
}
