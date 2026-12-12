import crypto from 'node:crypto';

/**
 * Optional shared-token guard for the local API.
 *
 * Disabled by default so a single-user local run needs no setup. Set
 * AGENT_DEBATE_ACCESS_TOKEN to require the token on every API call, which
 * keeps unauthenticated clients from spending API quota or tampering with
 * stored debates when the app is reachable beyond localhost.
 */

export const ACCESS_TOKEN_HEADER = 'x-agent-debate-token';

export function getAccessToken(): string {
  return (process.env.AGENT_DEBATE_ACCESS_TOKEN || '').trim();
}

export function isAuthRequired(): boolean {
  return getAccessToken().length > 0;
}

/**
 * The token is only ever read from the header: a query parameter would end up
 * in proxy logs, browser history and Referer headers.
 */
export function extractProvidedToken(req: Request): string {
  const header = req.headers.get(ACCESS_TOKEN_HEADER);
  return header ? header.trim() : '';
}

function tokensMatch(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf-8');
  const b = Buffer.from(provided, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function isAuthorized(req: Request): boolean {
  const expected = getAccessToken();
  if (!expected) return true;
  const provided = extractProvidedToken(req);
  return provided.length > 0 && tokensMatch(expected, provided);
}

export function unauthorizedResponse(): Response {
  return Response.json(
    { error: 'Unauthorized', authRequired: true },
    { status: 401 }
  );
}
