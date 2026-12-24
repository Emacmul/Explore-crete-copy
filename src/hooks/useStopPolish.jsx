import React, { useEffect, useState } from 'react';
import PolishRunDialog from '@/components/admin/PolishRunDialog';
import { isPolishEnabled, polishStopKey } from '@/lib/polishApi';

// "Polish this waypoint" (Enda, 2026-12-24). A whole WalkAbout polished in one run sent
// Claude so much long narration that Base44 cut the request off ("Network Error"). One
// waypoint at a time stays small, and the narrator sees the result right where they work.
//
// Kept out of WalkEditor (already very long): this owns the dialog and hands back
// `polishStop(uid)` for the waypoint editors, or null where polishing a stop makes no sense
// (not a translation, handed to the Admin, tour marked reviewed, polish switched off).
export function useStopPolish({ form, polishRow, dirty, refreshPolish, applyChanges }) {
  const [uid, setUid] = useState(null);
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let alive = true;
    if (form?.clone_of) isPolishEnabled().then((on) => { if (alive) setEnabled(on); });
    return () => { alive = false; };
  }, [form?.id, form?.clone_of]);

  const allowed = enabled && !!form?.clone_of && !form?.finished && !polishRow?.tour_reviewed;
  const polishStop = allowed ? (stopUid) => setUid(stopUid) : null;

  const label = uid
    ? (() => {
      const wps = form?.waypoints || [];
      const i = wps.findIndex((wp, n) => polishStopKey(wp, n) === uid);
      const wp = wps[i];
      return (String(wp?.name || '').match(/^[A-Z][A-Z0-9]*[0-9][A-Za-z0-9]*/) || [])[0] || wp?.segment_id || 'this waypoint';
    })()
    : '';

  const dialog = allowed ? (
    <PolishRunDialog
      open={!!uid}
      walkId={form?.id}
      scope={`stop:${uid}`}
      title={`Polish ${label}`}
      // The server polishes what is SAVED; unsaved typing in the editor would be lost or
      // overwritten, so it must be saved first.
      blockedReason={dirty ? 'You have changes that are not saved yet. Click Save first, then polish this waypoint.' : ''}
      onChanges={applyChanges}
      onFinished={refreshPolish}
      onClose={() => setUid(null)}
    />
  ) : null;

  return { polishStop, stopPolishDialog: dialog };
}

export default useStopPolish;
