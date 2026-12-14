// Stop-title codes — the one rule both AI steps share (2026-12-14).
//
// Every stop's title starts with its code: "AKZ1a-PS - Agios Konstantinos car park.",
// "AKZ2e - Through the olive groves". The code is bookkeeping: it identifies the stop in the
// editor, in exported Word files and in the admin's own notes. It is the one part of a title
// that must never be translated, reordered, reformatted or dropped.
//
// Enda's report (2026-12-14): two AKZ stops lost their code in the Dutch test clone —
// AKZ2a ("T-kruising Artos") and AKZ2e ("Door de olijfgaarden"). The cause was not a model:
// the English master's own translatable title for those two stops carries no code at all (it
// lives only in the master's canonical stop title, segment_title), so neither Groq nor Claude
// was ever shown one to keep. Trusting an engine with it is the wrong design either way, so
// from now on the code is taken OFF before any title goes to Groq, Google or Claude and put
// back, character for character, afterwards — and every polish re-checks each title against
// the English master and restores the code if it does not match.
//
// This module is the single copy of that rule. translateScript (the Groq translation) and
// polishTranslation (the Claude polish) both use it, so the two steps cannot drift apart.

// A code is an uppercase run containing at least one digit, optionally followed by a
// -SUFFIX part: "AKZ1a-PS", "API5c", "BOR03". Requiring the digit keeps an ordinary
// capitalised word ("GPS", "Agios") from being mistaken for a code.
const TITLE_CODE_RE = /^([A-Z][A-Z0-9]*[0-9][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*)(\s*[-–—]?\s*)/;

// Splits "AKZ1a-PS - Agios Konstantinos car park." into its code, the exact separator that
// followed it (" - ") and the rest ("Agios Konstantinos car park."). A title with no code
// comes back whole, with an empty code.
export function splitTitleCode(text: any) {
  const s = String(text ?? '');
  const m = s.match(TITLE_CODE_RE);
  if (!m) return { code: '', sep: '', rest: s };
  return { code: m[1], sep: m[2], rest: s.slice(m[0].length) };
}

// The code this stop's title must carry, read from the English master: its own translatable
// title where that has one, otherwise the master's canonical stop title (segment_title),
// which always does — the two AKZ stops are exactly that case.
export function masterStopCode(masterWp: any, isDriving: boolean) {
  const primary = String((isDriving ? masterWp?.segment_title : masterWp?.name) || '');
  const secondary = String((isDriving ? masterWp?.name : masterWp?.segment_title) || '');
  return splitTitleCode(primary).code || splitTitleCode(secondary).code;
}

// The prefix to put back in front of a translated or polished title. A title that already
// carries a code keeps its own exact formatting ("AKZ1a-PS - "); one that is missing it gets
// the master's code and the tour's usual " - " separator.
export function codePrefixFor(currentTitle: any, masterWp: any, isDriving: boolean) {
  const split = splitTitleCode(currentTitle);
  if (split.code) return `${split.code}${split.sep}`;
  const code = masterStopCode(masterWp, isDriving);
  return code ? `${code} - ` : '';
}

// Puts a prefix back on a title body. No prefix, or no text, leaves it exactly as it is —
// a title is never allowed to become a bare code with nothing after it.
export function titleWithCode(title: any, prefix: string) {
  const t = String(title ?? '').trim();
  if (!prefix || !t) return t;
  return `${prefix}${t}`;
}

// The post-polish check: every stop's title must carry the same code as the English master.
// Anything that does not is repaired in place — the title's own text is kept and only the
// code in front of it is corrected — and reported, so the caller can say what it put right.
export function repairTitleCodes(waypoints: any, master: any) {
  const isDriving = master?.route_type === 'driving_audio_tour';
  const field = isDriving ? 'segment_title' : 'name';
  const masterWps = Array.isArray(master?.waypoints) ? master.waypoints : [];
  const byUid = new Map<string, any>();
  masterWps.forEach((wp: any, i: number) => byUid.set(String(wp?.waypoint_uid || `idx${i}`), wp));

  const repaired: any[] = [];
  const next = (Array.isArray(waypoints) ? waypoints : []).map((wp: any, index: number) => {
    const mwp = byUid.get(String(wp?.waypoint_uid || `idx${index}`)) || masterWps[index] || null;
    const want = masterStopCode(mwp, isDriving);
    const current = String(wp?.[field] ?? '');
    if (!want || !current.trim()) return wp;
    const split = splitTitleCode(current);
    if (split.code === want) return wp;
    const fixed = split.code
      ? `${want}${split.sep}${split.rest}`
      : `${want} - ${split.rest.trim()}`;
    repaired.push({ index, uid: String(wp?.waypoint_uid || `idx${index}`), field, from: current, to: fixed });
    return { ...wp, [field]: fixed };
  });

  return { waypoints: next, repaired };
}