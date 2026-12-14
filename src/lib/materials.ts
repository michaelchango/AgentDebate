import { promises as fs } from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import type { MaterialRef } from './types';

/** Largest file the server accepts. */
export const MAX_MATERIAL_BYTES = 1_000_000;
/** Largest number of files per discussion. */
export const MAX_MATERIALS = 8;
/** Characters kept per file. */
export const MAX_MATERIAL_CHARS = 200_000;
/** Characters of uploaded material that go into a single prompt. */
export const PROMPT_MATERIAL_CHARS = 40_000;

/** The file types that can be turned into text the agents can read. */
const SUPPORTED = /\.(txt|md|markdown|mdown|csv|tsv|json|jsonl|ndjson|log|ya?ml|html?|xml)$/i;

export function isSupportedMaterial(name: string): boolean {
  return SUPPORTED.test(name);
}

export function getUploadsDir(): string {
  return (
    process.env.AGENT_DEBATE_UPLOADS_DIR || path.join(process.cwd(), 'data', 'uploads')
  );
}

export function getSessionUploadsDir(sessionId: string): string {
  const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safe) throw new Error('Invalid session id');
  return path.join(getUploadsDir(), safe);
}

function materialFileName(id: string): string {
  return `${id}.txt`;
}

/**
 * Turns an uploaded file into plain text. HTML is reduced to its readable
 * text, everything else is taken as it is.
 */
export function extractMaterialText(name: string, buffer: Buffer): string {
  if (/\.html?$/i.test(name)) {
    const $ = cheerio.load(buffer.toString('utf-8'));
    $('script, style, noscript, nav, footer, header').remove();
    return $('body').text().replace(/\s+/g, ' ').trim();
  }
  return buffer.toString('utf-8').replace(/\r\n/g, '\n').trim();
}

/**
 * Stores the text of an uploaded file. Only the text is kept: it is what the
 * agents read, and it keeps the transcript and the session file small.
 */
export async function saveMaterialText(
  sessionId: string,
  id: string,
  name: string,
  text: string
): Promise<MaterialRef> {
  const dir = getSessionUploadsDir(sessionId);
  await fs.mkdir(dir, { recursive: true });
  const body =
    text.length > MAX_MATERIAL_CHARS
      ? `${text.slice(0, MAX_MATERIAL_CHARS)}\n\n[…truncated…]`
      : text;
  await fs.writeFile(path.join(dir, materialFileName(id)), body, 'utf-8');
  return {
    id,
    name,
    bytes: Buffer.byteLength(body, 'utf-8'),
    chars: body.length,
  };
}

// The text of a material never changes once it is uploaded, so it is read
// once and kept in memory.
const textCache = new Map<string, string>();

export async function readMaterialText(sessionId: string, ref: MaterialRef): Promise<string> {
  const key = `${sessionId}/${ref.id}`;
  const cached = textCache.get(key);
  if (cached !== undefined) return cached;
  try {
    const raw = await fs.readFile(
      path.join(getSessionUploadsDir(sessionId), materialFileName(ref.id)),
      'utf-8'
    );
    if (textCache.size > 64) textCache.clear();
    textCache.set(key, raw);
    return raw;
  } catch {
    return '';
  }
}

export interface MaterialText {
  name: string;
  text: string;
}

/**
 * The uploaded material that fits into one prompt. Older files are cut off
 * once the budget is used up, so a large upload cannot blow the context
 * window of the model.
 */
export async function loadMaterialTexts(
  sessionId: string,
  refs: MaterialRef[] | undefined
): Promise<MaterialText[]> {
  const out: MaterialText[] = [];
  let budget = PROMPT_MATERIAL_CHARS;
  for (const ref of refs ?? []) {
    if (budget <= 0) break;
    const raw = await readMaterialText(sessionId, ref);
    if (!raw.trim()) continue;
    const text =
      raw.length > budget ? `${raw.slice(0, budget)}\n\n[…truncated…]` : raw;
    budget -= text.length;
    out.push({ name: ref.name, text });
  }
  return out;
}

export async function deleteMaterialFiles(sessionId: string, ids: string[]): Promise<void> {
  const dir = getSessionUploadsDir(sessionId);
  for (const id of ids) {
    textCache.delete(`${sessionId}/${id}`);
    try {
      await fs.unlink(path.join(dir, materialFileName(id)));
    } catch {
      // The file was already gone.
    }
  }
}
