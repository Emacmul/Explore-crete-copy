// Tour text export / import — the plain-language file an Admin edits in Microsoft Word.
//
// One format, one parser, one set of rules, shared by the Export button and the Import
// button so the two can never drift apart. The layout is fixed by Enda (2026-12-12):
//
//   [TOUR ID: abc123]  [LANGUAGE: DE]
//
//   Tour name
//   Agios Konstantinos 1: Profitis Ilias
//
//   Tour description
//   Ein kurzer Rundweg über den Hügel …
//
//   Safety notes
//   Feste Schuhe, mindestens 1 Liter Wasser …
//
//   [WAYPOINT ID: wp_7f3a91c4]
//   API1a-PS - Parkplatz Agios Konstantinos.
//
//   Das ist der Start- und Endpunkt der Wanderung. …
//
//   Narration
//   Willkommen am Parkplatz. <break time="1s"/> Von hier aus …
//
//   Captions
//   Parkplatz Agios Konstantinos
//
// Editable in the file: the tour's own name, description and safety notes (each under its
// heading at the top — Enda, 2026-12-12), then per stop the title (after " - "), the
// description, the narration and the captions — one line per photo, in photo order, an
// empty line for an empty caption. The narration is the exact text the audio is generated from (every
// tour type, English masters included); its section may be empty on a tour that has no
// narration yet. A file exported before the Narration section existed simply has none,
// and importing it leaves every stored narration exactly as it is.
// The bracketed IDs are the real database identities: the tour's own
// record id, and each waypoint's permanent waypoint_uid. Waypoints are matched by that
// uid ALONE — never by position, code or text — so reordering or renaming a stop can
// never make an import land on the wrong one.
//
// Titles: a DriveAbout stop's customer-facing title is its segment title, every other
// tour type's is the stop's name. Whichever field a stop actually uses is the one the
// file shows and the one an import writes back, so the round trip never silently moves
// text into a field the app doesn't display for that tour type.
import { LANGUAGE_CODE_BY_NAME, getTourLanguage } from '@/lib/i18n';
import { getWaypointImages, getWaypointCaptions } from '@/lib/waypointImages';

// Always upper-case: the [LANGUAGE: xx] line is written and compared in upper case, so a
// file can never be rejected over "DE" versus "de" (Enda, 2026-12-12).
export function tourLanguageCode(walk) {
  return String(LANGUAGE_CODE_BY_NAME[getTourLanguage(walk)] || 'EN').toUpperCase();
}

function usesSegmentTitle(walk) {
  return walk?.route_type === 'driving_audio_tour';
}

export function waypointTitleOf(walk, wp) {
  const segmentTitle = String(wp?.segment_title || '');
  const name = String(wp?.name || '');
  return usesSegmentTitle(walk) ? (segmentTitle || name) : (name || segmentTitle);
}

export function applyWaypointTitle(walk, wp, title) {
  if (usesSegmentTitle(walk) && String(wp?.segment_title || '')) {
    return { ...wp, segment_title: title };
  }
  return { ...wp, name: title };
}

// ---------------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------------

export function buildTourTextLines(walk) {
  // The tour's own texts come first, each under its own heading, so they can be corrected
  // in the same file as the stops and brought back in by the import.
  const lines = [
    `[TOUR ID: ${walk.id}]  [LANGUAGE: ${tourLanguageCode(walk)}]`,
    '',
    'Tour name',
    walk.name || '',
    '',
    'Tour description',
    ...String(walk.description || '').split('\n'),
    '',
    'Safety notes',
    ...String(walk.safety_notes || '').split('\n'),
    '',
  ];
  for (const wp of walk.waypoints || []) {
    lines.push(`[WAYPOINT ID: ${wp.waypoint_uid || ''}]`);
    lines.push(`${wp.segment_id || ''} - ${waypointTitleOf(walk, wp)}`);
    lines.push('');
    const description = String(wp.description || '');
    if (description) lines.push(...description.split('\n'));
    lines.push('');
    lines.push('Narration');
    const narration = String(wp.narration_script || '');
    if (narration) lines.push(...narration.split('\n'));
    lines.push('');
    lines.push('Captions');
    const images = getWaypointImages(wp);
    const captions = getWaypointCaptions(wp);
    for (let i = 0; i < images.length; i++) lines.push(captions[i] || '');
    lines.push('');
  }
  return lines;
}

function sanitizeFileNamePart(text) {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_');
}

// Names already handed out in this browser session — two exports of the same tour in the
// same minute must never produce the same file name (Enda's rule: every export is unique).
const usedFileNames = new Set();

export function tourTextFileName(walk) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
  const base = `${sanitizeFileNamePart(walk.name)}_${tourLanguageCode(walk)}_${stamp}`;
  let name = `${base}.docx`;
  let n = 2;
  while (usedFileNames.has(name)) {
    name = `${base}_${n}.docx`;
    n += 1;
  }
  usedFileNames.add(name);
  return name;
}

// ---------------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------------

const TOUR_HEADER_RE = /^\[TOUR ID:\s*(.+?)\]\s+\[LANGUAGE:\s*(.+?)\]/i;
const WAYPOINT_HEADER_RE = /^\[WAYPOINT ID:\s*(.+?)\]/i;
// The tour's own three texts, each introduced by its heading. An export made before these
// headings existed simply has none of them, and such a file then leaves the tour's own
// texts exactly as they are.
const TOUR_SECTION_HEADINGS = {
  'tour name': 'name',
  'tour description': 'description',
  'safety notes': 'safety_notes',
};

// Word (and the .docx paragraph reader) silently drops trailing spaces at the end of a
// line, so a stored script that has one would look "changed" on every export/import even
// though nothing was edited. Comparing with those trailing spaces ignored keeps a plain
// round trip a true no-op.
function sameTourText(a, b) {
  const norm = (s) => String(s == null ? '' : s).replace(/[ \t]+$/gm, '').trim();
  return norm(a) === norm(b);
}

/**
 * Parse the paragraph lines of an exported (and then Word-edited) .docx.
 * Returns { tourId, language, waypoints: [{ id, title, description, captionLines }],
 * tour: { name, description, safety_notes } } — a tour text the file doesn't carry is
 * null, meaning "leave the stored one alone".
 * Throws a plain Error with a message meant for the Admin when the file isn't the
 * expected shape at all — everything that needs to name a specific waypoint is left to
 * validateTourText below.
 */
export function parseTourTextLines(rawLines) {
  const lines = (rawLines || []).map((l) => String(l == null ? '' : l).replace(/\u00a0/g, ' ').trimEnd());
  const headerIndex = lines.findIndex((l) => l.trim());
  if (headerIndex < 0) throw new Error('This file is empty.');
  const header = lines[headerIndex].match(TOUR_HEADER_RE);
  if (!header) {
    throw new Error('The first line must read [TOUR ID: …]  [LANGUAGE: …]. This does not look like a file exported from Explore Crete.');
  }
  const tourId = header[1].trim();
  const language = header[2].trim().toUpperCase();

  const blocks = [];
  const preamble = [];
  let current = null;
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const line = lines[i];
    const wpMatch = line.match(WAYPOINT_HEADER_RE);
    if (wpMatch) {
      current = { id: wpMatch[1].trim(), lines: [] };
      blocks.push(current);
      continue;
    }
    if (current) current.lines.push(line);
    else preamble.push(line);
  }

  // The tour's own texts: everything between the header and the first stop, grouped by
  // heading. Lines that belong to no heading (an older export's bare tour name, an
  // explanatory note someone typed) are ignored rather than treated as text.
  const tourBuffers = { name: null, description: null, safety_notes: null };
  let tourField = null;
  for (const line of preamble) {
    const field = TOUR_SECTION_HEADINGS[line.trim().toLowerCase()];
    if (field) {
      tourField = field;
      tourBuffers[field] = [];
      continue;
    }
    if (tourField) tourBuffers[tourField].push(line);
  }
  const trimBlankEdges = (arr) => {
    const out = (arr || []).slice();
    while (out.length && !out[0].trim()) out.shift();
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return out;
  };
  const tour = {
    // A tour name is one line; if Word wrapped it, the pieces are joined back with a space.
    name: tourBuffers.name == null ? null : trimBlankEdges(tourBuffers.name).join(' ').trim(),
    description: tourBuffers.description == null ? null : trimBlankEdges(tourBuffers.description).join('\n'),
    safety_notes: tourBuffers.safety_notes == null ? null : trimBlankEdges(tourBuffers.safety_notes).join('\n'),
  };

  const waypoints = blocks.map((block) => {
    const body = block.lines;
    const headingIndex = body.findIndex((l) => l.trim());
    const heading = headingIndex >= 0 ? body[headingIndex] : '';
    const dash = heading.indexOf(' - ');
    const title = (dash >= 0 ? heading.slice(dash + 3) : heading).trim();

    const afterHeading = headingIndex >= 0 ? body.slice(headingIndex + 1) : [];
    const narrationIndex = afterHeading.findIndex((l) => l.trim().toLowerCase() === 'narration');
    const captionsIndex = afterHeading.findIndex((l) => l.trim().toLowerCase() === 'captions');
    // The description runs up to whichever section heading comes first, so a block with no
    // Narration section (a file exported before that section existed) still parses exactly
    // as it used to.
    const descriptionEnd = [narrationIndex, captionsIndex]
      .filter((index) => index >= 0)
      .sort((a, b) => a - b)[0];
    const descriptionLines = descriptionEnd == null ? afterHeading : afterHeading.slice(0, descriptionEnd);
    while (descriptionLines.length && !descriptionLines[0].trim()) descriptionLines.shift();
    while (descriptionLines.length && !descriptionLines[descriptionLines.length - 1].trim()) descriptionLines.pop();

    let narrationLines = null;
    if (narrationIndex >= 0) {
      narrationLines = afterHeading.slice(
        narrationIndex + 1,
        captionsIndex > narrationIndex ? captionsIndex : afterHeading.length,
      );
      while (narrationLines.length && !narrationLines[0].trim()) narrationLines.shift();
      while (narrationLines.length && !narrationLines[narrationLines.length - 1].trim()) narrationLines.pop();
    }

    return {
      id: block.id,
      title,
      description: descriptionLines.join('\n'),
      narration: narrationLines == null ? null : narrationLines.join('\n'),
      captionLines: captionsIndex >= 0 ? afterHeading.slice(captionsIndex + 1) : null,
    };
  });

  return { tourId, language, waypoints, tour };
}

/**
 * Check a parsed file against the tour it is being imported into.
 * Returns { errors: string[], waypoints: [{ id, title, description, captions }] } — the
 * resolved captions array is only meaningful when errors is empty.
 * Nothing here writes anything; the caller shows the errors and stops.
 */
export function validateTourText(walk, parsed) {
  const errors = [];
  const expectedLanguage = tourLanguageCode(walk);
  if (parsed.tourId !== walk.id) {
    errors.push(`This file belongs to a different tour ([TOUR ID: ${parsed.tourId}]), not the one you opened.`);
  }
  if (String(parsed.language || '').toUpperCase() !== expectedLanguage) {
    errors.push(`This file is marked [LANGUAGE: ${parsed.language}], but this tour's language is ${expectedLanguage}.`);
  }

  // The tour's own texts, when the file carries them — same rule as a stop: the name may
  // never be emptied, and a description or safety notice that had text may never be
  // silently blanked. A file exported before these sections existed carries none of them
  // (null), and then the stored texts are left exactly as they are.
  const tourTexts = {};
  if (parsed.tour) {
    for (const field of ['name', 'description', 'safety_notes']) {
      const value = parsed.tour[field];
      if (value == null) continue;
      tourTexts[field] = field === 'name' ? String(value).trim() : String(value);
    }
    if ('name' in tourTexts && !tourTexts.name) {
      errors.push('The tour name is empty.');
    }
    if ('description' in tourTexts && !tourTexts.description.trim() && String(walk.description || '').trim()) {
      errors.push('The tour description has been emptied.');
    }
    if ('safety_notes' in tourTexts && !tourTexts.safety_notes.trim() && String(walk.safety_notes || '').trim()) {
      errors.push('The safety notes have been emptied.');
    }
  }

  const tourWaypoints = walk.waypoints || [];
  const byUid = new Map(tourWaypoints.filter((wp) => wp.waypoint_uid).map((wp) => [wp.waypoint_uid, wp]));
  if (tourWaypoints.length > 0 && byUid.size === 0) {
    errors.push('This tour\'s stops have no permanent IDs yet. Export it once first, then edit that file.');
  }

  const seen = new Set();
  const resolved = [];
  for (const block of parsed.waypoints) {
    const wp = byUid.get(block.id);
    const label = wp ? (wp.segment_id || block.id) : block.id;
    if (!wp) {
      errors.push(`Waypoint ${block.id} in the file does not exist in this tour.`);
      continue;
    }
    if (seen.has(block.id)) {
      errors.push(`Waypoint ${label} appears more than once in the file.`);
      continue;
    }
    seen.add(block.id);

    const imageCount = getWaypointImages(wp).length;
    const captionLines = block.captionLines == null ? [] : block.captionLines.slice();
    if (block.captionLines == null) {
      errors.push(`Waypoint ${label}: the word "Captions" is missing after the description.`);
    } else {
      // Word routinely leaves a trailing empty paragraph or two at the end of a block;
      // those are not captions. Anything beyond that is a real count mismatch.
      while (captionLines.length > imageCount && !captionLines[captionLines.length - 1].trim()) captionLines.pop();
      if (captionLines.length !== imageCount) {
        errors.push(`Waypoint ${label}: the file has ${captionLines.length} caption line(s), but this stop has ${imageCount} image(s).`);
      }
    }
    if (!block.title.trim()) errors.push(`Waypoint ${label}: the title is empty.`);
    // WalkAbouts and DriveAbouts carry no description at all — their spoken content is the
    // narration — so an empty description is normal. What an import must never do is
    // silently blank a description that had text.
    if (!block.description.trim() && String(wp.description || '').trim()) {
      errors.push(`Waypoint ${label}: the description has been emptied.`);
    }
    // Same rule for the narration: an import may leave a script empty, but it can never
    // wipe one that had text — that would silently delete the text the audio is made from.
    if (block.narration != null && !block.narration.trim() && String(wp.narration_script || '').trim()) {
      errors.push(`Waypoint ${label}: the narration has been emptied.`);
    }

    resolved.push({
      id: block.id,
      title: block.title,
      description: block.description,
      // null means the file had no Narration section for this stop (an older export) —
      // the stored narration is then left exactly as it is.
      narration: block.narration,
      captions: captionLines.map((c) => c.trim()),
    });
  }

  for (const wp of tourWaypoints) {
    if (!wp.waypoint_uid) continue;
    if (!seen.has(wp.waypoint_uid)) {
      errors.push(`Waypoint ${wp.segment_id || wp.waypoint_uid} is missing from the file.`);
    }
  }

  return { errors, waypoints: resolved, tour: tourTexts };
}

/**
 * Build the old/new comparison the Admin reviews before confirming.
 * Only real differences are listed — an untouched waypoint produces no entries at all.
 */
export function buildTourTextChanges(walk, imported) {
  const byUid = new Map((walk.waypoints || []).map((wp) => [wp.waypoint_uid, wp]));
  const changes = [];
  for (const block of imported) {
    const wp = byUid.get(block.id);
    if (!wp) continue;
    const oldTitle = waypointTitleOf(walk, wp);
    const oldDescription = String(wp.description || '');
    const oldNarration = String(wp.narration_script || '');
    const oldCaptions = getWaypointCaptions(wp).slice(0, getWaypointImages(wp).length);
    const captionChanges = [];
    block.captions.forEach((caption, index) => {
      const before = oldCaptions[index] || '';
      if (before !== caption) captionChanges.push({ index, before, after: caption });
    });
    const narrationChanged = block.narration != null && !sameTourText(block.narration, oldNarration);
    // A stored title can carry a trailing space; the file never does. Comparing them trimmed
    // keeps a plain round trip a true no-op instead of reporting a change that isn't one.
    const titleSame = oldTitle.trim() === block.title.trim();
    if (titleSame && oldDescription === block.description
      && !narrationChanged && captionChanges.length === 0) continue;
    changes.push({
      uid: block.id,
      code: wp.segment_id || '',
      title: titleSame ? null : { before: oldTitle, after: block.title },
      description: oldDescription !== block.description ? { before: oldDescription, after: block.description } : null,
      narration: narrationChanged ? { before: oldNarration, after: block.narration } : null,
      captions: captionChanges,
    });
  }
  return changes;
}

/**
 * The tour's own three texts (name, description, safety notes) as old → new, for the same
 * review list — only the ones that genuinely differ, so an untouched tour shows nothing.
 */
export function buildTourFieldChanges(walk, tour) {
  if (!tour) return [];
  const labels = { name: 'Tour name', description: 'Tour description', safety_notes: 'Safety notes' };
  const changes = [];
  for (const field of ['name', 'description', 'safety_notes']) {
    const after = tour[field];
    if (after == null) continue;
    const before = String(walk[field] || '');
    if (sameTourText(before, after)) continue;
    changes.push({ field, label: labels[field], before, after });
  }
  return changes;
}