// Who may pull a tour's texts out of the database for translation (2026-12-13 security
// review).
//
// translateScript reads a tour's stop titles, descriptions, photo captions and narration
// scripts with the service role, so the id it is handed decides what content comes back.
// It used to accept any id: a narrator could name another narrator's clone, a master tour
// or any other record and receive its texts, translated. This module is the one place that
// answers "may this caller read this tour at all", and it is deliberately shared so any
// future translation facility (a Claude refinement pass, for example) applies exactly the
// same rule instead of re-inventing it.
//
// The rules:
//   - Administrators and Super Administrators keep their existing access: any tour, master
//     or clone, exactly as before.
//   - A narrator reaches only an editable, unsubmitted clone assigned to themselves
//     (clone_of set, their email on it, not finished, not approved).
//   - The original English master is reachable only through that clone — never directly,
//     never another narrator's clone, never a published/historical version.
//
// It runs BEFORE any restricted tour content is returned and before any translation
// service is called, so a refused request costs nothing and reveals nothing. Every refusal
// is the same sentence, whatever the reason, so it can't be used to probe which ids exist.

export const TRANSLATION_REFUSAL = 'Not authorized to translate this tour.';

// The narrator rule on its own, so a caller that already holds a Walk record can ask the
// same question without loading anything.
export function isNarratorEditableClone(walk: any, email: string): boolean {
  if (!walk || !walk.clone_of) return false;
  const owner = String(walk.assigned_narrator_email || '').trim().toLowerCase();
  if (!owner || owner !== String(email || '').trim().toLowerCase()) return false;
  // Editable and unsubmitted: once a clone has been handed to an Admin for review, or
  // published, it is no longer the narrator's working copy.
  if (walk.finished === true || walk.approved === true) return false;
  return true;
}

export type TranslationTarget =
  | { ok: true; cloneWalk: any; masterWalk: any }
  | { ok: false; status: number; error: string };

export async function loadTranslationTarget(
  base44: any,
  actor: any,
  walkId: any,
): Promise<TranslationTarget> {
  // No tour named: an ordinary script translation of text the caller supplied. Nothing
  // restricted is read, so there is nothing to authorise here.
  if (!walkId) return { ok: true, cloneWalk: null, masterWalk: null };

  const id = String(walkId);

  // Administrator / Super Administrator — unchanged behaviour, including a missing or
  // non-clone id simply resolving to nothing (the field branches below report that).
  if (actor?.kind === 'admin') {
    try {
      const cloneWalk = await base44.asServiceRole.entities.Walk.get(id);
      const masterWalk = cloneWalk?.clone_of
        ? await base44.asServiceRole.entities.Walk.get(String(cloneWalk.clone_of))
        : null;
      return { ok: true, cloneWalk, masterWalk };
    } catch {
      return { ok: true, cloneWalk: null, masterWalk: null };
    }
  }

  // Narrator. The record is read so the rules can be applied, but nothing is handed back
  // unless every one of them passes — and a record that doesn't exist (including a
  // published version's id, which is not a Walk) is refused exactly like someone else's.
  let walk: any = null;
  try {
    walk = await base44.asServiceRole.entities.Walk.get(id);
  } catch {
    walk = null;
  }
  if (!isNarratorEditableClone(walk, actor?.email)) {
    return { ok: false, status: 403, error: TRANSLATION_REFUSAL };
  }

  // The master is reached only through the clone that was just proven to be theirs.
  let masterWalk: any = null;
  try {
    masterWalk = await base44.asServiceRole.entities.Walk.get(String(walk.clone_of));
  } catch {
    masterWalk = null;
  }
  // A clone of a clone is not an English master — refuse rather than translate from it.
  if (masterWalk && masterWalk.clone_of) {
    return { ok: false, status: 403, error: TRANSLATION_REFUSAL };
  }
  return { ok: true, cloneWalk: walk, masterWalk };
}