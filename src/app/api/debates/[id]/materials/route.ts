import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { isAuthorized, unauthorizedResponse } from '@/lib/auth';
import { getRequestLocale, translate } from '@/lib/i18n';
import {
  MAX_MATERIALS,
  MAX_MATERIAL_BYTES,
  deleteMaterialFiles,
  extractMaterialText,
  isSupportedMaterial,
  saveMaterialText,
} from '@/lib/materials';
import { getDebate, updateDebate } from '@/lib/storage';
import type { MaterialRef } from '@/lib/types';

export const dynamic = 'force-dynamic';

/**
 * The documents a participant uploaded for this discussion. Only the text is
 * kept, and it never leaves the machine the app runs on.
 */
export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);
  const { id } = await context.params;

  const session = await getDebate(id);
  if (!session) {
    return NextResponse.json(
      { error: translate(locale, 'Debate session not found') },
      { status: 404 }
    );
  }

  return NextResponse.json({ materials: session.scenario.materials ?? [] });
}

/** Uploads one or more documents and attaches them to the discussion. */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);
  const { id } = await context.params;

  const session = await getDebate(id);
  if (!session) {
    return NextResponse.json(
      { error: translate(locale, 'Debate session not found') },
      { status: 404 }
    );
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json(
      { error: translate(locale, 'Invalid upload') },
      { status: 400 }
    );
  }

  const files = form
    .getAll('files')
    .filter((entry): entry is File => entry instanceof File);
  if (files.length === 0) {
    return NextResponse.json(
      { error: translate(locale, 'No file was uploaded.') },
      { status: 400 }
    );
  }

  const existing = session.scenario.materials ?? [];
  if (existing.length + files.length > MAX_MATERIALS) {
    return NextResponse.json(
      {
        error: translate(locale, 'Too many materials (limit {limit}).', {
          limit: MAX_MATERIALS,
        }),
      },
      { status: 400 }
    );
  }

  const added: MaterialRef[] = [];
  const problems: string[] = [];

  for (const file of files) {
    if (!isSupportedMaterial(file.name)) {
      problems.push(
        translate(locale, 'Unsupported file type: {name}', { name: file.name })
      );
      continue;
    }
    if (file.size > MAX_MATERIAL_BYTES) {
      problems.push(
        translate(locale, 'The file is too large (max {max} KB): {name}', {
          max: Math.round(MAX_MATERIAL_BYTES / 1000),
          name: file.name,
        })
      );
      continue;
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const text = extractMaterialText(file.name, buffer);
    if (!text.trim()) {
      problems.push(
        translate(locale, 'The file has no readable text: {name}', { name: file.name })
      );
      continue;
    }

    const materialId = crypto.randomUUID();
    added.push(await saveMaterialText(id, materialId, file.name, text));
  }

  if (added.length === 0) {
    return NextResponse.json(
      {
        error: problems[0] || translate(locale, 'No file was uploaded.'),
        problems,
      },
      { status: 400 }
    );
  }

  const updated = await updateDebate(id, (latest) => {
    latest.scenario.materials = [...(latest.scenario.materials ?? []), ...added];
  });

  if (!updated) {
    // The discussion disappeared while the files were being read.
    await deleteMaterialFiles(id, added.map((ref) => ref.id));
    return NextResponse.json(
      { error: translate(locale, 'Debate session not found') },
      { status: 404 }
    );
  }

  return NextResponse.json(
    { materials: updated.scenario.materials ?? [], session: updated, problems },
    { status: 201 }
  );
}

/** Removes a document from the discussion and deletes its text. */
export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);
  const { id } = await context.params;

  const materialId = new URL(req.url).searchParams.get('id');
  if (!materialId) {
    return NextResponse.json(
      { error: translate(locale, 'Invalid payload') },
      { status: 400 }
    );
  }

  const updated = await updateDebate(id, (latest) => {
    latest.scenario.materials = (latest.scenario.materials ?? []).filter(
      (ref) => ref.id !== materialId
    );
  });

  if (!updated) {
    return NextResponse.json(
      { error: translate(locale, 'Debate session not found') },
      { status: 404 }
    );
  }

  await deleteMaterialFiles(id, [materialId]);

  return NextResponse.json({ materials: updated.scenario.materials ?? [] });
}
