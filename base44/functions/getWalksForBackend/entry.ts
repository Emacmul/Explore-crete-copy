import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { internalError } from '../../shared/internalError.ts';
import { resolveActor } from '../../shared/backendActor.ts';
import { pickNarratorReadableWalk, pickNarratorMasterSummary } from '../../shared/narratorWalkFields.ts';
// Per Enda / Base44 support: retries a real 429 (pooled rate limit) with a short backoff —
// see withEntityRetry.ts's own header comment for the full reasoning.
import { wrapClientWithRetry } from '../../shared/withEntityRetry.ts';

// Returns the walk list for the back end (Admin Panel / Narr Studio), scoped to
// who's actually asking. Replaces the old client-side entities.Walk.list() call,
// which sent the ENTIRE table — every master, every narrator's clone, every
// field including trail_path/waypoints/segment_scripts — to any narrator's
// browser and relied on React alone to hide the rest.
//
// admin actor (native, promoted, or admin-wearing-the-Narr-hat) -> the full
//   list, unrestricted — same as before.
// narrator actor -> three groups merged into one array so the existing
//   client-side derived state (cloneableTours / myClones / publishedLanguagesByMaster
//   in BackendShell.jsx) keeps working unchanged:
//   - cloneable masters, trimmed to just enough for the "pick a tour to
//     clone" list — no trail_path/waypoints/segment_scripts for tours they
//     don't own.
//   - their own clone(s) — trimmed to NARRATOR_WALK_READ_FIELDS /
//     NARRATOR_WAYPOINT_READ_FIELDS (see narratorWalkFields.ts), not sent in
//     full any more. Per Enda's follow-up 47 report: hiding General/Route
//     Path/Waypoints as TABS (follow-up 46) never stopped this function
//     itself sending a narrator's own clone back COMPLETE — every field,
//     including region/difficulty/distance_km/price_eur/approved/etc. — so
//     the old tab-hiding was only ever hiding a UI button, not the
//     underlying data, and it was sitting in the browser regardless (visible
//     to anyone who opened dev tools). This is the actual boundary; the tabs
//     are just what stops a narrator navigating to it in the normal UI.
//   - every OTHER clone, redacted to just the fields needed to compute
//     "which languages already have a published translation of this master"
//     (clone_of/target_language/finished/approved/id) — enough to keep that
//     dedupe check correct without leaking other narrators' unpublished work.
export default async function(req) {
  try {
    const base44 = wrapClientWithRetry(createClientFromRequest(req));
    const body = await req.json().catch(() => ({}));
    const actor = await resolveActor(base44, body);
    if (!actor) return Response.json({ error: 'Not authorized' }, { status: 403 });

    const all = await base44.asServiceRole.entities.Walk.list('-created_date');


    // Audio gate (Enda, 2026-12-12): a WalkAbout/DriveAbout only gets its audio after an
    // edited text file has been imported for it, so every tour handed out here carries
    // whether that has happened yet. One query for the whole list rather than one per
    // tour — the editors read the flag straight off the tour (src/lib/tourAudioGate.js).
    const importRows = await base44.asServiceRole.entities.TourTextImport.list();
    const importedWalkIds = new Set(
      (Array.isArray(importRows) ? importRows : (importRows?.items || []))
        .filter((row: any) => row?.undone !== true)
        .map((row: any) => row?.walk_id)
        .filter(Boolean),
    );
    // Claude polish (2026-12-13): "Mark tour as reviewed" unlocks the audio tools on a
    // WalkAbout/DriveAbout clone exactly as a corrected text import does, so the review
    // flag has to reach the editor with the tour — one query for the whole list, same
    // shape as the import flag above (src/lib/tourAudioGate.js reads both).
    const polishRows = await base44.asServiceRole.entities.TranslationPolish.list();
    const reviewedWalkIds = new Set(
      (Array.isArray(polishRows) ? polishRows : (polishRows?.items || []))
        .filter((row: any) => row?.tour_reviewed === true)
        .map((row: any) => row?.walk_id)
        .filter(Boolean),
    );
    const withImportFlag = (w: any) => ({
      ...w,
      has_text_import: importedWalkIds.has(w.id),
      tour_reviewed: reviewedWalkIds.has(w.id),
    });

    if (actor.kind === 'admin') {
      return Response.json({ walks: all.map(withImportFlag) });
    }

    const email = actor.email.toLowerCase();

    // Only the text source needed to prepare this narrator's walking clones;
    // master coordinates, route data and admin fields remain withheld.
    const ownWalkingMasterIds = new Set(all.filter(w => w.clone_of && w.route_type !== 'driving_audio_tour' && (w.assigned_narrator_email || '').toLowerCase() === email).map(w => w.clone_of));
    const masters = all
      .filter((w) => !w.clone_of)
      .map((w) => ({
        // One shared projection (narratorWalkFields.ts), so the narrator's master view can
        // never drift from the rest of the narrator read rules. It states each master's own
        // narration language explicitly — see pickNarratorMasterSummary.
        ...pickNarratorMasterSummary(w),
        ...(ownWalkingMasterIds.has(w.id) ? { waypoints: (w.waypoints || []).map(wp => ({ name: wp.name || '', description: wp.description || '' })) } : {}),
      }));

    const ownClones = all
      .filter((w) => w.clone_of && (w.assigned_narrator_email || '').toLowerCase() === email)
      .map((w) => withImportFlag(pickNarratorReadableWalk(w)));

    const otherClonesMeta = all
      .filter((w) => w.clone_of && (w.assigned_narrator_email || '').toLowerCase() !== email)
      .map((w) => ({
        id: w.id,
        clone_of: w.clone_of,
        target_language: w.target_language,
        finished: w.finished,
        approved: w.approved,
      }));

    return Response.json({ walks: [...masters, ...ownClones, ...otherClonesMeta] });
  } catch (error) {
    return internalError('getWalksForBackend', error);
  }
}