import { apiFetch } from './client';
import type { MaterialRef } from './types';

/** The file types the picker offers and the server accepts. */
export const MATERIAL_ACCEPT =
  '.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.log,.yaml,.yml,.html,.htm,.xml';

/** Uploads documents to a discussion and returns the attached material list. */
export async function uploadMaterials(
  sessionId: string,
  files: File[]
): Promise<MaterialRef[]> {
  if (files.length === 0) return [];
  const form = new FormData();
  for (const file of files) form.append('files', file);

  const res = await apiFetch(`/api/debates/${encodeURIComponent(sessionId)}/materials`, {
    method: 'POST',
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Upload failed');
  return (data.materials || []) as MaterialRef[];
}

/** Removes a document from a discussion and returns the remaining list. */
export async function removeMaterial(
  sessionId: string,
  materialId: string
): Promise<MaterialRef[]> {
  const res = await apiFetch(
    `/api/debates/${encodeURIComponent(sessionId)}/materials?id=${encodeURIComponent(materialId)}`,
    { method: 'DELETE' }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Delete failed');
  return (data.materials || []) as MaterialRef[];
}
