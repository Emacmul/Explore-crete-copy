import { useState, useEffect, useRef } from 'react';
import { polishCall } from '@/lib/polishApi';

// The tour editor's one connection to the Claude polish record (2026-12-13).
//
// Kept in its own file so WalkEditor — already at the platform's line limit — only needs
// one line to use it. It loads the clone's polish row (raw translation, what the polish
// last wrote, the glossary, the review state) and exposes the two refreshes the review
// screen needs: after a polish run, and after a stop is ticked Reviewed.
export function useTourPolish(form, dirty = false) {
  const [polishRow, setPolishRow] = useState(null);
  // Where the polish really stands, counted from the tour's texts now (2026-12-24).
  const [polishProgress, setPolishProgress] = useState(null);
  // What the audio rule needs (2026-12-24): is polishing switched on, and did the check work?
  const [polishEnabled, setPolishEnabled] = useState(null);
  const [polishFailed, setPolishFailed] = useState(false);

  const refreshPolish = async () => {
    if (!form?.id || !form?.clone_of) { setPolishRow(null); setPolishProgress(null); return; }
    try {
      const res = await polishCall('state', { walkId: form.id });
      setPolishRow(res.row || null);
      setPolishProgress(res.progress || null);
      setPolishEnabled(res.settings ? res.settings.polish_enabled === true : null);
      setPolishFailed(false);
    } catch {
      setPolishFailed(true);
      // Leave whatever we already have — a failed refresh must never blank the review screen.
    }
  };

  useEffect(() => {
    refreshPolish();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form?.id, form?.clone_of]);

  // After every save the counts and the live protected-word check are read again, so a
  // corrected text leaves the list straight away (2026-12-24).
  const wasDirty = useRef(dirty);
  useEffect(() => {
    if (wasDirty.current && !dirty) refreshPolish();
    wasDirty.current = dirty;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty]);

  const setStopReviewed = async (uid, reviewed) => {
    try {
      const res = await polishCall('set_reviewed', { walkId: form.id, kind: 'stop', uid, reviewed });
      setPolishRow(res.row || null);
      refreshPolish(); // the counts change too
    } catch {
      // The tick simply stays as it was; the narrator can try again.
    }
  };

  const polishGate = { progress: polishProgress, enabled: polishEnabled, failed: polishFailed && !polishProgress };
  return { polishRow, polishProgress, polishGate, refreshPolish, setStopReviewed };
}

export default useTourPolish;