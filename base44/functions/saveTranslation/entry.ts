import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { internalError } from '../../shared/internalError.ts';
// Per Enda / Base44 support: retries a real 429 (pooled rate limit) with a short backoff —
// see withEntityRetry.ts's own header comment for the full reasoning.
import { wrapClientWithRetry } from '../../shared/withEntityRetry.ts';

// Saves (or reverts) a UI-string override so an admin or narrator can correct an
// unnatural AI translation. Overrides live in the Translation entity and are merged
// over the hardcoded baseline in src/lib/i18n by the LanguageProvider, so a correction
// goes live for every customer on next app load.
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
// Runs as the service role so it can read AppUser (narrator auth) and write Translation
// records regardless of the caller's session.
export default async function(req) {
  try {
    const base44 = wrapClientWithRetry(createClientFromRequest(req));
    const body = await req.json();
    const { key, lang, value, mode, email, narrToken } = body || {};

    if (!key || !lang) {
      return Response.json({ error: 'key and lang are required' }, { status: 400 });
    }

    // --- authorize ---
    let authorizedEmail = null;
    try {
      const me = await base44.auth.me();
      if (me && me.role === 'admin') authorizedEmail = me.email || null;
    } catch { /* no Base44 session — fall through to the narrator path */ }

    if (!authorizedEmail) {
      if (!email || !narrToken) {
        return Response.json({ error: 'Not authorized' }, { status: 403 });
      }
      const normalized = String(email).trim().toLowerCase();
      const matches = await base44.asServiceRole.entities.AppUser.filter({ email: normalized });
      const u = Array.isArray(matches) ? matches[0] : null;
      // super_admin is accepted here too (audit N1, 2026-09-23): narrLogin admits the
      // super_admin role and issues it a session token, so excluding it here left a Super
      // Admin unable to save, revert or auto-translate UI strings.
      if (!u || (u.role !== 'narrator' && u.role !== 'admin' && u.role !== 'super_admin')) {
        return Response.json({ error: 'Not authorized' }, { status: 403 });
      }
      const tokenValid = narrToken && u.narr_session_token && String(u.narr_session_token) === String(narrToken)
        && u.narr_session_expires_at && new Date(u.narr_session_expires_at).getTime() > Date.now();
      if (!tokenValid) {
        return Response.json({ error: 'Not authorized' }, { status: 403 });
      }
      authorizedEmail = u.email;
    }

    // --- upsert or delete the override for (key, lang) ---
    const existing = await base44.asServiceRole.entities.Translation.filter({ key, lang });
    const record = Array.isArray(existing) ? existing[0] : null;

    if (mode === 'delete') {
      if (record) await base44.asServiceRole.entities.Translation.delete(record.id);
      return Response.json({ ok: true, deleted: !!record });
    }

    if (typeof value !== 'string' || !value.trim()) {
      return Response.json({ error: 'value is required' }, { status: 400 });
    }

    if (record) {
      await base44.asServiceRole.entities.Translation.update(record.id, { value, edited_by_email: authorizedEmail });
    } else {
      await base44.asServiceRole.entities.Translation.create({ key, lang, value, edited_by_email: authorizedEmail });
    }
    return Response.json({ ok: true });
  } catch (error) {
    return internalError('saveTranslation', error);
  }
}