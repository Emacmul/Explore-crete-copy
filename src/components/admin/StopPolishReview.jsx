import { polishFailureText } from '@/lib/polishApi';
import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ChevronDown, ChevronRight, Undo2, AlertTriangle, Sparkles } from 'lucide-react';

// The per-stop half of the narrator's review screen (2026-12-13).
//
// The stop's own editors already show the English original beside the polished
// translation — this adds what the brief asks for on top: the Reviewed tick, a plain
// statement of whether this stop was polished at all, and the RAW machine translation
// folded away underneath, with a button that puts one field back.
const FIELD_LABELS = {
  name: 'Title',
  segment_title: 'Title',
  description: 'Description',
  narration_script: 'Narration',
};

// `onPolish` (2026-12-24): polish just this waypoint — small enough to finish in one go,
// where a whole WalkAbout with long narrations ran past Base44's time limit.
export default function StopPolishReview({ waypoint, stopRow, titleField = 'name', disabled = false, onUseRaw, onReviewed, onPolish = null }) {
  const [open, setOpen] = useState(false);
  const raw = stopRow?.raw || {};
  const hasRaw = Object.keys(raw).length > 0 || (raw.captions || []).length > 0;
  const reviewed = stopRow?.reviewed === true;

  const fields = [titleField, 'description', 'narration_script'].filter((f) => String(raw[f] || '').trim());

  return (
    <div className="rounded-md border border-slate-700 bg-slate-900/40 p-2 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
          <Checkbox
            checked={reviewed}
            disabled={disabled}
            onCheckedChange={(v) => onReviewed && onReviewed(v === true)}
          />
          Reviewed
        </label>
        <div className="flex items-center gap-2">
          {stopRow?.not_polished && (
            <span className="text-[11px] text-amber-300 flex items-center gap-1" title={polishFailureText(stopRow?.error)}>
              <AlertTriangle className="w-3 h-3" /> Not polished — still the raw translation
            </span>
          )}
          {stopRow?.needs_review && !stopRow?.not_polished && (
            <span className="text-[11px] text-amber-300 flex items-center gap-1">
              <AlertTriangle className="w-3 h-3" /> Check the protected terms
            </span>
          )}
          {hasRaw && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setOpen((v) => !v)}
              className="h-6 px-1.5 text-[11px] text-slate-400 hover:text-slate-200 gap-1"
            >
              {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
              Raw translation
            </Button>
          )}
          {onPolish && (
            <Button
              type="button"
              size="sm"
              disabled={disabled}
              onClick={onPolish}
              className="h-7 px-2 text-xs bg-purple-600 hover:bg-purple-700 gap-1"
            >
              <Sparkles className="w-3.5 h-3.5" /> Polish this waypoint
            </Button>
          )}
        </div>
      </div>
      {stopRow?.not_polished && stopRow?.error && (
        <p className="text-[11px] text-amber-200">Why: {polishFailureText(stopRow.error)}</p>
      )}

      {open && hasRaw && (
        <div className="space-y-2 border-t border-slate-700 pt-2">
          {fields.map((field) => {
            const value = String(waypoint?.[field] ?? '');
            const rawValue = String(raw[field] || '');
            return (
              <div key={field} className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] uppercase tracking-wide text-slate-500">{FIELD_LABELS[field] || field}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={disabled || rawValue === value}
                    onClick={() => onUseRaw && onUseRaw(field, rawValue)}
                    className="h-6 px-1.5 text-[11px] text-slate-400 hover:text-slate-200 gap-1"
                  >
                    <Undo2 className="w-3 h-3" /> Use raw
                  </Button>
                </div>
                <p className="text-xs text-slate-300 whitespace-pre-wrap max-h-32 overflow-y-auto">{rawValue}</p>
              </div>
            );
          })}

          {(raw.captions || []).map((caption, i) => {
            if (!String(caption || '').trim()) return null;
            const current = String(waypoint?.image_captions?.[i] ?? '');
            return (
              <div key={`caption-${i}`} className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] uppercase tracking-wide text-slate-500">Caption {i + 1}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={disabled || String(caption) === current}
                    onClick={() => onUseRaw && onUseRaw(`caption:${i}`, String(caption))}
                    className="h-6 px-1.5 text-[11px] text-slate-400 hover:text-slate-200 gap-1"
                  >
                    <Undo2 className="w-3 h-3" /> Use raw
                  </Button>
                </div>
                <p className="text-xs text-slate-300 whitespace-pre-wrap">{caption}</p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}