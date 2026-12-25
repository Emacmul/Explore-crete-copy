import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { internalError, UserFacingError } from '../../shared/internalError.ts';
import { resolveActor } from '../../shared/backendActor.ts';
import { loadTranslationTarget, TRANSLATION_REFUSAL } from '../../shared/tourTranslationAccess.ts';
import { wrapClientWithRetry } from '../../shared/withEntityRetry.ts';
import { protectPhrases } from '../../shared/protectedPhrases.ts';
import { protectDictionaryWords, findLeftoverMarkers } from '../../shared/pronunciationProtect.ts';
import { fetchTranslationProtectedWords } from '../../shared/termProtection.ts';
import { splitTitleCode, codePrefixFor, titleWithCode, repairTitleCodes } from '../../shared/titleCodes.ts';
// The protected-term lock (Enda, 2026-12-15) — the same mechanical comparison the save paths
// use, applied to what the polish itself is about to write.
import { violationsForText, loadUnlockedTerms, findUnprotectedNames, violationsForPairs, describeViolations } from '../../shared/protectedTermGuard.ts';
// Every narration language, so "every language has its own Language notes" can be made true
// for the ones that have no row yet.
import { SUPPORTED_TOUR_LANGUAGES } from '../../shared/publishedTours.ts';
// The Anthropic call itself, shared with the rule-learning pass (2026-12-15).
import { callClaudeJson } from '../../shared/anthropic.ts';
import { learnLanguageRules } from '../../shared/languageRuleLearning.ts';
import {
  DEFAULT_GENERAL_INSTRUCTION,
  DEFAULT_LANGUAGE_RULES,
  DEFAULT_FALLBACK_RULES,
  DEFAULT_SETTINGS,
  POLISH_MODEL,
  normalizePolishModel,
  buildInstruction,
} from '../../shared/polishDefaults.ts';


// The Claude polish pass (2026-12-13).
//
// "Clone and translate" produces a raw machine translation. This function turns it into
// something a narrator can hand to a customer: the same tour, polished by Claude Sonnet
// into informal, spoken language, checked against the English original, with every
// protected term left character-for-character intact.
//
// Why it is one function with an `action`: the work has to be resumable and cost-capped,
// so the browser drives it batch by batch. One call polishes ONE batch and returns where
// it got to; the client loops until the job is finished, paused by the allowance, or the
// narrator closes the page — and `pending` on the job row is what lets them carry on
// exactly where it stopped. Nothing about a batch is ever recomputed.
//
// What lives where:
//   - the clone's own fields keep holding the text the tour actually uses (polished once
//     it has been polished) — nothing customer-facing changes shape;
//   - TranslationPolish holds the raw machine text, the exact text the polish wrote (so a
//     hand-edited text is recognised and never silently overwritten), the value before a
//     re-polish (so it can be undone), the settled glossary, and the review state;
//   - PolishInstruction holds the editable wording and the admin's limits.
//
// Billing (2026-12-14): the Claude call goes straight to Anthropic with the workspace's
// own key (ANTHROPIC_API_KEY, set in Application Secrets), so every polish is billed by
// Anthropic directly and costs Base44 only the backend-function run itself — about one
// integration credit per hundred runs. There is deliberately NO fall-back to Base44's
// built-in AI: that would silently start spending Base44 credits again, which is exactly
// what this replaced. No key means no call.

// The model a polish uses is chosen per language in Polish Settings (2026-12-14) and read
// from PolishInstruction; a language with no choice of its own uses the default below. The
// ids are Anthropic's own (this call goes straight to api.anthropic.com, not through
// Base44). 'claude-sonnet-4-5-20250929' was retired by Anthropic on 2026-11-30 and now
// answers 404, so it must never come back here.
const DEFAULT_POLISH_MODEL = POLISH_MODEL;
// How a pause is written when a tour's narration is downloaded for ElevenLabs
// (2026-12-15). Breaks stay stored as <break .../> tags in the narration itself; only the
// download writes them in this format, so changing it never touches a tour's text.
const DEFAULT_BREAK_FORMAT = '<break time="1s"/>';

const TOUR_FIELDS = [
  'name',
  'description',
  'safety_notes',
  'off_route_text',
  'speed_hint_text',
];

const TOUR_LABELS: Record<string, string> = {
  name: 'Tour name',
  description: 'Tour description',
  safety_notes: 'Safety notes',
  off_route_text: 'Off-route message',
  speed_hint_text: 'Speed message',
};

// A batch is deliberately small: a stop's narration alone can be a long paragraph, and a
// malformed answer from one oversized call would cost the whole batch. Several texts per
// call is still far cheaper than a call per line.
// Raised from 8 texts / 6,000 characters (2026-12-14): fewer, fuller calls. Forty short
// texts per call is still small enough that one malformed answer cannot cost a whole
// tour, and the character cap stays so a call holding long narrations is still bounded.
// Lowered from 24,000 characters (Enda, 2026-12-24): a WalkAbout's long narrations filled a
// call so full that Opus needed minutes to answer, Base44 cut the request off, and the
// browser only saw "Network Error" — Anthropic was paid, nothing was saved, and "Carry on"
// sent the same oversized call again. 8,000 keeps one call well inside the time limit.
const MAX_ITEMS_PER_CALL = 40;
const MAX_CHARS_PER_CALL = 8000;
// Base44 stops a backend function after 5 minutes. One step makes its first Claude call
// whatever happens; retries and the correction pass only start while this much time has
// not yet gone by, so a step always ends (and saves) well inside the limit. Texts left over
// stay in the queue and the next step takes them.
const STEP_TIME_BUDGET_MS = 120_000;

function stopUid(wp: any, index: number) {
  return String(wp?.waypoint_uid || `idx${index}`);
}

// The name a waypoint is shown by in the polish lists (Enda, 2026-12-24). segment_id alone
// is shared by every point of a location (WAR6, WAR6b … all say "WAR6"), so the point's own
// code in its name or title comes first.
function stopLabel(wp: any, index: number) {
  return String(
    splitTitleCode(wp?.name).code
    || splitTitleCode(wp?.segment_title).code
    || wp?.segment_id || wp?.segment_title || wp?.name || `Stop ${index + 1}`,
  );
}

// Keeps the polish record in step with the tour as it is now (Enda, 2026-12-24: "WAR6"
// listed twice). A waypoint without a permanent ID is filed under its position ("idx5");
// once it gets one (the Word export gives every waypoint one) it was filed a second time
// under that ID and the old entry stayed forever. Here an old position entry is moved onto
// the waypoint's real ID (merged, the newer entry winning), and entries for waypoints that
// no longer exist are dropped. Nothing in the tour itself is touched.
function tidyStops(row: any, clone: any) {
  if (!row || !Array.isArray(row.stops)) return { row, changed: false };
  const waypoints = Array.isArray(clone?.waypoints) ? clone.waypoints : [];
  const current = new Set(waypoints.map((wp: any, i: number) => stopUid(wp, i)));
  const rename = new Map<string, string>();
  const byUid = new Map<string, any>();
  let changed = false;
  const fill = (into: any, from: any) => {
    const out = { ...(from || {}), ...(into || {}) };
    for (const k of Object.keys(out)) if (out[k] == null && from?.[k] != null) out[k] = from[k];
    return out;
  };
  // Real-ID entries first, so an old position entry is merged INTO them, never over them.
  const ordered = [...row.stops].sort((a: any, b: any) => Number(String(a?.uid).startsWith('idx')) - Number(String(b?.uid).startsWith('idx')));
  for (const stop of ordered) {
    let uid = String(stop?.uid || '');
    if (!current.has(uid)) {
      const m = uid.match(/^idx(\d+)$/);
      const wp = m ? waypoints[Number(m[1])] : null;
      if (wp?.waypoint_uid && current.has(String(wp.waypoint_uid))) {
        rename.set(uid, String(wp.waypoint_uid));
        uid = String(wp.waypoint_uid);
      } else {
        changed = true; // its waypoint is gone
        continue;
      }
      changed = true;
    }
    const existing = byUid.get(uid);
    if (!existing) {
      byUid.set(uid, { ...stop, uid });
      continue;
    }
    changed = true;
    byUid.set(uid, {
      ...existing,
      raw: fill(existing.raw, stop.raw),
      polished: fill(existing.polished, stop.polished),
      previous: fill(existing.previous, stop.previous),
      reviewed: !!(existing.reviewed || stop.reviewed),
    });
  }
  if (!changed) return { row, changed: false };
  const renameKey = (k: string) => {
    const m = String(k).match(/^stop:([^:]+)(:.*)$/);
    return m && rename.has(m[1]) ? `stop:${rename.get(m[1])}${m[2]}` : k;
  };
  const next = { ...row, stops: Array.from(byUid.values()) };
  if (Array.isArray(row.pending)) next.pending = Array.from(new Set(row.pending.map(renameKey)));
  if (Array.isArray(row.skipped_human_edits)) next.skipped_human_edits = Array.from(new Set(row.skipped_human_edits.map(renameKey)));
  return { row: next, changed: true };
}

// Where the polish of this tour really stands, counted from the tour's texts as they are
// now (Enda, 2026-12-24: "55 + 3 + 95 is not 157"). The old figures were running totals of
// the last polish job, so texts that left the queue without being polished (edited by hand,
// waypoint deleted) were never counted, and polishing one waypoint restarted them. Every
// text is in exactly one group, so the groups always add up to the total.
function progressOf(clone: any, master: any, row: any) {
  const items = collectTexts(clone, master);
  const out = { total: items.length, polished: 0, edited: 0, checked: 0, toDo: 0, tourToDo: 0, waypoints: [] as any[] };
  const byStop = new Map<string, any>();
  for (const it of items) {
    const stop = it.uid ? stopRow(row, it.uid) : null;
    const pol = polishedFor(row, it);
    let group: 'polished' | 'edited' | 'checked' | 'toDo';
    if (pol != null && String(pol) === String(it.current)) group = 'polished';
    else if (pol != null) group = 'edited';
    // Polish is required for every waypoint (Enda, 2026-12-24: no skipping), so a "Reviewed"
    // tick no longer counts as done — only a polish does. 'checked' stays 0, kept so the
    // shape the screen reads does not change.
    else group = 'toDo';
    out[group] += 1;
    if (group !== 'toDo') continue;
    if (it.kind === 'tour') { out.tourToDo += 1; continue; }
    let entry = byStop.get(it.uid);
    if (!entry) {
      entry = {
        uid: it.uid, index: it.index, label: stopLabel((clone?.waypoints || [])[it.index], it.index), toDo: 0,
        failed: !!stop?.not_polished,
        // Why the last try did not work — shown to the narrator (Enda, 2026-12-24).
        reason: stop?.not_polished ? String(stop?.error || '') : '',
      };
      byStop.set(it.uid, entry);
      out.waypoints.push(entry);
    }
    entry.toDo += 1;
  }
  out.waypoints.sort((a, b) => a.index - b.index);
  return out;
}

// Which of a waypoint's texts an item is, in plain words.
function textWhere(item: any) {
  if (item?.kind === 'tour') return TOUR_LABELS[item.field] || item.field;
  if (item?.kind === 'caption') return `photo caption ${Number(item.captionIndex) + 1}`;
  if (item?.field === 'narration_script') return 'narration';
  if (item?.field === 'description') return 'description';
  return 'title';
}

// For each waypoint whose last polish was refused: what its texts need NOW — every protected
// word the English has that the translation, as it stands, lacks (Enda, 2026-12-24). Read
// live, so it updates as soon as the text is corrected and saved.
async function addProtectedProblems(base44: any, clone: any, master: any, progress: any) {
  const failed = new Map<string, any>((progress?.waypoints || []).filter((w: any) => w.failed).map((w: any) => [w.uid, w]));
  if (failed.size === 0) return progress;
  const words = await fetchTranslationProtectedWords(base44).catch(() => null);
  if (!words || words.length === 0) return progress;
  const unlocked = await loadUnlockedTerms(base44, clone.id).catch(() => new Set<string>());
  for (const it of collectTexts(clone, master)) {
    const entry = it.uid ? failed.get(it.uid) : null;
    if (!entry) continue;
    for (const v of violationsForText(it.source, it.current, words, unlocked)) {
      (entry.problems ||= []).push({ where: textWhere(it), term: v.term, expected: v.expected, found: v.found });
    }
  }
  return progress;
}

function titleFieldOf(walk: any) {
  return walk?.route_type === 'driving_audio_tour' ? 'segment_title' : 'name';
}

function nonEmpty(v: any) {
  return String(v ?? '').trim().length > 0;
}

// Every text this tour could polish, with the English original beside it. Only texts that
// actually have something in the clone are included — a tour with no photo captions simply
// has no caption texts, rather than a list of empty ones.
function collectTexts(clone: any, master: any) {
  const items: any[] = [];
  const masterWaypoints = Array.isArray(master?.waypoints) ? master.waypoints : [];
  const masterByUid = new Map<string, any>();
  masterWaypoints.forEach((wp: any, i: number) => masterByUid.set(stopUid(wp, i), wp));

  for (const field of TOUR_FIELDS) {
    if (!nonEmpty(clone?.[field])) continue;
    items.push({
      key: `tour:${field}`,
      kind: 'tour',
      field,
      label: TOUR_LABELS[field] || field,
      source: String(master?.[field] || ''),
      current: String(clone[field]),
    });
  }

  const titleField = titleFieldOf(clone);

  (clone?.waypoints || []).forEach((wp: any, index: number) => {
    const uid = stopUid(wp, index);
    const mwp = masterByUid.get(uid) || masterWaypoints[index] || null;
    const label = stopLabel(wp, index);

    // The stop's title. Its code never reaches Claude (see shared/titleCodes.ts): it is
    // taken off both the English original and the raw translation here, and put back
    // exactly when the polished title is written. `current` stays the clone's real title,
    // code and all, because that is what the "edited by hand" and concurrency checks
    // compare against.
    const titleValue = String(wp?.[titleField] ?? '');
    if (nonEmpty(titleValue)) {
      const masterTitle = String(mwp?.[titleField] ?? mwp?.name ?? '');
      items.push({
        key: `stop:${uid}:${titleField}`,
        kind: 'stop',
        uid,
        index,
        field: titleField,
        label,
        source: masterTitle,
        current: titleValue,
        aiSource: splitTitleCode(masterTitle).rest,
        aiCurrent: splitTitleCode(titleValue).rest,
        codePrefix: codePrefixFor(titleValue, mwp, clone?.route_type === 'driving_audio_tour'),
      });
    }

    if (nonEmpty(wp?.description)) {
      items.push({
        key: `stop:${uid}:description`,
        kind: 'stop',
        uid,
        index,
        field: 'description',
        label,
        source: String(mwp?.description || ''),
        current: String(wp.description),
      });
    }

    // Every language is polished the same way (2026-12-14): Hebrew and Arabic clones now
    // arrive with their narration and captions translated like any other, so the polish
    // covers them too. These two used to be skipped for RTL languages.
    if (nonEmpty(wp?.narration_script)) {
      items.push({
        key: `stop:${uid}:narration_script`,
        kind: 'stop',
        uid,
        index,
        field: 'narration_script',
        label: `${label} (narration)`,
        source: String(mwp?.narration_script || ''),
        current: String(wp.narration_script),
      });
    }

    const captions = Array.isArray(wp?.image_captions) ? wp.image_captions : [];
    captions.forEach((caption: any, ci: number) => {
      if (!nonEmpty(caption)) return;
      items.push({
        key: `stop:${uid}:caption:${ci}`,
        kind: 'caption',
        uid,
        index,
        captionIndex: ci,
        field: 'image_captions',
        label: `${label} (caption ${ci + 1})`,
        source: String(mwp?.image_captions?.[ci] || ''),
        current: String(caption),
      });
    });
  });

  return items;
}

// The raw text stored the first time a text is polished — never overwritten afterwards, so
// "switch back to the raw version" always means the machine translation, not an earlier
// polished attempt.
function rawFor(row: any, item: any) {
  if (item.kind === 'tour') return row?.raw?.[item.field];
  const stop = (row?.stops || []).find((s: any) => s.uid === item.uid);
  if (!stop) return undefined;
  if (item.kind === 'caption') return stop?.raw?.captions?.[item.captionIndex];
  return stop?.raw?.[item.field];
}

function polishedFor(row: any, item: any) {
  if (item.kind === 'tour') return row?.polished?.[item.field];
  const stop = (row?.stops || []).find((s: any) => s.uid === item.uid);
  if (!stop) return undefined;
  if (item.kind === 'caption') return stop?.polished?.captions?.[item.captionIndex];
  return stop?.polished?.[item.field];
}

function stopRow(row: any, uid: string) {
  return (row?.stops || []).find((s: any) => s.uid === uid) || null;
}

function ensureStopRow(row: any, uid: string, index: number, label: string) {
  if (!Array.isArray(row.stops)) row.stops = [];
  let stop = row.stops.find((s: any) => s.uid === uid);
  if (!stop) {
    stop = { uid, index, label, raw: {}, polished: {}, previous: {}, reviewed: false, not_polished: false, needs_review: false };
    row.stops.push(stop);
  }
  stop.index = index;
  stop.label = label;
  return stop;
}

// --- instruction & settings -------------------------------------------------------

async function loadInstruction(base44: any, language: string) {
  const rows = await base44.asServiceRole.entities.PolishInstruction.list('-version');
  const list = Array.isArray(rows) ? rows : (rows?.items || []);
  const current = (scope: string, lang = '') =>
    list.find((r: any) => r.scope === scope && r.is_current !== false && String(r.language || '') === lang) || null;

  const generalRow = current('general');
  const rulesRow = current('rules', language);
  const notesRow = current('notes', language);
  const modelRow = current('model', language);
  const settingsRow = current('settings');

  const general = generalRow?.text || DEFAULT_GENERAL_INSTRUCTION;
  const rules = rulesRow?.text || DEFAULT_LANGUAGE_RULES[language] || DEFAULT_FALLBACK_RULES;
  // Learned rules (2026-12-15) are appended to the language's notes, so they are sent with
  // EVERY polish of that language exactly like the admin's own notes. A rule that is not
  // 'active' (superseded by a merge, or waiting for an admin decision) is never sent.
  const ruleRows = await base44.asServiceRole.entities.LanguageRule.filter({ language, status: 'active' });
  const learnedRules = (Array.isArray(ruleRows) ? ruleRows : (ruleRows?.items || []))
    .map((r: any) => String(r.rule || '').trim())
    .filter(Boolean);
  const notes = [String(notesRow?.text || '').trim(), learnedRules.map((r) => `- ${r}`).join('\n')]
    .filter(Boolean)
    .join('\n');

  return {
    learnedRules,
    prompt: buildInstruction({ general, languageRules: rules, languageNotes: notes, language }),
    version: `g${generalRow?.version || 0}.r${rulesRow?.version || 0}.n${notesRow?.version || 0}.m${modelRow?.version || 0}`,
    // Which Claude model polishes this language (2026-12-14). No row of its own, or an
    // unrecognised value, means Sonnet.
    model: normalizePolishModel(modelRow?.model),
    generalRow,
    rulesRow,
    notesRow,
    modelRow,
    settings: {
      max_credits: Number(settingsRow?.max_credits ?? DEFAULT_SETTINGS.max_credits),
      credits_per_call: Number(settingsRow?.credits_per_call ?? DEFAULT_SETTINGS.credits_per_call),
      retry_limit: Number(settingsRow?.retry_limit ?? DEFAULT_SETTINGS.retry_limit),
      polish_enabled: settingsRow?.polish_enabled === true,
      break_format: String(settingsRow?.break_format || '').trim() || DEFAULT_BREAK_FORMAT,
    },
  };
}

async function loadRow(base44: any, walkId: string) {
  const rows = await base44.asServiceRole.entities.TranslationPolish.filter({ walk_id: walkId });
  const list = Array.isArray(rows) ? rows : (rows?.items || []);
  return list[0] || null;
}

// The master on/off switch for the whole feature (2026-12-13), read from the current
// 'settings' row. Absent, or no settings row at all, means OFF — so a missing row can
// never start spending. Checked on the SERVER immediately before every Claude call, so
// neither the automatic polish after cloning nor a leftover "Polish again" can spend a
// credit while it is off. Everything built for the polish stays in place: flipping the
// switch back on restores the old behaviour exactly.
async function polishSwitchedOn(base44: any) {
  const rows = await base44.asServiceRole.entities.PolishInstruction.filter({ scope: 'settings' });
  const list = Array.isArray(rows) ? rows : (rows?.items || []);
  const current = list.find((r: any) => r.is_current !== false) || null;
  return current?.polish_enabled === true;
}

// --- the Claude call --------------------------------------------------------------

function buildBatchPrompt(prompt: string, batch: any[], glossary: any[], protectedWords: string[]) {
  const glossaryText = (glossary || []).length
    ? `\nTerminology already settled earlier in this tour — use exactly these translations again, and keep the same tone and form of address:\n${glossary
        .map((g: any) => `- ${g.source} → ${g.target}`)
        .join('\n')}\n`
    : '';
  const protectedText = (protectedWords || []).length
    ? `\nThese terms must appear EXACTLY as written in the raw translation — do not translate, decline, modernise, respell or add endings to them:\n${protectedWords
        .map((w) => `- ${w}`)
        .join('\n')}\n`
    : '';

  // `aiSource` / `aiCurrent` carry a stop title WITHOUT its code — the code is never sent.
  const payload = batch.map((b) => ({ key: b.key, en: b.aiSource ?? b.source, raw: b.protectedRaw }));

  return `${prompt}
${glossaryText}${protectedText}
You will now receive a JSON array of texts. Each entry has:
- "key": an identifier — copy it through unchanged;
- "en": the English original;
- "raw": the machine translation to polish.

Polish every "raw" against its "en" following every rule above. Return JSON with:
- "items": one entry per input text, same keys, SAME ORDER, "text" = the polished version. Never an empty text.
- "terms": the recurring nouns and specialist terms you translated in this batch, as { "source": english, "target": your translation } pairs, so the next batch keeps the same vocabulary.

TEXTS:
${JSON.stringify(payload, null, 1)}`;
}

// One call to Anthropic on the workspace's own key (shared/anthropic.ts), viewed the way the
// polish needs it: it always expects { items, terms }. Anything unparseable throws, which is
// what makes the batch splitting and retries in polishBatch do their job.
async function callClaude(prompt: string, apiKey: string, model: string) {
  const { parsed, usage } = await callClaudeJson(prompt, apiKey, model || DEFAULT_POLISH_MODEL);
  return {
    items: Array.isArray(parsed?.items) ? parsed.items : [],
    terms: Array.isArray(parsed?.terms) ? parsed.terms : [],
    usage,
  };
}

// --- preservation checks ----------------------------------------------------------

// The GPS chime marker <chime /> (2026-12-25) must survive exactly like a pause tag.
const BREAK_TAG_RE = /<break\b[^>]*>|<chime\b[^>]*>/gi;
const normChime = (t: string) => String(t || '').replace(/<chime\b[^>]*>(?:\s*<\/chime>)?/gi, '<chime />');
const GREEK_ARABIC_RE = /[\u0370-\u03FF\u1F00-\u1FFF\u0600-\u06FF]{2,}/gu;
const BRAND_RE = /(Magical Crete|Explore Crete|Stay Safe Offline)/g;

function requiredPieces(source: string) {
  const pieces: string[] = [];
  for (const m of normChime(source).matchAll(BREAK_TAG_RE)) pieces.push(m[0]);
  for (const m of String(source || '').matchAll(GREEK_ARABIC_RE)) pieces.push(m[0]);
  for (const m of String(source || '').matchAll(BRAND_RE)) pieces.push(m[0]);
  return Array.from(new Set(pieces));
}

// Everything here is mechanical: a break tag, a word in Greek/Arabic script, or a brand
// name. Anything found missing is either corrected (one follow-up call) or flagged for the
// narrator. A person's name in Latin letters can only be protected by the instruction
// itself — that is stated plainly to the narrator rather than pretended to be verified.
// A stop title's code is not checked here any more: it is never sent to Claude at all, and
// is put back and verified separately (shared/titleCodes.ts).
function preservationProblem(item: any, text: string) {
  const t = normChime(text);
  return requiredPieces(item.source).filter((p) => !t.includes(p));
}

// --- one batch --------------------------------------------------------------------

async function polishBatch({ prompt, batch, glossary, protectedWords, retryLimit, apiKey, model, startedAt = Date.now() }: any) {
  const outOfTime = () => Date.now() - startedAt > STEP_TIME_BUDGET_MS;
  // Every protected term is swapped for a marker before it is sent, and swapped back
  // afterwards — the same mechanism the raw translation already uses, so a term cannot be
  // "translated" by accident. `restore` is per text because the markers are numbered per text.
  const prepared = batch.map((b: any) => {
    // A stop title's code is not part of the text Claude polishes — see shared/titleCodes.ts.
    const brand = protectPhrases(b.aiCurrent ?? b.current);
    const dict = protectDictionaryWords(brand.protectedText, protectedWords || []);
    return {
      ...b,
      protectedRaw: dict.protectedText,
      restore: (s: string) => dict.restore(brand.restore(s)),
    };
  });

  // Anthropic usage for this batch, summed over every call it makes — including the halves
  // and single texts a retry splits it into, and the correction pass.
  const usage = { input: 0, output: 0 };

  const ask = async (subset: any[], extraNote = '') => {
    const body = buildBatchPrompt(extraNote ? `${prompt}\n${extraNote}` : prompt, subset, glossary, protectedWords);
    const answer = await callClaude(body, apiKey, model);
    usage.input += Number(answer?.usage?.input || 0);
    usage.output += Number(answer?.usage?.output || 0);
    return answer;
  };

  const apply = (subset: any[], answer: any) => {
    const byKey = new Map<string, string>();
    for (const it of answer.items || []) {
      if (it?.key && typeof it.text === 'string') byKey.set(String(it.key), it.text);
    }
    const done: any[] = [];
    const failed: any[] = [];
    for (const b of subset) {
      const raw = byKey.get(b.key);
      const restored = raw == null ? '' : b.restore(String(raw)).trim();
      if (!nonEmpty(restored) || findLeftoverMarkers(restored).length > 0) {
        failed.push({ item: b, reason: 'the polished text came back empty or incomplete' });
        continue;
      }
      done.push({ item: b, text: restored });
    }
    return { done, failed };
  };

  // Attempt 1, then (on failure) halves, then the texts on their own — each text gets at
  // most `retryLimit` attempts, and a text that still fails keeps its raw translation.
  const attempt = async (subset: any[], attemptNo: number, note = ''): Promise<{ done: any[]; failed: any[]; deferred?: any[] }> => {
    // A further try after the first would risk running past Base44's limit: leave these
    // texts in the queue for the next step instead (2026-12-24).
    if (attemptNo > 0 && outOfTime()) return { done: [], failed: [], deferred: subset, terms: [] };
    try {
      const answer = await ask(subset, note);
      const { done, failed } = apply(subset, answer);
      if (failed.length === 0) return { done, failed, terms: answer.terms || [] };
      if (subset.length === 1 || attemptNo >= retryLimit) {
        return { done, failed: failed.map((f: any) => ({ item: f.item, reason: f.reason })), terms: answer.terms || [] };
      }
      // Split the batch: the texts that came back fine are kept, the rest retried smaller.
      const retried = await attempt(failed.map((f: any) => f.item), attemptNo + 1);
      return { done: [...done, ...retried.done], failed: retried.failed, deferred: retried.deferred || [], terms: answer.terms || [] };
    } catch (err: any) {
      if (subset.length > 1 && attemptNo < retryLimit) {
        const mid = Math.ceil(subset.length / 2);
        const a = await attempt(subset.slice(0, mid), attemptNo + 1);
        const b = await attempt(subset.slice(mid), attemptNo + 1);
        return { done: [...a.done, ...b.done], failed: [...a.failed, ...b.failed], deferred: [...(a.deferred || []), ...(b.deferred || [])], terms: [] };
      }
      return { done: [], failed: subset.map((s: any) => ({ item: s, reason: String(err?.message || 'the polish call failed') })), terms: [] };
    }
  };

  const first = await attempt(prepared, 0);

  // One correction pass for anything whose protected pieces came back altered — a missing
  // break tag or a mangled stop code is a real defect, not a matter of taste.
  const corrections: any[] = [];
  const kept: any[] = [];
  for (const d of first.done) {
    const missing = preservationProblem(d.item, d.text);
    if (missing.length === 0) { kept.push(d); continue; }
    corrections.push({ ...d, missing });
  }
  const stillBad: any[] = [];
  if (corrections.length > 0 && outOfTime()) {
    // No time left for the correction call: keep the texts, flagged for the narrator.
    for (const c of corrections) stillBad.push({ item: c.item, text: c.text });
  } else if (corrections.length > 0) {
    const note = `CORRECTION NEEDED: these exact pieces were lost or altered and must appear unchanged, character for character: ${corrections
      .flatMap((c: any) => c.missing)
      .join(', ')}. Keep every <break …> and <chime /> tag exactly where it was.`;
    const fixItems = corrections.map((c: any) => c.item);
    const fixed = await attempt(fixItems, 0, note);
    const fixedByKey = new Map(fixed.done.map((d: any) => [d.item.key, d.text]));
    for (const c of corrections) {
      const candidate = fixedByKey.get(c.item.key);
      if (candidate && preservationProblem(c.item, candidate).length === 0) {
        kept.push({ item: c.item, text: candidate });
      } else {
        // Keep what we have — it is a real translation — but the narrator is told to check it.
        stillBad.push({ item: c.item, text: c.text });
      }
    }
    void note;
  }

  // A lost GPS chime marker is not just "check this" (2026-12-25): without it the chime would
  // silently vanish from the audio. Such a text is refused, so it keeps its earlier version
  // (with the chime), and the waypoint shows why.
  const chimeLost = stillBad.filter((x: any) => preservationProblem(x.item, x.text).some((p: string) => /^<chime/i.test(p)));
  const flaggedOnly = stillBad.filter((x: any) => !chimeLost.includes(x));
  return {
    done: [...kept, ...flaggedOnly],
    flagged: flaggedOnly.map((s: any) => s.item.key),
    failed: [...(first.failed || []), ...chimeLost.map((x: any) => ({ item: x.item, reason: 'the GPS chime marker <chime /> was left out' }))],
    deferred: first.deferred || [],
    terms: first.terms || [],
    usage,
  };
}

// --- writing results back ----------------------------------------------------------

function batchOf(items: any[]) {
  const out: any[] = [];
  let chars = 0;
  for (const it of items) {
    const size = String(it.source || '').length + String(it.current || '').length;
    if (out.length > 0 && (out.length >= MAX_ITEMS_PER_CALL || chars + size > MAX_CHARS_PER_CALL)) break;
    out.push(it);
    chars += size;
  }
  return out;
}

function writeResults(walk: any, done: any[]) {
  const next = { ...walk };
  const waypoints = (walk.waypoints || []).map((wp: any) => ({ ...wp }));
  const byUid = new Map<string, any>();
  (walk.waypoints || []).forEach((wp: any, i: number) => byUid.set(stopUid(wp, i), { wp, i }));

  const written: any[] = [];
  const skipped: any[] = [];

  for (const { item, text } of done) {
    if (item.kind === 'tour') {
      if (String(next[item.field] ?? '') !== String(item.current ?? '')) { skipped.push(item); continue; }
      next[item.field] = text;
      written.push(item);
      continue;
    }
    const found = byUid.get(item.uid);
    if (!found) { skipped.push(item); continue; }
    const wp = waypoints[found.i];
    if (item.kind === 'caption') {
      const captions = Array.isArray(wp.image_captions) ? [...wp.image_captions] : [];
      if (String(captions[item.captionIndex] ?? '') !== String(item.current ?? '')) { skipped.push(item); continue; }
      captions[item.captionIndex] = text;
      wp.image_captions = captions;
      written.push(item);
      continue;
    }
    if (String(wp[item.field] ?? '') !== String(item.current ?? '')) { skipped.push(item); continue; }
    // A stop title gets its code back on, exactly as it was taken off.
    wp[item.field] = titleWithCode(text, item.codePrefix || '');
    written.push(item);
  }

  next.waypoints = waypoints;
  return { walk: next, written, skipped };
}

// --- whole-tour run limit (Enda, 2026-12-16) ----------------------------------------
// A narrator may polish the WHOLE tour (every text, e.g. all 133 of AKZ) at most twice.
// Every whole-tour run counts, whoever started it — the automatic polish after "Clone and
// translate" included. Admins are never limited. Polishing one stop is not a run.
const NARRATOR_FULL_RUN_LIMIT = 2;

// How many whole-tour runs this tour has had. Rows from before the counter existed hold
// polished text but no count: they have had at least one run, so they count as one.
function fullRunsUsed(row: any) {
  if (row && Number.isFinite(Number(row.full_runs))) return Number(row.full_runs);
  return row && Object.keys(row.polished || {}).length + (row.stops || []).length > 0 ? 1 : 0;
}

// --- replace a term in the whole tour (Enda, 2026-12-16) ----------------------------
// "When a narrator makes the change in one place, the system should find that same term
// and change it everywhere, rather than expecting manual change one by one, with the
// serious risk of overlooking it somewhere." The narrator types the old and the new words;
// 'replace_find' lists every text that has them (titles, narration, descriptions,
// captions, the tour texts — the same list the polish works on), and 'replace_apply'
// changes only the texts the narrator left ticked. Matching ignores upper/lower case.
// 'replace_undo' puts the last replace back. Server-side, so a stop title (which a
// narrator's own save cannot write) is changed too, exactly as the polish changes it.
// Matching is by WORDS only (Enda, 2026-12-16): punctuation and spacing are ignored, and
// upper/lower case too. Searching "Ontslapenis van de Maagd." (copied from a title that
// ends in a full stop) used to require that full stop, so the two captions, which have
// none, were never found. Now the words are matched as whole words, with any spaces or
// punctuation between them, and punctuation around them is left where it is: "Maagd." in
// a title becomes "Maria-Hemelvaart.", a caption without a full stop gets none.
function findWords(find: string) {
  return String(find || '').match(/[\p{L}\p{N}]+/gu) || [];
}

// Longer words (Enda, 2026-12-16): "olijfboomgaard" must also find "olijfboomgaarden",
// the plural, and change it to "olijfgaarden". So the LAST word of the search may carry on
// for a few more letters (an ending: -en, -s, -e, -er, -eren ...); that ending is kept and
// put after the new words. Only when that last word has at least 4 letters, and for at
// most 4 extra letters, so "de" or "van" never drag in every longer word. Such longer
// words are listed separately in the find results so the narrator can see them (and
// untick them). Plurals that change the word itself ("stad" -> "steden") are not caught.
const LONGER_WORD_MIN_LETTERS = 4;
const LONGER_WORD_MAX_ENDING = 4;

// Every form of the words (Enda, 2026-12-16: "all this should be available to all
// languages, obviously following any specific language's vocabulary and grammar rules").
// The "longer word" ending above only works where a language adds an ending; Italian
// "chiesa -> chiese", Greek, Russian, and Hebrew/Arabic words with "the" or "and" glued to
// the front are missed. So before searching, Claude lists the other forms of the old words
// in the tour's language, each paired with the matching form of the new words
// (lookUpForms). The search then looks for all of them at once; every hit is replaced by
// its own paired form. A form is { find, replace, base? } — `base` is the words exactly as
// typed, the only form that also gets the ending allowance.
type TermForm = { find: string; replace: string; base?: boolean };

function wordsPattern(find: string) {
  const words = findWords(find).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return words.length ? words.join('[^\\p{L}\\p{N}]+') : '';
}

// The base form plus any other forms that are usable (strings, at least one letter, no
// duplicates of the base), at most 40.
function cleanForms(find: string, replaceWith: string, extra: any): TermForm[] {
  const forms: TermForm[] = [{ find, replace: replaceWith, base: true }];
  const seen = new Set<string>([findWords(find).join(' ').toLowerCase()]);
  for (const f of Array.isArray(extra) ? extra : []) {
    const ff = String(f?.find || '').trim();
    const rr = String(f?.replace || '').trim();
    const key = findWords(ff).join(' ').toLowerCase();
    if (!ff || !rr || !key || seen.has(key)) continue;
    seen.add(key);
    forms.push({ find: ff, replace: rr });
    if (forms.length >= 41) break;
  }
  return forms;
}

// One regular expression for all forms: whole words, any spaces/punctuation between the
// words, case ignored. Longer forms are tried first. Named groups say which form matched
// (f0, f1 …) and, for the base form, the kept ending (e0).
function formsRegex(forms: TermForm[]) {
  const parts = forms
    .map((f, i) => ({ i, f, p: wordsPattern(f.find) }))
    .filter((x) => x.p)
    .sort((a, b) => b.f.find.length - a.f.find.length)
    .map(({ i, f, p }) => {
      const words = findWords(f.find);
      const ending = f.base && words[words.length - 1].length >= LONGER_WORD_MIN_LETTERS
        ? `(?<e${i}>[\\p{L}\\p{N}]{0,${LONGER_WORD_MAX_ENDING}})`
        : '';
      return `(?<f${i}>${p})${ending}`;
    });
  if (parts.length === 0) return /(?!)/gu; // matches nothing
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
}

// Which form a match is, and its kept ending.
function whichForm(groups: Record<string, string | undefined>, forms: TermForm[]) {
  for (let i = 0; i < forms.length; i++) {
    if (groups[`f${i}`] !== undefined) return { i, ending: groups[`e${i}`] || '' };
  }
  return { i: 0, ending: '' };
}

// A capital at the start of the match is kept ("Olijfboomgaard" at the start of a sentence
// -> "Olijfgaard"); new words that start with a capital keep it anyway.
function withCapitalOf(matched: string, replaceWith: string) {
  const first = matched.charAt(0);
  if (first && first !== first.toLowerCase() && replaceWith.charAt(0) === replaceWith.charAt(0).toLowerCase()) {
    return replaceWith.charAt(0).toUpperCase() + replaceWith.slice(1);
  }
  return replaceWith;
}

function countMatches(text: string, forms: TermForm[]) {
  return (text.match(formsRegex(forms)) || []).length;
}

// Replaces every match by its own form's new words, keeping a longer word's ending.
function replaceForms(text: string, forms: TermForm[]) {
  return text.replace(formsRegex(forms), (...args: any[]) => {
    const m = String(args[0]);
    const groups = args[args.length - 1] || {};
    const { i, ending } = whichForm(groups, forms);
    return withCapitalOf(m, forms[i].replace) + ending;
  });
}

// What was found in one text besides the words exactly as typed: longer words (base form
// with an ending) and other forms (from the language look-up), each with what it becomes.
function otherFormsIn(text: string, forms: TermForm[]) {
  const longer = new Set<string>();
  const other = new Map<string, string>();
  for (const m of text.matchAll(formsRegex(forms))) {
    const { i, ending } = whichForm((m as any).groups || {}, forms);
    if (forms[i].base) {
      if (ending) {
        const words = m[0].match(/[\p{L}\p{N}]+/gu) || [];
        longer.add(words[words.length - 1]);
      }
    } else if (!other.has(m[0])) {
      other.set(m[0], withCapitalOf(m[0], forms[i].replace));
    }
  }
  return {
    longer: Array.from(longer),
    other: Array.from(other, ([found, to]) => ({ found, to })),
  };
}

function snippetAround(text: string, forms: TermForm[]) {
  const m = formsRegex(forms).exec(text);
  if (!m) return text.slice(0, 80);
  const start = Math.max(0, m.index - 40);
  const end = Math.min(text.length, m.index + m[0].length + 40);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

// Asks Claude for the other forms of the old words in the tour's language, each with the
// matching form of the new words. About one cent, on the workspace's own key (the same
// key and model as the polish). If it cannot be asked, the search simply runs on the words
// as typed and the narrator is told so.
async function lookUpForms(language: string, find: string, replaceWith: string, model: string) {
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) return { forms: [], note: 'Other forms (plurals and so on) could not be looked up: no Editra key (ANTHROPIC_API_KEY) is saved.' };
  const prompt = `A narrator is correcting a ${language} translation of a tour text. Everywhere in the tour, they want to replace the ${language} words "${find}" with "${replaceWith}".

List the OTHER forms in which "${find}" can appear in ordinary ${language} running text, each with the matching form of "${replaceWith}" (same number, case, gender agreement and article), so both can be swapped one for one:
- plural and singular, every grammatical case the language has, definite and indefinite forms;
- forms with a prefix that is written joined to the word in this language (for example a joined article, "and", "in", "to", "of" — as in Hebrew or Arabic);
- for several words, the forms of the whole group together, as they would really be written;
- if the new words have a different grammatical gender from the old ones, ALSO list the forms together with the article or adjective directly in front of them, in every case, so that word changes too (for example Greek "η εκκλησία" -> "το παρεκκλήσι").
Rules: only real, correct ${language} forms of exactly these words; no compounds, no other words, no spelling variants that are mistakes; do not repeat "${find}" itself; at most 30 forms. If the words do not change in this language, return an empty list.

Reply as {"forms":[{"find":"<form of the old words>","replace":"<matching form of the new words>"}]}`;
  try {
    const { parsed } = await callClaudeJson(prompt, apiKey, model || DEFAULT_POLISH_MODEL);
    return { forms: Array.isArray(parsed?.forms) ? parsed.forms : [], note: '' };
  } catch (err) {
    console.error('lookUpForms failed:', err);
    return { forms: [], note: 'Other forms (plurals and so on) could not be looked up this time, so only the words as typed (and longer words) were searched.' };
  }
}

// Writes the given new texts (key -> text) onto a copy of the clone. Unlike writeResults
// it writes the WHOLE stored text as given (a stop title keeps its code, because the
// replace never takes it off).
function writeWholeTexts(walk: any, items: any[], textByKey: Record<string, string>) {
  const next: any = { ...walk };
  const waypoints = (walk.waypoints || []).map((wp: any) => ({ ...wp }));
  const indexByUid = new Map<string, number>();
  (walk.waypoints || []).forEach((wp: any, i: number) => indexByUid.set(stopUid(wp, i), i));
  for (const item of items) {
    if (!(item.key in textByKey)) continue;
    const text = textByKey[item.key];
    if (item.kind === 'tour') { next[item.field] = text; continue; }
    const i = indexByUid.get(item.uid);
    if (i == null) continue;
    if (item.kind === 'caption') {
      const captions = Array.isArray(waypoints[i].image_captions) ? [...waypoints[i].image_captions] : [];
      captions[item.captionIndex] = text;
      waypoints[i].image_captions = captions;
    } else {
      waypoints[i][item.field] = text;
    }
  }
  next.waypoints = waypoints;
  return next;
}

// The changed texts in a form the editor can apply straight onto its open copy of the
// tour, so it does not have to reload (Enda, 2026-12-16: the Claude polish box now sits
// on the stop tabs too, and a reload threw the narrator back to the first stop).
function textChanges(items: any[], textByKey: Record<string, string>) {
  return items
    .filter((it) => it.key in textByKey)
    .map((it) => ({
      kind: it.kind,
      field: it.field || null,
      uid: it.uid || null,
      captionIndex: it.kind === 'caption' ? it.captionIndex : null,
      text: textByKey[it.key],
    }));
}

// The patch that is written: only the tour fields and the waypoints.
function textPatch(next: any) {
  const patch: any = { waypoints: next.waypoints };
  for (const f of TOUR_FIELDS) if (f in next) patch[f] = next[f];
  return patch;
}

// --- actions ----------------------------------------------------------------------

export default async function(req) {
  try {
    const base44 = wrapClientWithRetry(createClientFromRequest(req));
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || 'state');
    const actor = await resolveActor(base44, body);
    if (!actor) return Response.json({ error: 'Not authorized' }, { status: 403 });

    // --- admin settings -----------------------------------------------------------
    // The version history behind the settings page: every save keeps its row, so an admin
    // can always see what changed, when, and by whom — and the wording that produced any
    // past polish is never lost.
    if (action === 'settings_history') {
      if (actor.kind !== 'admin') return Response.json({ error: 'Admins only.' }, { status: 403 });
      const scope = String(body?.scope || 'general');
      const language = String(body?.language || '');
      const rows = await base44.asServiceRole.entities.PolishInstruction.filter({ scope });
      const list = (Array.isArray(rows) ? rows : (rows?.items || []))
        .filter((r: any) => String(r.language || '') === language)
        .sort((a: any, b: any) => (Number(b.version) || 0) - (Number(a.version) || 0))
        .slice(0, 20)
        .map((r: any) => ({
          id: r.id,
          version: r.version,
          is_current: r.is_current !== false,
          updated_by_email: r.updated_by_email,
          created_date: r.created_date,
        }));
      return Response.json({ rows: list });
    }

    if (action === 'settings_get' || action === 'settings_save') {
      if (actor.kind !== 'admin') return Response.json({ error: 'Admins only.' }, { status: 403 });
      if (action === 'settings_get') {
        const instruction = await loadInstruction(base44, String(body?.language || 'German'));
        return Response.json({
          general: instruction.generalRow?.text || '',
          general_version: instruction.generalRow?.version || 0,
          rules: instruction.rulesRow?.text || '',
          rules_version: instruction.rulesRow?.version || 0,
          notes: instruction.notesRow?.text || '',
          notes_version: instruction.notesRow?.version || 0,
          model: instruction.model,
          model_version: instruction.modelRow?.version || 0,
          settings: instruction.settings,
          defaults: {
            general: DEFAULT_GENERAL_INSTRUCTION,
            rules: DEFAULT_LANGUAGE_RULES[String(body?.language || 'German')] || DEFAULT_FALLBACK_RULES,
            settings: DEFAULT_SETTINGS,
            model: DEFAULT_POLISH_MODEL,
            break_format: DEFAULT_BREAK_FORMAT,
          },
        });
      }

      const scope = String(body?.scope || '');
      if (!['general', 'rules', 'notes', 'model', 'settings'].includes(scope)) {
        return Response.json({ error: 'Unknown settings section.' }, { status: 400 });
      }
      const languageScoped = scope === 'rules' || scope === 'notes' || scope === 'model';
      const language = languageScoped ? String(body?.language || '').trim() : '';
      if (languageScoped && !language) {
        return Response.json({ error: 'Choose a language first.' }, { status: 400 });
      }

      const existing = await base44.asServiceRole.entities.PolishInstruction.filter({ scope });
      const list = (Array.isArray(existing) ? existing : (existing?.items || []))
        .filter((r: any) => String(r.language || '') === language);
      const topVersion = list.reduce((max: number, r: any) => Math.max(max, Number(r.version) || 0), 0);

      await base44.asServiceRole.entities.PolishInstruction.bulkUpdate(
        list.filter((r: any) => r.is_current !== false).map((r: any) => ({ id: r.id, is_current: false })),
      ).catch(() => {});

      const row: any = {
        scope,
        language,
        is_current: true,
        is_default: body?.restore_default === true,
        version: topVersion + 1,
        updated_by_email: String(body?.email || '').toLowerCase() || undefined,
      };
      if (scope === 'settings') {
        row.max_credits = Number(body?.max_credits ?? DEFAULT_SETTINGS.max_credits);
        row.credits_per_call = Number(body?.credits_per_call ?? DEFAULT_SETTINGS.credits_per_call);
        row.retry_limit = Number(body?.retry_limit ?? DEFAULT_SETTINGS.retry_limit);
        row.polish_enabled = body?.polish_enabled === true;
        // Only written when the caller actually sends it, so the master switch's own save
        // (which carries the limits but not this) can never clear a custom format.
        if ('break_format' in (body || {})) row.break_format = String(body.break_format || '').trim();
      } else if (scope === 'model') {
        row.model = normalizePolishModel(body?.model);
      } else {
        row.text = String(body?.text ?? '');
      }
      const saved = await base44.asServiceRole.entities.PolishInstruction.create(row);
      return Response.json({ ok: true, row: saved });
    }

    // The switch's own state, readable by anyone signed in (narrators need it to know
    // whether the "Polish again" button applies), and costing nothing.
    if (action === 'polish_switch') {
      return Response.json({ ok: true, enabled: await polishSwitchedOn(base44) });
    }

    // --- learned language rules (2026-12-15) --------------------------------------
    // "Every language has its own Language notes, including the ones that have none yet":
    // this creates an empty current notes row for every narration language missing one, so
    // the box always exists and a rule always has somewhere to land.
    if (action === 'notes_ensure') {
      if (actor.kind !== 'admin') return Response.json({ error: 'Admins only.' }, { status: 403 });
      const all = await base44.asServiceRole.entities.PolishInstruction.filter({ scope: 'notes' });
      const rows = Array.isArray(all) ? all : (all?.items || []);
      const have = new Set(rows.filter((r: any) => r.is_current !== false).map((r: any) => String(r.language || '')));
      const missing = SUPPORTED_TOUR_LANGUAGES.filter((l) => l !== 'English' && !have.has(l));
      for (const language of missing) {
        await base44.asServiceRole.entities.PolishInstruction.create({
          scope: 'notes',
          language,
          text: '',
          version: 1,
          is_current: true,
          is_default: true,
          updated_by_email: 'system',
        });
      }
      return Response.json({ ok: true, created: missing.length, languages: missing });
    }

    if (action === 'rules_list') {
      if (actor.kind !== 'admin') return Response.json({ error: 'Admins only.' }, { status: 403 });
      const language = String(body?.language || '');
      const rows = await base44.asServiceRole.entities.LanguageRule.filter(language ? { language } : {});
      const list = (Array.isArray(rows) ? rows : (rows?.items || []))
        .sort((a: any, b: any) => String(b.learned_at || b.created_date || '').localeCompare(String(a.learned_at || a.created_date || '')));
      return Response.json({ ok: true, rules: list });
    }

    // Only admins may edit or delete a learned rule (Enda, 2026-12-15) — the narrator never
    // sees this list at all; it is the admin's own record of what the app has learned.
    if (action === 'rule_save') {
      if (actor.kind !== 'admin') return Response.json({ error: 'Admins only.' }, { status: 403 });
      const id = String(body?.id || '');
      if (!id) return Response.json({ error: 'id is required' }, { status: 400 });
      const patch: any = {};
      if ('rule' in (body || {})) patch.rule = String(body.rule || '').trim();
      if ('status' in (body || {})) {
        const status = String(body.status || '');
        if (!['active', 'needs_decision', 'superseded'].includes(status)) {
          return Response.json({ error: 'Unknown status.' }, { status: 400 });
        }
        patch.status = status;
      }
      if (patch.rule === '') return Response.json({ error: 'A rule cannot be empty.' }, { status: 400 });
      const saved = await base44.asServiceRole.entities.LanguageRule.update(id, patch);
      return Response.json({ ok: true, rule: saved });
    }

    if (action === 'rule_delete') {
      if (actor.kind !== 'admin') return Response.json({ error: 'Admins only.' }, { status: 403 });
      const id = String(body?.id || '');
      if (!id) return Response.json({ error: 'id is required' }, { status: 400 });
      await base44.asServiceRole.entities.LanguageRule.delete(id);
      return Response.json({ ok: true });
    }

    // --- everything else needs the tour --------------------------------------------
    const walkId = String(body?.walkId || '');
    if (!walkId) return Response.json({ error: 'walkId is required' }, { status: 400 });

    // The master-release safety net (2026-12-15): before an English master is released to
    // narrators, list every non-English word and name in it that LinguaGloss does not know,
    // so an admin can add it themselves. It never blocks the release and never adds anything.
    if (action === 'check_master_terms') {
      if (actor.kind !== 'admin') return Response.json({ error: 'Admins only.' }, { status: 403 });
      const walk = await base44.asServiceRole.entities.Walk.get(walkId);
      if (!walk) return Response.json({ error: 'Tour not found.' }, { status: 404 });
      if (walk.clone_of) return Response.json({ ok: true, missing: [], notMaster: true });
      const words = await fetchTranslationProtectedWords(base44).catch(() => null);
      if (words === null) {
        return Response.json({ ok: false, unavailable: true, missing: [] });
      }
      return Response.json({ ok: true, missing: findUnprotectedNames(walk, words) });
    }

    const target = await loadTranslationTarget(base44, actor, walkId);
    if (!target.ok) return Response.json({ error: target.error }, { status: target.status });
    const clone = target.cloneWalk;
    if (!clone) return Response.json({ error: 'Tour not found.' }, { status: 404 });
    if (!clone.clone_of) {
      return Response.json({ error: 'Only a translation clone is polished — the English master is never changed.' }, { status: 400 });
    }
    const master = target.masterWalk || null;
    const language = String(clone.target_language || 'English');

    let row = await loadRow(base44, clone.id);
    const tidied = tidyStops(row, clone);
    row = tidied.row;
    const instruction = await loadInstruction(base44, language);

    if (action === 'state') {
      // The tidied record is saved, unless a polish is busy writing to it right now (it
      // saves the tidied version itself on its next step).
      if (tidied.changed && row?.id && row.status !== 'running') {
        row = await base44.asServiceRole.entities.TranslationPolish.update(row.id, {
          stops: row.stops, pending: row.pending || [], skipped_human_edits: row.skipped_human_edits || [],
        });
      }
      return Response.json({
        row,
        progress: await addProtectedProblems(base44, clone, master, progressOf(clone, master, row)),
        settings: instruction.settings,
        model: instruction.model,
        instructionVersion: instruction.version,
        learnedRules: instruction.learnedRules || [],
      });
    }

    // Every protected term this tour's English contains, and the ones an admin has waived
    // for it — what the editor shows as locked words.
    if (action === 'protected_terms') {
      const words = await fetchTranslationProtectedWords(base44).catch(() => null);
      const unlocked = Array.from(await loadUnlockedTerms(base44, clone.id));
      if (words === null) return Response.json({ ok: false, unavailable: true, terms: [], unlocked });
      const texts: string[] = [];
      for (const f of TOUR_FIELDS) if (master?.[f]) texts.push(String(master[f]));
      for (const wp of (Array.isArray(master?.waypoints) ? master.waypoints : [])) {
        for (const f of ['name', 'segment_title', 'description', 'narration_script']) if (wp?.[f]) texts.push(String(wp[f]));
        for (const c of (Array.isArray(wp?.image_captions) ? wp.image_captions : [])) if (c) texts.push(String(c));
      }
      const terms = new Set<string>();
      for (const t of texts) for (const found of protectDictionaryWords(t, words).found) terms.add(found);
      return Response.json({ ok: true, terms: Array.from(terms).sort((a, b) => a.localeCompare(b)), unlocked });
    }

    // Only an admin may unlock a protected term in a clone (Enda, 2026-12-15), and every
    // unlock is written to ProtectedTermUnlock — the log is the record itself.
    if (action === 'unlock_term') {
      if (actor.kind !== 'admin') return Response.json({ error: 'Admins only.' }, { status: 403 });
      const term = String(body?.term || '').trim();
      if (!term) return Response.json({ error: 'term is required' }, { status: 400 });
      const existingRows = await base44.asServiceRole.entities.ProtectedTermUnlock.filter({ walk_id: clone.id });
      const list = Array.isArray(existingRows) ? existingRows : (existingRows?.items || []);
      if (!list.some((r: any) => String(r.term || '').trim().toLowerCase() === term.toLowerCase())) {
        await base44.asServiceRole.entities.ProtectedTermUnlock.create({
          walk_id: clone.id,
          language,
          term,
          unlocked_by_email: String(actor.email || '').toLowerCase(),
          unlocked_at: new Date().toISOString(),
          description: String(body?.reason || ''),
        });
      }
      return Response.json({ ok: true, unlocked: Array.from(await loadUnlockedTerms(base44, clone.id)) });
    }

    // --- learn from the narrator's own corrections (2026-12-15) --------------------
    // Runs when the narrator presses "Mark reviewed & send". Every text the polish wrote is
    // compared with what the narrator finally left in place; the differences are sent to
    // Claude ONCE for the whole tour, which sorts each into a reusable rule for this
    // language or a one-off edit to ignore. Codes and protected terms are masked on both
    // sides first, so they can never be mistaken for a correction. The pass itself lives in
    // shared/languageRuleLearning.ts, because this file is already long.
    if (action === 'learn_rules') {
      const anthropicKey = Deno.env.get('ANTHROPIC_API_KEY');
      if (!anthropicKey) {
        throw new UserFacingError('No Editra key is saved, so the corrections cannot be studied. Add ANTHROPIC_API_KEY in Application Secrets.');
      }
      const result = await learnLanguageRules({
        base44,
        row,
        clone,
        master,
        instruction,
        actorEmail: String(actor.email || ''),
        apiKey: anthropicKey,
      });
      return Response.json({ ok: true, ...result });
    }

    // --- unlock (admin) ------------------------------------------------------------
    if (action === 'unlock') {
      if (actor.kind !== 'admin') return Response.json({ error: 'Admins only.' }, { status: 403 });
      if (row?.tour_reviewed) {
        row = await base44.asServiceRole.entities.TranslationPolish.update(row.id, {
          tour_reviewed: false,
          tour_reviewed_at: '',
        });
      }
      if (clone.finished === true) {
        await base44.asServiceRole.entities.Walk.update(clone.id, { finished: false });
      }
      return Response.json({ ok: true, row });
    }

    // --- the model chosen when the tour was cloned (2026-12-24) ----------------------
    // Cloning no longer polishes the whole tour, so the model picked in the clone dialog is
    // simply remembered on the tour's polish record; every waypoint polish then uses it.
    if (action === 'remember_model') {
      const model = normalizePolishModel(body?.model);
      row = row
        ? await base44.asServiceRole.entities.TranslationPolish.update(row.id, { model })
        : await base44.asServiceRole.entities.TranslationPolish.create({
          walk_id: clone.id, language, status: 'idle', stops: [], glossary: [], pending: [], model,
        });
      return Response.json({ ok: true, row });
    }

    // --- review ticks ---------------------------------------------------------------
    if (action === 'set_reviewed') {
      if (!row) row = await base44.asServiceRole.entities.TranslationPolish.create({
        walk_id: clone.id,
        language,
        status: 'idle',
        stops: [],
        glossary: [],
        pending: [],
      });
      const now = new Date().toISOString();
      if (String(body?.kind) === 'stop') {
        const uid = String(body?.uid || '');
        const items = collectTexts(clone, master);
        const any = items.find((it) => it.uid === uid);
        const stops = Array.isArray(row.stops) ? [...row.stops] : [];
        const entry = ensureStopRow({ stops }, uid, any?.index ?? 0, any?.label || '');
        entry.reviewed = body?.reviewed === true;
        entry.reviewed_at = entry.reviewed ? now : '';
        row = await base44.asServiceRole.entities.TranslationPolish.update(row.id, { stops });
      } else {
        row = await base44.asServiceRole.entities.TranslationPolish.update(row.id, {
          tour_reviewed: body?.reviewed === true,
          tour_reviewed_at: body?.reviewed === true ? now : '',
        });
      }
      return Response.json({ ok: true, row });
    }

    // --- estimate -------------------------------------------------------------------
    // --- replace a term in the whole tour -------------------------------------------
    if (action === 'replace_find' || action === 'replace_apply') {
      const find = String(body?.find || '');
      if (findWords(find).join('').length < 2) throw new UserFacingError('Type at least two letters to look for.');
      if (actor.kind === 'narrator' && clone.finished === true) {
        throw new UserFacingError('This translation has been handed to the Admin, so it cannot be changed any more.');
      }
      const replaceWith = String(body?.replace ?? '').trim();
      if (!replaceWith) throw new UserFacingError('Type the new words to put in.');
      const items = collectTexts(clone, master);

      // Find: Claude lists the other forms first. Apply: the forms the narrator was shown
      // come back from the screen, so exactly what was shown is what is changed.
      let forms: TermForm[];
      let formsNote = '';
      if (action === 'replace_find') {
        const looked = await lookUpForms(language, find, replaceWith, instruction?.model || '');
        forms = cleanForms(find, replaceWith, looked.forms);
        formsNote = looked.note;
      } else {
        forms = cleanForms(find, replaceWith, (Array.isArray(body?.forms) ? body.forms : []).filter((f: any) => !f?.base));
      }

      const matches = items
        .map((it) => ({ it, count: countMatches(String(it.current), forms) }))
        .filter((m) => m.count > 0);

      if (action === 'replace_find') {
        return Response.json({
          ok: true,
          forms,
          formsNote,
          matches: matches.map(({ it, count }) => {
            const found = otherFormsIn(String(it.current), forms);
            return {
              key: it.key,
              label: it.label,
              count,
              longer: found.longer,
              other: found.other,
              snippet: snippetAround(String(it.current), forms),
            };
          }),
        });
      }

      const keys = new Set<string>(Array.isArray(body?.keys) ? body.keys.map(String) : []);
      const chosen = matches.filter((m) => keys.has(m.it.key));
      if (chosen.length === 0) throw new UserFacingError('Nothing is ticked, so nothing was changed.');

      const before: Record<string, string> = {};
      const after: Record<string, string> = {};
      for (const { it } of chosen) {
        before[it.key] = String(it.current);
        after[it.key] = replaceForms(String(it.current), forms);
      }
      const next = writeWholeTexts(clone, items, after);

      // The same protected-word lock every save, import and polish obeys.
      const words = await fetchTranslationProtectedWords(base44).catch(() => null);
      if (words && words.length > 0) {
        const unlocked = await loadUnlockedTerms(base44, clone.id);
        const pairs = chosen.map(({ it }) => ({ label: it.label, source: String(it.source || ''), target: after[it.key] }));
        const violations = violationsForPairs(pairs, words, unlocked);
        if (violations.length > 0) {
          throw new UserFacingError(`Nothing was changed: this would break a protected word. ${describeViolations(violations)}`);
        }
      }

      await base44.asServiceRole.entities.Walk.update(clone.id, textPatch(next));

      // Kept on the polish row so the last replace can be undone.
      const record = {
        at: new Date().toISOString(),
        find,
        replace: replaceWith,
        before,
        after,
        by: actor.kind === 'narrator' ? String(actor.email || '') : 'admin',
      };
      if (row) {
        row = await base44.asServiceRole.entities.TranslationPolish.update(row.id, { last_replace: record });
      } else {
        row = await base44.asServiceRole.entities.TranslationPolish.create({
          walk_id: clone.id, language, status: 'idle', stops: [], glossary: [], pending: [], last_replace: record,
        });
      }

      // Optional: remember it as a language rule, so every later polish of this language
      // uses the new words too.
      let ruleSaved = false;
      if (body?.saveRule === true) {
        const rule = `Use "${replaceWith.trim()}", never "${find.trim()}".`;
        const existing = await base44.asServiceRole.entities.LanguageRule.filter({ language, status: 'active' });
        const list = Array.isArray(existing) ? existing : (existing?.items || []);
        if (!list.some((r: any) => String(r.rule || '').trim().toLowerCase() === rule.toLowerCase())) {
          await base44.asServiceRole.entities.LanguageRule.create({
            language,
            rule,
            status: 'active',
            source: 'learned',
            source_tour_id: clone.id,
            source_tour_code: String(clone.code || ''),
            source_stop: '',
            narrator_email: actor.kind === 'narrator' ? String(actor.email || '') : '',
            learned_at: record.at,
            description: 'Saved from "Replace in whole tour".',
          });
        }
        ruleSaved = true;
      }

      return Response.json({ ok: true, changed: chosen.length, ruleSaved, row, changes: textChanges(items, after) });
    }

    if (action === 'replace_undo') {
      const last = row?.last_replace;
      if (!last?.before) throw new UserFacingError('There is no replace to undo.');
      if (actor.kind === 'narrator' && clone.finished === true) {
        throw new UserFacingError('This translation has been handed to the Admin, so it cannot be changed any more.');
      }
      const items = collectTexts(clone, master);
      // Only texts that still read exactly as the replace left them are put back, so a
      // later hand edit is never thrown away.
      const restore: Record<string, string> = {};
      let skipped = 0;
      for (const it of items) {
        if (!(it.key in last.before)) continue;
        if (String(it.current) === String(last.after?.[it.key])) restore[it.key] = String(last.before[it.key]);
        else skipped += 1;
      }
      if (Object.keys(restore).length > 0) {
        await base44.asServiceRole.entities.Walk.update(clone.id, textPatch(writeWholeTexts(clone, items, restore)));
      }
      row = await base44.asServiceRole.entities.TranslationPolish.update(row.id, { last_replace: null });
      return Response.json({ ok: true, restored: Object.keys(restore).length, skipped, row, changes: textChanges(items, restore) });
    }

    if (action === 'estimate' || action === 'start') {
      // Refused before the job is created, so a switched-off polish spends nothing even if
      // a button or an old page still offers it. 'estimate' is allowed through: it only
      // counts texts and never calls Claude.
      if (action === 'start' && !(await polishSwitchedOn(base44))) {
        throw new UserFacingError('Editra is switched off in Editra Settings, so nothing was polished and nothing was spent.');
      }
      if (clone.finished === true) {
        throw new UserFacingError('This translation has been handed to the Admin. It can only be polished again once an Admin unlocks it.');
      }
      if (row?.tour_reviewed) {
        throw new UserFacingError('This tour is marked as reviewed. It can only be polished again once an Admin unlocks it.');
      }
      const scope = String(body?.scope || 'all');
      // Carry on with a running job only when the same thing is asked for again. Polishing
      // one waypoint while the whole tour is still running (or the other way round) starts
      // the new job instead — it used to silently carry on with the old one (2026-12-24).
      if (row?.status === 'running' && action === 'start' && String(row.scope || 'all') === scope) {
        return Response.json({ ok: true, row, resumed: true, settings: instruction.settings });
      }
      // Only a real whole-tour run counts towards a narrator's limit (the tour texts alone
      // and single waypoints never do).
      const wholeTour = scope === 'all';
      if (wholeTour && actor.kind === 'narrator' && fullRunsUsed(row) >= NARRATOR_FULL_RUN_LIMIT) {
        throw new UserFacingError(`This whole tour has already been polished ${NARRATOR_FULL_RUN_LIMIT} times, which is the limit. Please ask the Admin if it really needs another polish.`);
      }
      const includeKeys = new Set<string>(Array.isArray(body?.includeKeys) ? body.includeKeys.map(String) : []);
      const allItems = collectTexts(clone, master);

      let candidates = allItems;
      if (scope.startsWith('stop:')) {
        const uid = scope.slice(5);
        candidates = allItems.filter((it) => it.uid === uid);
      } else if (scope === 'tour') {
        // The tour's own texts (name, description …), which belong to no waypoint.
        candidates = allItems.filter((it) => it.kind === 'tour');
      }

      const humanEdited: string[] = [];
      const reviewedSkipped: string[] = [];
      const toDo = candidates.filter((it) => {
        if (includeKeys.has(it.key)) return true;
        const polished = polishedFor(row, it);
        if (polished != null && String(polished) !== String(it.current)) {
          humanEdited.push(it.key);
          return false;
        }
        // A "Reviewed" tick only holds back a whole-tour run. Polishing one waypoint, or the
        // tour's own texts, always does them: polish is required before audio (2026-12-24).
        const stop = it.uid ? stopRow(row, it.uid) : null;
        if (stop?.reviewed && scope === 'all') {
          reviewedSkipped.push(it.key);
          return false;
        }
        return true;
      });

      // Count the calls the run will actually make by packing the texts exactly as the run
      // does — the 8-text AND 6,000-character limits both bind. A narration-heavy tour packs
      // far fewer than 8 texts per call, so counting texts/8 alone understates it badly.
      let calls = 0;
      let remaining = [...toDo];
      while (remaining.length > 0) {
        const packed = batchOf(remaining);
        if (packed.length === 0) break;
        calls += 1;
        remaining = remaining.slice(packed.length);
      }
      const estimate = {
        texts: toDo.length,
        calls,
        credits: calls * Number(instruction.settings.credits_per_call || 1),
        humanEdited: humanEdited.length,
        reviewed: reviewedSkipped.length,
        skippedKeys: [...humanEdited, ...reviewedSkipped],
        // An unfinished polish that this one would replace: its leftover texts keep their
        // machine translation (the dialog says so before anything starts).
        interrupts: row && ['running', 'paused_cap'].includes(row.status) && String(row.scope || 'all') !== scope
          ? (Array.isArray(row.pending) ? row.pending.length : 0) : 0,
      };

      if (action === 'estimate') {
        return Response.json({ ok: true, estimate, settings: instruction.settings });
      }

      if (toDo.length === 0) {
        throw new UserFacingError('There is nothing to polish here — every text is either already polished or left alone because it was edited or reviewed.');
      }

      // Snapshot the raw translation the FIRST time each text is polished. A re-polish
      // never touches an existing raw value, so "switch back to raw" always means the
      // machine translation.
      const nextRow: any = row ? { ...row } : {
        walk_id: clone.id,
        language,
        stops: [],
        glossary: [],
        pending: [],
        texts_total: 0,
        texts_polished: 0,
        texts_failed: 0,
        calls: 0,
        estimated_credits: 0,
      };
      nextRow.raw = { ...(nextRow.raw || {}) };
      nextRow.polished = { ...(nextRow.polished || {}) };
      nextRow.stops = Array.isArray(nextRow.stops) ? [...nextRow.stops] : [];

      for (const it of toDo) {
        if (it.kind === 'tour') {
          if (nextRow.raw[it.field] == null) nextRow.raw[it.field] = it.current;
          continue;
        }
        const stop = ensureStopRow(nextRow, it.uid, it.index, it.label);
        stop.raw = { ...(stop.raw || {}) };
        if (it.kind === 'caption') {
          const captions = Array.isArray(stop.raw.captions) ? [...stop.raw.captions] : [];
          if (captions[it.captionIndex] == null) captions[it.captionIndex] = it.current;
          stop.raw.captions = captions;
        } else if (stop.raw[it.field] == null) {
          stop.raw[it.field] = it.current;
        }
      }

      nextRow.status = 'running';
      nextRow.scope = scope;
      nextRow.pending = toDo.map((it) => it.key);
      nextRow.texts_total = toDo.length;
      nextRow.texts_polished = 0;
      nextRow.texts_failed = 0;
      nextRow.calls = 0;
      nextRow.estimated_credits = 0;
      nextRow.credits_per_call = Number(instruction.settings.credits_per_call || 1);
      nextRow.max_credits = Number(instruction.settings.max_credits || DEFAULT_SETTINGS.max_credits);
      nextRow.retry_limit = Number(instruction.settings.retry_limit || DEFAULT_SETTINGS.retry_limit);
      nextRow.instruction_version = instruction.version;
      // The model chosen in the clone dialog (Enda, 2026-12-14) wins over the per-language
      // setting; the row keeps it, so every later re-polish of this tour uses the same one.
      // (2026-12-24) It really is kept now: a waypoint polish sends no model, and used to put
      // the language's default back in place of the tour's own choice.
      nextRow.model = body?.model ? normalizePolishModel(body.model) : (row?.model ? normalizePolishModel(row.model) : instruction.model);
      nextRow.started_at = new Date().toISOString();
      nextRow.finished_at = '';
      nextRow.started_by_email = String(body?.email || '').toLowerCase() || 'admin (Base44 session)';
      nextRow.skipped_human_edits = [...humanEdited, ...reviewedSkipped];
      nextRow.last_error = '';
      if (wholeTour) {
        // A whole-tour run starts with an EMPTY word list (Enda, 2026-12-16). The list kept
        // from the previous run told Claude "use exactly these translations again", so a
        // wrong term from the first run (e.g. "Ontslapenis van de Maagd") was repeated on
        // every re-polish and a new language rule could never win against it.
        nextRow.glossary = [];
        nextRow.full_runs = fullRunsUsed(row) + 1;
      }

      const saved = row
        ? await base44.asServiceRole.entities.TranslationPolish.update(row.id, nextRow)
        : await base44.asServiceRole.entities.TranslationPolish.create(nextRow);

      return Response.json({ ok: true, row: saved, estimate, settings: instruction.settings });
    }

    // --- run one batch ---------------------------------------------------------------
    if (action === 'run') {
      const stepStartedAt = Date.now();
      // The last gate before a Claude call: a job left 'running' from before the switch was
      // turned off stops here, quietly, instead of continuing to spend.
      if (!(await polishSwitchedOn(base44))) {
        return Response.json({ ok: true, disabled: true, finished: true, row });
      }
      // Read once, here, and passed down. Never logged, never returned, never a silent
      // fall-back to Base44's own AI.
      const anthropicKey = Deno.env.get('ANTHROPIC_API_KEY');
      if (!anthropicKey) {
        throw new UserFacingError(
          'No Editra key is saved. Add ANTHROPIC_API_KEY in Application Secrets, then run the polish again.',
        );
      }
      if (!row) return Response.json({ error: 'Nothing is being polished.' }, { status: 400 });
      if (row.status !== 'running') {
        return Response.json({ ok: true, row, finished: true });
      }
      if (Number(row.calls || 0) * Number(row.credits_per_call || 1) >= Number(row.max_credits || DEFAULT_SETTINGS.max_credits)) {
        const paused = await base44.asServiceRole.entities.TranslationPolish.update(row.id, {
          status: 'paused_cap',
          finished_at: new Date().toISOString(),
        });
        return Response.json({ ok: true, row: paused, pausedByCap: true });
      }

      const pendingKeys = Array.isArray(row.pending) ? row.pending : [];
      if (pendingKeys.length === 0) {
        const finished = await base44.asServiceRole.entities.TranslationPolish.update(row.id, {
          status: Number(row.texts_failed || 0) > 0 ? 'partial' : 'complete',
          finished_at: new Date().toISOString(),
        });
        return Response.json({ ok: true, row: finished, finished: true });
      }

      const allItems = collectTexts(clone, master);
      const byKey = new Map(allItems.map((it) => [it.key, it]));
      // A text whose waypoint has since been deleted, or that is empty now, is dropped
      // rather than retried forever.
      const liveItems = pendingKeys.map((k: string) => byKey.get(k)).filter(Boolean);
      const dropped = pendingKeys.filter((k: string) => !byKey.get(k));

      if (liveItems.length === 0) {
        const finished = await base44.asServiceRole.entities.TranslationPolish.update(row.id, {
          pending: [],
          status: Number(row.texts_failed || 0) > 0 ? 'partial' : 'complete',
          finished_at: new Date().toISOString(),
        });
        return Response.json({ ok: true, row: finished, finished: true });
      }

      const batch = batchOf(liveItems);
      // A dictionary that could not be read is reported to the narrator, never silently
      // trusted: `null` means LinguaGloss was unreachable, `[]` means it is genuinely empty.
      const dictionary = await fetchTranslationProtectedWords(base44).catch(() => null);
      const protectedWords = dictionary || [];
      const protectionUnavailable = dictionary === null;

      const outcome = await polishBatch({
        apiKey: anthropicKey,
        // The job keeps the model it was started with (a resumed job must not silently
        // switch model mid-tour); a job started before this setting existed falls back to
        // the language's current choice.
        model: normalizePolishModel(row.model || instruction.model),
        prompt: instruction.prompt,
        batch,
        glossary: row.glossary || [],
        protectedWords,
        retryLimit: Number(row.retry_limit || DEFAULT_SETTINGS.retry_limit),
        startedAt: stepStartedAt,
      });

      // The protected-term lock applies to the polish itself (2026-12-15): a text that comes
      // back without a LinguaGloss term is not written at all — it keeps its raw translation
      // and is reported as not polished, exactly like any other failed text.
      const unlockedTerms = await loadUnlockedTerms(base44, clone.id);
      const protectedFailures: any[] = [];
      outcome.done = outcome.done.filter((d: any) => {
        const missing = violationsForText(d.item.source, d.text, protectedWords, unlockedTerms);
        if (missing.length === 0) return true;
        // Which word, in which text, and how often (Enda, 2026-12-24: "how many, and where").
        const m = missing[0];
        protectedFailures.push({
          item: d.item,
          reason: `the protected term “${m.term}” is missing or changed (${textWhere(d.item)}: English ${m.expected}×, Editra ${m.found}×)`,
        });
        return false;
      });
      outcome.failed = [...outcome.failed, ...protectedFailures];

      // Write the results against a FRESH read of the clone, so a narrator editing while a
      // batch is running can never have their correction overwritten.
      const fresh = await base44.asServiceRole.entities.Walk.get(clone.id);
      const { walk: updatedWalk, written, skipped } = writeResults(fresh || clone, outcome.done);
      // Enda's report (2026-12-14): after EVERY polish, each stop title's code must still be
      // the English master's own. The code never reaches Claude, so this is the mechanical
      // guarantee behind that — anything that does not match is corrected here, keeping the
      // title's text and replacing only the code in front of it.
      const { waypoints: checkedWaypoints, repaired: codesRepaired } = repairTitleCodes(updatedWalk.waypoints, master);
      if (written.length > 0 || codesRepaired.length > 0) {
        await base44.asServiceRole.entities.Walk.update(clone.id, { waypoints: checkedWaypoints, ...Object.fromEntries(
          written.filter((it) => it.kind === 'tour').map((it) => [it.field, updatedWalk[it.field]]),
        ) });
      }

      // Bookkeeping: what was written, what failed, what is left, and the glossary the
      // later batches will be given.
      const nextRow: any = { ...row };
      nextRow.polished = { ...(nextRow.polished || {}) };
      nextRow.previous = { ...(nextRow.previous || {}) };
      nextRow.stops = Array.isArray(nextRow.stops) ? [...nextRow.stops] : [];

      const writtenKeys = new Set(written.map((it) => it.key));
      const failedKeys = new Set(outcome.failed.map((f: any) => f.item.key));
      const flagged = new Set(outcome.flagged || []);
      const textByKey = new Map(outcome.done.map((d: any) => [d.item.key, d.text]));
      // Exactly what this step wrote, so an open editor can show it without reloading.
      const writtenTexts: Record<string, string> = {};
      for (const it of batch) {
        if (!writtenKeys.has(it.key)) continue;
        // Stored exactly as it was written to the clone, code and all — otherwise the next
        // run would read the stored value as a hand edit.
        const text = titleWithCode(textByKey.get(it.key), it.codePrefix || '');
        writtenTexts[it.key] = text;
        if (it.kind === 'tour') {
          if (nextRow.polished[it.field] != null) nextRow.previous[it.field] = it.current;
          nextRow.polished[it.field] = text;
          continue;
        }
        const stop = ensureStopRow(nextRow, it.uid, it.index, it.label);
        stop.polished = { ...(stop.polished || {}) };
        stop.previous = { ...(stop.previous || {}) };
        if (it.kind === 'caption') {
          const pol = Array.isArray(stop.polished.captions) ? [...stop.polished.captions] : [];
          const prev = Array.isArray(stop.previous.captions) ? [...stop.previous.captions] : [];
          if (pol[it.captionIndex] != null) prev[it.captionIndex] = it.current;
          pol[it.captionIndex] = text;
          stop.polished.captions = pol;
          stop.previous.captions = prev;
        } else {
          if (stop.polished[it.field] != null) stop.previous[it.field] = it.current;
          stop.polished[it.field] = text;
        }
        stop.needs_review = flagged.has(it.key);
        stop.not_polished = false;
        stop.error = '';
      }

      // A title whose code this batch had to put right is stored as it now stands, so the
      // row and the clone can never disagree about what the polish wrote.
      for (const r of codesRepaired) {
        const stop = (nextRow.stops || []).find((s: any) => s.uid === r.uid);
        if (stop?.polished && stop.polished[r.field] != null) stop.polished[r.field] = r.to;
        const repairedItem = allItems.find((it) => it.uid === r.uid && it.field === r.field && it.kind !== 'caption');
        if (repairedItem) writtenTexts[repairedItem.key] = r.to;
      }

      for (const f of outcome.failed) {
        const it = f.item;
        if (it.kind === 'tour') continue;
        const stop = ensureStopRow(nextRow, it.uid, it.index, it.label);
        stop.not_polished = true;
        stop.error = f.reason;
      }
      for (const f of outcome.failed) {
        if (f.item.kind === 'tour') {
          nextRow.last_error = `${TOUR_LABELS[f.item.field] || f.item.field}: ${f.reason}`;
        }
      }

      const handled = new Set<string>([...writtenKeys, ...failedKeys]);
      nextRow.pending = pendingKeys.filter((k: string) => !handled.has(k));
      // Anything dropped (its stop is gone) simply leaves the queue.
      nextRow.pending = nextRow.pending.filter((k: string) => !dropped.includes(k));
      nextRow.texts_polished = Number(row.texts_polished || 0) + written.length;
      nextRow.texts_failed = Number(row.texts_failed || 0) + outcome.failed.length;
      nextRow.calls = Number(row.calls || 0) + 1;
      nextRow.credits_per_call = Number(row.credits_per_call || 1);
      nextRow.estimated_credits = nextRow.calls * nextRow.credits_per_call;

      if (skipped.length > 0) {
        nextRow.skipped_human_edits = Array.from(new Set([...(nextRow.skipped_human_edits || []), ...skipped.map((s: any) => s.key)]));
        nextRow.pending = nextRow.pending.filter((k: string) => !skipped.some((s: any) => s.key === k));
      }

      const terms = (outcome.terms || []).filter((t: any) => t?.source && t?.target);
      if (terms.length > 0) {
        const merged = [...(nextRow.glossary || [])];
        for (const t of terms) {
          const existing = merged.find((g: any) => String(g.source).toLowerCase() === String(t.source).toLowerCase());
          if (existing) existing.target = t.target;
          else merged.push({ source: String(t.source), target: String(t.target) });
        }
        nextRow.glossary = merged.slice(0, 120);
      }

      let finished = false;
      if (nextRow.pending.length === 0) {
        nextRow.status = nextRow.texts_failed > 0 ? 'partial' : 'complete';
        nextRow.finished_at = new Date().toISOString();
        finished = true;
      } else if (nextRow.estimated_credits >= Number(row.max_credits || DEFAULT_SETTINGS.max_credits)) {
        nextRow.status = 'paused_cap';
        nextRow.finished_at = new Date().toISOString();
        finished = true;
      }

      const saved = await base44.asServiceRole.entities.TranslationPolish.update(row.id, nextRow);
      return Response.json({
        ok: true,
        row: saved,
        finished,
        // What this one batch cost Anthropic, in tokens. The browser adds them up over the
        // batches it drives, which is the only place a whole run's total is known.
        usage: outcome.usage,
        protectionUnavailable,
        codesRestored: codesRepaired.length,
        changes: textChanges(allItems, writtenTexts),
        progress: {
          polished: saved.texts_polished,
          total: saved.texts_total,
          remaining: saved.pending.length,
          label: batch[0]?.label || '',
        },
      });
    }

    // --- revert (undo a re-polish) ----------------------------------------------------
    if (action === 'revert') {
      if (!row) return Response.json({ error: 'There is no polish to undo.' }, { status: 400 });
      const fresh = await base44.asServiceRole.entities.Walk.get(clone.id);
      const walk = { ...(fresh || clone) };
      const waypoints = (walk.waypoints || []).map((wp: any) => ({ ...wp }));
      const byUid = new Map<string, number>();
      (walk.waypoints || []).forEach((wp: any, i: number) => byUid.set(stopUid(wp, i), i));

      let restored = 0;
      if (row.previous) {
        for (const [field, value] of Object.entries(row.previous)) {
          if (value == null) continue;
          walk[field] = value;
          restored += 1;
        }
      }
      for (const stop of row.stops || []) {
        const idx = byUid.get(stop.uid);
        if (idx == null) continue;
        const wp = waypoints[idx];
        for (const [field, value] of Object.entries(stop.previous || {})) {
          if (value == null) continue;
          if (field === 'captions') {
            wp.image_captions = value as string[];
          } else {
            wp[field] = value;
          }
          restored += 1;
        }
      }
      walk.waypoints = waypoints;
      if (restored > 0) {
        await base44.asServiceRole.entities.Walk.update(clone.id, {
          waypoints: walk.waypoints,
          ...Object.fromEntries(Object.entries(row.previous || {}).map(([k, v]) => [k, v])),
        });
      }
      const saved = await base44.asServiceRole.entities.TranslationPolish.update(row.id, { previous: {}, stops: (row.stops || []).map((s: any) => ({ ...s, previous: {} })) });
      return Response.json({ ok: true, row: saved, restored });
    }

    return Response.json({ error: 'Unknown action.' }, { status: 400 });
  } catch (error) {
    return internalError('polishTranslation', error);
  }
}