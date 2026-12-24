import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Sparkles, CheckCircle2, AlertTriangle, Undo2, Lock, ChevronDown, ChevronRight } from 'lucide-react';
import PolishRunDialog from './PolishRunDialog';
import TourTextTools from './TourTextTools';
import TourReplaceBox from './TourReplaceBox';
import { isRtlLanguage } from '@/lib/textDirection';
import { polishCall, isPolishEnabled, polishFailureText, protectedProblemText } from '@/lib/polishApi';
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

// No whole-tour polish button any more (Enda, 2026-12-24): a whole tour in one go was cut
// off by Base44 ("Network Error"), so polishing is done waypoint by waypoint. This box shows
// where the polish really stands (counted by the server from the tour's texts now, so the
// numbers always add up), lists the waypoints that still need it — one click polishes one —
// and has a small button for the tour's own texts, which belong to no waypoint.
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export default function ClaudePolishBox({ walk, polishRow, polishProgress = null, onRefresh, onTextsChanged, onApplyTextChanges, isAdmin = false, disabled = false, hasUnsavedChanges = false }) {
  const [open, setOpen] = useState(readOpen);
  // Another copy of the box (another tab) may have been opened or closed meanwhile.
  useEffect(() => {
    const onStorage = (e) => { if (e.key === OPEN_KEY) setOpen(e.newValue === '1'); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const toggle = () => setOpen((o) => { writeOpen(!o); return !o; });

  // What the polish window is open for: 'tour' (the tour's own texts) or one waypoint.
  const [dialogFor, setDialogFor] = useState(null);
  const [busy, setBusy] = useState(false);
  // The Polish Settings switch (2026-12-13). While it is off the polish controls are hidden
  // and the review screen carries on working: reviewing, undo and unlock cost nothing.
  const [polishEnabled, setPolishEnabled] = useState(false);
  useEffect(() => { isPolishEnabled().then(setPolishEnabled); }, []);

  const row = polishRow;
  const reviewed = row?.tour_reviewed === true;
  const hasPrevious = Object.keys(row?.previous || {}).length > 0;
  const progress = polishProgress;
  const toDoWaypoints = progress?.waypoints || [];
  const flagged = (row?.stops || []).filter((s) => s.needs_review);
  const canPolish = polishEnabled && !busy && !disabled && !reviewed && !walk.finished;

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

  const summary = progress
    ? `${progress.polished + progress.edited + progress.checked} of ${progress.total} texts done${reviewed ? ' · reviewed' : ''}`
    : '…';
  // One line that always adds up: every text is in exactly one of these groups.
  const breakdown = progress ? [
    `${progress.total} texts`,
    `${progress.polished} polished`,
    progress.edited ? `${progress.edited} changed by you after polishing` : null,
    progress.checked ? `${progress.checked} checked by you` : null,
    `${progress.toDo} still to polish`,
  ].filter(Boolean) : [];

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
        {(toDoWaypoints.some((w) => w.failed) || flagged.length > 0) && (
          <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" title="Something needs checking — open the box" />
        )}
      </button>

      {open && (
        <div className="px-4 pb-4 space-y-4">
          <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs text-slate-200">
                  {progress ? `${breakdown[0]}: ${breakdown.slice(1).join(', ')}.` : 'Counting the texts…'}
                </p>
                {(row?.estimated_credits || row?.model) ? (
                  <p className="text-xs text-slate-500 mt-1">
                    {row?.estimated_credits ? `Last polish: about ${row.estimated_credits} credits (estimate)` : 'Last polish'}
                    {/* Which Claude model actually produced this text (2026-12-14). */}
                    {row?.model ? ` · Claude ${polishModelLabel(row.model)}` : ''}
                  </p>
                ) : null}
                {!polishEnabled && (
                  <p className="text-xs text-slate-500 mt-1">
                    Claude polish is switched off in Polish Settings — nothing is being spent. Reviewing and editing
                    below work exactly as they did.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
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
            {progress && progress.toDo > 0 && !reviewed && (
              <div className="rounded-lg border border-slate-700 bg-slate-900/40 p-3 space-y-2">
                <p className="text-xs text-slate-300">
                  Still to polish{polishEnabled && !walk.finished ? ' — click one to polish it' : ''}:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {progress.tourToDo > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!canPolish}
                      onClick={() => setDialogFor({ scope: 'tour', title: 'Polish the tour name and texts' })}
                      title={`${plural(progress.tourToDo, 'text', 'texts')} that belong to the whole tour (name, description …)`}
                      className="h-7 px-2 text-xs bg-slate-800 border-purple-700 text-purple-100 hover:bg-purple-900/40"
                    >
                      Tour name &amp; texts ({progress.tourToDo})
                    </Button>
                  )}
                  {toDoWaypoints.map((w) => (
                    <Button
                      key={w.uid}
                      size="sm"
                      variant="outline"
                      disabled={!canPolish}
                      onClick={() => setDialogFor({ scope: `stop:${w.uid}`, title: `Polish ${w.label}` })}
                      title={`${plural(w.toDo, 'text', 'texts')} still to polish${w.failed ? ' — the last try did not work' : ''}`}
                      className={`h-7 px-2 text-xs bg-slate-800 hover:bg-slate-700 gap-1 ${w.failed ? 'border-amber-600 text-amber-200' : 'border-slate-600 text-slate-100'}`}
                    >
                      {w.failed && <AlertTriangle className="w-3 h-3" />}
                      {w.label}
                    </Button>
                  ))}
                </div>
                {toDoWaypoints.some((w) => w.failed) && (
                  <div className="space-y-1">
                    <p className="text-xs text-amber-300 flex items-center gap-1.5">
                      <AlertTriangle className="w-3 h-3" /> Orange: the last try did not work. Click to try again.
                    </p>
                    {toDoWaypoints.filter((w) => w.failed && (w.reason || w.problems?.length)).map((w) => (
                      <div key={w.uid} className="text-xs text-amber-200 pl-5">
                        <p><strong>{w.label}:</strong> {polishFailureText(w.reason)}</p>
                        {/* What the text needs NOW, checked live (Enda, 2026-12-24). */}
                        {(w.problems || []).map((p, i) => (
                          <p key={i} className="pl-3 text-amber-100">• {protectedProblemText(p, walk.target_language)}</p>
                        ))}
                        {w.problems?.length > 0 && (
                          <p className="pl-3 text-slate-400">
                            Put the word in exactly as the English has it, save, then polish again or tick Reviewed.
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {progress && progress.toDo === 0 && (
              <p className="text-xs text-emerald-300 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" /> Every text has been polished or checked.
              </p>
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


          <PolishRunDialog
            open={!!dialogFor}
            walkId={walk.id}
            scope={dialogFor?.scope || 'tour'}
            title={dialogFor?.title}
            // The server polishes what is SAVED, so unsaved typing must be saved first.
            blockedReason={hasUnsavedChanges ? 'You have changes that are not saved yet. Click Save first, then polish.' : ''}
            onChanges={onApplyTextChanges}
            onClose={() => setDialogFor(null)}
            onFinished={onRefresh}
          />
        </div>
      )}
    </div>
  );
}
