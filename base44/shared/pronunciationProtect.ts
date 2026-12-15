// Per Enda (2026-11-04): the pronunciation dictionary (LinguaGloss) already existed to make
// ElevenLabs pronounce names correctly — but nothing stopped TRANSLATION from rewriting
// those words first. Greek, Cyrillic and Arabic names survived by accident of their script
// (the model can see they're foreign), and translateScript already told the model to leave
// those alone. An Italian name written in ordinary Latin letters inside English text had no
// such protection: nothing distinguishes "Tagliamento" from an English word, so it was
// translated like any other text, and the dictionary entry then matched nothing in the
// target script — wrong pronunciation, silently.
//
// This is the same mechanical trick protectedPhrases.ts already uses for "Magical Crete":
// swap the exact word for a plain marker BEFORE either translation engine (Groq or Google)
// ever sees it, then swap the real word back afterwards. Because the engine never sees the
// word, it cannot translate it — irrespective of the alphabet it happens to be written in,
// which is exactly the gap Enda described. Applied to every translation path (narration
// scripts, tour titles, descriptions, safety notes, stop names, system messages) since
// translateScript is the single choke point they all go through.
//
// Matching rules, deliberately conservative:
//  - Whole word only, never a substring ("Reth" must not match inside "Rethymno").
//  - Case-insensitive, so "Rethymno" in the dictionary also protects a lowercase mention
//    in running text; the ORIGINAL casing in the source text is what gets restored.
//  - Latin-only entries need 3+ characters. Two-letter Latin tokens in a dictionary are far
//    more likely to be noise than a name worth protecting, and a stray "is" or "an" entry
//    would otherwise protect ordinary English words in every script.
//  - Non-Latin entries need 2+ characters, where short names are genuinely common.
//  - The longest matching entry wins, so a multi-word entry ("Agia Roumeli") is protected as
//    one unit rather than word by word.
//
// RTL safeguards (Enda, 2026-11-04 — "I don't want narrators scratching their heads"):
// right-to-left is only a DISPLAY property, so protection itself is direction-blind: the
// characters keep their logical order and are swapped out and back exactly as typed. What
// genuinely bites Hebrew and Arabic text is spelling variation, and the three cases below
// are handled here rather than left for a narrator to discover after the audio is made:
//  1. ATTACHED PREFIXES. Hebrew and Arabic glue short prefixes to the following word with
//     no space (Hebrew ב/ה/ו/כ/ל/מ/ש; Arabic و/ب/ل/ك/ف plus the article ال and its
//     combinations, e.g. "בירושלים", "بالإسكندرية"). A plain whole-word match only fired on
//     the bare form, so every prefixed mention was translated. A leading prefix is now
//     consumed AS PART OF the match and restored verbatim, so the whole token survives.
//  2. DIACRITICS AND TATWEEL. Arabic harakat, Hebrew niqqud and the Arabic tatweel stretch
//     letter are optional decoration that the same name is spelled with or without. Each
//     gap between letters now tolerates any number of combining marks, so an entry typed
//     without harakat still matches text written with them (and the other way round).
//  3. PRESENTATION FORMS. Arabic copied out of a PDF or Word document arrives in the
//     presentation-form block (U+FB50–FDFF / U+FE70–FEFF), which never equals ordinary
//     Arabic letters. Both the dictionary entry and such text are normalised (NFKC) so they
//     match; this also means the audio gets standard Arabic letters rather than forms.
// Everything above only ever widens what matches; the restored text is still exactly what
// the source contained, so a wrong match can only leave a word untranslated, never altered.
const LATIN_ONLY_RE = /^[A-Za-z\u00C0-\u024F' .-]+$/;
// Ordinary English words are NEVER protected, whatever the pronunciation dictionary
// happens to contain. The dictionary currently holds an entry for "the" — so every "the"
// in an English source was swapped for a marker like any other entry, the model never saw
// it and so never translated it, and it came back sitting inside the finished text: German
// "Der The Spaziergang … zum the Gipfel", Hebrew "של the" (Enda, 2026-12-12). An English
// article, preposition, pronoun or auxiliary verb is never a name whose pronunciation
// needs saving, so these are dropped from the candidates before any matching happens.
const ENGLISH_FUNCTION_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'for', 'with',
  'from', 'by', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'it', 'its',
  'this', 'that', 'these', 'those', 'there', 'their', 'them', 'they', 'he', 'she', 'his',
  'her', 'him', 'me', 'my', 'we', 'our', 'us', 'you', 'your', 'not', 'if', 'then', 'than',
  'so', 'up', 'down', 'out', 'off', 'over', 'under', 'into', 'onto', 'about', 'after',
  'before', 'through', 'between', 'during', 'while', 'when', 'where', 'what', 'which',
  'who', 'whom', 'how', 'all', 'any', 'some', 'more', 'most', 'other', 'such', 'only',
  'own', 'same', 'too', 'very', 'can', 'will', 'would', 'should', 'could', 'may', 'might',
  'must', 'do', 'does', 'did', 'done', 'have', 'has', 'had', 'also', 'just', 'still',
  'even', 'both', 'each', 'few', 'many', 'much',
]);
// Entries that exist in the pronunciation dictionary for the AUDIO only, and must never be
// protected from translation on their own (Enda, 2026-12-15).
//
// The dictionary does two jobs at once: it tells ElevenLabs how to SAY a word, and it tells
// translation which words to leave alone. An entry added for the first job therefore silently
// became a protected word for the second — which is exactly what happened here:
//   'stay', 'safe', 'offline'  — added 2026-09-11 so the "Stay Safe Offline" button is
//                                pronounced properly. On their own they are ordinary English
//                                words ("stay on the tarmac road", "a safe place"), so every
//                                one of them was left untranslated and the polish refused the
//                                text ("the protected term 'stay' is missing or changed").
//   'crete', 'magical'         — added 2026-09-04 for the brand name. A bare "Crete" ("welcome
//                                to Crete", "much of Crete is remote") must translate normally.
//   'resume'                   — added 2026-11-11 for the old no-GPS message's "if your
//                                narration doesn't resume". It is a verb, not a name, and it was
//                                left sitting in the Dutch text ("niet resume") for exactly the
//                                same reason. It has no place on a protected list at all.
// The names they belong to are protected instead, as whole phrases, just below.
const TRANSLATION_IGNORED_WORDS = new Set(['resume', 'stay', 'safe', 'offline', 'crete', 'magical']);

// Entries that are ordinary English words (or a bare article) and are therefore there ONLY
// for pronunciation, never for protection (2026-12-15, per Enda's "Protected in translations"
// tick). These are the ones actually sitting in the dictionary today; the list is deliberately
// short and explicit rather than a guess at every English word. An admin can always overrule
// any of it per entry with the tick box — this only decides the DEFAULT and which entries the
// dictionary screen suggests switching off.
const PRONUNCIATION_ONLY_WORDS = new Set(['battle', 'repatriate']);

// Default for an entry with no explicit decision: a name is protected, an ordinary English
// word is not. Everything non-English (Greek, Turkish, Italian, German…) is a name or a
// foreign term and stays protected, which is the safe direction.
export function defaultTranslationProtected(word: string): boolean {
  const w = String(word || '').trim().toLowerCase();
  if (!w) return false;
  if (TRANSLATION_IGNORED_WORDS.has(w) || PRONUNCIATION_ONLY_WORDS.has(w)) return false;
  if (ENGLISH_FUNCTION_WORDS.has(w)) return false;
  return true;
}

// Entries worth an admin's second look: protected, but they look like ordinary words rather
// than names. Purely a suggestion shown in the dictionary screen — it changes nothing itself.
// 'del' / 'dei' (Italian "of the") and 'το' (Greek "the") are grammar, not names: they were
// added to say the surrounding Italian/Greek name correctly, but as protected words they stop
// an ordinary article from ever being translated. Not switched off automatically — an admin
// looks at these three and decides.
const SUGGEST_SWITCHING_OFF = new Set(['battle', 'repatriate', 'del', 'dei', 'το']);
export function suggestSwitchingOff(word: string): boolean {
  return SUGGEST_SWITCHING_OFF.has(String(word || '').trim().toLowerCase());
}

// Phrases that ARE names and must survive translation exactly as written, whatever the
// dictionary happens to contain (Enda, 2026-12-15). Added to the candidates directly so the
// protection does not depend on how LinguaGloss was filled in: "Stay Safe Offline" is the
// name of the offline feature and stays English in every language; "Explore Crete" and
// "Magical Crete" are the two brand names, and a bare "Crete" is deliberately NOT protected.
const ALWAYS_PROTECTED_PHRASES = ['Stay Safe Offline', 'Explore Crete', 'Magical Crete'];

const HEBREW_RE = /[\u0590-\u05FF]/;
const ARABIC_RE = /[\u0600-\u06FF]/;
// Hebrew prefixes that attach to the next word: bet, he, vav, kaf, lamed, mem, shin.
// Up to TWO of them, because they stack: "ולירושלים" is vav + lamed + the name.
const HEBREW_PREFIX = '[\u05D1\u05D4\u05D5\u05DB\u05DC\u05DE\u05E9]{0,2}';
// Arabic: the article ال on its own or after a single-letter prefix (وال، بال، كال…), the
// contracted "لل", or a bare one-letter prefix (و، ب، ل، ك، ف).
const ARABIC_PREFIX = '(?:[\u0648\u0628\u0644\u0643\u0641]?\u0627\u0644|\u0644\u0644|[\u0648\u0628\u0644\u0643\u0641])';
// Combining marks (\p{M} covers Arabic harakat and Hebrew niqqud) plus the Arabic tatweel,
// which is classified as a letter (Lm) and so has to be named explicitly.
const MARK_TOLERANCE = '[\\p{M}\\u0640]*';
const PRESENTATION_FORMS_RE = /[\uFB50-\uFDFF\uFE70-\uFEFF]/;

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Arabic copied out of Office/PDF arrives in presentation forms; NFKC folds those back to
// the ordinary letters the dictionary is typed in. Applied to both sides for that reason.
// NFKC also composes a decomposed accent (e + combining acute) into one character, so a
// precomposed entry and decomposed text meet in the middle instead of never matching.
function normalizeForMatching(text: string): string {
  // Only when there is something to normalize (presentation forms or a separated accent) —
  // ordinary text is left byte-identical rather than being restyled by NFKC.
  return PRESENTATION_FORMS_RE.test(text) || /\p{M}/u.test(text) ? text.normalize('NFKC') : text;
}

// Vowel marks and the tatweel are optional decoration: the same name gets typed with them
// in the dictionary and without them in a script, or the other way round. Stripping them
// from the ENTRY (never from the text) means one entry covers every spelling of itself,
// while the tolerance in the pattern lets the source text carry as many marks as it likes.
function stripOptionalMarks(word: string): string {
  return word.normalize('NFKC').replace(/[\p{M}\u0640]/gu, '');
}

// Letter/number boundaries rather than \b, which doesn't work across scripts (a Greek
// letter is not a \w character, so \b would fire mid-word). Each letter is joined by
// MARK_TOLERANCE so optional diacritics never break a match, and a script's own attached
// prefixes are allowed in front of the word (see rule 1 above).
function buildWordPattern(word: string): string {
  const body = Array.from(word).map(escapeRegex).join(MARK_TOLERANCE);
  let prefix = '';
  if (HEBREW_RE.test(word)) prefix = `${HEBREW_PREFIX}?`;
  else if (ARABIC_RE.test(word)) prefix = `${ARABIC_PREFIX}?`;
  return `(?<![\\p{L}\\p{N}])${prefix}${body}(?![\\p{L}\\p{N}])`;
}

export function protectDictionaryWords(text: string, dictionaryWords: string[]): {
  protectedText: string;
  restore: (s: string) => string;
  found: string[];
  // How many times each term occurred (2026-12-15). Added for the protected-term lock:
  // a translated text must contain every term the English contains, so the two counts are
  // compared term by term. Purely additive — every existing caller ignores it.
  counts: Record<string, number>;
} {
  const candidates = Array.from(new Set([
    ...(dictionaryWords || []),
    ...ALWAYS_PROTECTED_PHRASES,
  ]
    .map((w) => stripOptionalMarks(String(w || '').trim()))
    .filter(Boolean)))
    .filter((w) => (LATIN_ONLY_RE.test(w) ? w.length >= 3 : w.length >= 2))
    // See ENGLISH_FUNCTION_WORDS above — a dictionary entry that is an ordinary English
    // word would leave that word untranslated inside every target language.
    .filter((w) => !ENGLISH_FUNCTION_WORDS.has(w.toLowerCase()))
    // See TRANSLATION_IGNORED_WORDS above — audio-only entries. The phrases they belong to
    // are protected as phrases instead, so nothing is lost.
    .filter((w) => !TRANSLATION_IGNORED_WORDS.has(w.toLowerCase()))
    // Longest first: a multi-word entry consumes its words before any single-word entry
    // inside it gets a chance to split it up.
    .sort((a, b) => b.length - a.length);

  if (!text || candidates.length === 0) {
    return { protectedText: text, restore: (s: string) => s, found: [], counts: {} };
  }

  const markers: { marker: string; value: string }[] = [];
  const found: string[] = [];
  const counts: Record<string, number> = {};
  let protectedText = normalizeForMatching(text);

  for (const word of candidates) {
    let regex: RegExp;
    try {
      regex = new RegExp(buildWordPattern(word), 'giu');
    } catch {
      continue; // an entry the regex engine can't express — skip it rather than throw
    }
    if (!regex.test(protectedText)) continue;

    protectedText = protectedText.replace(regex, (match) => {
      const marker = `xxpronword${markers.length}xx`;
      markers.push({ marker, value: match });
      if (!found.includes(match)) found.push(match);
      const key = match.toLowerCase();
      counts[key] = (counts[key] || 0) + 1;
      return marker;
    });
  }

  if (markers.length === 0) {
    // Nothing matched: hand back the original text untouched, so a translation with no
    // dictionary words in it behaves exactly as it did before this protection existed.
    return { protectedText: text, restore: (s: string) => s, found: [], counts: {} };
  }

  // Deliberately tolerant: a translation engine occasionally splits an unfamiliar token
  // ("xxpronword0xx" → "xx pronword 0 xx") or changes its case, and an exact string match
  // would then leave that marker sitting in the finished script instead of the real word.
  const restore = (s: string) => markers.reduce((acc, { marker, value }) => {
    const loose = new RegExp(marker.split('').map(escapeRegex).join('\\s*'), 'gi');
    return acc.replace(loose, () => value);
  }, s);
  return { protectedText, restore, found, counts };
}

// A marker that is STILL in the text after the swap-back above means the engine changed it
// in a way restore() can't recognise (translated it, dropped the x's, broke it across a
// line). Latin marker tokens sitting inside right-to-left text are the likeliest to get
// reshuffled that way, and the result would otherwise be read aloud as "xx pron word zero
// xx" in a finished narration. translateScript reports whatever this finds so the narrator
// sees a warning instead of silently trusting a broken script.
const LEFTOVER_MARKER_RE = /x{0,2}\s*(?:pronword|brandphrase|titlephrase)\s*\d*\s*x{0,2}/gi;

export function findLeftoverMarkers(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const m of text.matchAll(LEFTOVER_MARKER_RE)) {
    const token = String(m[0] || '').trim();
    if (token && !out.includes(token)) out.push(token);
  }
  return out;
}