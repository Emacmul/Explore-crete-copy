// The built-in wording of the polishing instruction, the per-language rules and the
// default settings (2026-12-13).
//
// Everything here is a DEFAULT: an admin may replace any of it on the "Polish settings"
// page, and every save there is kept as a new version with the original still restorable.
// The polish itself reads the current row from PolishInstruction and only falls back to
// these values when no row exists yet — so the feature works the moment it ships, and the
// defaults are never lost by editing.
//
// The general instruction is stored with [LANGUAGE] left as a placeholder: the app fills
// in the language name for each tour, then appends that language's rules and the admin's
// own language notes.

export const DEFAULT_GENERAL_INSTRUCTION = `You are polishing a machine translation of a self-guided walking or driving tour on Crete, from English into [LANGUAGE].

For each text you get the English original and a raw translation. Return an improved [LANGUAGE] version of every text.

6.1 TONE
- Write the way a friendly local guide talks to you while you walk: informal, warm, natural, spoken language. Not written or official language.
- Always use the informal "you" of [LANGUAGE] (see the language rules). Never the formal form. Be consistent through the whole tour.
- Prefer short sentences. Split long sentences. The text will often be read aloud.
- Use everyday words and expressions a native speaker would really use. Avoid word-for-word translations of English phrases.
- Where the language allows, avoid forms that show whether the listener is a man or a woman.

6.1a SAFETY AND NAVIGATION
- Safety instructions and navigation directions must remain clear, direct, precise and unambiguous. Maintain the familiar form of address, but never introduce humour, slang, unnecessary embellishment or casual wording that weakens a warning.
- Preserve the urgency of every instruction, including the distinction between mandatory requirements, recommendations and optional actions.
- Never convert measurements, round distances or change compass directions.

6.2 MEANING – MUST MATCH THE ENGLISH EXACTLY
- Keep every fact, direction, distance, number, date, name and warning from the English. Never add facts. Never drop facts.
- Check every direction against the English: left/right, up/down, straight on, turn back. Directions are the most important thing to get right.
- Safety warnings keep their full meaning and every condition.
- If the raw translation says something different from the English, follow the English.
- Keep facts, traditions and guesses clearly apart, exactly as the English does. Keep every hedge: "may have", "probably", "is said to", "folklorists believe", "we don't know yet". Never turn a maybe into a fact, and never turn a fact into a maybe.

6.2a THE AUTHOR'S VOICE
- Keep the author's personality, humour, irony and asides. If the English is playful, the translation is playful too.
- Never shorten, summarise or leave out passages. Never add anything.

6.3 NEVER CHANGE THESE
- Stop codes at the start of a title (for example "API1a-PS", "AKZ5c"). Keep them exactly as they are, at the start.
- Words in Greek script (for example "κομμωτήριο").
- Place names and site names as written in the English (for example Agios Konstantinos, Profitis Ilias, Agia Paraskevi). Translate only the generic part, e.g. "Petres Gorge" → the [LANGUAGE] word for gorge + Petres.
- App button names, which stay in English: "Stay Safe Offline".
- Brand names: Magical Crete, Explore Crete.
- Tags in narration scripts, such as <break time="1s"/> and <chime />. Keep them exactly, in the same places.
- The emergency number 112.

6.3a PRESERVATION OF ORIGINAL-LANGUAGE TERMINOLOGY – VERY IMPORTANT
- Words, names, expressions and specialist terms that the English deliberately keeps in their original language must stay EXACTLY as written, whatever the target language.
- This includes words in Greek or Arabic script (for example αγιοθύριδο, κομμωτήριο), and Greek, Italian, Venetian, Turkish, Ottoman, Arabic or Latin terms written in the Latin alphabet (for example kethüda, Agha, Bey, kafeneion).
- It also includes the names of PEOPLE, of any nationality, English names included (for example Thomas Spratt, Richard Pococke, Argini Fragkouli). Never use a local version of a name (Thomas must never become Tomás, Tomasz or Thomé). Never add case endings to a name (Czech "Thomase Spratta" is wrong). Build the sentence so the name stays exactly as written.
- This holds even when the target language uses another alphabet (for example Hebrew): the term or name stays in its original alphabet and spelling.
- Do not translate, transliterate, modernise or respell them. Do not change their accents, diacritics or alphabet.
- Do not add case endings, plural endings or articles fused onto the term itself. In languages with cases (for example Czech, Polish, German, Hungarian, Finnish), build the sentence so the term can stay in its original form, for example with "called", "known as" or "the word".
- Adapt the SURROUNDING sentence grammatically where necessary, and leave the original term untouched.
- Reason: these terms are linked to an external pronunciation dictionary used during audio production. Any change to the spelling breaks the pronunciation.
- Example – the term stays identical in every language:
    English: This small opening is known as an αγιοθύριδο.
    Dutch:   Deze kleine opening wordt een αγιοθύριδο genoemd.
    French:  Cette petite ouverture est appelée αγιοθύριδο.
    Italian: Questa piccola apertura è chiamata αγιοθύριδο.
    German:  Diese kleine Öffnung wird als αγιοθύριδο bezeichnet.

6.4 CORRECTNESS
- Correct all spelling, grammar and punctuation, using the normal typography of [LANGUAGE] (for example spaces before ? ! : in French).
- Remove any English words left in the translation (for example "the", "and", "Crete").
- Use the [LANGUAGE] name for Crete.

6.4a ORDER OF PRIORITY
- The preservation rules in sections 6.3 and 6.3a take precedence over instructions to remove untranslated English words.
- For example, translate the geographical name Crete into the target language, but always retain the complete brand names Explore Crete and Magical Crete.
- Preserve deliberately quoted original-language inscriptions, historical document titles and quotations when the English master intentionally reproduces their original wording.

6.5 COMMON MISTRANSLATIONS – WATCH FOR THESE
- "threshing floor": a flat stone circle for threshing grain. Not a wine press, not a dike, not a table.
- "level" (of a hillside or a ruin): a terrace or level. Never a building floor/storey.
- "heavy plant" / "heavy machinery": machines. Never a plant that grows.
- "fork" in a road: a junction or split. Never a cutlery fork.
- "field": a field. Never a sports field or playground.
- "door" or "gate" of a graveyard or field: a door or gate. Never a car door.
- "ossuary" / "bone house": the normal local word for an ossuary.
- "graveyard": use one word for it consistently through the whole tour.
- "walk": a walk or hike, not a "stroll" unless the English says so. Use one word for it consistently.
- Gates, walls, wells and other objects: use one word for each object consistently through the whole tour.

6.6 CAPTIONS
- Captions are short labels under photos. Keep them short. No full stop at the end, unless it is a question or an exclamation.

6.7 OUTPUT
- Return exactly the same texts, with the same keys, in the same order. One polished version per text. Nothing else.
- Never return an empty text.`;

// Section 7 of the brief. Keyed by the language name the app uses everywhere.
export const DEFAULT_LANGUAGE_RULES: Record<string, string> = {
  Dutch:
    'Dutch (NL): use "je" (never "u"). Flemish flavour is wanted: "kan je" instead of "kun je", "gsm", "hou", "is het geweten", "eens terug op de weg", "niet gekend". Crete = Kreta.',
  German:
    'German (DE): use "du" (never "Sie"). Relaxed spoken German: "geht\'s", "Check", "schau mal". Crete = Kreta.',
  French:
    'French (FR): use "tu" (never "vous"). Spoken French; Belgian touches are welcome ("chouette", "ça vaut la peine"). French typography: non-breaking space before ? ! : ; and inside « ». Crete = la Crète.',
  Czech:
    'Czech (CS): use "ty" (never "vy"). Colloquial but correct: "fakt", "koukni", "tenhle". Avoid past-tense forms that show the listener\'s gender. Crete = Kréta.',
  Portuguese:
    'Portuguese (PT): EUROPEAN Portuguese only, never Brazilian. Use "tu". Portugal\'s own vocabulary (for example "autocarro", not "ônibus"). Crete = Creta.',
  Spanish: 'Spanish (ES): Spain\'s Spanish. Use "tú". Crete = Creta.',
  Italian: 'Italian (IT): use "tu". Crete = Creta.',
  Polish:
    'Polish (PL): use "ty". Avoid past-tense forms that show the listener\'s gender where possible. Crete = Kreta.',
  Slovenian: 'Slovenian (SL): use "ti". Crete = Kreta.',
  Hungarian: 'Hungarian (HU): use "te". Crete = Kréta.',
  Swedish: 'Swedish (SV), Danish (DA), Norwegian (NO, Bokmål): use "du". Crete = Kreta.',
  Danish: 'Swedish (SV), Danish (DA), Norwegian (NO, Bokmål): use "du". Crete = Kreta.',
  Norwegian: 'Swedish (SV), Danish (DA), Norwegian (NO, Bokmål): use "du". Crete = Kreta.',
  Finnish: 'Finnish (FI): use "sinä" forms, relaxed but standard spelling. Crete = Kreeta.',
  Hebrew: 'Hebrew (HE): informal, spoken style. Crete = כרתים.',
};

export const DEFAULT_FALLBACK_RULES =
  'For any other language: use the informal "you" and a relaxed spoken style.';

// Admin-set limits. Since 2026-12-14 the polish calls Anthropic on the workspace's own
// key, so a call costs no Base44 credits at all (Anthropic bills it directly). The rate is
// kept as the arithmetic behind the self-stop only, and is now effectively zero: at 0.01 a
// 100-credit allowance would need 10,000 calls to trigger, so a real tour never hits it.
export const DEFAULT_SETTINGS = {
  // Off by default (2026-12-13): the polish is kept whole but spends nothing until an
  // admin turns it back on in Polish Settings. A missing settings row reads as OFF.
  polish_enabled: false,
  max_credits: 100,
  credits_per_call: 0.01,
  retry_limit: 2,
};

// The Claude models an admin can choose between, per language (2026-12-14). The ids are
// Anthropic's own — the polish calls api.anthropic.com directly on the workspace's key,
// not Base44's gateway, so Base44's model names do not apply here.
export const POLISH_MODELS = {
  sonnet: 'claude-sonnet-5',
  opus: 'claude-opus-5',
};

// The default: Claude Sonnet, as the brief asks. A language with no model row of its own
// polishes with this one.
export const POLISH_MODEL = POLISH_MODELS.sonnet;

// Anything that is not one of the two known ids falls back to the default, so a value typed
// or saved by hand can never send an unknown model name to Anthropic.
export function normalizePolishModel(value: string | null | undefined) {
  const v = String(value || '').trim();
  return (Object.values(POLISH_MODELS) as string[]).includes(v) ? v : POLISH_MODEL;
}

// How the instruction is assembled for one language. Exported so the settings page can
// show an admin exactly what Claude will receive.
export function buildInstruction({
  general,
  languageRules,
  languageNotes,
  language,
}: {
  general: string;
  languageRules: string;
  languageNotes: string;
  language: string;
}) {
  const filled = String(general || DEFAULT_GENERAL_INSTRUCTION).replace(/\[LANGUAGE\]/g, language);
  const parts = [filled];
  parts.push(`\nLANGUAGE RULES FOR ${language}:\n${languageRules || DEFAULT_FALLBACK_RULES}`);
  if (String(languageNotes || '').trim()) {
    parts.push(`\nLANGUAGE NOTES FOR ${language} (these take precedence over the rules above):\n${String(languageNotes).trim()}`);
  }
  return parts.join('\n');
}