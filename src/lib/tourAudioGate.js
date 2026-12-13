// --- The audio gate (Enda, 2026-12-12) --------------------------------------------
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
import { isRtlLanguage } from '@/lib/textDirection';

export const AUDIO_LOCK_MESSAGE =
  'Audio for this tour can only be made after an edited text file has been imported. ' +
  'Use "Export texts", correct the file, then "Import corrected texts" — the audio tools come back straight after.';

export const AUDIO_LOCK_TITLE = 'Audio comes after the text import';

// True for a NEW translation clone of a WalkAbout/DriveAbout whose edited text file has not
// been imported yet. Per Enda (2026-12-12): the lock is for clones made from now on only —
// every existing tour, English masters included, stays unlocked, because their texts and
// audio were already settled before this rule existed. So a master (no clone_of) is never
// locked, and a Walk/Hike has no audio at all to lock. A clone that has already been
// imported once stays unlocked (its texts are settled — corrections can always be imported
// again, and a second import simply re-unlocks nothing new).
export function isAudioLocked(walk) {
  if (!walk) return false;
  // Hebrew and Arabic keep the system they already had (Enda, 2026-12-12): none of
  // today's changes apply to them, so their audio tools are never locked and no text
  // import is ever needed before making audio. Checked here — the one gate every audio
  // tool asks — so the editors, the simulator and Update Audio all follow automatically.
  if (isRtlLanguage(walk.target_language)) return false;
  const category = walk.tour_category;
  if (category !== 'WBT' && category !== 'DDV') return false;
  if (!walk.clone_of) return false;
  // Claude polish (2026-12-13): "Mark tour as reviewed" unlocks the audio tools exactly as
  // a corrected text import does — a reviewed translation is settled text too. Nothing
  // else about audio changes.
  if (walk.tour_reviewed === true) return false;
  return walk.has_text_import !== true;
}