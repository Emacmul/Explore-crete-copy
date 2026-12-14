import { isAppAdmin, resolveNarrSession } from './appUserAuth.ts';

/**
 * Resolves who is actually calling a Walk-related backend function — the same
 * dual-path pattern saveTranslation.ts already uses, generalised into one
 * shared helper since every Walk function needs both checks together.
 *
 * Two real identities exist in this app:
 *   - A genuine Base44 session (native admin, OR a "promoted" admin whose
 *     native Base44 role is just 'user' but whose AppUser.role is 'admin' —
 *     see appUserAuth.ts for why that split exists).
 *   - A Narr Studio session: no real Base44 auth at all, just an email +
 *     narr_session_token issued by narrLogin.ts at the moment the backend
 *     password was verified, checked here against that specific AppUser row
 *     (never a global token scan, so a token can't be replayed under a
 *     different claimed email).
 *
 * Returns:
 *   { kind: 'admin' }               — unrestricted access (native admin,
 *                                      promoted admin, or admin-wearing-the-
 *                                      Narr-hat — all three get full rights).
 *   { kind: 'narrator', email }     — restricted to their own clone(s).
 *   null                            — not authorized at all.
 *
 * This is the ACTUAL security boundary for the Walk entity. Walk.jsonc's own
 * rls block only exists as a backstop against a raw, unauthenticated SDK
 * call — every real Walk read/write must go through a function that calls
 * this first and refuses to proceed on null.
 */
export async function resolveActor(base44: any, body: any) {
  if (await isAppAdmin(base44)) {
    return { kind: 'admin' as const };
  }

  const email = body?.email;
  const narrToken = body?.narrToken;
  if (!email || !narrToken) return null;

  // Same validator the admin gates use — including its sliding expiry renewal
  // (see resolveNarrSession in appUserAuth.ts), so a narrator's every Walk save
  // keeps their session alive too.
  const u = await resolveNarrSession(base44, body);
  if (!u || (u.role !== 'narrator' && u.role !== 'admin' && u.role !== 'super_admin')) return null;

  if (u.role === 'admin' || u.role === 'super_admin') return { kind: 'admin' as const };
  return { kind: 'narrator' as const, email: u.email };
}

/**
 * WHOSE account is actually working right now — the email behind resolveActor, which for
 * an admin deliberately carries no email of its own (an admin is just 'admin', whatever
 * record they signed in with). Needed wherever a function must use the CALLER'S OWN stored
 * credential rather than one handed to it in the request body — the Google translation
 * backup is the first of those (Enda, 2026-12-14: a narrator's translation must use the
 * narrator's own Google key, and an admin's only when the admin is the one working).
 *
 * The Base44 session is asked first, because that is the only path that can identify an
 * admin; a Narr Studio session (no Base44 auth at all) is the fallback, and for a narrator
 * resolveActor has already given us the verified email.
 */
export async function resolveActorEmail(base44: any, body: any, actor: any): Promise<string | null> {
  const lower = (v: any) => (v ? String(v).trim().toLowerCase() : null);
  if (actor?.kind === 'narrator' && actor.email) return lower(actor.email);
  // A VERIFIED Narr Studio session (email + narr_session_token, checked against that exact
  // AppUser row) names the person actually working, so it is asked BEFORE the Base44
  // session. A Base44 login left open in the same browser — an admin's, on a shared
  // machine, or the owner's while a narrator works — must never decide whose Google key a
  // narrator's translation spends.
  const u = await resolveNarrSession(base44, body);
  if (u?.email) return lower(u.email);
  try {
    const me = await base44.auth.me();
    if (me?.email) return lower(me.email);
  } catch { /* no Base44 session either */ }
  return null;
}