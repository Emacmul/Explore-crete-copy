// Per Enda's follow-up 47 report: hiding General/Route Path/Waypoints as TABS
// (WalkEditor.jsx, follow-up 46) only ever stopped a narrator navigating to
// them through the normal UI. It did nothing about what data actually reaches
// their browser in the first place — getWalksForBackend.ts was already
// sending a narrator's own clone back COMPLETE, every field, specifically so
// the old client-side-only gating had something to hide/show from. Enda asked
// directly for "no way to see" to hold up against that too (e.g. opening
// browser dev tools), which means the real fix has to live on the read side
// of the backend, not just in which tabs render.
//
// This file is the single source of truth for BOTH directions of narrator
// access to a Walk, specifically so they can never drift apart the way two
// independently-hand-written lists eventually would:
//   - the WRITE whitelist (what a narrator's save patch is allowed to touch)
//     — used by saveWalkForBackend.ts, unchanged in substance from before,
//     just moved here out of that file.
//   - the READ whitelist (what a narrator's own clone is allowed to send
//     back to their browser at all) — new, used by getWalksForBackend.ts.
//
// The read list is intentionally broader than the write list — a narrator
// needs to SEE far more than they're allowed to CHANGE (e.g. lat/lng,
// waypoint_role, and segment_id are all read-only for them but still have to
// reach the map and the script editor to render at all) — but it excludes
// everything that traced to zero use anywhere in the two screens a narrator
// can still reach (Narration & Simulate, Preview): pricing/checkout fields,
// publish/approval state, route-planning metrics (distance/duration/
// elevation — never displayed on either screen, and already stripped by the
// WRITE whitelist regardless of what a save patch contains), and the
// admin-only `final_audio_applied` PCV-audio-is-really-final flag.
//
// IMPORTANT — two fields below (`region`, `difficulty`) are NOT used by
// anything a narrator's screens display. They're included anyway because
// WalkEditor.jsx's `canSave` check reads them directly off `form` to decide
// whether Save Route is even enabled — leaving them out would silently
// disable saving entirely for every narrator (a blank `region`/`difficulty`
// fails that check), which is a far worse outcome than the low-sensitivity
// cost of a narrator seeing their own tour's region/difficulty label.

// Per Enda's follow-up request: the 4 system voice messages (off-route/GPS/speed) are
// tour-level text a narrator translates/edits and generates PCV audio for, exactly like
// description/safety_notes already are — so both the text and the resulting audio URL
// belong on the SAME read/write lists as those two, not a separate mechanism.
const SYSTEM_MESSAGE_TEXT_FIELDS = ['off_route_text', 'gps_no_signal_text', 'gps_low_accuracy_text', 'speed_hint_text'];
const SYSTEM_MESSAGE_AUDIO_FIELDS = ['off_route_audio_url', 'gps_no_signal_audio_url', 'gps_low_accuracy_audio_url', 'speed_hint_audio_url'];

export const NARRATOR_WALK_WRITE_FIELDS = ['name', 'description', 'safety_notes', 'finished', ...SYSTEM_MESSAGE_TEXT_FIELDS, ...SYSTEM_MESSAGE_AUDIO_FIELDS];

export const NARRATOR_WAYPOINT_WRITE_FIELDS = [
  'narration_script', 'audio_clip_url', 'trigger_audio',
  'trigger_radius_m', 'trigger_once', 'use_bearing',
  'bearing_direction', 'bearing_tolerance', 'waypoint_done',
  'name', 'description',
  // Per-language caption text a narrator translates under each reference photo. The
  // photos themselves (image_urls/image_url) stay Admin-managed and are NEVER writable
  // here — only the caption text is the narrator's to translate per clone.
  'image_captions',
];

export const NARRATOR_WALK_READ_FIELDS = [
  'id', 'code', 'name', 'description', 'safety_notes', 'finished',
  // `assigned_narrator_email` is the narrator's OWN address on their own clone — without
  // it they couldn't see their clones at all: BackendShell.jsx matches a narrator's
  // clones by exactly this field (myClones / myClonedMasterIds), so a stripped one left
  // every narrator with an empty "Clone in Progress" list while an Admin (who never goes
  // through this projection) saw the clone fine (Enda's Hebrew KIS report, 2026-11-04).
  // `approved` decides which of those lists a clone belongs in (a published clone is no
  // longer "in progress"), and the already-cloned-master check depends on it too.
  'assigned_narrator_email', 'approved',
  'clone_of', 'target_language', 'route_type', 'tour_category',
  'start_lat', 'start_lng', 'region', 'difficulty',
  'default_driving_speed_kmh', 'trail_path', 'trail_breaks',
  ...SYSTEM_MESSAGE_TEXT_FIELDS, ...SYSTEM_MESSAGE_AUDIO_FIELDS,
];

// Exported for saveWalkForBackend.ts's publish-time hard gate (must every system
// message have real PCV audio before a driving_audio_tour can go live).
export { SYSTEM_MESSAGE_AUDIO_FIELDS };

export const NARRATOR_WAYPOINT_READ_FIELDS = [
  'lat', 'lng', 'waypoint_role', 'segment_id', 'segment_title', 'segment_number', 'name',
  'narration_script', 'audio_clip_url', 'trigger_audio', 'trigger_once',
  'trigger_radius_m', 'use_bearing', 'bearing_direction', 'bearing_tolerance',
  'avg_segment_speed_kmh', 'waypoint_done', 'description', 'image_url', 'type',
  // Image propagation (2026-10-12, Enda): the Admin's reference photos are pushed
  // from the master into every clone (see propagateWaypointImages in
  // saveWalkForBackend.ts), so a narrator's own clone must actually deliver the
  // photo ARRAY to their browser — image_url alone is the legacy single-photo field
  // and stays empty for anything added after 2026-09-27.
  'image_urls',
  // Captions are per-language narrator work: the clone inherits the master's English
  // captions at clone time, then the narrator translates them. They stay aligned by
  // index to image_urls (see getWaypointCaptions) and are writable for narrators
  // (NARRATOR_WAYPOINT_WRITE_FIELDS), so the narrator's own clone must deliver them
  // to the editor to translate.
  'image_captions',
];

// What a narrator may see of a MASTER tour in their "Clone a tour to translate" list.
// Kept here beside the other narrator projections so the two can never drift apart.
//
// `target_language` is the tour's OWN narration language, stated by the server so the list
// never has to infer it (2026-12-13): before this, the field never reached a narrator at
// all, so every master looked English and a non-English source could be offered for
// cloning. An original tour is an English master by the app's own model — English is always
// the master, and a translation is always a clone (clone_of set), never a master — so a
// stored target_language on a master means that record is NOT an English master and is
// passed through as-is. It is a language label only: no route, pricing, publish or admin
// data is added here.
export function pickNarratorMasterSummary(walk: any) {
  return {
    id: walk.id,
    code: walk.code,
    name: walk.name,
    tour_category: walk.tour_category,
    region: walk.region,
    // Without admin_completed the narrator's cloning list would always come back empty —
    // every master would look un-clonable even when an Admin has genuinely marked it ready.
    admin_completed: walk.admin_completed,
    target_language: String(walk.target_language || 'English').trim(),
    // The English text a narrator translates stays visible to them: the two General-tab
    // boxes (About this walk / Before You Set Off) and the four spoken system messages of a
    // walkabout/driveabout are shown read-only beside her translation (per the Hebrew
    // narrator's request, 2026-11-12). All six are customer-facing text, never route or
    // admin data.
    description: walk.description,
    safety_notes: walk.safety_notes,
    off_route_text: walk.off_route_text,
    gps_no_signal_text: walk.gps_no_signal_text,
    gps_low_accuracy_text: walk.gps_low_accuracy_text,
    speed_hint_text: walk.speed_hint_text,
  };
}

// Trims one full Walk record (as stored) down to exactly what a narrator's
// own clone may send back to their browser. Only ever call this for a clone
// that's actually theirs — it doesn't check ownership itself, that's
// getWalksForBackend.ts's job (same split as saveWalkForBackend.ts, which
// checks ownership before ever touching the write whitelist).
export function pickNarratorReadableWalk(walk: any) {
  const picked: any = {};
  for (const f of NARRATOR_WALK_READ_FIELDS) {
    if (f in walk) picked[f] = walk[f];
  }
  picked.waypoints = (walk.waypoints || []).map((wp: any) => {
    const wpPicked: any = {};
    for (const f of NARRATOR_WAYPOINT_READ_FIELDS) {
      if (f in wp) wpPicked[f] = wp[f];
    }
    return wpPicked;
  });
  return picked;
}