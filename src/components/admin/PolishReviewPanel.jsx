import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Sparkles, CheckCircle2, AlertTriangle, Undo2, Lock, Loader2 } from 'lucide-react';
import PolishTextField from './PolishTextField';
import PolishRunDialog from './PolishRunDialog';
import TourTextTools from './TourTextTools';
import ProtectedTermsBar from './ProtectedTermsBar';
import TourReplaceBox from './TourReplaceBox';
import { isRtlLanguage } from '@/lib/textDirection';
import { polishCall, polishKeyLabel, isPolishEnabled } from '@/lib/polishApi';
import { polishModelLabel } from '@/lib/polishModels';

// The narrator's review surface for one translated tour (2026-12-13).
//
// For every tour-level text it shows the English original, the polished translation
// (editable, saved like any other edit) and — folded away — the raw machine translation
// with a button that puts it back. Above them sit the two controls that matter: "Polish
// again" (with its estimate) and "Mark tour as reviewed".
//
// Reviewing is an EXTRA checkpoint before the existing "Translation finished — send to
// Admin" step, and it also unlocks the audio tools on a WalkAbout/DriveAbout clone exactly
// as a corrected text import does. A reviewed tour cannot be polished again until an admin
// unlocks it.
const TOUR_TEXTS = [
  { field: 'name', label: 'Tour name', rows: 1 },
  { field: 'description', label: 'Tour description', rows: 5 },
  { field: 'safety_notes', label: 'Safety notes', rows: 4 },
  { field: 'off_route_text', label: 'Off-route message', rows: 3 },
  { field: 'speed_hint_text', label: 'Speed message', rows: 3 },
];

// A narrator may polish the whole tour twice (Enda, 2026-12-16) — the server enforces it
// (polishTranslation NARRATOR_FULL_RUN_LIMIT); this only shows it. Rows from before the
// counter existed count as one run, exactly as the server counts them.
const NARRATOR_FULL_RUN_LIMIT = 2;
function fullRunsUsed(row) {
  if (row && Number.isFinite(Number(row.full_runs))) return Number(row.full_runs);
  return row && Object.keys(row.polished || {}).length + (row.stops || []).length > 0 ? 1 : 0;
}

export default function PolishReviewPanel({ walk, set, masterWalk, polishRow, onRefresh, onTextsChanged, isAdmin = false, disabled = false, hasUnsavedChanges = false }) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // The Polish Settings switch (2026-12-13). While it is off the polish controls are hidden
  // and the review screen carries on working: reviewing, undo and unlock cost nothing.
  const [polishEnabled, setPolishEnabled] = useState(false);
  useEffect(() => { isPolishEnabled().then(setPolishEnabled); }, []);

  const row = polishRow;
  const reviewed = row?.tour_reviewed === true;
  const running = row?.status === 'running';
  const paused = row?.status === 'paused_cap';
  const hasPrevious = Object.keys(row?.previous || {}).length > 0;
  const notPolished = (row?.stops || []).filter((s) => s.not_polished);
  const flagged = (row?.stops || []).filter((s) => s.needs_review);
  const runsUsed = fullRunsUsed(row);
  const runsLeft = Math.max(0, NARRATOR_FULL_RUN_LIMIT - runsUsed);
  const narratorOutOfRuns = !isAdmin && runsLeft === 0 && !(running || paused);

  const markReviewed = async () => {
    setBusy(true);
    try {
      await polishCall('set_reviewed', { walkId: walk.id, kind: 'tour', reviewed: !reviewed });
      await onRefresh();
    } finally { setBusy(false); }
  };

  const unlock = async () => {
    setBusy(true);
    try {
      await polishCall('unlock', { walkId: walk.id });
      await onRefresh();
    } finally { setBusy(false); }
  };

  const undo = async () => {
    setBusy(true);
    try {
      await polishCall('revert', { walkId: walk.id });
      await onRefresh();
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      {/* Which words of the English are locked (Enda, 2026-12-15) — the same list the save,
          the Word import and the polish check against. */}
      <ProtectedTermsBar walk={walk} isAdmin={isAdmin} />

      <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-white font-semibold flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-purple-400" /> Claude polish
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              {row
                ? `${row.texts_polished || 0} of ${row.texts_total || 0} texts polished${row.texts_failed ? `, ${row.texts_failed} not polished` : ''}`
                : 'This translation has not been polished yet.'}
              {row?.estimated_credits ? ` · about ${row.estimated_credits} credits used (estimate)` : ''}
              {/* Which Claude model actually produced this text (2026-12-14) — recorded on
                  the job row, so an older polish can never be mistaken for a newer one. */}
              {row?.model ? ` · Claude ${polishModelLabel(row.model)}` : ''}
            </p>
            {polishEnabled && !isAdmin && (
              <p className={`text-xs mt-1 ${narratorOutOfRuns ? 'text-amber-300' : 'text-slate-400'}`}>
                {narratorOutOfRuns
                  ? `The whole tour has been polished ${NARRATOR_FULL_RUN_LIMIT} times — that is the limit. Ask the Admin if it needs another polish.`
                  : `Whole-tour polishes left: ${runsLeft} of ${NARRATOR_FULL_RUN_LIMIT}.`}
              </p>
            )}
            {polishEnabled && isAdmin && (
              <p className="text-xs text-slate-500 mt-1">
                Whole-tour polishes so far: {runsUsed} (narrators may start {NARRATOR_FULL_RUN_LIMIT}; no limit for an Admin).
              </p>
            )}
            {row?.pending?.length > 0 && (
              <p className="text-xs text-amber-300 mt-1">
                {row.pending.length} text{row.pending.length === 1 ? '' : 's'} still waiting — carry on where it stopped.
              </p>
            )}
            {!polishEnabled && (
              <p className="text-xs text-slate-500 mt-1">
                Claude polish is switched off in Polish Settings — nothing is being spent. Reviewing and editing
                below work exactly as they did.
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {polishEnabled && (
              <Button
                size="sm"
                onClick={() => setDialogOpen(true)}
                disabled={busy || disabled || reviewed || walk.finished || narratorOutOfRuns}
                className="bg-purple-600 hover:bg-purple-700 gap-2"
              >
                {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                {running || paused ? 'Carry on polishing' : 'Polish again'}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={markReviewed}
              disabled={busy || disabled || walk.finished}
              className={reviewed
                ? 'bg-slate-800 border-emerald-600 text-emerald-300 hover:bg-emerald-900/40 gap-2'
                : 'bg-slate-800 border-slate-600 text-slate-100 hover:bg-slate-700 gap-2'}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              {reviewed ? 'Reviewed — undo' : 'Mark tour as reviewed'}
            </Button>
            {isAdmin && (reviewed || walk.finished) && (
              <Button
                size="sm"
                variant="outline"
                onClick={unlock}
                disabled={busy}
                className="bg-slate-800 border-amber-600 text-amber-200 hover:bg-amber-900/40 gap-2"
              >
                <Lock className="w-3.5 h-3.5" /> Unlock for polishing
              </Button>
            )}
            {hasPrevious && (
              <Button
                size="sm"
                variant="ghost"
                onClick={undo}
                disabled={busy || disabled}
                className="text-slate-300 hover:text-white hover:bg-slate-700/60 gap-2"
              >
                <Undo2 className="w-3.5 h-3.5" /> Undo last polish
              </Button>
            )}
          </div>
        </div>

        {/* The Word round trip belongs here, on the second line under the two buttons
            (Enda, 2026-12-14): export the texts, correct them in Word, import them back —
            and undo the last import — right where the texts are being worked on. Hebrew and
            Arabic clones keep their existing system: no Word round trip, exactly as before.
            Admins only (Enda, 2026-12-14): the corrected texts now come back automatically,
            so a narrator no longer needs these two buttons. */}
        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-700/70 pt-3">
            <span className="text-xs text-slate-400">Word round trip:</span>
            {isRtlLanguage(walk.target_language) ? (
              <span className="text-xs text-slate-500">Not offered for this language.</span>
            ) : (
              <TourTextTools walk={walk} onImported={onTextsChanged} />
            )}
          </div>
        )}

        {reviewed && (
          <p className="text-xs text-emerald-300">
            Marked as reviewed. The audio tools are unlocked{walk.finished ? '' : ' by this'}, and polishing stays off
            until an admin unlocks the tour.
          </p>
        )}
        {notPolished.length > 0 && (
          <div className="rounded-lg border border-amber-700/50 bg-amber-900/20 p-3">
            <p className="text-xs text-amber-200 flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5" /> Not polished (still the raw translation):{' '}
              {notPolished.map((s) => s.label).join(', ')}
            </p>
          </div>
        )}
        {flagged.length > 0 && (
          <div className="rounded-lg border border-amber-700/50 bg-amber-900/20 p-3">
            <p className="text-xs text-amber-200 flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5" /> Check the protected terms in:{' '}
              {flagged.map((s) => s.label).join(', ')}
            </p>
          </div>
        )}
      </div>

      {/* Change a term everywhere in the tour at once (Enda, 2026-12-16). Narrators and
          admins both; reloads the tour afterwards so every tab shows the new words. */}
      <TourReplaceBox
        walk={walk}
        polishRow={row}
        disabled={disabled || !!walk.finished}
        hasUnsavedChanges={hasUnsavedChanges}
        onChanged={async () => { await onRefresh(); if (onTextsChanged) await onTextsChanged(); }}
      />

      <div className="space-y-3">
        {TOUR_TEXTS.filter((t) => String(walk?.[t.field] || '').trim()).map((t) => (
          <PolishTextField
            key={t.field}
            label={t.label}
            field={t.field}
            value={walk?.[t.field] || ''}
            english={masterWalk?.[t.field] || ''}
            raw={row?.raw?.[t.field] || ''}
            rows={t.rows}
            disabled={disabled}
            onChange={(value) => set(t.field, value)}
          />
        ))}
      </div>

      {row?.pending?.length > 0 && (
        <div className="rounded-lg border border-slate-700 bg-slate-800/40 p-3">
          <p className="text-xs text-slate-400 mb-1">Still waiting to be polished:</p>
          <p className="text-xs text-slate-300">
            {row.pending.slice(0, 12).map((k) => polishKeyLabel(k, row)).join(' · ')}
            {row.pending.length > 12 ? ` … and ${row.pending.length - 12} more` : ''}
          </p>
        </div>
      )}

      <PolishRunDialog
        open={dialogOpen}
        walkId={walk.id}
        scope="all"
        title="Polish again — whole tour"
        onClose={() => setDialogOpen(false)}
        onFinished={onRefresh}
      />
    </div>
  );
}