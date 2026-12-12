'use client';

import React from 'react';

export default function WorkspaceError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex h-screen w-screen items-center justify-center bg-slate-100 p-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
        <h2 className="text-base font-bold text-slate-900">The workspace failed to render</h2>
        <p className="mt-2 text-xs leading-relaxed text-slate-600">
          {error.message || 'An unexpected rendering error occurred.'}
        </p>
        <button
          type="button"
          onClick={reset}
          className="mt-4 rounded-xl bg-[#07C160] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#06ad56]"
        >
          Try again
        </button>
      </div>
    </div>
  );
}
