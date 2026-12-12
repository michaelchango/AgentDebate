import { NextResponse } from 'next/server';
import { isAuthRequired } from '@/lib/auth';
import { getRequestLocale } from '@/lib/i18n';
import { getProviderStatus } from '@/lib/llm';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  // The health probe stays reachable so the UI can tell whether an access
  // token is required before it can talk to the rest of the API.
  const status = getProviderStatus(getRequestLocale(req));
  return NextResponse.json({
    ...status,
    authRequired: isAuthRequired(),
  });
}
