import { isAuthorized, unauthorizedResponse } from '@/lib/auth';
import { getRequestLocale, translate } from '@/lib/i18n';
import {
  isDebateRunning,
  markRunClientDisconnected,
  runDebateLoop,
  subscribeToRun,
} from '@/lib/orchestrator';
import { getDebate } from '@/lib/storage';
import type { SSEEvent } from '@/lib/types';

export const dynamic = 'force-dynamic';

const HEARTBEAT_MS = 15_000;

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);
  const { id } = await context.params;
  const existing = await getDebate(id);
  if (!existing) {
    return new Response(
      JSON.stringify({ error: translate(locale, 'Debate session not found') }),
      {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let attached = false;
      let unsubscribe: (() => void) | null = null;

      const sendRaw = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const send = (event: SSEEvent) => sendRaw(`data: ${JSON.stringify(event)}\n\n`);
      const sendComment = (text: string) => sendRaw(`: ${text}\n\n`);

      // Keeps proxies from dropping the connection while long LLM calls stay silent.
      const heartbeat = setInterval(() => sendComment('ping'), HEARTBEAT_MS);

      const onAbort = () => {
        // Detaching never pauses the run by itself: the orchestrator gives a
        // reconnecting client a grace period and only pauses once nobody is
        // watching, so a page reload keeps the debate alive.
        cleanup();
        markRunClientDisconnected(id, !attached);
      };

      const cleanup = () => {
        clearInterval(heartbeat);
        unsubscribe?.();
        unsubscribe = null;
        req.signal.removeEventListener('abort', onAbort);
      };

      const finish = () => {
        cleanup();
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // ignore already closed
          }
        }
      };

      req.signal.addEventListener('abort', onAbort, { once: true });

      // Re-attach mode: the debate is already running, so just mirror its events.
      if (isDebateRunning(id)) {
        let ready = false;
        let ended = false;
        const pending: SSEEvent[] = [];

        const flush = () => {
          ready = true;
          for (const event of pending.splice(0)) {
            send(event);
          }
          if (ended) {
            finish();
          }
        };

        // Buffer events until the snapshot has been sent, so the client never sees
        // an event that the older snapshot would then overwrite.
        const detach = subscribeToRun(id, (event) => {
          if (event.type === 'stream_end') {
            if (ready) {
              finish();
            } else {
              ended = true;
            }
            return;
          }
          if (ready) {
            send(event);
          } else {
            pending.push(event);
          }
        });

        if (detach) {
          attached = true;
          unsubscribe = detach;
          void getDebate(id)
            .then((session) => {
              if (session && !closed) {
                send({ type: 'session_snapshot', session });
              }
            })
            .catch(() => {
              // Snapshot is best effort; buffered events still follow.
            })
            .finally(flush);
          return;
        }
      }

      runDebateLoop(id, send, locale)
        .catch((err) => {
          send({
            type: 'error',
            message: (err as Error).message || translate(locale, 'Stream failed'),
          });
        })
        .finally(finish);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
