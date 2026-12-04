// Offline storage keys.
//
// A download is kept per (TOUR, NARRATION LANGUAGE), not per tour: each narration language
// is its own product, so a customer who bought two languages must be able to keep both
// offline at once. The stored record's `id` is the slot key; the stable tour id and the
// language travel beside it so every existing read path (is it downloaded? is it out of
// date? remove it) can match either the exact language or the whole tour.
//
// Downloads saved before this change are keyed by the plain tour id; their `_active_lang`
// is read as the language, so they keep working and are matched as that language.

export function familyIdOf(record) {
  return record?._family_id || record?.id || null;
}

export function langOf(record) {
  return record?._lang || record?._active_lang || 'English';
}

export function storageKeyFor(walk) {
  return `${walk?.id}::${langOf(walk)}`;
}