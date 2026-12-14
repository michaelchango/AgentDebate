'use client';

import React, { useRef, useState } from 'react';
import { Paperclip, Trash2 } from 'lucide-react';
import { MATERIAL_ACCEPT, removeMaterial, uploadMaterials } from '@/lib/materials-client';
import type { MaterialRef } from '@/lib/types';
import { useI18n } from './I18nProvider';

interface MaterialPickerProps {
  sessionId: string;
  materials: MaterialRef[];
  onChanged: (materials: MaterialRef[]) => void;
}

/**
 * Lets the participant attach local documents to a discussion. The files stay
 * on this machine; the agents only ever see their text.
 */
export function MaterialPicker({ sessionId, materials, onChanged }: MaterialPickerProps) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      onChanged(await uploadMaterials(sessionId, Array.from(files)));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const handleRemove = async (materialId: string) => {
    setBusy(true);
    setError(null);
    try {
      onChanged(await removeMaterial(sessionId, materialId));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
        >
          <Paperclip className="h-3.5 w-3.5" />
          {t('Add material')}
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          accept={MATERIAL_ACCEPT}
          onChange={(e) => void handleFiles(e.target.files)}
        />

        {materials.length === 0 ? (
          <span className="text-[11px] text-slate-500">{t('No material uploaded yet.')}</span>
        ) : (
          materials.map((material) => (
            <span
              key={material.id}
              className="inline-flex max-w-[16rem] items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-[11px] text-slate-600"
            >
              <span className="truncate">{material.name}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRemove(material.id)}
                title={t('Remove material')}
                className="text-slate-400 hover:text-red-600"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </span>
          ))
        )}
      </div>
      {error && <p className="mt-1 text-[11px] text-red-600">{error}</p>}
    </div>
  );
}
