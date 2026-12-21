import React, { useEffect, useRef, useState, useMemo } from 'react';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import AutoGrowTextarea from '@/components/admin/AutoGrowTextarea';
import { Badge } from '@/components/ui/badge';
import { Loader2, Save, RotateCcw, Languages, Wand2, AlertTriangle } from 'lucide-react';
import { toast } from '@/components/ui/use-toast';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { translations, UI_LANGUAGES, LANGUAGE_NAME_BY_CODE, getGoogleTranslateCode } from '@/lib/i18n';
import { useNarratorApiKeys } from '@/lib/useNarratorApiKeys';
import { humanizeFnError, isRecognizedFnErrorMessage, getFnErrorMessage } from '@/lib/utils';

// Back-office editor for UI string overrides. Shows the English source for reference and
// the current value (override if one exists, otherwise the AI baseline) in an editable
// field per language. Save writes a Translation override; Revert deletes it so the
// baseline shows again. Overrides go live for all customers on next app load.
//
// Texts nobody has looked at yet sit in their own "New texts to check" box above the main
// list (Enda, 2026-12-21): auto-translated ones carry needs_review on their Translation
// record until somebody saves them, and untranslated ones are there because they still
// need a translation at all. Saving either one moves it to the main list.
//
// Admins (reached via /Admin) authorize through their Base44 session. Narrators (reached
// via the Narr button, no Base44 session) authorize through the session token narrLogin
// issued at the moment they logged into Narr Studio — the actual password check happened
// there, once; nothing here re-asks for it. That token lives on `user` for as long as
// this browser tab's session lasts.

// A–Z by the English text. Opening quote marks and emoji are ignored ("🎉 Walk complete!"
// sorts under W); texts sharing the same English fall back to their key so the order never
// jumps about.
const sortText = (key) => String(translations.en[key] ?? key).replace(/^[^\p{L}\p{N}{]+/u, '');
const byEnglish = (a, b) =>
  sortText(a).localeCompare(sortText(b), 'en', { sensitivity: 'base', numeric: true }) || a.localeCompare(b);

export default function TranslationsManager({ authMode, user }) {
  const { reloadTranslations } = useLanguage();
  const [activeLang, setActiveLang] = useState('nl');
  const [overrides, setOverrides] = useState({});
  const [needsReview, setNeedsReview] = useState({}); // { lang: { key: true } }
  const [drafts, setDrafts] = useState({});
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState(null);
  const [seeding, setSeeding] = useState(false);
  const [seedWarning, setSeedWarning] = useState('');
  const [seedingAll, setSeedingAll] = useState(false);
  const [progressMessage, setProgressMessage] = useState('');

  const isNarr = authMode === 'narr';
  const { keys: apiKeys } = useNarratorApiKeys();

  // Only the newest answer from the server may update the screen: an older, slower one
  // would briefly put a text that was just saved back into the "to check" box.
  const loadSeq = useRef(0);

  // Deliberately leaves `drafts` alone: this runs after every save, and wiping them here
  // threw away whatever was typed but not yet saved in every OTHER box (2026-12-21).
  const load = async () => {
    const seq = ++loadSeq.current;
    const res = await base44.functions.invoke('getTranslationOverrides', {});
    const list = res?.data?.translations || [];
    if (seq !== loadSeq.current) return;
    const ov = {};
    const review = {};
    for (const r of (list || [])) {
      if (!r || !r.key || !r.lang) continue;
      (ov[r.lang] = ov[r.lang] || {})[r.key] = r.value;
      if (r.needs_review === true) (review[r.lang] = review[r.lang] || {})[r.key] = true;
    }
    setOverrides(ov);
    setNeedsReview(review);
    setLoading(false);
  };

  useEffect(() => { load().catch(() => setLoading(false)); }, []);
  useEffect(() => { setSeedWarning(''); }, [activeLang]);

  const currentValue = (lang, key) => overrides[lang]?.[key] ?? translations[lang]?.[key] ?? translations.en[key] ?? key;
  // A key with neither a hand-written baseline (translations[lang]) nor a saved override is
  // showing raw English right now — "missing" in the sense the auto-translate pass below
  // fixes. Only en/nl/cs ever got a hand-written baseline, and even nl/cs never got a batch
  // of newer keys added after those blocks were last touched, so this can be non-empty for
  // any language including nl/cs.
  const isMissing = (lang, key) => translations[lang]?.[key] === undefined && !overrides[lang]?.[key];
  const isToCheck = (lang, key) => !!needsReview[lang]?.[key];
  const isNew = (lang, key) => isMissing(lang, key) || isToCheck(lang, key);
  const missingKeysForLang = useMemo(
    () => Object.keys(translations.en).filter(k => isMissing(activeLang, k)),
    [activeLang, overrides]
  );
  const englishSource = (key) => translations.en[key] ?? '';

  const draftValue = (lang, key) => {
    if (drafts[lang] && drafts[lang][key] !== undefined) return drafts[lang][key];
    return currentValue(lang, key);
  };

  // Live check, not a leftover note from whenever Auto-translate last ran: a
  // "{placeholder}" is a bit like {label} or {total} that the app swaps for a real word
  // or number when it runs — a translation needs to keep that exact bit untouched. Per
  // Enda's report (2026-09-02): a warning about this used to only show right after an
  // Auto-translate run, and stuck around even once every string for that language was
  // already done — confusing, since it looked like a live problem when it was really
  // just a note from an earlier run. This instead re-checks the text for every key, every
  // time — so it only ever shows something that's actually still true right now, and
  // clears itself the moment it's fixed (by anyone, hand-edit or rerun).
  //
  // Checks draftValue (what's actually sitting in the textbox right now), not just the
  // saved override — Enda hit this exact gap (2026-09-02): he typed/pasted the correct
  // fix straight into the box, could see it was right there, and the note above still
  // said "missing {label}" because it was only looking at the last SAVED text, not what
  // he'd just typed. The "unsaved" amber badge already tells him a save is pending, so
  // there's no need for this note to also re-report the same not-yet-saved state as if
  // it were a fresh, still-unfixed problem.
  const PLACEHOLDER_RE = /\{[a-zA-Z0-9_]+\}/g;
  const placeholderIssues = useMemo(() => {
    if (activeLang === 'en') return [];
    const issues = [];
    for (const key of Object.keys(translations.en)) {
      const english = translations.en[key] || '';
      const tokens = [...new Set(english.match(PLACEHOLDER_RE) || [])];
      if (tokens.length === 0) continue;
      const current = draftValue(activeLang, key);
      const missing = tokens.filter((t) => !current.includes(t));
      if (missing.length === 0) continue;
      // A real case Enda hit (2026-09-02): the box can already show something in curly
      // brackets — just the WRONG one, because the translator translated the word inside
      // the braces too (English "{label}" came back as Portuguese "{rótulo}"). Reporting
      // that as "missing {label}" alone was genuinely misleading — there's plainly a
      // bracketed bit sitting right there. Flag any bracket-shaped bit in the current text
      // that isn't one of the real tokens, so the note can say exactly what to swap it
      // for, not just what's supposedly absent. (Backend fix, same date: the Google
      // fallback now protects these tokens so this shouldn't happen on any NEW
      // translation — this only still matters for content already saved before that fix.)
      const wrongTokens = [...new Set(current.match(PLACEHOLDER_RE) || [])].filter((t) => !tokens.includes(t));
      issues.push({ key, english, current, missing, wrongTokens });
    }
    return issues;
  }, [activeLang, overrides, drafts]);
  const setDraft = (lang, key, v) => {
    setDrafts(prev => ({ ...prev, [lang]: { ...(prev[lang] || {}), [key]: v } }));
  };
  const clearDraft = (lang, key, onlyIf) => {
    setDrafts(prev => {
      if (prev[lang]?.[key] === undefined) return prev;
      // Typed on while the save was still running: keep the newer text as unsaved.
      if (onlyIf !== undefined && prev[lang][key] !== onlyIf) return prev;
      const { [key]: _gone, ...rest } = prev[lang];
      return { ...prev, [lang]: rest };
    });
  };
  const isDirty = (lang, key) => draftValue(lang, key) !== currentValue(lang, key);
  const hasOverride = (lang, key) => !!overrides[lang]?.[key];

  // Realistic example numbers/words for every {placeholder} name actually used anywhere in
  // this app (checked against every t('key', {...}) call in src/) — kept here just so the
  // preview below reads as a normal sentence instead of a literal "3" with no context.
  // Any token name NOT in this list (there shouldn't be any, but just in case a new one gets
  // added to the app later) is left exactly as typed in the preview, same as a real customer
  // would see if the app didn't recognize it — nothing hidden or faked either way.
  const EXAMPLE_PLACEHOLDER_VALUES = {
    n: '3', total: '12', done: '5', count: '3',
    label: 'Walks', name: 'Sunset Ridge Trail', walkName: 'Sunset Ridge Trail',
    page: 'that page', language: 'French',
  };
  const PLACEHOLDER_TOKEN_RE = /\{([a-zA-Z0-9_]+)\}/g;

  // Per Enda (2026-09-02): after tonight's back-and-forth over "{n} de {total} {label}"
  // reading as broken gibberish in the edit box, and having to leave this tool entirely and
  // go check the live customer app in person to be convinced it turns into a normal
  // sentence — this shows that same result right here, live, as the box is typed into. Uses
  // the EXACT SAME fill-in-the-blank logic the real app uses (see t() in
  // LanguageContext.jsx: swap every {word} for its real value, or leave it untouched if
  // there's no matching value) — so a wrong or mistranslated bracket (like the {rótulo} bug
  // from earlier tonight) shows up in this preview exactly as broken as it would for a real
  // customer, not hidden by a preview that's more forgiving than the real thing.
  const previewValue = (lang, key) => {
    const english = translations.en[key] || '';
    if (!english.match(PLACEHOLDER_TOKEN_RE)) return null; // nothing to fill in for this string
    const current = draftValue(lang, key);
    // {label} shows this language's own Walking/Hiking word (2026-12-17), not always the
    // English "Walks" — otherwise the Dutch preview read "Alle Walks".
    const examples = { ...EXAMPLE_PLACEHOLDER_VALUES, label: currentValue(lang, 'tour.WHT.plural') };
    return current.replace(PLACEHOLDER_TOKEN_RE, (whole, token) =>
      examples[token] !== undefined ? examples[token] : whole
    );
  };

  // --- Search by what you SEE on the screen (Enda, 2026-12-17) ---------------------------
  // Enda: finding "All Walks" was "quite a Sherlock Holmes job" — those words are not stored
  // anywhere as one text. The title is "All {label}" with the tour type's plural word
  // ("Walks", "WalkAbouts", "DriveAbouts") put into the {label} gap. So the search now:
  //   1. finds a text by its key, its English, or its wording in the language being edited
  //      (saved corrections included, not just the built-in baseline);
  //   2. also understands texts built from pieces: typing "All Walks" (or "4 of 4 Walks")
  //      finds "All {label}" AND the "Walks" text that fills the gap — both are shown, each
  //      with a plain note explaining which piece it is.
  // {label} is only ever filled with a tour type's plural (checked against every use in
  // src/); every other {gap} (a number, a name …) matches anything when searching.
  const LABEL_KEYS = Object.keys(translations.en).filter((k) => /^tour\.[A-Z]+\.plural$/.test(k));
  const LABEL_USERS = Object.keys(translations.en).filter((k) => (translations.en[k] || '').includes('{label}'));

  const escapeForRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // A text with gaps -> a pattern that matches what the customer actually sees. The {label}
  // gap matches any of that language's tour type words (and the English ones too).
  const shownPattern = (template, lang) => {
    const words = [...new Set(LABEL_KEYS.flatMap((k) => [currentValue(lang, k), currentValue('en', k)]))]
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .map(escapeForRegex);
    let pattern = '';
    let last = 0;
    for (const m of template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
      pattern += escapeForRegex(template.slice(last, m.index));
      pattern += m[1] === 'label' && words.length ? `(${words.join('|')})` : '(.+?)';
      last = m.index + m[0].length;
    }
    pattern += escapeForRegex(template.slice(last));
    return new RegExp(pattern, 'i');
  };

  const keys = useMemo(() => {
    const all = Object.keys(translations.en);
    const q = search.trim().toLowerCase();
    if (!q) return all.sort(byEnglish);
    const found = new Set();
    const qOriginal = search.trim();
    for (const k of all) {
      const texts = [currentValue('en', k), currentValue(activeLang, k), translations.en[k] || ''];
      if (k.toLowerCase().includes(q) || texts.some((t) => String(t).toLowerCase().includes(q))) {
        found.add(k);
        continue;
      }
      // Texts with gaps: does what was typed read like this text with its gaps filled in?
      for (const t of texts) {
        if (!/\{[a-zA-Z0-9_]+\}/.test(t)) continue;
        // A text that is (almost) nothing but gaps would match any search — skip it.
        if (String(t).replace(/\{[a-zA-Z0-9_]+\}/g, '').replace(/[^\p{L}]/gu, '').length < 2) continue;
        const m = shownPattern(String(t), activeLang).exec(qOriginal);
        if (!m) continue;
        found.add(k);
        // …and the tour type word that was in the {label} gap, so both pieces show.
        if (String(t).includes('{label}')) {
          for (const lk of LABEL_KEYS) {
            const values = [currentValue(activeLang, lk), currentValue('en', lk)].map((v) => String(v).toLowerCase());
            if (m.slice(1).some((part) => values.includes(String(part || '').toLowerCase()))) found.add(lk);
          }
        }
        break;
      }
    }
    return all.filter((k) => found.has(k)).sort(byEnglish);
  }, [search, activeLang, overrides]);
  const newKeys = keys.filter((k) => isNew(activeLang, k));
  const mainKeys = keys.filter((k) => !isNew(activeLang, k));
  // Counted over everything, not just what the search shows.
  const toCheckCount = Object.keys(translations.en).filter((k) => isToCheck(activeLang, k)).length;
  const newCount = toCheckCount + missingKeysForLang.length;
  const activeLangName = LANGUAGE_NAME_BY_CODE[activeLang] || activeLang;

  // A plain-language note for the pieces of a built-up text (shown under the key).
  const pieceNote = (key) => {
    if (LABEL_USERS.includes(key)) {
      const words = LABEL_KEYS.map((k) => `“${currentValue(activeLang, k)}”`).join(', ');
      return `{label} is a gap. The app fills it with the tour type word the customer chose: ${words}. To change that word (e.g. “Walks” → “Tours”), change the tour type box that is shown with this one.`;
    }
    if (LABEL_KEYS.includes(key)) {
      const title = String(currentValue(activeLang, 'list.all'));
      return `This word fills the {label} gap in the tour list title: “${title}” → “${title.replace('{label}', currentValue(activeLang, key))}”, and in the line under it. Change it here to change the title.`;
    }
    return '';
  };

  const call = async (payload) => base44.functions.invoke('saveTranslation', {
    ...payload,
    email: isNarr ? user?.email : undefined,
    narrToken: isNarr ? user?.token : undefined,
  });

  // The save itself has already worked by the time this runs, so a failed refresh must not
  // be reported as a failed save.
  const refreshQuietly = async () => {
    try { await load(); await reloadTranslations(); } catch { /* the screen is already right */ }
  };
  // Show the result straight away instead of waiting for the whole list to be fetched again.
  const applyLocally = (lang, key, value) => {
    loadSeq.current++; // anything still on its way from the server is now out of date
    const withKey = (prev, v) => {
      const { [key]: _old, ...rest } = prev[lang] || {};
      return { ...prev, [lang]: v === undefined ? rest : { ...rest, [key]: v } };
    };
    setOverrides(prev => withKey(prev, value));
    setNeedsReview(prev => withKey(prev, undefined));
  };

  const save = async (key) => {
    const lang = activeLang;
    const value = draftValue(lang, key);
    setSavingKey(key);
    try {
      const res = await call({ key, lang, value });
      const data = res.data || {};
      if (data.ok) {
        applyLocally(lang, key, value);
        clearDraft(lang, key, value);
        toast({ title: 'Saved', description: `${LANGUAGE_NAME_BY_CODE[lang] || lang}: “${value}”` });
        await refreshQuietly();
      } else {
        toast({ variant: 'destructive', title: 'Not saved', description: humanizeFnError(data.error) });
      }
    } catch (err) {
      toast({ variant: 'destructive', title: 'Not saved', description: getFnErrorMessage(err) });
    } finally {
      setSavingKey(null);
    }
  };

  const revert = async (key) => {
    const lang = activeLang;
    setSavingKey(key);
    try {
      const res = await call({ key, lang, mode: 'delete' });
      const data = res.data || {};
      if (data.ok) {
        applyLocally(lang, key, undefined);
        clearDraft(lang, key);
        toast({
          title: 'Undone',
          description: translations[lang]?.[key] !== undefined
            ? 'The original text is back.'
            : 'The translation is removed. The text is back in the “New texts to check” box.',
        });
        await refreshQuietly();
      } else {
        toast({ variant: 'destructive', title: 'Could not undo', description: humanizeFnError(data.error) });
      }
    } catch (err) {
      toast({ variant: 'destructive', title: 'Could not undo', description: getFnErrorMessage(err) });
    } finally {
      setSavingKey(null);
    }
  };

  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  const refreshOverrides = async () => { await load(); await reloadTranslations(); };

  // Enda saw a real Auto-translate run freeze on "waiting 181s…" for 7+ minutes with no error
  // and no change — the backend call had genuinely stopped responding (a stalled connection,
  // not a slow one), and nothing was watching for that: `base44.functions.invoke(...)` has no
  // built-in timeout, so a call that never resolves just leaves the UI stuck on stale text
  // forever. This races any invoke against a plain timer so a stalled call fails loudly and
  // clearly (visible as a toast, or as an ordinary per-language hiccup in "all languages" mode)
  // instead of hanging indefinitely. A normal round — even a rate-limited one — returns in a
  // few seconds; Base44 itself caps a backend function at 3 minutes of execution, so anything
  // still unresolved well past that is stuck, not just slow.
  const invokeWithTimeout = (fnName, payload, timeoutMs, label) => {
    let timeoutId;
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeout(
        () => reject(new Error(`${label} took longer than ${Math.round(timeoutMs / 1000)}s with no response from the server — the connection likely stalled. Try Auto-translate again in a moment.`)),
        timeoutMs
      );
    });
    return Promise.race([base44.functions.invoke(fnName, payload), timeout])
      .finally(() => clearTimeout(timeoutId));
  };

  // Does the actual seed-then-save work for ONE language's missing keys, automatically waiting
  // out and retrying any keys that came back rate-limited rather than reporting a 429 as a
  // plain, permanent-looking failure.
  //
  // Enda's first real run (95 Dutch keys) came back "seeded 15 of 95" with no reason given, and
  // a second run (65 keys, after the chunking bug above was fixed) revealed the real, separate
  // cause: this Groq account's rate limit for the model used here is a flat 8000 tokens PER
  // MINUTE, and a small run of calls in a row exhausts that budget in one or two requests — every
  // later one gets rejected within the same minute purely because the budget hasn't refilled yet,
  // not because anything is actually wrong. seedUiTranslations now reports exactly which keys hit
  // that wall (`rate_limited_keys`) and how long Groq says to wait (`retry_after_ms`) instead of
  // retrying or sleeping inside that single backend call — a multi-minute sleep in a serverless
  // function risks the call itself timing out. Waiting is done HERE instead, round by round,
  // where a long wait is just normal, visible UI state (the banner already tells Enda to keep the
  // tab open) rather than a request that might get killed mid-sleep.
  //
  // `onSaved` is called right after every successful save, not just once at the very end — a
  // 22-language run can take the better part of an hour with all the rate-limit waiting built
  // in, and a run that only refreshes the screen once, at the very end, LOOKS identical to a run
  // that saved nothing at all for the entire time it's still going. Enda hit exactly that: 11
  // languages' worth of visible translation progress, checked mid-run, and every one of them
  // still showed "nothing saved" — not because the saves were failing, but because the on-screen
  // overrides hadn't been refreshed from the database since before the run started. Calling
  // `onSaved` after each round means what's on screen is always caught up with what's actually
  // in the database, whether the run is one language or twenty-two.
  //
  // A save that genuinely fails (as opposed to a translation that gets rate-limited) is a
  // different kind of problem — it means every string this pass just translated, and every
  // language after this one, is heading for the exact same wall. Continuing to spend Groq calls
  // on translations that can never be persisted would just repeat Enda's bad experience with
  // extra steps, so a real save failure is thrown as a tagged `fatal` error that stops the whole
  // run (see handleSeedAllMissing's catch below) instead of being logged and quietly continuing.
  const seedMissingForLanguage = async (langCode, targetLanguageName, missingKeys, authPayload, onProgress, onSaved) => {
    let remaining = missingKeys;
    let totalSaved = 0;
    let totalFailed = 0;
    const failureReasons = new Set();
    // Per Enda: this only needs to run once per language, and he'd rather wait it out than pay
    // Groq for a higher rate limit — so this is generous on purpose. Worst case (a full ~200-key
    // language, badly depleted budget, ~3min waits each round) is roughly 15 rounds * ~3min ≈
    // 45 minutes, entirely unattended waiting — not fast, but it only has to happen once.
    const MAX_ROUNDS = 15;
    // Separate, tighter budget for the case below: an error that ISN'T a real Groq/Google
    // rate limit and isn't one of this app's own known messages either — almost always
    // Base44's own server briefly limiting how many actions can happen per minute (see
    // humanizeFnError in utils.js). Worth a few short retries since it clears on its own
    // fast, but capped low so a genuinely new, different problem still surfaces quickly
    // rather than silently retrying for the full ~45-minute MAX_ROUNDS budget.
    const MAX_UNKNOWN_ERROR_RETRIES = 5;
    const UNKNOWN_ERROR_WAIT_MS = 20000;
    let unknownErrorRetries = 0;

    for (let round = 1; round <= MAX_ROUNDS && remaining.length > 0; round++) {
      const entries = {};
      for (const k of remaining) entries[k] = translations.en[k];

      let res;
      try {
        res = await invokeWithTimeout('seedUiTranslations', {
          entries, target_language: targetLanguageName, apiKey: apiKeys.groq_api_key, apiKey2: apiKeys.groq_api_key_2,
          // Last-resort fallback per Enda: try Groq (both keys) first, and only when THAT
          // jams does seedUiTranslations reach for this — see groqKeyRotation.ts /
          // googleTranslate.ts. Reuses the same Google key already saved for Text-to-Speech;
          // omitted entirely (both fields simply undefined) if that key isn't set, in which
          // case behavior is unchanged from before this fallback existed.
          googleApiKey: apiKeys.google_tts_api_key || undefined,
          target_lang_code: getGoogleTranslateCode(langCode),
          ...authPayload,
        }, 90000, 'Translating');
      } catch (invokeErr) {
        failureReasons.add(getFnErrorMessage(invokeErr, 'Could not reach the server to translate.'));
        totalFailed += remaining.length;
        break;
      }
      const data = res.data || {};
      if (data.error && !data.translations) {
        // Not one of this app's own known error messages (see isRecognizedFnErrorMessage) —
        // almost certainly Base44's own request-rate limit, not a real failure. Per Enda:
        // a bare, unexplained error here previously looked alarming ("Rate limit exceeded",
        // no context) — wait it out and quietly retry the same batch instead, exactly like a
        // genuine Groq rate limit, rather than stopping and showing something cryptic.
        if (!isRecognizedFnErrorMessage(data.error) && unknownErrorRetries < MAX_UNKNOWN_ERROR_RETRIES) {
          unknownErrorRetries++;
          onProgress?.(`Short pause. Going on in ${Math.round(UNKNOWN_ERROR_WAIT_MS / 1000)} seconds. Still to do in ${targetLanguageName}: ${remaining.length}.`);
          await sleep(UNKNOWN_ERROR_WAIT_MS);
          round--; // this attempt didn't count against the real rate-limit wait budget
          continue;
        }
        failureReasons.add(humanizeFnError(data.error));
        totalFailed += remaining.length;
        break;
      }

      const produced = data.translations || {};
      if (Object.keys(produced).length > 0) {
        let saveData;
        try {
          const saveRes = await invokeWithTimeout('saveTranslationsBulk', {
            lang: langCode, entries: produced, ...authPayload,
          }, 45000, 'Saving');
          saveData = saveRes.data || {};
        } catch (invokeErr) {
          const err = new Error(`The new translations could not be saved, so I stopped. Please tell Enda. (Technical detail: saveTranslationsBulk — ${invokeErr?.message || 'unknown error'})`);
          err.fatal = true;
          throw err;
        }
        if (saveData.error) {
          const err = new Error(`The new translations could not be saved, so I stopped. Please tell Enda. (Technical detail: saveTranslationsBulk — ${saveData.error})`);
          err.fatal = true;
          throw err;
        }
        (saveData.errors || []).forEach(e => failureReasons.add(humanizeFnError(e.error || String(e))));
        totalSaved += saveData.saved || 0;
        if ((saveData.saved || 0) > 0) await onSaved?.();
      }
      (data.failure_reasons || []).forEach(r => failureReasons.add(humanizeFnError(r)));
      // Note on data.placeholder_warning: deliberately NOT surfaced here anymore. It used
      // to get shown as a persistent warning right after this run — but per Enda's report,
      // that stuck around even once the language was fully done, looking like a live
      // problem when it was really just a note from whenever this last ran. The
      // placeholderIssues check (above, in the component body) covers the same ground
      // properly: it re-checks the CURRENTLY saved text every time, for every key, so it
      // only ever shows something that's actually still true right now.

      const rateLimited = data.rate_limited_keys || [];
      const otherFailedCount = (data.failed_keys?.length || 0) - rateLimited.length;
      if (otherFailedCount > 0) totalFailed += otherFailedCount;

      if (rateLimited.length === 0) {
        remaining = [];
        break;
      }
      if (round === MAX_ROUNDS) {
        totalFailed += rateLimited.length;
        failureReasons.add(`Groq is too busy right now. ${rateLimited.length} text${rateLimited.length === 1 ? ' is' : 's are'} still not translated. Click Auto-translate again later. It only does the ones that are left.`);
        break;
      }
      // Cap raised from 70s to 3 minutes: a live run showed Groq itself reporting
      // retry_after_ms: 99000 (99s) while every key in the chunk was still rate-limited — the
      // old 70s ceiling would have clamped that down and had this loop knock again *before*
      // Groq's own window had actually passed, getting rejected again and making a recoverable
      // per-minute budget look like a permanent wall. Trust Groq's own number up to 3 minutes;
      // beyond that something bigger than a per-minute limit is going on and no wait length
      // coded here would be the right one anyway.
      const rawRetryMs = data.retry_after_ms || 0;
      const waitMs = Math.min(Math.max(rawRetryMs || 10000, 3000), 180000) + 1000;
      const rawRetryS = Math.ceil(rawRetryMs / 1000);
      const waitS = Math.ceil(waitMs / 1000);
      // When Groq's own number exceeds the 3-minute cap, say so explicitly (both live, in the
      // progress line, and afterwards, in the warning banner — the progress line disappears the
      // moment the run ends, so this is the only place a clamped figure survives to be read back
      // and reported). Without this, "waiting 181s" reads as an ordinary wait when it may
      // actually mean Groq asked for much longer than that.
      const clamped = rawRetryMs > 180000;
      // keys_tried confirms whether a configured second key actually got a shot: the backend
      // only ever reports a rate limit AFTER every configured key has been tried and every one
      // came back rate-limited — so "keys_tried: 2" here is proof both were attempted this
      // round, not a guess (see groqKeyRotation.ts / seedUiTranslations comments for why).
      const keysTried = data.keys_tried || 1;
      const keysNote = keysTried > 1 ? ` (both of your Groq keys)` : '';
      onProgress?.(`Groq asks us to wait${keysNote}. Going on in ${waitS} seconds${clamped ? ` (Groq asked for ${rawRetryS})` : ''}. Still to do in ${targetLanguageName}: ${rateLimited.length}.`);
      if (clamped) failureReasons.add(`Groq asked for a long wait of ${rawRetryS} seconds${keysNote}. If this keeps happening, please tell Enda.`);
      await sleep(waitMs);
      remaining = rateLimited;
    }

    return { totalSaved, totalFailed, failureReasons: [...failureReasons] };
  };

  // Auto-translate every key currently falling back to raw English for activeLang, and save
  // the results as ordinary overrides — the same seeding pass Enda asked for, so a narrator
  // opening a language with no baseline lands on a machine-translated draft to correct rather
  // than a blank slate. Never touches a key that already has a hand-written baseline or a
  // saved override, so it can never clobber a real translation or someone's own correction.
  const handleSeedMissing = async () => {
    if (missingKeysForLang.length === 0) return;
    if (!apiKeys.groq_api_key) {
      toast({ variant: 'destructive', title: 'Groq API key required', description: 'Add your own Groq key under "API Keys" in the Admin Panel header before auto-translating.' });
      return;
    }
    const targetLanguageName = LANGUAGE_NAME_BY_CODE[activeLang] || activeLang;
    const authPayload = { email: isNarr ? user?.email : undefined, narrToken: isNarr ? user?.token : undefined };
    setSeeding(true);
    setSeedWarning('');
    try {
      const { totalSaved, totalFailed, failureReasons } = await seedMissingForLanguage(
        activeLang, targetLanguageName, missingKeysForLang, authPayload, setProgressMessage, refreshOverrides
      );
      toast({
        title: 'Auto-translated',
        description: `${totalSaved} of ${missingKeysForLang.length} texts translated into ${targetLanguageName}. Please check them in the “New texts to check” box.${totalFailed ? ` ${totalFailed} could not be translated. Try again later, or type them in yourself.` : ''}`,
      });
      if (failureReasons.length > 0) setSeedWarning(failureReasons.join(' '));
      await refreshOverrides();
    } catch (err) {
      toast({ variant: 'destructive', title: 'Auto-translate failed', description: err?.fatal ? err.message : getFnErrorMessage(err) });
      await refreshOverrides(); // show whatever DID get saved before the failure, not a stale pre-run view
    } finally {
      setSeeding(false);
      setProgressMessage('');
    }
  };

  // Per Enda: gating seeding on a human opening each of 23 language tabs one at a time is a
  // self-fulfilling non-action — a language nobody thinks to check never gets backfilled, and
  // "nobody's looked at it" is exactly the state most of these 20 languages are in right now.
  // This backfills every language in one action instead, so nothing depends on someone
  // remembering to click through the full list. Still entirely on-demand (never runs by
  // itself) — it's just one button covering all languages instead of 22 separate ones.
  const handleSeedAllMissing = async () => {
    if (!apiKeys.groq_api_key) {
      toast({ variant: 'destructive', title: 'Groq API key required', description: 'Add your own Groq key under "API Keys" in the Admin Panel header before auto-translating.' });
      return;
    }
    const targets = UI_LANGUAGES.filter(l => l.code !== 'en');
    const authPayload = { email: isNarr ? user?.email : undefined, narrToken: isNarr ? user?.token : undefined };
    setSeedingAll(true);
    setSeedWarning('');
    let totalSeeded = 0;
    let totalFailed = 0;
    let languagesTouched = 0;
    const warnings = [];
    try {
      for (const l of targets) {
        const missing = Object.keys(translations.en).filter(k => isMissing(l.code, k));
        if (missing.length === 0) continue;
        languagesTouched++;
        const targetLanguageName = LANGUAGE_NAME_BY_CODE[l.code] || l.name;
        setProgressMessage(`Translating ${l.native}: ${missing.length} text${missing.length === 1 ? '' : 's'}…`);

        try {
          const { totalSaved, totalFailed: langFailed, failureReasons } = await seedMissingForLanguage(
            l.code, targetLanguageName, missing, authPayload,
            (msg) => setProgressMessage(`${l.native}: ${msg}`),
            refreshOverrides
          );
          totalSeeded += totalSaved;
          totalFailed += langFailed;
          failureReasons.forEach(r => warnings.push(`${l.native}: ${r}`));
        } catch (langErr) {
          const humanized = langErr?.fatal ? langErr.message : getFnErrorMessage(langErr);
          if (langErr?.fatal) {
            // Saving itself is broken — every remaining language would hit the exact same wall,
            // so stop here instead of quietly burning through 20 more Groq passes for nothing
            // (this is the failure Enda actually hit: 11 languages' worth of visible "progress"
            // with nothing persisted). Refresh first so whatever DID save before this shows up.
            await refreshOverrides();
            totalFailed += missing.length;
            warnings.push(`${l.native}: ${humanized}`);
            toast({ variant: 'destructive', title: 'Auto-translate stopped', description: humanized });
            break;
          }
          // An ordinary per-language hiccup (not a save failure) shouldn't stop the rest — it's
          // simply left missing, and can be retried later from its own tab or by running "all
          // languages" again.
          totalFailed += missing.length;
          warnings.push(`${l.native}: not translated. ${humanized}`);
        }
      }

      if (languagesTouched === 0) {
        toast({ title: 'Nothing to translate', description: 'Every text already has a translation in every language.' });
      } else {
        toast({
          title: 'Auto-translate finished',
          description: `${totalSeeded} text${totalSeeded === 1 ? '' : 's'} translated in ${languagesTouched} language${languagesTouched === 1 ? '' : 's'}. Each language has its own “New texts to check” box.${totalFailed ? ` ${totalFailed} could not be translated.` : ''}`,
        });
      }
      if (warnings.length > 0) setSeedWarning(warnings.join(' '));
      await refreshOverrides();
    } finally {
      setSeedingAll(false);
      setProgressMessage('');
    }
  };

  // One text with its edit box — the same in the "to check" box and in the main list.
  const renderRow = (key) => {
    const dirty = isDirty(activeLang, key);
    const ov = hasOverride(activeLang, key);
    const placeholderIssue = placeholderIssues.find(i => i.key === key);
    const preview = previewValue(activeLang, key);
    return (
      <div key={key} className="bg-slate-800 border border-slate-700 rounded-xl p-3">
        <div className="flex items-center gap-2 mb-2">
          <span className="font-mono text-xs text-slate-400">{key}</span>
          {isToCheck(activeLang, key) && <Badge className="text-[10px] bg-amber-900 text-amber-300 border-amber-700">please check</Badge>}
          {ov && !isToCheck(activeLang, key) && <Badge className="text-[10px] bg-purple-900 text-purple-300 border-purple-700">edited</Badge>}
          {dirty && <Badge className="text-[10px] bg-amber-900 text-amber-300 border-amber-700">unsaved</Badge>}
          {isMissing(activeLang, key) && <Badge className="text-[10px] bg-slate-700 text-slate-400 border-slate-600">not translated yet</Badge>}
          {placeholderIssue && (
            <Badge className="text-[10px] bg-slate-700 text-slate-300 border-slate-600" title="See the note above the list for exactly what to change.">
              {placeholderIssue.wrongTokens.length > 0
                ? `swap ${placeholderIssue.wrongTokens.join(', ')} → ${placeholderIssue.missing.join(', ')}`
                : `missing ${placeholderIssue.missing.join(', ')}`}
            </Badge>
          )}
        </div>
        <p className="text-xs text-slate-500 mb-1.5">EN: {englishSource(key)}</p>
        {pieceNote(key) && (
          <p className="text-xs text-sky-300 mb-1.5">{pieceNote(key)}</p>
        )}
        <div className="flex items-start gap-2">
          <AutoGrowTextarea
            value={draftValue(activeLang, key)}
            onChange={e => setDraft(activeLang, key, e.target.value)}
            rows={1}
            className="flex-1 bg-slate-700 border-slate-600 text-white text-sm rounded-md px-2.5 py-2 resize-y min-h-[38px] focus:outline-none focus:ring-1 focus:ring-purple-500"
          />
          {/* Per Enda (2026-09-03): after auto-translate already saves everything for a
              whole language in one go, there was no way to tell, box by box, whether
              Save still needed clicking — "to click or not to click, that's the
              question." Greyed out (and unclickable) whenever there's nothing new to
              save, i.e. the box matches what's actually stored; the moment a narrator
              types anything different, it lights back up. Same signal the amber
              "unsaved" tag already gives, just on the button itself where it's acted on.
              Exception (2026-12-21): a text still to be checked can be saved unchanged —
              that is how a narrator says "this one is right". */}
          <Button size="sm" onClick={() => save(key)} disabled={savingKey === key || !(dirty || isToCheck(activeLang, key)) || !draftValue(activeLang, key).trim()} className="bg-emerald-600 hover:bg-emerald-700 gap-1 shrink-0">
            {savingKey === key ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save
          </Button>
          {ov && !isToCheck(activeLang, key) && (
            <Button size="sm" variant="outline" onClick={() => revert(key)} disabled={savingKey === key} title={translations[activeLang]?.[key] !== undefined ? 'Put the original text back' : 'Remove this translation. Customers see English until there is a new one.'} className="bg-slate-800 border-slate-600 text-slate-300 hover:bg-slate-700 gap-1 shrink-0">
              <RotateCcw className="w-3.5 h-3.5" /> Undo
            </Button>
          )}
        </div>
        {preview !== null && (
          <p className="text-xs text-slate-500 mt-1.5">
            What a customer would actually see: <span className="text-emerald-400">“{preview}”</span>
          </p>
        )}
      </div>
    );
  };

  if (loading) {
    return <div className="flex items-center gap-2 text-slate-400 py-10"><Loader2 className="w-5 h-5 animate-spin" /> Loading translations…</div>;
  }

  return (
    <div className="space-y-4 max-w-3xl mx-auto">
      <div>
        <h2 className="text-lg font-bold text-white mb-1 flex items-center gap-2"><Languages className="w-5 h-5 text-purple-400" /> UI Translations</h2>
        <p className="text-sm text-slate-400">These are the menus, buttons and messages in the app. Change any text that does not sound natural. Customers see your change the next time they open the app.</p>
      </div>

      <div className="flex items-center justify-between gap-3 bg-slate-800/60 border border-slate-700 rounded-xl px-4 py-3">
        <div>
          <p className="text-sm text-slate-300">Translate the missing texts in all languages at once. This can take several minutes. Keep this page open until it is finished.</p>
          {seedingAll && progressMessage && <p className="text-xs text-slate-500 mt-1">{progressMessage}</p>}
        </div>
        <Button size="sm" onClick={handleSeedAllMissing} disabled={seeding || seedingAll} className="bg-blue-700/30 hover:bg-blue-700/50 border border-blue-600/50 text-white gap-2 shrink-0">
          {seedingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
          Auto-translate all languages
        </Button>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {UI_LANGUAGES.map(l => (
          <Button key={l.code} size="sm" variant={activeLang === l.code ? 'default' : 'outline'} onClick={() => setActiveLang(l.code)} className={activeLang === l.code ? 'bg-purple-600 hover:bg-purple-700' : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'}>
            {l.native}
          </Button>
        ))}
        <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search: type what you see, e.g. All Walks" title="Type the words as they appear on the screen — also works for titles built from pieces, like “All Walks”." className="ml-auto w-80 max-w-full bg-slate-800 border-slate-700 text-white h-9" />
      </div>

      {activeLang !== 'en' && (
        <div className="flex items-center justify-between gap-3 bg-slate-800/60 border border-slate-700 rounded-xl px-4 py-3">
          <div>
            <p className="text-sm text-slate-300">
              {missingKeysForLang.length > 0
                ? `${missingKeysForLang.length} text${missingKeysForLang.length === 1 ? ' is' : 's are'} not yet translated into ${activeLangName}. Customers see ${missingKeysForLang.length === 1 ? 'it' : 'them'} in English for now.`
                : `Every text has a translation in ${activeLangName}.`}
              {toCheckCount > 0 && ` ${toCheckCount} new translation${toCheckCount === 1 ? '' : 's'} still to check.`}
            </p>
            {seeding && progressMessage && <p className="text-xs text-slate-500 mt-1">{progressMessage}</p>}
          </div>
          {missingKeysForLang.length > 0 && (
            <Button size="sm" onClick={handleSeedMissing} disabled={seeding || seedingAll} className="bg-blue-700/30 hover:bg-blue-700/50 border border-blue-600/50 text-white gap-2 shrink-0">
              {seeding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
              Auto-translate {missingKeysForLang.length === 1 ? 'this text' : `these ${missingKeysForLang.length} texts`}
            </Button>
          )}
        </div>
      )}
      {seedWarning && (
        <div className="flex items-start gap-2 bg-amber-900/20 border border-amber-700/50 rounded-lg px-3 py-2 text-xs text-amber-300">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /> {seedWarning}
        </div>
      )}

      {/* Calmer, separate from seedWarning above on purpose: nothing failed here, and
          nothing needs redoing — this is a live, always-current "worth a glance" note,
          not an alarm. It's the SAME blue-grey tone as the ordinary status boxes above,
          not the amber/red used for a real problem. */}
      {placeholderIssues.length > 0 && (
        <div className="bg-slate-800/60 border border-slate-700 rounded-xl px-4 py-3 text-xs text-slate-300 space-y-2">
          <p>
            {placeholderIssues.length === 1 ? '1 text' : `${placeholderIssues.length} texts`} in {activeLangName} {placeholderIssues.length === 1 ? 'has' : 'have'} a problem with a word in curly brackets, like <code className="text-slate-200 bg-slate-900/60 px-1 rounded">{'{label}'}</code>. The app replaces that word with a real word or number. It must stay exactly as it is in English. Find the text below and correct it.
          </p>
          <ul className="space-y-1.5">
            {placeholderIssues.map(({ key, english, missing, wrongTokens }) => (
              <li key={key}>
                <span className="font-mono text-slate-500">{key}</span> — EN: “{english}”
                <br />
                {wrongTokens.length > 0
                  // The concrete, real-world case: there's already a bracketed bit in the
                  // box, but the translator translated the word inside it too. Say exactly
                  // what to change, not just what's "missing" — that alone reads as if
                  // nothing's there at all when something plainly is.
                  ? <>the word inside the brackets was translated by mistake. Change <span className="text-amber-300">{wrongTokens.join(', ')}</span> to <span className="text-emerald-300">{missing.join(', ')}</span> (keep the curly brackets).</>
                  : <>missing <span className="text-amber-300">{missing.join(', ')}</span> — put it back where it sounds natural.</>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {newCount > 0 && (
        <div className="bg-amber-900/10 border-2 border-amber-600/60 rounded-xl p-3 space-y-2">
          <div className="px-1">
            <h3 className="text-sm font-bold text-amber-300">New texts to check ({newCount})</h3>
            <p className="text-xs text-slate-300 mt-0.5">
              Read each translation. Correct it if needed, then click Save. If it is already right, just click Save. It then moves to the main list below.
            </p>
            {missingKeysForLang.length > 0 && (
              <p className="text-xs text-slate-300 mt-0.5">
                A text marked “not translated yet” is still in English. Use the Auto-translate button above, or type the translation yourself.
              </p>
            )}
            {newKeys.length < newCount && (
              <p className="text-xs text-slate-400 mt-1">Your search shows {newKeys.length} of these {newCount}. Clear the search to see them all.</p>
            )}
          </div>
          {newKeys.map(renderRow)}
        </div>
      )}

      <div className="space-y-2">
        {newCount > 0 && <h3 className="text-sm font-bold text-slate-300 px-1 pt-2">All other texts (A–Z in English)</h3>}
        {mainKeys.map(renderRow)}
      </div>
    </div>
  );
}