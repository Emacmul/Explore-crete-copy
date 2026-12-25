import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { internalError, UserFacingError } from '../../shared/internalError.ts';
import { resolveActor } from '../../shared/backendActor.ts';
import { wrapClientWithRetry } from '../../shared/withEntityRetry.ts';

// One-click narration download for ElevenLabs (Enda, 2026-12-15).
//
// A translated WalkAbout or DriveAbout that an admin has approved can hand its whole
// narration to ElevenLabs as ONE plain text file: every segment in tour order, each pause on
// its own line, and nothing else — no titles, codes, captions or notes, because ElevenLabs
// would read them aloud.
//
// The narration is stored exactly as the editor shows it, with pauses as <break .../> tags.
// Those tags are the neutral form: the download writes each one in whatever format an admin
// has set in Polish Settings, so when ElevenLabs changes its expected syntax the setting is
// changed once and no tour text is ever touched. Protected terms are not special-cased here
// on purpose — the stored text already holds them exactly as the dictionary has them, so
// copying the text is what keeps them exact.
//
// Admin-only, and only for a published translation: the button is the caller, but the rule
// is enforced here so a direct call can't pull an unapproved tour's narration out.

const BREAK_TAG_RE = /<break\b[^>]*\/?>|<chime\b[^>]*>(?:\s*<\/chime>)?/gi;
const DEFAULT_BREAK_FORMAT = '<break time="1s"/>';

const LANGUAGE_CODES: Record<string, string> = {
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


// Each stored segment, then its pause on its own line, then the next segment.
function toDownloadText(script: string, breakFormat: string): string {
  const text = String(script || '');
  if (!text.trim()) return '';
  const parts: string[] = [];
  let last = 0;
  for (const match of text.matchAll(BREAK_TAG_RE)) {
    const before = text.slice(last, match.index).trim();
    if (before) parts.push(before);
    // The GPS chime (2026-12-25) is written as [CHIME]: drop the "Download chime" sound in
    // there when putting the recording together.
    parts.push(/^<chime/i.test(match[0]) ? '[CHIME]' : breakFormat);
    last = (match.index || 0) + match[0].length;
  }
  const tail = text.slice(last).trim();
  if (tail) parts.push(tail);
  return parts.join('\n');
}

export default async function (req) {
  try {
    const base44 = wrapClientWithRetry(createClientFromRequest(req));
    const body = await req.json().catch(() => ({}));
    const actor = await resolveActor(base44, body);
    if (!actor) return Response.json({ error: 'Not authorized' }, { status: 403 });
    if (actor.kind !== 'admin') {
      return Response.json({ error: 'Only an admin can download a tour’s narration.' }, { status: 403 });
    }

    const walkId = String(body?.walkId || '');
    if (!walkId) return Response.json({ error: 'walkId is required' }, { status: 400 });

    const walk = await base44.asServiceRole.entities.Walk.get(walkId);
    if (!walk) return Response.json({ error: 'Tour not found.' }, { status: 404 });
    if (!walk.clone_of) {
      throw new UserFacingError('This is not a translated tour, so there is no translated narration to download.');
    }
    if (!['WBT', 'DDV'].includes(String(walk.tour_category || ''))) {
      throw new UserFacingError('Only a WalkAbout or a DriveAbout has narration to download — a Walk/Hike has none.');
    }
    if (walk.approved !== true) {
      throw new UserFacingError('This translation has not been approved yet, so its narration cannot be downloaded.');
    }

    // The break format in force right now, from the admin's settings row.
    let breakFormat = DEFAULT_BREAK_FORMAT;
    const settingsRows = await base44.asServiceRole.entities.PolishInstruction.filter({ scope: 'settings' });
    const currentSettings = (Array.isArray(settingsRows) ? settingsRows : (settingsRows?.items || []))
      .find((r: any) => r.is_current !== false);
    if (String(currentSettings?.break_format || '').trim()) {
      breakFormat = String(currentSettings.break_format).trim();
    }

    const blocks: string[] = [];
    for (const wp of (Array.isArray(walk.waypoints) ? walk.waypoints : [])) {
      const block = toDownloadText(wp?.narration_script, breakFormat);
      if (block.trim()) blocks.push(block);
    }
    if (blocks.length === 0) {
      throw new UserFacingError('This tour has no narration text yet, so there is nothing to download.');
    }

    // WAR_NL_2026-12-15_1030.txt — a fresh name on every download.
    const language = String(walk.target_language || 'English');
    const languageCode = LANGUAGE_CODES[language] || language.slice(0, 2).toUpperCase();
    const stamp = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Bucharest',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date());
    const [date, time] = stamp.split(' ');
    const filename = `${walk.code || 'TOUR'}_${languageCode}_${date}_${(time || '').replace(':', '')}.txt`;

    return Response.json({
      ok: true,
      filename,
      text: blocks.join('\n\n'),
      breakFormat,
      segments: blocks.length,
    });
  } catch (error) {
    return internalError('exportNarration', error);
  }
}