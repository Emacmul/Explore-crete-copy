import { useEffect } from 'react';
import { useAuth } from '@/lib/AuthContext';
import { syncSafetyConfirmations } from '@/lib/safetyConfirmationQueue';

/**
 * Sends safety acknowledgements that were made with no connection (2026-12-13).
 *
 * Mounted globally in App.jsx, not tied to any one route: the acknowledgement is made on a
 * trailhead with no signal, and the customer may well close the app before a connection
 * comes back — so the retry has to live wherever the app is, not only on the tour screen.
 *
 * It tries on mount, whenever the browser reports a connection again, and whenever the app
 * comes back into view (a phone that was in a pocket with no signal is usually unlocked
 * before the "online" event is noticed). Failures are silent and the entry stays queued —
 * nothing here may interrupt a customer mid-tour.
 */
export default function SafetyConfirmationSync() {
  const { token, user } = useAuth();
  const email = user?.email || '';

  useEffect(() => {
    if (!token || !email) return undefined;

    const run = () => {
      syncSafetyConfirmations({ token, email }).catch(() => {});
    };

    run();
    const onVisible = () => {
      if (document.visibilityState === 'visible') run();
    };
    window.addEventListener('online', run);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', run);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [token, email]);

  return null;
}