import { protectDictionaryWords } from './pronunciationProtect.ts';

// The protected-term lock (Enda, 2026-12-15).
//
// LinguaGloss already told translation WHICH words must survive untouched — that machinery
// (pronunciationProtect.ts) stays exactly as it was. What was missing was enforcement after
// the fact: a narrator could retype a name in the editor, or a Word import could bring back
// a respelled one, and nothing compared the result with the English master.
//
// The rule is deliberately simple and mechanical, so it can never argue with an editor:
// every dictionary term that appears in the English text must appear in the translated text
// the SAME number of times, in the same spelling. Matching is the dictionary's own matcher,
// so it is alphabet-blind and tolerates the optional marks and attached prefixes that
// Hebrew and Arabic legitimately use — but a term given an ending ("Spratta"), translated or
// respelled no longer matches at all, which is exactly what must be refused.
//
// One deliberate asymmetry: EXTRA mentions of a term are never refused. A narrator may
// naturally repeat a place name in a sentence where the English used a pronoun; that is not
// a change to the term, and blocking it would make the editor unusable. A MISSING or altered
// term is the defect that breaks the pronunciation, and that is what is caught.
//
// An admin may waive a specific term on a specific tour (ProtectedTermUnlock, logged). The
// guard takes those waivers as a plain set of lowercased terms.

export type ProtectedViolation = {
  label: string;
  term: string;
  expected: number;
  found: number;
};

function norm(text: any) {
  return String(text ?? '');
}

// term → how many times it occurs, using the dictionary's own matching rules.
export function termCounts(text: string, words: string[]): Record<string, number> {
  if (!text || !Array.isArray(words) || words.length === 0) return {};
  return protectDictionaryWords(text, words).counts || {};
}

// Every term of the English text, with the number of times it must appear. The spelling
// shown is the one actually used in the English, not the lowercased matching key.
export function requiredTerms(english: string, words: string[]): { term: string; count: number }[] {
  if (!english || !Array.isArray(words) || words.length === 0) return [];
  const { counts, found } = protectDictionaryWords(english, words);
  const spelled = new Map<string, string>();
  for (const f of found || []) spelled.set(String(f).toLowerCase(), String(f));
  return Object.entries(counts || {}).map(([lower, count]) => ({ term: spelled.get(lower) || lower, count }));
}

// The defects in one text: terms the English has that the translation does not (or has
// fewer of). `unlocked` holds lowercased terms an admin has waived for this tour.
export function violationsForText(
  english: string,
  target: string,
  words: string[],
  unlocked: Set<string> = new Set(),
): { term: string; expected: number; found: number }[] {
  const required = requiredTerms(english, words);
  if (required.length === 0) return [];
  const have = termCounts(target, words);
  const out: { term: string; expected: number; found: number }[] = [];
  for (const { term, count } of required) {
    const key = term.toLowerCase();
    if (unlocked.has(key)) continue;
    const found = have[key] || 0;
    if (found < count) out.push({ term, expected: count, found });
  }
  return out;
}

// A whole set of texts at once — a save, an import or a polish batch. Each pair carries the
// label the narrator will recognise ("Stop AKZ2a — narration", "Safety notes").
export function violationsForPairs(
  pairs: { label: string; source: string; target: string }[],
  words: string[],
  unlocked: Set<string> = new Set(),
): ProtectedViolation[] {
  const out: ProtectedViolation[] = [];
  for (const pair of pairs || []) {
    if (!norm(pair?.target).trim()) continue;
    for (const v of violationsForText(norm(pair.source), norm(pair.target), words, unlocked)) {
      out.push({ label: pair.label, term: v.term, expected: v.expected, found: v.found });
    }
  }
  return out;
}

// What the narrator is shown, naming the term and where it is wrong — never a bare "save
// failed".
export function describeViolations(list: ProtectedViolation[], limit = 6): string {
  const shown = list.slice(0, limit).map((v) =>
    `“${v.term}” in ${v.label} (the English has it ${v.expected} time${v.expected === 1 ? '' : 's'}, the translation ${v.found})`);
  const rest = list.length > limit ? ` and ${list.length - limit} more` : '';
  return `A protected term must stay exactly as it is in the English: ${shown.join('; ')}${rest}. Restore the original spelling, or ask an admin to unlock that term for this tour.`;
}

// --- the master-release safety net ---------------------------------------------------
//
// Before an English master is released to narrators, every non-English word and name in it
// should already be in LinguaGloss, or its pronunciation will be wrong in every language.
// This does not block anything and adds nothing: it only lists what looks unprotected so an
// admin can add it themselves.
//
// Detection is honest about being a heuristic: a token is reported when it is written in
// another script, carries a diacritic, or is a capitalised word used inside a sentence that
// the dictionary does not know. Ordinary English words are filtered out because they also
// occur lower-case somewhere in the tour. Anything reported is a suggestion to check.
const LATIN_ONLY = /^[A-Za-z\u00C0-\u024F'’-]+$/;

function masterStrings(master: any): string[] {
  const out: string[] = [];
  for (const f of ['name', 'description', 'safety_notes', 'off_route_text', 'gps_no_signal_text', 'gps_low_accuracy_text', 'speed_hint_text']) {
    if (master?.[f]) out.push(String(master[f]));
  }
  for (const wp of Array.isArray(master?.waypoints) ? master.waypoints : []) {
    for (const f of ['name', 'segment_title', 'description', 'narration_script']) {
      if (wp?.[f]) out.push(String(wp[f]));
    }
    for (const c of Array.isArray(wp?.image_captions) ? wp.image_captions : []) {
      if (c) out.push(String(c));
    }
  }
  return out;
}

export function findUnprotectedNames(master: any, words: string[]): string[] {
  const dictionary = new Set((words || []).map((w) => String(w).trim().toLowerCase()).filter(Boolean));
  const texts = masterStrings(master);
  const lowerCaseSeen = new Set<string>();
  const candidates = new Map<string, string>(); // lowercase → the spelling as written

  for (const text of texts) {
    // Sentence starts are capitalised in English whatever the word, so they say nothing
    // about a word being a name. Split on sentence punctuation and skip the first token.
    for (const sentence of String(text).split(/(?<=[.!?…:])\s+/)) {
      const tokens = sentence.match(/[\p{L}][\p{L}'’-]*/gu) || [];
      tokens.forEach((token, index) => {
        if (index === 0) return;
        if (!/[A-Z\u00C0-\u024F]/.test(token.charAt(0))) {
          lowerCaseSeen.add(token.toLowerCase());
          return;
        }
        candidates.set(token.toLowerCase(), token);
      });
    }
  }

  const out: string[] = [];
  for (const [lower, written] of candidates) {
    if (dictionary.has(lower)) continue;
    if (lowerCaseSeen.has(lower)) continue; // an ordinary word that is capitalised here
    // A single capitalised Latin letter-word is almost always an initial or an article
    // ("I"), not a name worth chasing.
    if (LATIN_ONLY.test(written) && written.length < 3) continue;
    out.push(written);
  }
  return Array.from(new Set(out)).sort((a, b) => a.localeCompare(b));
}

// --- turning a save into the pairs the guard checks ---------------------------------
//
// A save (a narrator's edit, a Word import) carries only the texts it touches. Each one is
// paired with the SAME text in the English master, so the comparison is always English →
// translation. `existing` is the stored record: a text whose value is not actually changing
// is skipped, so a clone that predates the lock can still be edited elsewhere instead of
// being refused for an old respelling nobody is touching now.
const TOUR_TEXT_FIELDS = [
  'name',
  'description',
  'safety_notes',
  'off_route_text',
  'gps_no_signal_text',
  'gps_low_accuracy_text',
  'speed_hint_text',
];

const TOUR_TEXT_LABELS: Record<string, string> = {
  name: 'Tour name',
  description: 'Tour description',
  safety_notes: 'Safety notes',
  off_route_text: 'Off-route message',
  gps_no_signal_text: 'No-GPS message',
  gps_low_accuracy_text: 'Weak-GPS message',
  speed_hint_text: 'Speed message',
};

export function pairsFromTourPatch(
  master: any,
  patch: any,
  existing: any = null,
): { label: string; source: string; target: string }[] {
  const out: { label: string; source: string; target: string }[] = [];
  const changed = (target: any, stored: any) => existing == null || String(target ?? '') !== String(stored ?? '');

  for (const f of TOUR_TEXT_FIELDS) {
    if (patch?.[f] == null) continue;
    if (!changed(patch[f], existing?.[f])) continue;
    out.push({ label: TOUR_TEXT_LABELS[f] || f, source: norm(master?.[f]), target: norm(patch[f]) });
  }

  if (Array.isArray(patch?.waypoints)) {
    const masterByUid = new Map<string, any>();
    (Array.isArray(master?.waypoints) ? master.waypoints : []).forEach((wp: any, i: number) => {
      masterByUid.set(String(wp?.waypoint_uid || `idx${i}`), wp);
    });
    const storedByUid = new Map<string, any>();
    (Array.isArray(existing?.waypoints) ? existing.waypoints : []).forEach((wp: any, i: number) => {
      storedByUid.set(String(wp?.waypoint_uid || `idx${i}`), wp);
    });

    patch.waypoints.forEach((wp: any, i: number) => {
      const key = String(wp?.waypoint_uid || `idx${i}`);
      const mwp = masterByUid.get(key) || (Array.isArray(master?.waypoints) ? master.waypoints[i] : null);
      if (!mwp) return;
      const stored = storedByUid.get(key) || null;
      const label = String(wp?.segment_id || wp?.segment_title || wp?.name || `Stop ${i + 1}`);
      for (const f of ['name', 'segment_title', 'description', 'narration_script']) {
        if (wp?.[f] == null) continue;
        if (!changed(wp[f], stored?.[f])) continue;
        const what = f === 'narration_script' ? 'narration' : f.replace('_', ' ');
        out.push({ label: `${label} — ${what}`, source: norm(mwp?.[f]), target: norm(wp[f]) });
      }
      if (Array.isArray(wp?.image_captions)) {
        wp.image_captions.forEach((caption: any, ci: number) => {
          if (!changed(caption, stored?.image_captions?.[ci])) return;
          out.push({
            label: `${label} caption ${ci + 1}`,
            source: norm(mwp?.image_captions?.[ci]),
            target: norm(caption),
          });
        });
      }
    });
  }

  return out;
}

// The unlock waivers in force for one tour, lowercased.
export async function loadUnlockedTerms(base44: any, walkId: string): Promise<Set<string>> {
  const rows = await base44.asServiceRole.entities.ProtectedTermUnlock.filter({ walk_id: walkId });
  const list = Array.isArray(rows) ? rows : (rows?.items || []);
  return new Set(list.map((r: any) => String(r?.term || '').trim().toLowerCase()).filter(Boolean));
}