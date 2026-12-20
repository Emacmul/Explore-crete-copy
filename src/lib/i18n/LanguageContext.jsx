import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { base44 } from '@/api/base44Client';
import { translations, LANGUAGE_NAME_BY_CODE, UI_LANGUAGES } from './index';

const STORAGE_KEY = 'mc_ui_lang';
const NARRATION_KEY = 'mc_narration_lang';
const TOUR_PICKS_KEY = 'mc_tour_lang_picks';
const DEFAULT_LANG = 'en';

// The app's menus and buttons follow the PHONE's language (Enda, 2026-12-20, after Dutch and
// Polish testers were confused by a separate language box). The first of the phone's
// languages the app knows wins; a phone language the app doesn't have falls back to English.
// Old phone codes are mapped to the ones the app uses (Norwegian Bokmal/Nynorsk -> no,
// Serbian/Croatian/Bosnian -> sh, the old Hebrew code iw -> he).
const PHONE_CODE_ALIASES = { nb: 'no', nn: 'no', sr: 'sh', hr: 'sh', bs: 'sh', iw: 'he' };
export function detectPhoneLang() {
  try {
    const list = (typeof navigator !== 'undefined' && (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language])) || [];
    for (const raw of list) {
      if (!raw) continue;
      const base = String(raw).toLowerCase().split(/[-_]/)[0];
      const code = PHONE_CODE_ALIASES[base] || base;
      if (UI_LANGUAGES.some((l) => l.code === code)) return code;
    }
  } catch { /* fall through */ }
  return DEFAULT_LANG;
}

const LanguageContext = createContext(null);

// Provides the UI language AND a separate, independent narration-language preference.
//
// UI language (lang): chrome strings only — buttons, labels, hints. Persists per-device in
// localStorage.
//
// Narration preference (narrationPref): which spoken language the customer wants tours
// narrated in — a full language name ("Dutch") or null = "follow the UI language". It is
// independent of the UI language (the customer can change it on its own afterward) but
// defaults to matching the UI language when first set, via effectiveNarrationLang.
//
// t() prefers an admin/narrator-corrected override (from the Translation entity), then the
// baseline for the current language, then English, then the raw key — so an untranslated
// or uncorrected key degrades gracefully instead of showing a broken token.
export function LanguageProvider({ children }) {
  // Always the phone's language now — an older stored choice (mc_ui_lang) is no longer read.
  const [lang, setLangState] = useState(() => detectPhoneLang());
  // The old app-wide narration box is gone (2026-12-20): a tour is spoken in the phone's
  // language when that version exists, otherwise in English, unless the customer picks
  // another of THAT tour's languages on the tour itself (tourLangPicks below).
  const [narrationPref, setNarrationPrefState] = useState(null);
  // Per-tour spoken-language choice: { [tour family id]: 'French' }. Kept on this device.
  const [tourLangPicks, setTourLangPicksState] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(TOUR_PICKS_KEY) || '{}');
      return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    } catch { return {}; }
  });
  const [overrides, setOverrides] = useState({});

  const loadOverrides = useCallback(async () => {
    try {
      const res = await base44.functions.invoke('getTranslationOverrides', {});
      const list = res?.data?.translations || [];
      const ov = {};
      for (const r of (list || [])) {
        if (!r || !r.key || !r.lang) continue;
        (ov[r.lang] = ov[r.lang] || {})[r.key] = r.value;
      }
      setOverrides(ov);
    } catch { /* ignore — fall back to baseline strings */ }
  }, []);

  useEffect(() => { loadOverrides(); }, [loadOverrides]);

  // Flip the document direction + language for RTL UI languages (Hebrew, Arabic) so the
  // whole layout mirrors — text alignment, flex row order, icon flips — instead of staying
  // left-to-right. Restored to 'ltr' for any other language.
  useEffect(() => {
    const def = UI_LANGUAGES.find((l) => l.code === lang);
    document.documentElement.dir = def?.rtl ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((next) => {
    setLangState(next);
  }, []);

  // Clear the old saved app-wide choices once, so nothing on this device still refers to them.
  useEffect(() => {
    try { localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(NARRATION_KEY); } catch { /* ignore */ }
  }, []);

  // Pick (or, with null, clear) the spoken language of ONE tour.
  const setTourLangPick = useCallback((familyId, language) => {
    if (!familyId) return;
    setTourLangPicksState((prev) => {
      const next = { ...prev };
      if (language) next[familyId] = language; else delete next[familyId];
      try { localStorage.setItem(TOUR_PICKS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const setNarrationPref = useCallback((name) => {
    if (!name) {
      setNarrationPrefState(null);
      try { localStorage.removeItem(NARRATION_KEY); } catch { /* ignore */ }
    } else {
      setNarrationPrefState(name);
      try { localStorage.setItem(NARRATION_KEY, name); } catch { /* ignore */ }
    }
  }, []);

  // Effective narration language: the customer's explicit choice, or — when unset — the
  // narration language matching their UI language (Dutch UI → Dutch narration by default).
  const effectiveNarrationLang = narrationPref || LANGUAGE_NAME_BY_CODE[lang] || 'English';

  const t = useCallback((key, params) => {
    const raw =
      (overrides[lang] && overrides[lang][key]) ??
      (translations[lang] && translations[lang][key]) ??
      (translations[DEFAULT_LANG] && translations[DEFAULT_LANG][key]) ??
      key;
    if (!params) return raw;
    return raw.replace(/\{(\w+)\}/g, (_, k) =>
      params[k] !== undefined ? String(params[k]) : `{${k}}`
    );
  }, [lang, overrides]);

  const value = useMemo(
    () => ({ lang, setLang, t, reloadTranslations: loadOverrides, narrationPref, effectiveNarrationLang, setNarrationPref, tourLangPicks, setTourLangPick }),
    [lang, setLang, t, loadOverrides, narrationPref, effectiveNarrationLang, setNarrationPref, tourLangPicks, setTourLangPick]
  );
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    return {
      lang: 'en', setLang: () => {}, t: (k) => k, reloadTranslations: async () => {},
      narrationPref: null, effectiveNarrationLang: 'English', setNarrationPref: () => {},
      tourLangPicks: {}, setTourLangPick: () => {},
    };
  }
  return ctx;
}