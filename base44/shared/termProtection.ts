import { fetchPronunciationEntryRows } from './linguagloss.ts';
import { defaultTranslationProtected } from './pronunciationProtect.ts';

// Which pronunciation-dictionary words are PROTECTED FROM TRANSLATION (2026-12-15, Enda).
//
// The dictionary does two jobs at once: it tells the audio how to SAY a word, and it tells
// translation which words to leave alone. Until now that second job was all-or-nothing plus a
// hard-coded ignore list, so an entry added purely for pronunciation ("resume", "the",
// "stay") silently became a protected word and stayed untranslated in every language. Each
// entry now carries its own "Protected in translations" tick, stored on THIS app in
// PronunciationProtection (the LinguaGloss app itself is never altered), and every translation
// path asks here instead of reading the dictionary directly.
//
// An entry with no decision row uses its default: a name is protected, an ordinary English
// word is not (see defaultTranslationProtected). A LinguaGloss outage still returns null, so
// the callers can tell the narrator that protection did not run.

const FLAG_TTL_MS = 60 * 1000;
let flagCache: { flags: Record<string, boolean>; fetchedAt: number } | null = null;

// entry_id → explicit tick, only for entries an admin has actually decided on.
export async function loadProtectionFlags(appClient: any): Promise<Record<string, boolean>> {
  if (flagCache && Date.now() - flagCache.fetchedAt < FLAG_TTL_MS) return flagCache.flags;
  try {
    // Service role: narrators must SEE the flags (they read the dictionary too), while only
    // admins may change them — enforced in the pronunciationDictionary function itself.
    const rows = await appClient.asServiceRole.entities.PronunciationProtection.list('-created_date', 2000);
    const flags: Record<string, boolean> = {};
    for (const row of (Array.isArray(rows) ? rows : [])) {
      if (row?.entry_id) flags[row.entry_id] = row.protected !== false;
    }
    flagCache = { flags, fetchedAt: Date.now() };
    return flags;
  } catch {
    return flagCache?.flags || {};
  }
}

export function clearProtectionFlagCache() {
  flagCache = null;
}

// The words translation must leave exactly as written: every protected dictionary entry.
// NULL means LinguaGloss couldn't be read at all (protection did not run).
export async function fetchTranslationProtectedWords(appClient: any): Promise<string[] | null> {
  const rows = await fetchPronunciationEntryRows();
  if (rows === null) return null;

  const flags = await loadProtectionFlags(appClient);
  return rows
    .filter((row) => (row.id in flags ? flags[row.id] : defaultTranslationProtected(row.word)))
    .map((row) => row.word);
}