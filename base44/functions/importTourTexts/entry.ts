// importTourTexts — the Import / Undo half of the tour text round trip (Enda, 2026-12-12).
//
// The Admin downloads "Export texts" from a tour, edits titles / descriptions / narration /
// captions in Word, and uploads it again. This function is the ONLY place that writes those
// texts.
//
// Rules it enforces, all or nothing (any failure changes nothing at all):
//  - the file's [TOUR ID] must be this exact tour's record id;
//  - its [LANGUAGE] must be this tour's own language (EN for the English master, the
//    clone's target_language for a translation);
//  - every [WAYPOINT ID] must exist in the tour, and every waypoint of the tour must
//    appear in the file — matched by that permanent uid alone, never by position, code
//    or text;
//  - each waypoint's caption lines must number exactly its photos;
//  - no title may be empty; a description may be empty (WalkAbouts and DriveAbouts have
//    none), but a description that had text may never be emptied.
//
// It replaces ONLY title, description, narration and captions. Codes, coordinates, order,
// images, audio, prices and every other setting are carried through untouched — the new
// waypoints array is the stored one with just those four things written over. A file
// exported before the Narration section existed carries no narration for a stop, and that
// stop's stored script is then left exactly as it is.
//
// Before the write it stores the previous texts in a TourTextImport row, which is what
// "Undo last import" puts back, and what the "Create audio" button reads to know a
// successful import has happened on this tour.
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { internalError } from '../../shared/internalError.ts';
import { resolveActor } from '../../shared/backendActor.ts';
import { wrapClientWithRetry } from '../../shared/withEntityRetry.ts';
import {
  tourTextLanguageCode,
  waypointTitleOf,
  applyWaypointTitle,
  waypointImageCount,
  newWaypointUid,
} from '../../shared/tourTextFields.ts';
// Protected-term lock (Enda, 2026-12-15): a Word import is checked exactly like a save — a
// respelled name in the file is refused, and the file changes nothing at all.
import { pairsFromTourPatch, violationsForPairs, describeViolations, loadUnlockedTerms } from '../../shared/protectedTermGuard.ts';
import { fetchTranslationProtectedWords } from '../../shared/termProtection.ts';


export default async function(req) {
  try {
    const base44 = wrapClientWithRetry(createClientFromRequest(req));
    const body = await req.json().catch(() => ({}));
    const actor = await resolveActor(base44, body);
    if (!actor) return Response.json({ error: 'Not authorized' }, { status: 403 });

    const walkId = String(body?.walk_id || '');
    if (!walkId) return Response.json({ error: 'walk_id is required' }, { status: 400 });
    const walk = await base44.asServiceRole.entities.Walk.get(walkId);
    if (!walk) return Response.json({ error: 'Tour not found.' }, { status: 404 });

    // An Admin runs the round trip on any tour. A narrator runs it on their OWN translation
    // clone only — never the English master (a clone must never alter it) and never another
    // narrator's clone. That is what lets a narrator deliver their edited texts themselves
    // instead of waiting for an Admin to import the file for them (Enda, 2026-12-12).
    if (actor.kind !== 'admin') {
      const ownsClone = !!walk.clone_of
        && String(walk.assigned_narrator_email || '').trim().toLowerCase()
          === String(actor.email || '').trim().toLowerCase();
      if (!ownsClone) {
        return Response.json({
          error: 'You can only export and import the texts of your own translation clone.',
        }, { status: 403 });
      }
    }

    const action = String(body?.action || 'import');

    // ---- status: what the toolbar needs to draw itself ------------------------------
    if (action === 'status') {
      const last = await latestImport(base44, walkId);
      return Response.json({
        ok: true,
        has_import: !!last,
        last_import_at: last?.imported_at || null,
        last_import_language: last?.language || null,
        last_import_source: last?.source_filename || null,
        can_undo: !!last,
      });
    }

    // ---- ensure_uids: every waypoint gets its permanent identity before export -------
    if (action === 'ensure_uids') {
      const waypoints = Array.isArray(walk.waypoints) ? walk.waypoints : [];
      let missing = 0;
      const next = waypoints.map((wp: any) => {
        if (wp?.waypoint_uid) return wp;
        missing += 1;
        return { ...wp, waypoint_uid: newWaypointUid() };
      });
      if (missing === 0) return Response.json({ ok: true, assigned: 0, waypoints });
      const saved = await base44.asServiceRole.entities.Walk.update(walk.id, { waypoints: next });
      return Response.json({ ok: true, assigned: missing, waypoints: saved?.waypoints || next });
    }

    // ---- undo: put the previous texts back ------------------------------------------
    if (action === 'undo') {
      const last = await latestImport(base44, walkId);
      if (!last) return Response.json({ error: 'There is no import to undo on this tour.' }, { status: 409 });
      const snapshot = Array.isArray(last.previous_waypoints) ? last.previous_waypoints : [];
      const byUid = new Map(snapshot.map((s: any) => [s.waypoint_uid, s]));
      const waypoints = (Array.isArray(walk.waypoints) ? walk.waypoints : []).map((wp: any) => {
        const before = byUid.get(wp?.waypoint_uid);
        if (!before) return wp;
        let restored: any = applyWaypointTitle(walk, wp, before.title ?? waypointTitleOf(walk, wp));
        restored = {
          ...restored,
          description: before.description ?? restored.description,
          image_captions: Array.isArray(before.captions) ? before.captions : restored.image_captions,
          // Only rows written by an import that carried narration have this; older rows
          // leave the stored script exactly as it is.
          ...(typeof before.narration === 'string' ? { narration_script: before.narration } : {}),
        };
        return restored;
      });
      await base44.asServiceRole.entities.Walk.update(walk.id, {
        waypoints,
        // The tour's own texts go back too, when this import replaced any of them. Rows
        // written before the tour details were part of the file have none, and then the
        // stored name/description/safety notes are left exactly as they are.
        ...(last.previous_tour_texts && typeof last.previous_tour_texts === 'object' ? last.previous_tour_texts : {}),
      });
      await base44.asServiceRole.entities.TourTextImport.update(last.id, {
        undone: true,
        undone_at: new Date().toISOString(),
      });
      return Response.json({ ok: true, undone_import_at: last.imported_at });
    }

    // ---- import: validate everything, then write once --------------------------------
    const tourId = String(body?.tour_id || '');
    const language = String(body?.language || '').toUpperCase();
    const incoming = Array.isArray(body?.waypoints) ? body.waypoints : [];
    // The tour's own texts (name, description, safety notes), when the file carries them.
    // A field the file doesn't have is null and is then left exactly as it is stored.
    const incomingTour = (body?.tour_texts && typeof body.tour_texts === 'object') ? body.tour_texts : {};
    const expectedLanguage = tourTextLanguageCode(walk);

    if (tourId !== walk.id) {
      return Response.json({ error: `This file belongs to a different tour ([TOUR ID: ${tourId}]), not the one you opened. Nothing was changed.` }, { status: 409 });
    }
    if (language !== expectedLanguage) {
      return Response.json({ error: `This file is marked [LANGUAGE: ${language}], but this tour's language is ${expectedLanguage}. Nothing was changed.` }, { status: 409 });
    }

    const waypoints = Array.isArray(walk.waypoints) ? walk.waypoints : [];
    const byUid = new Map(waypoints.filter((wp: any) => wp?.waypoint_uid).map((wp: any) => [wp.waypoint_uid, wp]));
    if (waypoints.length > 0 && byUid.size === 0) {
      return Response.json({ error: 'This tour\'s stops have no permanent IDs yet. Export it once, then edit that file.' }, { status: 409 });
    }

    const problems: string[] = [];
    // Tour-level texts: the name may never be emptied, and a description or safety notice
    // that had text may never be silently blanked — the same rule a stop's own texts follow.
    const tourPatch: any = {};
    const previousTour: any = {};
    for (const field of ['name', 'description', 'safety_notes']) {
      const value = incomingTour[field];
      if (value == null) continue;
      const text = String(value);
      if (field === 'name') {
        if (!text.trim()) problems.push('The tour name is empty.');
        if (!sameTourText(text.trim(), walk.name || '')) {
          tourPatch.name = text.trim();
          previousTour.name = walk.name || '';
        }
      } else {
        if (!text.trim() && String(walk[field] || '').trim()) {
          problems.push(field === 'description' ? 'The tour description has been emptied.' : 'The safety notes have been emptied.');
        }
        if (!sameTourText(text, walk[field] || '')) {
          tourPatch[field] = text;
          previousTour[field] = walk[field] || '';
        }
      }
    }
    const importedByUid = new Map<string, any>();
    for (const item of incoming) {
      const uid = String(item?.id || '');
      const wp = byUid.get(uid);
      if (!wp) {
        problems.push(`Waypoint ${uid} in the file does not exist in this tour.`);
        continue;
      }
      const label = wp.segment_id || uid;
      if (importedByUid.has(uid)) {
        problems.push(`Waypoint ${label} appears more than once in the file.`);
        continue;
      }
      importedByUid.set(uid, item);
      const expectedCaptions = waypointImageCount(wp);
      const captions = Array.isArray(item?.captions) ? item.captions : [];
      if (captions.length !== expectedCaptions) {
        problems.push(`Waypoint ${label}: the file has ${captions.length} caption line(s), but this stop has ${expectedCaptions} image(s).`);
      }
      if (!String(item?.title || '').trim()) problems.push(`Waypoint ${label}: the title is empty.`);
      // WalkAbouts and DriveAbouts carry no description at all (their spoken content is the
      // narration), so an empty description is normal — but an import must never silently
      // blank one that had text.
      if (!String(item?.description || '').trim() && String(wp.description || '').trim()) {
        problems.push(`Waypoint ${label}: the description has been emptied.`);
      }
      // Same rule for the narration: an import may leave a script empty, but it can never
      // wipe one that had text.
      if (item?.narration != null && !String(item.narration).trim() && String(wp.narration_script || '').trim()) {
        problems.push(`Waypoint ${label}: the narration has been emptied.`);
      }
    }
    for (const wp of waypoints) {
      if (!wp?.waypoint_uid) continue;
      if (!importedByUid.has(wp.waypoint_uid)) {
        problems.push(`Waypoint ${wp.segment_id || wp.waypoint_uid} is missing from the file.`);
      }
    }
    if (problems.length > 0) {
      return Response.json({ error: 'This file cannot be imported. Nothing was changed.', problems }, { status: 409 });
    }

    // Build the replacement from the STORED waypoints, so everything the import doesn't
    // own (coordinates, audio, order, images…) is carried through exactly as it is now.
    let titlesChanged = 0;
    let descriptionsChanged = 0;
    let narrationsChanged = 0;
    let captionsChanged = 0;
    const previous: any[] = [];
    const next = waypoints.map((wp: any) => {
      const item = importedByUid.get(wp.waypoint_uid);
      if (!item) return wp;
      const oldTitle = waypointTitleOf(walk, wp);
      // A stored title can carry a trailing space that the file never has — compare them
      // trimmed so a plain round trip changes nothing.
      const oldTitleTrimmed = String(oldTitle || '').trim();
      const oldDescription = String(wp.description || '');
      const oldNarration = String(wp.narration_script || '');
      const oldCaptions = Array.isArray(wp.image_captions) ? wp.image_captions : [];
      const newTitle = String(item.title).trim();
      const newDescription = String(item.description);
      // The Narration section is optional in the file: a file exported before it existed
      // carries none, and must then leave the stored narration exactly as it is.
      const hasNarration = item.narration !== undefined && item.narration !== null;
      // Word drops trailing spaces at the end of a line, so a script that has one would
      // otherwise look edited on every plain round trip. Only a real difference replaces
      // the stored text; an unchanged script keeps its stored bytes.
      const narrationSame = !hasNarration || sameTourText(item.narration, oldNarration);
      const newNarration = narrationSame ? oldNarration : String(item.narration);
      const newCaptions = (item.captions || []).map((c: any) => String(c ?? '').trim());

      if (newTitle !== oldTitleTrimmed) titlesChanged += 1;
      if (newDescription !== oldDescription) descriptionsChanged += 1;
      if (hasNarration && newNarration !== oldNarration) narrationsChanged += 1;
      newCaptions.forEach((caption: string, i: number) => {
        if ((oldCaptions[i] || '') !== caption) captionsChanged += 1;
      });

      if (newTitle === oldTitleTrimmed && newDescription === oldDescription
        && newNarration === oldNarration
        && newCaptions.every((c: string, i: number) => (oldCaptions[i] || '') === c)) {
        return wp; // untouched — keep the stored waypoint exactly as it is
      }

      previous.push({
        waypoint_uid: wp.waypoint_uid,
        segment_id: wp.segment_id || '',
        title: oldTitle,
        description: oldDescription,
        narration: oldNarration,
        captions: oldCaptions,
      });

      const retitled = applyWaypointTitle(walk, wp, newTitle);
      return { ...retitled, description: newDescription, narration_script: newNarration, image_captions: newCaptions };
    });

    const tourFieldsChanged = Object.keys(tourPatch).length;
    if (previous.length === 0 && tourFieldsChanged === 0) {
      return Response.json({ ok: true, titles: 0, descriptions: 0, narrations: 0, captions: 0, tour_fields: 0, note: 'The file matches the tour exactly — nothing needed changing.' });
    }

    // Protected-term lock (Enda, 2026-12-15): the same mechanical check as a save. A term
    // from the English that the file changed, translated, transliterated or gave an ending
    // refuses the import, naming the term and where it is wrong; nothing is written.
    const master = walk.clone_of
      ? await base44.asServiceRole.entities.Walk.get(String(walk.clone_of)).catch(() => null)
      : null;
    if (master) {
      const words = await fetchTranslationProtectedWords(base44).catch(() => null);
      if (words && words.length > 0) {
        const unlocked = await loadUnlockedTerms(base44, walk.id);
        const violations = violationsForPairs(pairsFromTourPatch(master, { ...tourPatch, waypoints: next }, walk), words, unlocked);
        if (violations.length > 0) {
          return Response.json({
            error: describeViolations(violations),
            violations,
          }, { status: 409 });
        }
      }
    }

    // One write, all of it or none of it — the tour's own texts and the waypoints together.
    await base44.asServiceRole.entities.Walk.update(walk.id, { ...tourPatch, waypoints: next });

    await base44.asServiceRole.entities.TourTextImport.create({
      walk_id: walk.id,
      walk_code: walk.code || '',
      language,
      imported_by_email: actor.email || '',
      imported_at: new Date().toISOString(),
      source_filename: String(body?.source_filename || '').slice(0, 200),
      titles_changed: titlesChanged,
      descriptions_changed: descriptionsChanged,
      narrations_changed: narrationsChanged,
      captions_changed: captionsChanged,
      tour_fields_changed: tourFieldsChanged,
      previous_waypoints: previous,
      // Only the fields the import actually replaced, so "Undo last import" puts back
      // exactly those and leaves everything else alone.
      ...(tourFieldsChanged > 0 ? { previous_tour_texts: previousTour } : {}),
      undone: false,
    });

    return Response.json({
      ok: true,
      titles: titlesChanged,
      descriptions: descriptionsChanged,
      narrations: narrationsChanged,
      captions: captionsChanged,
      tour_fields: tourFieldsChanged,
    });
  } catch (error) {
    return internalError('importTourTexts', error);
  }
}

// Word (and the .docx paragraph reader) silently drops trailing spaces at the end of a
// line, so a stored script that has one would look "changed" on every export/import even
// though nothing was edited. Comparing with those trailing spaces ignored keeps a plain
// round trip a true no-op.
function sameTourText(a: any, b: any): boolean {
  const norm = (s: any) => String(s == null ? '' : s).replace(/[ \t]+$/gm, '').trim();
  return norm(a) === norm(b);
}

async function latestImport(base44: any, walkId: string) {
  // Plain filter, sorted here rather than by a query option — the options form of a
  // service-role filter is the one thing this runtime rejected (400) while the rest of
  // the import worked, so the query stays as simple as possible.
  const rows = await base44.asServiceRole.entities.TourTextImport.filter({ walk_id: walkId });
  const list = (Array.isArray(rows) ? rows : (rows?.items || []))
    .filter((row: any) => row?.undone !== true)
    .sort((a: any, b: any) => String(b?.imported_at || '').localeCompare(String(a?.imported_at || '')));
  return list[0] || null;
}