import { createClientFromRequest } from "npm:@base44/sdk@0.8.40";
import { internalError } from '../../shared/internalError.ts';
import { verifyEmailFromToken } from "../../shared/wpToken.ts";
import { isSessionRevoked } from "../../shared/deviceAuth.ts";
import { isWalkPublic } from "../../shared/walkPublish.ts";
import { DEFAULT_SAFETY_NOTES } from "../../shared/defaultSafetyNotes.ts";
import { resolveServingVersion } from "../../shared/publishedTours.ts";
import { safetyFingerprint } from "../../shared/safetyFingerprint.ts";

// Per Enda (follow-up 184): "Before You Set Off" (safety_notes) is exactly the kind of
// thing people scroll past without reading — until something goes wrong, and then the
// hassle starts. Every time a customer taps Confirm on that section, this writes a
// permanent, timestamped record that they saw it.
//
// Same identification pattern as sessionHeartbeat/getWalkCatalog: real customers log in
// through WordPress only and never have a Base44 session, so the caller is identified from
// their WordPress-issued token, not trusted from the request body directly.
//
// This is called every time someone taps Confirm — including a walk they've confirmed
// before (Enda: asked for again every time, not just once) — so multiple rows per
// person/walk are expected and normal, not a bug.
//
// SERVER-AUTHORITATIVE CONTENT (2026-09-25 review, "safety record can be falsified"):
// the caller supplies only WHICH tour they confirmed (the stable family id), which
// narration language they were reading, and which published version their downloaded copy
// was — everything the record actually stores about the tour and its wording is read from
// the database here.
//
// VERSION-PINNED RECORDS (2026-12-13): the record now pins the exact PublishedTour version
// the customer was reading (id + version_number + language) alongside a SHA-256 fingerprint
// of the stored wording. Published versions are immutable and never deleted, so a
// confirmation of version 2 still points at version 2's exact wording after version 3 is
// published — it can never be silently re-read as the newer text. A confirmation made
// offline for a downloaded older version therefore resolves that OLD version by id, not
// whatever happens to be live now.
//
// OFFLINE (2026-12-13): the device queues the acknowledgement first and only removes it
// after this function has accepted it, so a confirmation made with no signal survives app
// closure, restart and lost connectivity, and syncs when a connection returns. Each entry
// carries a device-generated `client_ref`; a repeated synchronisation attempt re-sends the
// same ref and is recognised below as already stored, so retries can never duplicate rows.
// `confirmed_at` is the moment of the tap on the device, `received_at` when this function
// actually stored it.
export default async function (req: Request): Promise<Response> {
  try {
    const body = await req.json();
    const { token, walk_id, active_lang, device_id } = body;
    if (!walk_id) {
      return Response.json({ error: "walk_id is required" }, { status: 400 });
    }

    const email = await verifyEmailFromToken(token, Deno.env.get('WC_SITE_URL'));
    if (!email) {
      return Response.json({ error: "Not authorized" }, { status: 403 });
    }

    const base44 = createClientFromRequest(req);
    const svc = base44.asServiceRole;

    // Session-revocation gate (2026-09-24 review, "revoked sessions"): a WordPress token
    // stays valid after this account's app session was ended (force-logout or an explicit
    // logout) — a revoked session must not keep writing confirmations. Fails closed, the
    // same way the read paths (syncLibrary, getMembershipStatus) already do.
    if (await isSessionRevoked(svc, email, token)) {
      return Response.json({ error: "Not authorized" }, { status: 403 });
    }

    // Idempotency (offline sync): the device only drops an acknowledgement from its queue
    // once this function has accepted it, so a retried sync can resend the very same entry.
    // The client_ref generated at the moment of the tap identifies it; a row already
    // holding this customer + ref means the acknowledgement is safely stored, so this is a
    // success that writes nothing rather than a second record.
    const clientRef = typeof body.client_ref === 'string' ? body.client_ref.slice(0, 100) : '';
    if (clientRef) {
      const existing = await svc.entities.SafetyConfirmation.filter({
        buyer_email: email.toLowerCase(),
        client_ref: clientRef,
      });
      if (Array.isArray(existing) && existing.length > 0) {
        return Response.json({ ok: true, duplicate: true });
      }
    }

    // Resolve the real tour family from the database. `walk_id` is the stable family id
    // (the original's id — see getWalkCatalog); if a caller passes a clone's own id by
    // mistake or design, resolve up to the original so the record still keys on the
    // family. An id that matches no record at all is rejected — there is no tour to have
    // confirmed anything about.
    let original = await svc.entities.Walk.get(String(walk_id)).catch(() => null);
    if (original && original.clone_of) {
      original = await svc.entities.Walk.get(String(original.clone_of)).catch(() => null);
    }
    if (!original) {
      return Response.json({ error: "Unknown walk" }, { status: 400 });
    }

    const clones = await svc.entities.Walk.filter({ clone_of: original.id });
    const family = { original, clones: Array.isArray(clones) ? clones : [] };
    const lang = String(active_lang || 'English');

    // Pin the EXACT version the customer's copy was, when the caller names one (the
    // catalogue serves the version id as `_active_id`, which the offline copy keeps). Only
    // a version belonging to THIS family is accepted — a version id for some other tour is
    // ignored and resolution falls through to what is served now, so this can never be
    // used to attach another tour's wording to a record. A retired version resolves
    // perfectly well: that is the whole point, the customer's downloaded copy was made
    // from it and its text is immutable.
    let pinned: any = null;
    if (body.version_id) {
      const candidate = await svc.entities.PublishedTour.get(String(body.version_id)).catch(() => null);
      if (candidate && String(candidate.family_id) === String(original.id)) pinned = candidate;
    }

    let serving: any = pinned
      ? { kind: 'published', version: pinned, lang: pinned.language || lang }
      : null;

    if (!serving) {
      // No pinned version (a legacy tour, a draft preview, or an older app build): fall
      // back to resolving what the catalogue would actually have SERVED this caller, per
      // (family, language) pair — the pair's ACTIVE PublishedTour snapshot first (content
      // straight from the immutable version), the legacy published Walk record second —
      // walking the same language priority getWalkCatalog uses: the caller's language,
      // then English, then every other published language alphabetically. Nothing
      // resolvable at all -> this tour was never shown to any customer in any language, so
      // there is nothing genuine to confirm.
      const eligibleLangs = family.clones
        .filter((c: any) => c && c.finished === true && isWalkPublic(c) && c.target_language)
        .map((c: any) => String(c.target_language))
        .sort((a: any, b: any) => a.localeCompare(b));
      const candidateLangs = [...new Set([lang, 'English', ...eligibleLangs])];
      for (const candidate of candidateLangs) {
        const res = await resolveServingVersion(svc, original.id, family, candidate);
        if (res.kind !== 'none') { serving = { ...res, lang: candidate }; break; }
      }
      if (!serving) {
        return Response.json({ error: "This tour is not published in that language." }, { status: 400 });
      }
    }

    const active = serving.kind === 'published' ? (serving.version.content || {}) : serving.walk;

    // When the record still has a blank Safety Notes field, the customer's screen fell back
    // to the shared default safety text (see src/lib/defaultSafetyNotes.js) — so THAT is
    // what they actually read and confirmed, and that is what gets snapshotted, never an
    // empty string.
    const safetyText = active.safety_notes || DEFAULT_SAFETY_NOTES;
    const fingerprint = await safetyFingerprint(safetyText);

    // The tap time is the device's (an offline confirmation carries the real moment of the
    // tap, not the moment a connection came back). It is only ever used when it is a real
    // timestamp and not in the future — anything else falls back to now, so a record can
    // never claim a confirmation that has not happened yet.
    const now = new Date();
    const tapped = body.confirmed_at ? new Date(String(body.confirmed_at)) : null;
    const confirmedAt = (tapped && !Number.isNaN(tapped.getTime()) && tapped.getTime() <= now.getTime() + 5 * 60 * 1000)
      ? tapped.toISOString()
      : now.toISOString();

    const record: any = {
      buyer_email: email.toLowerCase(),
      walk_id: original.id,
      walk_code: active.code || original.code || '',
      walk_name: active.name || original.name || '',
      language: serving.kind === 'published' ? (serving.version.language || serving.lang) : (serving.lang || lang),
      safety_notes_snapshot: safetyText,
      safety_notes_fingerprint: fingerprint,
      confirmed_at: confirmedAt,
      received_at: now.toISOString(),
      device_id: device_id || '',
      client_ref: clientRef,
      captured_offline: body.captured_offline === true,
    };

    // Only a real PublishedTour row is pinned. A legacy tour / draft preview has no
    // immutable version to point at, so those two fields are left off entirely rather than
    // filled with an invented id or number.
    if (serving.kind === 'published') {
      record.published_version_id = serving.version.id;
      record.published_version_number = serving.version.version_number;
    }

    await svc.entities.SafetyConfirmation.create(record);

    return Response.json({ ok: true });
  } catch (error) {
    return internalError('logSafetyConfirmation', error);
  }
}