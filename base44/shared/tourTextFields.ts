// Tour text export/import — server-side halves of the rules in src/lib/tourTextFile.js.
//
// The browser parses the uploaded file and shows the Admin a preview; this module holds
// the same rules again for the save itself, because the browser's copy of a tour can be
// stale (someone else saved it, or the file was uploaded to a different tour) and the
// import must be checked against what is ACTUALLY stored right now. Nothing here writes
// anything: importTourTexts/entry.ts does that, once, in a single all-or-nothing update.

// The language code written into the exported file's [LANGUAGE: xx] line — the same
// ISO 639-1 codes the app's own UI translations use (src/lib/i18n), mirrored here so the
// backend can check a file's language without trusting the browser.
export const TOUR_TEXT_LANGUAGE_CODES: Record<string, string> = {
  English: 'EN',
  Dutch: 'NL',
  Czech: 'CS',
  French: 'FR',
  German: 'DE',
  Spanish: 'ES',
  Portuguese: 'PT',
  Italian: 'IT',
  Greek: 'EL',
  Polish: 'PL',
  Romanian: 'RO',
  Hungarian: 'HU',
  Russian: 'RU',
  Turkish: 'TR',
  'Serbo-Croatian': 'SH',
  Hebrew: 'HE',
  Arabic: 'AR',
  Norwegian: 'NO',
  Danish: 'DA',
  Swedish: 'SV',
  Finnish: 'FI',
  Bulgarian: 'BG',
  Slovenian: 'SL',
};

export function tourTextLanguageCode(walk: any): string {
  const raw = String(walk?.target_language || 'English').trim();
  const byName = TOUR_TEXT_LANGUAGE_CODES[raw];
  if (byName) return byName;
  // A clone may carry the 2-letter code instead of the language name (e.g. "de"), and the
  // [LANGUAGE: xx] line is always upper case — compare on equal footing, never reject a
  // correct file over its case.
  if (/^[a-z]{2}$/i.test(raw)) return raw.toUpperCase();
  return 'EN';
}

function usesSegmentTitle(walk: any) {
  return walk?.route_type === 'driving_audio_tour';
}

export function waypointTitleOf(walk: any, wp: any): string {
  const segmentTitle = String(wp?.segment_title || '');
  const name = String(wp?.name || '');
  return usesSegmentTitle(walk) ? (segmentTitle || name) : (name || segmentTitle);
}

export function applyWaypointTitle(walk: any, wp: any, title: string) {
  if (usesSegmentTitle(walk) && String(wp?.segment_title || '')) {
    return { ...wp, segment_title: title };
  }
  return { ...wp, name: title };
}

// How many photos this stop has — the number of caption lines the file must carry.
export function waypointImageCount(wp: any): number {
  if (Array.isArray(wp?.image_urls) && wp.image_urls.length > 0) return wp.image_urls.length;
  return typeof wp?.image_url === 'string' && wp.image_url ? 1 : 0;
}

// Keep every waypoint's permanent identity across a save. The editor's in-memory form is
// only loaded once, so it can be holding a copy of the tour from BEFORE an export assigned
// the IDs — a save of that copy would otherwise wipe them, and every file already exported
// with those IDs would stop importing. A waypoint that arrives without one therefore takes
// the stored waypoint's uid at the same position (the same "same array, same order"
// assumption every other waypoint write in this app already makes); only a genuinely new
// waypoint gets a fresh identity.
export function preserveWaypointUids(existingWaypoints: any, incomingWaypoints: any) {
  const existing = Array.isArray(existingWaypoints) ? existingWaypoints : [];
  return (Array.isArray(incomingWaypoints) ? incomingWaypoints : []).map((wp: any, index: number) => {
    if (wp?.waypoint_uid) return wp;
    const storedUid = existing[index]?.waypoint_uid;
    return { ...wp, waypoint_uid: storedUid || newWaypointUid() };
  });
}

export function newWaypointUid(): string {
  const raw = (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`)
    .replace(/-/g, '');
  return `wp_${raw.slice(0, 12)}`;
}