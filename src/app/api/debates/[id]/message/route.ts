import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isAuthorized, unauthorizedResponse } from '@/lib/auth';
import { extractMentions } from '@/lib/stance';
import { getDebate, updateDebate } from '@/lib/storage';
import type { ChatMessage } from '@/lib/types';

const UserMessageSchema = z.object({
  content: z.string().trim().min(1).max(4000),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  try {
    const { id } = await context.params;
    const body = UserMessageSchema.parse(await req.json());
    const snapshot = await getDebate(id);
    if (!snapshot) {
      return NextResponse.json({ error: 'Debate session not found' }, { status: 404 });
    }

    const msg: ChatMessage = {
      id: crypto.randomUUID(),
      turn: snapshot.currentTurn,
      senderType: 'user',
      senderId: 'user',
      senderName: 'You',
      senderRole: 'Participant',
      avatar: '👤',
      color: '#07C160',
      content: body.content.trim(),
      mentions: [],
      timestamp: new Date().toISOString(),
    };

    const saved = await updateDebate(id, (session) => {
      // Mentions and the turn number are resolved against the locked state, so
      // a message posted mid-debate still points at the right turn and speaker.
      msg.mentions = extractMentions(body.content, session.agents);
      msg.turn = session.currentTurn;

      session.messages.push(msg);
      if (session.status === 'completed') {
        session.status = 'paused';
      }
      // A human interjection reopens a discussion the moderator had ended, so
      // "Continue" runs new turns instead of just replaying the old report.
      session.moderatorConcluded = undefined;
    });

    if (!saved) {
      return NextResponse.json({ error: 'Debate session not found' }, { status: 404 });
    }

    return NextResponse.json({ message: msg, session: saved }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message || 'Invalid message' }, { status: 400 });
  }
}
