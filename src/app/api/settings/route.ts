import { NextResponse } from 'next/server';
import { isAuthorized, unauthorizedResponse } from '@/lib/auth';
import { getRequestLocale, translate } from '@/lib/i18n';
import { getProviderStatus } from '@/lib/llm';
import {
  buildSettingsInputSchema,
  getSettings,
  saveSettings,
  toPublicSettings,
} from '@/lib/settings';

export const dynamic = 'force-dynamic';

/**
 * Model configuration. Keys are stored in a local file and never leave the
 * server: the GET response only carries masked values, and a PUT keeps the
 * stored key when the field is omitted.
 */
export async function GET(req: Request) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);

  return NextResponse.json({
    settings: toPublicSettings(getSettings()),
    status: getProviderStatus(locale),
  });
}

export async function PUT(req: Request) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);

  const body = await req.json().catch(() => null);
  const parsed = buildSettingsInputSchema(locale).safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return NextResponse.json(
      { error: first?.message || translate(locale, 'Invalid settings'), issues: parsed.error.issues },
      { status: 400 }
    );
  }

  const saved = await saveSettings(parsed.data);
  return NextResponse.json({
    settings: toPublicSettings(saved),
    status: getProviderStatus(locale),
  });
}
