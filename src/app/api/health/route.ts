import { NextResponse } from 'next/server';
import { isAuthRequired } from '@/lib/auth';
import { getProviderStatus } from '@/lib/llm';

export const dynamic = 'force-dynamic';

export async function GET() {
  // The health probe stays reachable so the UI can tell whether an access
  // token is required before it can talk to the rest of the API.
  const status = getProviderStatus();
  return NextResponse.json({
    ...status,
    authRequired: isAuthRequired(),
  });
}
