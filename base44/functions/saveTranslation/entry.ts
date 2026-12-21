import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { internalError } from '../../shared/internalError.ts';
// Per Enda / Base44 support: retries a real 429 (pooled rate limit) with a short backoff —
// see withEntityRetry.ts's own header comment for the full reasoning.
import { wrapClientWithRetry } from '../../shared/withEntityRetry.ts';
// Staff gate (narrators and admins, 2026-12-17) for the app's shared interface wording — see
// shared/interfaceAdminGate.ts (2026-12-13).
import { resolveInterfaceEditor } from '../../shared/interfaceAdminGate.ts';

// Saves (or reverts) a UI-string override. Narrators, Admins and Super Admins may change,
// revert or delete the app's own interface strings (Administrator-only from 2026-12-13;
// narrators back 2026-12-17 — Enda: keeping the UI translations up to date and properly
// translated is part of a narrator's job). Overrides live in the Translation entity
// and are merged over the hardcoded baseline in src/lib/i18n by the LanguageProvider, so a
// correction goes live for every customer on next app load — public access to that wording
// is unaffected (getTranslationOverrides stays open to everyone).
//
// Authorization — two paths, both proving identity with a credential that was itself
// verified once, elsewhere:
//  - Narrator, Admin or Super Admin (all hats authenticate identically now — a backend password
//    checked by narrLogin, NOT a Base44 platform login): a session token issued by
//    narrLogin at the moment the password was genuinely verified — this is what lets
//    them save repeatedly without re-entering the password each time, without ever
//    skipping the actual password check itself (that check just happened once, at
//    login, not here).
//  - base44.auth.me() with a genuine Base44 'admin' role — kept only for platform-level
//    admin tooling (the builder's own session, internal scripts); human admins normally
//    arrive through the session-token path above.
// There is deliberately NO email + raw password path here any more (security scan,
// 2026-12-12): this endpoint has no attempt counter of its own, so accepting a password
// directly made it an unthrottled guessing oracle against narrator/admin accounts. The
// password is verified in exactly one place — narrLogin — which locks the account after
// five wrong tries; every caller in the app sends its session token here anyway.
// Runs as the service role so it can read AppUser and write Translation records
// regardless of the caller's session.
export default async function(req) {
  try {
    const base44 = wrapClientWithRetry(createClientFromRequest(req));
    const body = await req.json();
    const { key, lang, value, mode, email, narrToken } = body || {};

    if (!key || !lang) {
      return Response.json({ error: 'key and lang are required' }, { status: 400 });
    }


    // --- authorize: narrators and admins (admin-only 2026-12-13, narrators back 2026-12-17) ---
    const editor = await resolveInterfaceEditor(base44, body);
    if (!editor) {
      return Response.json({ error: 'Only a narrator or an Administrator can change the app\'s interface wording.' }, { status: 403 });
    }
    const authorizedEmail = editor.email;

    // --- upsert or delete the override for (key, lang) ---
    const existing = await base44.asServiceRole.entities.Translation.filter({ key, lang });
    // Normally there is one record. Two people auto-translating at the same moment can leave
    // a double, so every copy is updated or removed — otherwise the other copy would keep
    // showing up as "still to check" however often it was saved.
    const records = Array.isArray(existing) ? existing : [];

    if (mode === 'delete') {
      for (const r of records) await base44.asServiceRole.entities.Translation.delete(r.id);
      return Response.json({ ok: true, deleted: records.length > 0 });
    }

    if (typeof value !== 'string' || !value.trim()) {
      return Response.json({ error: 'value is required' }, { status: 400 });
    }

    // A person saved this text, so it has been checked (2026-12-21).
    const fields = { value, edited_by_email: authorizedEmail, needs_review: false };
    if (records.length > 0) {
      for (const r of records) await base44.asServiceRole.entities.Translation.update(r.id, fields);
    } else {
      await base44.asServiceRole.entities.Translation.create({ key, lang, ...fields });
    }
    return Response.json({ ok: true });
  } catch (error) {
    return internalError('saveTranslation', error);
  }
}