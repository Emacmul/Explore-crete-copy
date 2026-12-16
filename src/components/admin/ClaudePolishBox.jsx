import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Sparkles, CheckCircle2, AlertTriangle, Undo2, Lock, Loader2, ChevronDown, ChevronRight } from 'lucide-react';
import PolishRunDialog from './PolishRunDialog';
import TourTextTools from './TourTextTools';
import TourReplaceBox from './TourReplaceBox';
import { isRtlLanguage } from '@/lib/textDirection';
import { polishCall, polishKeyLabel, isPolishEnabled } from '@/lib/polishApi';
import { polishModelLabel } from '@/lib/polishModels';

// The "Claude polish" box (Enda, 2026-12-16): everything to do with polishing a translated
// tour in one collapsible box — the status line, "Polish again", "Mark tour as reviewed",
// undo, the Word round trip (admins), the warnings, and "Replace in whole tour".
//
// Enda: having it only on the Polish & review tab meant going to another tab and back
// while working through the stops — "confusing and a waste of time ... I will lose my
// concentration with this structure and miss stuff". So the same box now sits above the
// stops on the Waypoints tab (Walk clones; and WalkAbout/DriveAbout clones for an Admin)
// and on the Narration & Simulate tab (WalkAbout/DriveAbout clones), and above the three
// tour texts on the Polish & review tab.
//
// Open or closed is remembered in this browser (localStorage), shared by all three
// places: once opened it stays open — across tabs, tours and reloads — until it is
// closed by hand, and vice versa. The stop list below it scrolls on its own (WalkEditor),
// so the box stays in view while scrolling through the stops.
const OPEN_KEY = 'claudePolishBoxOpen';
function readOpen() {
  try { return localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; }
}
function writeOpen(open) {
  try { localStorage.setItem(OPEN_KEY, open ? '1' : '0'); } catch { /* ignore */ }
}

// A narrator may polish the whole tour twice (Enda, 2026-12-16) — the server enforces it
// (polishTranslation NARRATOR_FULL_RUN_LIMIT); this only shows it. Rows from before the
// counter existed count as one run, exactly as the server counts them.
const NARRATOR_FULL_RUN_LIMIT = 2;
function fullRunsUsed(row) {
  if (row && Number.isFinite(Number(row.full_runs))) return Number(row.full_runs);
  return row && Object.keys(row.polished || {}).length + (row.stops || []).length > 0 ? 1 : 0;
}

export default function ClaudePolishBox({ walk, polishRow, onRefresh, onTextsChanged, onApplyTextChanges, isAdmin = false, disabled = false, hasUnsavedChanges = false }) {
  const [open, setOpen] = useState(readOpen);
  // Another copy of the box (another tab) may have been opened or closed meanwhile.
  useEffect(() => {
    const onStorage = (e) => { if (e.key === OPEN_KEY) setOpen(e.newValue === '1'); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const toggle = () => setOpen((o) => { writeOpen(!o); return !o; });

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

  const summary = row
    ? `${row.texts_polished || 0} of ${row.texts_total || 0} texts polished${reviewed ? ' · reviewed' : ''}`
    : 'Not polished yet';

  return (
    <div className="rounded-xl border border-purple-800/60 bg-slate-900/80">
      <button
        type="button"
        onClick={toggle}
        className="w-full flex items-center gap-2 px-4 py-2.5 text-left hover:bg-slate-800/60 rounded-xl"
        title={open ? 'Close the Claude polish box' : 'Open the Claude polish box'}
      >
        {open ? <ChevronDown className="w-4 h-4 text-slate-300" /> : <ChevronRight className="w-4 h-4 text-slate-300" />}
        <Sparkles className="w-4 h-4 text-purple-400" />
        <span className="text-white font-semibold text-sm">Claude polish</span>
        <span className="text-xs text-slate-400 truncate">· {summary}</span>
        {(notPolished.length > 0 || flagged.length > 0) && (
          <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" title="Something needs checking — open the box" />
        )}
      </button>

      {open && (
        <div className="px-4 pb-4 space-y-4">
          <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs text-slate-400">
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
              admins both; the changed texts go straight into the open editor. */}
          <TourReplaceBox
            walk={walk}
            polishRow={row}
            disabled={disabled || !!walk.finished}
            hasUnsavedChanges={hasUnsavedChanges}
            onApplied={onApplyTextChanges}
            onChanged={onRefresh}
          />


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
      )}
    </div>
  );
}
