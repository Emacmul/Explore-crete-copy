import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { internalError } from '../../shared/internalError.ts';
import { resolveActor } from '../../shared/backendActor.ts';
import { pickNarratorReadableWalk } from '../../shared/narratorWalkFields.ts';
// Per Enda / Base44 support: retries a real 429 (pooled rate limit) with a short backoff —
// see withEntityRetry.ts's own header comment for the full reasoning.
import { wrapClientWithRetry } from '../../shared/withEntityRetry.ts';

// Creates a translation clone of a master tour. Replaces BackendShell.jsx's
// handleCloneTour, which built the clone object client-side and called
// entities.Walk.create directly — every check below existed there too, but
// only as a client-side convenience; here they're the actual gate.
//
// A Narrator may only have ONE clone in progress at a time (per narrator, not
// per master — a different narrator can clone the same master concurrently
// into a different language). "In progress" means finished !== true — the
// lock releases the moment they mark their clone finished and send it to an
// Admin, not only once an Admin has also approved/published it.
//
// Separately (and unlike that limit), a narrator — or an admin wearing the
// Narr hat — may only clone a given master tour ONCE, ever, regardless of
// finished/published state. See the narrSessionEmail check below.
//
// Admins (native or promoted) using their real Admin panel are exempt from
// both of the above — that panel has no cloning action in the first place.
// An admin wearing the Narr hat (logged into Narr Studio itself) is exempt from
// the one-active-clone limit, and may clone the same master again, into another
// language, once every clone they made of it is FINISHED ("Translation finished"
// ticked) — so one tour can be translated into a second and third language one at
// a time. It used to have to be PUBLISHED (2026-12-12), but publishing needs the
// final audio, so a tour without it could never get a second language
// (Enda, 2026-12-21).
//
// Final audio is never needed to clone. It is only needed to publish.
export default async function(req) {
  try {
    const base44 = wrapClientWithRetry(createClientFromRequest(req));
    const body = await req.json().catch(() => ({}));
    const actor = await resolveActor(base44, body);
    if (!actor) return Response.json({ error: 'Not authorized' }, { status: 403 });

    if (body?.handOverWalkId) return await handOver(base44, actor, body);

    const { originalId, targetLanguage } = body || {};
    const lang = String(targetLanguage || '').trim();
    if (!originalId || !lang) {
      return Response.json({ error: 'originalId and targetLanguage are required' }, { status: 400 });
    }


    const original = await base44.asServiceRole.entities.Walk.get(String(originalId));
    if (!original) {
      return Response.json({ error: 'Tour not found.' }, { status: 404 });
    }
    // Only a master may be cloned — never clone a clone. Because every translation clone is
    // a `clone_of` record, this also rules out cloning another narrator's clone: a clone is
    // never a valid source for anyone.
    if (original.clone_of) {
      return Response.json({ error: 'This tour is itself a translation — clone the original instead.' }, { status: 400 });
    }
    // And the source must be the ORIGINAL ENGLISH master (2026-12-13): the same rule the
    // narrator's "Clone a tour to translate" list applies, enforced here so it cannot be
    // bypassed by calling the function directly. Admins keep their existing exemption (they
    // may clone anything, e.g. to test a tour).
    if (actor.kind === 'narrator' && String(original.target_language || 'English').trim().toLowerCase() !== 'english') {
      return Response.json({ error: 'Only the original English tour can be translated.' }, { status: 400 });
    }

    // Per Enda: a narrator may only clone a master tour the Admin has explicitly
    // marked "admin completed" — fully finished editing, ready to hand to a
    // narrator. This is deliberately unrelated to `approved` (published/live for
    // customers) — a tour can be ready for translation long before it's ready to
    // go live. cloneableTours in BackendShell.jsx already keeps an unmarked tour
    // out of the "Clone a tour to translate" list; this is the real, unbypassable
    // gate behind that. Admins (native, promoted, or wearing the Narr hat) are
    // exempt, same as the active-clone-limit check below — an Admin may always
    // clone anything, e.g. to test a tour before marking it ready.
    if (actor.kind === 'narrator' && !original.admin_completed) {
      return Response.json({ error: 'This tour is not marked "Admin Completed" yet — ask an Admin to finish editing and mark it ready before it can be translated.' }, { status: 409 });
    }

    // Who does this clone belong to? Prefer the Narr Studio session email
    // (covers both real narrators and admin-wearing-the-Narr-hat); fall back
    // to the caller's real Base44 identity for a native admin.
    let ownerEmail = (body?.email ? String(body.email) : '').trim().toLowerCase();
    if (!ownerEmail) {
      try {
        const me = await base44.auth.me();
        ownerEmail = (me?.email || '').toLowerCase();
      } catch { /* no real Base44 session either — leave unassigned */ }
    }

    const allClonesOfThis = await base44.asServiceRole.entities.Walk.filter({ clone_of: original.id });

    // Per Enda: a real narrator may only ever clone THIS master tour once — not once per
    // language: once, full stop, in whichever single language they pick that one time.
    // Once cloned, this master drops out of that same person's own "Clone a tour to
    // translate" list for good (see cloneableTours in BackendShell.jsx).
    //
    // An admin wearing the Narr hat is the exception (Enda, 2026-12-12, eased 2026-12-21):
    // once every clone they made of this master is FINISHED, they may clone it again for a
    // DIFFERENT language — API → Dutch (finished), then API → German. It need not be
    // published: that waits for the final audio, and translating must not.
    //
    // This only ever looks at a Narr Studio session email (body.email, sent by narrAuth in
    // BackendShell.jsx) — a genuine native Admin working through the real Admin panel
    // never sends one, since that panel has no cloning action at all, so this never
    // touches that case; a different narrator cloning this same master is unaffected.
    const narrSessionEmail = (body?.email ? String(body.email) : '').trim().toLowerCase();
    if (narrSessionEmail) {
      const myClonesOfThis = allClonesOfThis.filter(
        (w: any) => (w.assigned_narrator_email || '').toLowerCase() === narrSessionEmail
      );
      if (myClonesOfThis.length > 0) {
        if (actor.kind === 'admin' && myClonesOfThis.some(
          (w: any) => String(w.target_language || '').trim().toLowerCase() === lang.toLowerCase())) {
          return Response.json({ error: `You already have a ${lang} translation of this tour.` }, { status: 409 });
        }
        const allFinished = myClonesOfThis.every((w: any) => w.finished);
        if (!(actor.kind === 'admin' && allFinished)) {
          return Response.json({
            error: actor.kind === 'admin'
              ? 'You are still working on another translation of this tour. Tick "Translation finished" on that one first, then you can clone the tour for the next language.'
              : 'You have already cloned this tour once — it can only be translated by you into a single language.',
          }, { status: 409 });
        }
      }
    }

    if (actor.kind === 'narrator') {
      // Per narrator, across ANY master — not just this one. A different
      // narrator cloning this same master concurrently is fine; this
      // narrator having any other unfinished clone, of anything, is not.
      const theirClones = await base44.asServiceRole.entities.Walk.filter({
        assigned_narrator_email: actor.email.toLowerCase(),
      });
      const hasActiveClone = theirClones.some((w: any) => w.clone_of && !w.finished);
      if (hasActiveClone) {
        return Response.json({ error: 'Finish your current translation before starting another.' }, { status: 409 });
      }
    }

    // Published-versions cutover: this language already has a customer-facing version when
    // EITHER an ACTIVE PublishedTour exists for the (family, language) pair (the new
    // source of truth — the source Walk record's flags are irrelevant to customers now) OR
    // a legacy finished+approved clone does (the pre-cutover signal, kept so nothing that
    // was live before the cutover becomes cloneable again).
    const pairVersions = await base44.asServiceRole.entities.PublishedTour.filter({ family_id: original.id });
    const langLower = lang.toLowerCase();
    // A published version only stands in the way while the clone it was published FROM is
    // still there. Deleting that clone removes the translation itself — there is no work
    // left to duplicate — so the language can be cloned again, and publishing the new clone
    // later simply becomes the next version of the same (tour, language) pair, superseding
    // the old one. Without this, a deleted clone kept a version behind that nothing could
    // ever be cloned over again (Enda, 2026-12-12: deleted the Dutch API clone on purpose
    // and was then refused with "A published Dutch version already exists").
    const livingSourceIds = new Set(allClonesOfThis.map((w: any) => w.id));
    const hasActiveVersion = (Array.isArray(pairVersions) ? pairVersions : []).some(
      (v: any) =>
        v.status === 'active' &&
        String(v.language || '').toLowerCase() === langLower &&
        livingSourceIds.has(v.source_walk_id),
    );
    const hasLegacyPublished = allClonesOfThis.some(
      (w: any) => w.finished && w.approved && (w.target_language || '').toLowerCase() === langLower,
    );
    if (hasActiveVersion || hasLegacyPublished) {
      return Response.json({ error: `A published ${lang} version already exists for this tour.` }, { status: 409 });
    }

    const clone = {
      ...original,
      id: undefined,
      created_date: undefined,
      updated_date: undefined,
      created_by_id: undefined,
      code: `${original.code}-${lang}`,
      name: `${original.name} (${lang})`,
      clone_of: original.id,
      target_language: lang,
      assigned_narrator_email: ownerEmail || undefined,
      finished: false,
      approved: false,
      admin_completed: false,
      requires_review: false,
      is_sample_walk: false,
      // PER-LANGUAGE COMMERCE (2026-12-04): a fresh clone sells its OWN language, so it
      // starts with no product and no checkout link — never inheriting the master's English
      // product — and in the safe "test" environment so it can't reach the public website
      // until someone deliberately sets its real live product.
      creem_product_id: undefined,
      checkout_url: undefined,
      checkout_environment: 'test',
      pushback_reason: '',
      // Per Enda's system-voice-messages request: off_route_text/gps_no_signal_text/
      // gps_low_accuracy_text/speed_hint_text are real tour-design content (like
      // safety_notes/description just below) and deliberately carry over from the
      // master UNRESET, ready for handleCloneTour's auto-translate step. But the
      // matching *_audio_url fields must NOT carry over — they're a specific PCV
      // recording in ONE narrator's ONE voice for THAT exact (soon-to-be-translated)
      // text. Left unreset, a fresh clone would inherit the master's own English audio
      // (if the master ever had any generated) and show as "PCV audio ready" despite
      // the audio not matching the clone's language or narrator at all. Same idea as
      // audio_clip_url resetting on every cloned waypoint just below.
      off_route_audio_url: '',
      gps_no_signal_audio_url: '',
      gps_low_accuracy_audio_url: '',
      speed_hint_audio_url: '',
      trail_path: (original.trail_path || []).map((p: any) => ({ ...p })),
      // The narration script (the exact text the audio is made from) DOES come along,
      // as the translation source: "Clone and translate" translates it into the target
      // language in the same run that translates the titles, descriptions and captions
      // (Enda, 2026-12-12), so a fresh clone arrives with a real script an Admin can
      // correct in the Word text export before any audio is generated. No audio is
      // carried over — see audio_clip_url below — and the master's own record is never
      // touched: this is a copy.
      //
      // waypoint_done and final_audio_applied both track completion of THIS clone's
      // own narration work specifically, so a freshly-cloned waypoint has done
      // neither yet, regardless of the master's own state. trigger_audio resets
      // alongside audio_clip_url because every place in this codebase that ever
      // actually attaches real audio sets both together in the same call (see
      // DrivingTourWaypointEditor.jsx / TourSimulator.jsx's onAudioChange:
      // `{ audio_clip_url: val, trigger_audio: true, waypoint_done: true }`) — the
      // two are always meant to travel together, so a clone with trigger_audio true
      // and no audio_clip_url would be a state that shouldn't otherwise ever exist,
      // and would still make that waypoint look like it expects/has audio when it
      // has none.
      //
      // Deliberately NOT reset: lat/lng, waypoint_role, segment_number/segment_id/
      // segment_title, trigger_radius_m, trigger_once, use_bearing,
      // bearing_direction, bearing_tolerance, avg_segment_speed_kmh, image_urls,
      // description. These are real geographic/tour-design work (where the geofence
      // sits, how wide it is, the road's driving speed, reference photos) that's the
      // same regardless of which language is being narrated — resetting them would
      // force every narrator to redo physical-world tuning Enda already did once,
      // which nobody has asked for.
      waypoints: (original.waypoints || []).map((w: any) => ({
        // The master's Undo (its previous English clip) never follows a translation.
        ...(({ previous_audio, ...rest }) => rest)(w),
        narration_script: String(w.narration_script || ''),
        audio_clip_url: '',
        trigger_audio: false,
        waypoint_done: false,
        final_audio_applied: false,
        // Guide tour videos (2026-12-20) are recorded in ONE language, like the audio above,
        // so a new language version starts with none and gets its own uploaded by an Admin.
        video_url: '',
      })),
      // Section 5 of Enda's 2026-12-12 instruction: a fresh clone carries NO audio.
      // The scripts (text) are real tour content and carry over, but every generated
      // audio link — the combined draft, the simulator draft and the finished PCV file —
      // is a recording in the MASTER's language and voice, so it must not follow the
      // clone, and the segment goes back to "draft" rather than looking finished.
      segment_scripts: (original.segment_scripts || []).map((s: any) => ({
        ...s,
        combined_audio_url: '',
        final_audio_url: '',
        finished_audio_url: '',
        status: 'draft',
      })),
    };

    const saved = await base44.asServiceRole.entities.Walk.create(clone);
    // Read-side twin of the write rules (2026-09-24 review, "narrator data leak"): this
    // clone is the narrator's OWN clone, so a narrator actor gets back exactly the
    // fields getWalksForBackend already serves for their own clones
    // (NARRATOR_WALK_READ_FIELDS / NARRATOR_WAYPOINT_READ_FIELDS) — never the full
    // stored record with pricing/checkout, publish state and the master's other
    // withheld fields. An admin actor (native or wearing the Narr hat) gets the full
    // record, same as their unrestricted list.
    const walkOut = actor.kind === 'narrator' ? pickNarratorReadableWalk(saved) : saved;
    return Response.json({ ok: true, walk: walkOut });
  } catch (error) {
    return internalError('cloneWalkForBackend', error);
  }
}

// --- Hand a clone over to a narrator (Enda, 2026-12-24) ------------------------------
// Cloning runs the machine translation and the Claude polish in the browser, which takes a
// long time and breaks on a weak connection. An admin with a good connection clones the
// tour instead and hands it to the narrator, who carries on from there.
//   - Admins only. A clone only — never an English master — and not one already ticked
//     "Translation finished" (that one is waiting for review, not for a narrator).
//   - The narrator's own rules still hold: one unfinished translation at a time, and each
//     English tour only once. A refusal names the tour that is in the way.
//   - The admin's whole-tour polish does not count against the narrator's two.
const STAFF_ROLES = ['narrator', 'admin', 'super_admin'];

async function handOver(base44: any, actor: any, body: any) {
  if (actor.kind !== 'admin') return Response.json({ error: 'Only an Admin can hand a translation over.' }, { status: 403 });
  const to = String(body?.toEmail || '').trim().toLowerCase();
  if (!to) return Response.json({ error: 'Choose the narrator first.' }, { status: 400 });

  const clone = await base44.asServiceRole.entities.Walk.get(String(body.handOverWalkId))
    .catch((e: any) => (e?.status === 404 ? null : Promise.reject(e)));
  if (!clone) return Response.json({ error: 'Tour not found.' }, { status: 404 });
  if (!clone.clone_of) return Response.json({ error: 'Only a translation can be handed over, not an English tour.' }, { status: 400 });
  if (clone.finished) {
    return Response.json({ error: 'This translation is marked "Translation finished". Untick that first if the narrator should work on it.' }, { status: 409 });
  }
  if (String(clone.assigned_narrator_email || '').toLowerCase() === to) {
    return Response.json({ error: 'This translation already belongs to that person.' }, { status: 409 });
  }

  const users = await base44.asServiceRole.entities.AppUser.filter({}, '-created_date', 5000);
  const person = (Array.isArray(users) ? users : []).find((u: any) => String(u.email || '').toLowerCase() === to);
  if (!person || !STAFF_ROLES.includes(person.role)) {
    return Response.json({ error: 'That email does not belong to a narrator account.' }, { status: 400 });
  }

  if (person.role === 'narrator') {
    const theirs = await base44.asServiceRole.entities.Walk.filter({ assigned_narrator_email: to });
    const list = (Array.isArray(theirs) ? theirs : []).filter((w: any) => w.clone_of && String(w.id) !== String(clone.id));
    const label = (w: any) => `${w.name || w.code || 'a tour'}${w.target_language ? ` (${w.target_language})` : ''}`;
    const open = list.find((w: any) => !w.finished);
    if (open) {
      return Response.json({ error: `${to} is still working on ${label(open)}. A narrator works on one translation at a time.` }, { status: 409 });
    }
    const sameTour = list.find((w: any) => String(w.clone_of) === String(clone.clone_of));
    if (sameTour) {
      return Response.json({ error: `${to} has already translated this tour: ${label(sameTour)}. Each tour can be translated by a narrator only once.` }, { status: 409 });
    }
  }

  const saved = await base44.asServiceRole.entities.Walk.update(String(clone.id), { assigned_narrator_email: to });

  // Fresh count of whole-tour polishes for the new owner.
  const rows = await base44.asServiceRole.entities.TranslationPolish.filter({ walk_id: String(clone.id) });
  for (const row of Array.isArray(rows) ? rows : []) {
    await base44.asServiceRole.entities.TranslationPolish.update(row.id, { full_runs: 0 });
  }

  return Response.json({ ok: true, walk: { ...clone, ...(saved || {}), assigned_narrator_email: to } });
}

