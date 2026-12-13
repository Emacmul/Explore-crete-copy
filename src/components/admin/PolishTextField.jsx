import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ChevronDown, ChevronRight, Undo2 } from 'lucide-react';

// One tour-level text, exactly as the brief asks for it (2026-12-13):
//   - the English original,
//   - the polished translation, editable,
//   - the raw machine translation, folded away, with a button that puts it back.
//
// The polished box edits the tour's own field (through the editor's normal set/save), so
// nothing about how a tour is saved changes. "Use the raw text" simply writes the raw
// value into that same box — the narrator can then save it like any other edit.
export default function PolishTextField({
  label,
  field,
  value,
  english,
  raw,
  onChange,
  disabled = false,
  rows = 3,
}) {
  const [showRaw, setShowRaw] = useState(false);
  const hasRaw = String(raw || '').trim().length > 0;
  const differsFromRaw = hasRaw && String(raw) !== String(value || '');

  return (
    <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-slate-200">{label}</p>
        {hasRaw && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setShowRaw((v) => !v)}
            className="h-7 text-xs text-slate-400 hover:text-slate-200 gap-1"
          >
            {showRaw ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            Raw translation
          </Button>
        )}
      </div>

      {String(english || '').trim() && (
        <div>
          <p className="text-[11px] uppercase tracking-wide text-slate-500">English original</p>
          <p className="text-xs text-slate-400 whitespace-pre-wrap max-h-28 overflow-y-auto">{english}</p>
        </div>
      )}

      <div>
        <p className="text-[11px] uppercase tracking-wide text-slate-500">Polished translation</p>
        <Textarea
          aria-label={`${label} translation`}
          value={value || ''}
          disabled={disabled}
          rows={rows}
          onChange={(e) => onChange(e.target.value)}
          className="bg-slate-700 border-slate-600 text-white text-sm"
        />
      </div>

      {showRaw && hasRaw && (
        <div className="rounded-md bg-slate-900/60 border border-slate-700 p-2 space-y-2">
          <p className="text-[11px] uppercase tracking-wide text-slate-500">Raw machine translation</p>
          <p className="text-xs text-slate-300 whitespace-pre-wrap max-h-40 overflow-y-auto">{raw}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || !differsFromRaw}
            onClick={() => onChange(String(raw))}
            className="h-7 text-xs border-slate-600 text-slate-200 hover:bg-slate-700 gap-1"
          >
            <Undo2 className="w-3.5 h-3.5" /> Use the raw text instead
          </Button>
        </div>
      )}
    </div>
  );
}