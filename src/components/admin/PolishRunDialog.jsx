import React, { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Loader2, Sparkles, AlertTriangle } from 'lucide-react';
import { polishCall, runPolishLoop, polishFailureText } from '@/lib/polishApi';

// "Polish again" — estimate first, then run, then a plain summary (2026-12-13).
//
// Nothing is spent until the narrator/admin confirms: the estimate is a separate backend
// call that counts the texts and the calls they will take, and it is shown with the credit
// figure labelled as an estimate (Base44 does not report a per-call credit cost back to the
// app, so the rate is an admin setting). While it runs, the line moves; closing the dialog
// pauses it, and the tour offers to carry on where it stopped.
// `blockedReason` stops it before anything is asked or spent (e.g. unsaved edits), and
// `onChanges` receives exactly the texts the run wrote, so an open editor can show them.
export default function PolishRunDialog({ open, walkId, scope = 'all', title, onClose, onFinished, blockedReason = '', onChanges }) {
  const [phase, setPhase] = useState('estimate'); // estimate | confirm | running | done
  const [estimate, setEstimate] = useState(null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [summary, setSummary] = useState(null);
  const [protectionUnavailable, setProtectionUnavailable] = useState(false);
  const [includeKeys, setIncludeKeys] = useState([]);

  useEffect(() => {
    if (!open) return;
    setPhase('estimate');
    setEstimate(null);
    setError('');
    setProgress('');
    setSummary(null);
    setProtectionUnavailable(false);
    setIncludeKeys([]);
    if (blockedReason) {
      setError(blockedReason);
      setPhase('confirm');
      return;
    }
    (async () => {
      try {
        const res = await polishCall('estimate', { walkId, scope });
        setEstimate(res.estimate);
        setPhase('confirm');
      } catch (err) {
        setError(err.message || 'Could not work out what needs polishing.');
        setPhase('confirm');
      }
    })();
  }, [open, walkId, scope]);

  const start = async () => {
    setPhase('running');
    setError('');
    try {
      await polishCall('start', { walkId, scope, includeKeys });
      const last = await runPolishLoop(walkId, (res) => {
        // Written texts are applied after every step, so they show even if a later step fails.
        if (onChanges && Array.isArray(res?.changes) && res.changes.length > 0) onChanges(res.changes);
        const p = res?.progress;
        if (p) setProgress(`${p.polished} of ${p.total} texts polished…`);
        if (res?.protectionUnavailable) setProtectionUnavailable(true);
      });
      setSummary(last?.row || null);
      setPhase('done');
      if (onFinished) onFinished(last?.row || null);
    } catch (err) {
      setError(err.message || 'The polish could not run.');
      setPhase('done');
    }
  };

  const unpolished = (summary?.pending || []).length;
  // The texts this run could not polish, and why (Enda, 2026-12-24) — "Polish complete"
  // alone made a refused text look done.
  const failedHere = (() => {
    if (!summary || !Number(summary.texts_failed || 0)) return [];
    if (String(scope).startsWith('stop:')) {
      const stop = (summary.stops || []).find((s) => s.uid === String(scope).slice(5));
      return stop?.not_polished ? [{ label: String(stop.label || '').replace(/ \((narration|caption \d+)\)$/, ''), reason: stop.error }] : [];
    }
    if (scope === 'tour' && summary.last_error) return [{ label: 'Tour', reason: String(summary.last_error).replace(/^[^:]*:\s*/, '') }];
    return [];
  })();

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="bg-slate-800 border-slate-700 text-white max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-purple-400" /> {title || 'Polish with Claude'}
          </DialogTitle>
          <DialogDescription className="text-slate-400">
            Claude rewrites the machine translation into natural, informal, spoken language, checking every
            text against the English original and leaving protected terminology untouched.
          </DialogDescription>
        </DialogHeader>

        {phase === 'estimate' && (
          <div className="flex items-center gap-2 py-4 text-slate-300">
            <Loader2 className="w-4 h-4 animate-spin" /> Working out what needs polishing…
          </div>
        )}

        {phase === 'confirm' && (
          <div className="space-y-3 py-2 text-sm">
            {error ? (
              <p className="text-amber-300">{error}</p>
            ) : estimate ? (
              <>
                <p className="text-slate-200">
                  {estimate.texts} text{estimate.texts === 1 ? '' : 's'} to polish, in about {estimate.calls} Claude
                  call{estimate.calls === 1 ? '' : 's'}.
                </p>
                <p className="text-slate-400">
                  Estimated cost: <strong className="text-slate-200">about {estimate.credits} credits</strong>. This
                  figure is an estimate — Base44 does not report the exact credits a call costs back to the app.
                </p>
                {(estimate.humanEdited > 0 || estimate.reviewed > 0) && (
                  <div className="rounded-lg border border-amber-700/50 bg-amber-900/20 p-3 space-y-2">
                    <p className="text-amber-200 text-xs">
                      {estimate.humanEdited > 0 && `${estimate.humanEdited} text(s) you edited by hand`}
                      {estimate.humanEdited > 0 && estimate.reviewed > 0 ? ' and ' : ''}
                      {estimate.reviewed > 0 && `${estimate.reviewed} text(s) in a stop you marked reviewed`}
                      {' '}will be left alone by default.
                    </p>
                    <label className="flex items-center gap-2 text-xs text-amber-100">
                      <input
                        type="checkbox"
                        checked={includeKeys.length > 0}
                        onChange={(e) => setIncludeKeys(e.target.checked ? estimate.skippedKeys : [])}
                      />
                      Include them anyway (they will be overwritten)
                    </label>
                  </div>
                )}
              </>
            ) : null}
          </div>
        )}

        {phase === 'running' && (
          <div className="space-y-2 py-4">
            <div className="flex items-center gap-2 text-slate-200">
              <Loader2 className="w-4 h-4 animate-spin text-purple-400" /> Polishing…
            </div>
            <p className="text-xs text-slate-400 pl-6">{progress || 'Starting…'}</p>
            <p className="text-xs text-slate-500 pl-6">
              You can close this window. Anything not finished stays on the "Still to polish" list.
            </p>
          </div>
        )}

        {phase === 'done' && (
          <div className="space-y-2 py-2 text-sm">
            {error ? (
              <p className="text-amber-300">{error}</p>
            ) : summary ? (
              <>
                <p className="text-slate-100">
                  {Number(summary.texts_failed || 0) > 0 ? 'Finished, but not everything worked' : 'Polish complete'} —{' '}
                  {summary.texts_polished || 0} text{(summary.texts_polished || 0) === 1 ? '' : 's'} polished,{' '}
                  {summary.texts_failed || 0} not polished.
                </p>
                {failedHere.map((f, i) => (
                  <p key={i} className="flex items-start gap-2 text-xs text-amber-300">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{polishFailureText(f.reason)} It keeps the raw translation and stays on the list.</span>
                  </p>
                ))}
                {unpolished > 0 && (
                  <p className="text-xs text-amber-300">
                    {unpolished} text{unpolished === 1 ? '' : 's'} not done yet (allowance reached or stopped
                    part-way). They stay on the "Still to polish" list.
                  </p>
                )}
                <p className="text-xs text-slate-400">
                  {summary.calls || 0} Claude call{(summary.calls || 0) === 1 ? '' : 's'}, about{' '}
                  {summary.estimated_credits || 0} credits (estimate).
                </p>
                {protectionUnavailable && (
                  <p className="flex items-start gap-2 text-xs text-amber-300">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    The pronunciation dictionary could not be read, so terminology protection did not run. Check
                    the protected words by hand, or polish again once the dictionary is reachable.
                  </p>
                )}
              </>
            ) : null}
          </div>
        )}

        <DialogFooter>
          {phase === 'confirm' && (
            <>
              <Button variant="ghost" onClick={onClose} className="text-slate-400">Cancel</Button>
              <Button
                onClick={start}
                disabled={!!error || !estimate || estimate.texts === 0}
                className="bg-purple-600 hover:bg-purple-700 gap-2"
              >
                <Sparkles className="w-4 h-4" /> Polish now
              </Button>
            </>
          )}
          {phase === 'running' && (
            <Button variant="ghost" onClick={onClose} className="text-slate-400">Close — carry on later</Button>
          )}
          {phase === 'done' && (
            <Button onClick={onClose} className="bg-slate-700 hover:bg-slate-600">Done</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}