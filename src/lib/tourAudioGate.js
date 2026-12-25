// --- The audio gate (Enda, 2026-12-12) — HISTORY: replaced on 2026-12-24 by the per-waypoint
// polish-first rule further down; this first part describes the old Word-import rule. ---
// A WalkAbout (WBT) or DriveAbout (DDV) gets its narration audio ONLY after an edited
// text file has been imported for that tour: the texts are exported, corrected in Word,
// imported back, and only then is the audio made from those final words. Nothing about
// how audio is generated changes — the existing tools (per-stop generate, simulator
// audio, spoken system messages, Update Audio) simply stay locked until that import
// exists, and come back the moment it does.
//
// The flag itself is computed server-side by getWalksForBackend (`has_text_import`) so
// both the Admin Panel and Narr Studio see the same answer without an extra call, and
// it rides along on the tour record / editor form.
import { polishStopKey } from '@/lib/polishApi';

// --- (2026-12-24) Waypoint by waypoint ----------------------------------------------
// Enda: "export/import, polish AS WELL as the audio creation need to be done at waypoint
// level", polish required, Word gone. So the lock is now per waypoint: a waypoint's audio
// can be made once THAT waypoint has been polished. The tour's spoken messages (off-route,
// speed …) wait for the tour's own texts to be polished. The whole-tour Word import no
// longer exists. A clone that already had a Word import under the old rule keeps its audio
// unlocked, as before: its texts were settled under that rule.

export const AUDIO_LOCK_MESSAGE =
  'Audio for this waypoint can be made once it has been polished. Click "Polish this waypoint" first.';

export const AUDIO_LOCK_TITLE = 'Polish first, then audio';

export const TOUR_AUDIO_LOCK_MESSAGE =
  'The spoken messages can be made once the tour\'s own texts have been polished. '
  + 'Click "Tour name & texts" in the Editra box first.';

const CHECKING_MESSAGE = 'Checking whether this has been polished…';
const CHECK_FAILED_MESSAGE = 'Could not check whether this has been polished. Reload the page and try again.';

// Does the polish-first rule apply to this tour at all?
export function isAudioGatedTour(walk) {
  if (!walk) return false;
  // Hebrew and Arabic follow the same polish-first rule as every other language (Enda,
  // 2026-12-25: "force the Polish first" — they had kept their own system since 2026-12-12).
  if (walk.tour_category !== 'WBT' && walk.tour_category !== 'DDV') return false;
  if (!walk.clone_of) return false; // an English master is never locked
  // A clone whose texts were settled by a Word import under the old rule keeps its audio.
  // "Mark tour as reviewed" no longer unlocks anything: polish is required (no skipping).
  if (walk.has_text_import === true) return false;
  return true;
}

// '' when audio may be made for this waypoint, otherwise the reason (shown as is).
// polish = { progress, enabled, loaded } from useTourPolish.
export function audioLockForWaypoint(walk, wp, index, polish) {
  if (!isAudioGatedTour(walk)) return '';
  if (polish?.enabled === false) return ''; // polishing is switched off: nothing to wait for
  if (polish?.failed) return CHECK_FAILED_MESSAGE;
  if (!polish?.progress) return CHECKING_MESSAGE;
  const key = polishStopKey(wp, index);
  return (polish.progress.waypoints || []).some((w) => w.uid === key) ? AUDIO_LOCK_MESSAGE : '';
}

// The same for the tour's spoken messages.
export function audioLockForTour(walk, polish) {
  if (!isAudioGatedTour(walk)) return '';
  if (polish?.enabled === false) return '';
  if (polish?.failed) return CHECK_FAILED_MESSAGE;
  if (!polish?.progress) return CHECKING_MESSAGE;
  return Number(polish.progress.tourToDo || 0) > 0 ? TOUR_AUDIO_LOCK_MESSAGE : '';
}

// Kept for callers that only know the tour (the old whole-tour rule, minus the Word import).
export function isAudioLocked() {
  return false;
}
