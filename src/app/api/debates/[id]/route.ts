import { NextResponse } from 'next/server';
import { isAuthorized, unauthorizedResponse } from '@/lib/auth';
import { isDebateRunning } from '@/lib/orchestrator';
import { deleteDebate, getDebate, updateDebate } from '@/lib/storage';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const { id } = await context.params;
  const session = await getDebate(id);
  if (!session) {
    return NextResponse.json({ error: 'Debate session not found' }, { status: 404 });
  }

  // Recover cleanly if a previous server instance died mid-run
  if (session.status === 'running' && !isDebateRunning(id)) {
    const recovered = await updateDebate(id, (latest) => {
      if (latest.status === 'running') {
        latest.status = 'paused';
      }
    });
    return NextResponse.json({ session: recovered ?? session });
  }

  return NextResponse.json({ session });
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const { id } = await context.params;
  if (isDebateRunning(id)) {
    return NextResponse.json({ error: 'Pause debate before deleting' }, { status: 409 });
  }
  const deleted = await deleteDebate(id);
  if (!deleted) {
    return NextResponse.json({ error: 'Debate session not found' }, { status: 404 });
  }
  return NextResponse.json({ deleted: true });
}
