// Final (PCV) audio, per waypoint — import and one-step undo (Enda, 2026-12-26).
//
// Every change to a waypoint's audio clip goes through this file, so three things always
// stay true together:
//   - `final_audio_applied` is true only for a clip an Admin imported as final audio;
//   - `previous_audio` holds what one Undo puts back (saved with the tour, so Undo still
//     works after closing it). It is declared in base44/entities/Walk.jsonc: Base44 silently
//     drops any waypoint field that is not declared there;
//   - replacing or removing a final clip in any other way (making a new draft, for example)
//     keeps that final clip in `previous_audio`, so it is never lost by accident.

function snapshot(wp) {
  return {
    audio_clip_url: wp.audio_clip_url || '',
    final_audio_applied: wp.final_audio_applied === true,
    trigger_audio: wp.trigger_audio === true,
  };
}

// Ordinary edits (new draft audio, clearing the clip, anything else).
export function applyWaypointFields(wp, fields) {
  const next = { ...wp, ...fields };
  if (!('audio_clip_url' in fields)) return next;
  if ((fields.audio_clip_url || '') === (wp.audio_clip_url || '')) return next;
  if (wp.final_audio_applied && wp.audio_clip_url) next.previous_audio = snapshot(wp);
  next.final_audio_applied = false;
  return next;
}

export function importFinalAudio(wp, url) {
  return {
    ...wp,
    previous_audio: snapshot(wp),
    audio_clip_url: url,
    trigger_audio: true,
    final_audio_applied: true,
  };
}

export function undoFinalAudio(wp) {
  if (!wp.previous_audio) return wp;
  const { previous_audio: previous, ...rest } = wp;
  return {
    ...rest,
    audio_clip_url: previous.audio_clip_url || '',
    trigger_audio: previous.trigger_audio === true,
    final_audio_applied: previous.final_audio_applied === true,
  };
}

// The waypoints that must have final audio before the tour can be published: those that
// speak here, and in a translation also those that speak in the English master.
export function finalAudioProgress(waypoints, masterWaypoints) {
  const own = waypoints || [];
  const master = masterWaypoints || [];
  const sharesUids = own.some((wp) => wp.waypoint_uid && master.some((m) => m.waypoint_uid === wp.waypoint_uid));
  const needed = own.filter((wp, i) => {
    if (wp.trigger_audio) return true;
    const m = sharesUids && wp.waypoint_uid ? master.find((x) => x.waypoint_uid === wp.waypoint_uid) : master[i];
    return !!m?.trigger_audio;
  });
  return { needed: needed.length, done: needed.filter((wp) => wp.trigger_audio && wp.final_audio_applied && wp.audio_clip_url).length };
}

// The waypoint code written in a file name ("WAR3b-PS.mp3" gives "WAR3b"), but only when it
// belongs to a DIFFERENT waypoint than `label`. '' when it matches or no code is found.
// Without a letter ("WAR3.mp3") only the location is compared.
export function otherWaypointInFileName(fileName, label) {
  const own = String(label || '').match(/^(.*?)0*(\d+)([a-z])?$/i);
  if (!own) return '';
  const name = String(fileName || '').replace(/\.[a-z0-9]+$/i, '');
  const code = own[1].replace(/[^a-z0-9]/gi, '');
  const withCode = code && name.match(new RegExp(`(?:^|[^a-z])(${code}[\\s_-]*0*(\\d{1,3})(?:([a-z])(?![a-z]))?)(?!\\d)`, 'i'));
  // The scripts sometimes carry another three-letter code (WRC1a for WAR1a).
  const found = withCode || name.match(/(?:^|[^a-z])([a-z]{3}0*(\d{1,3})([a-z]))(?![a-z0-9])/i);
  if (!found) return '';
  const sameLocation = Number(found[2]) === Number(own[2]);
  const sameLetter = !found[3] || !own[3] || found[3].toLowerCase() === own[3].toLowerCase();
  return sameLocation && sameLetter ? '' : found[1];
}
