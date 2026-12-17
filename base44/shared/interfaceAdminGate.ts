// Who may change the app's SHARED INTERFACE wording.
//
// 2026-12-13 this was made Administrator-only. Reversed 2026-12-17 on Enda's instruction:
// "It is part of the narrators job to not only keep them up to date, but to make sure they
// are properly translated. Please put them back." So, as before 2026-12-13, accepted are:
//   - a genuine Base44 admin session (platform-level tooling / the builder's own session), or
//   - a Narr Studio session token issued by narrLogin for an AppUser whose role is
//     'narrator', 'admin' or 'super_admin'.
// Anyone else (no valid staff session) is refused.
//
// One place, used by saveTranslation, saveTranslationsBulk and seedUiTranslations, so the
// three can never drift apart. Public READ access to interface wording is deliberately
// untouched: getTranslationOverrides stays open to every customer.
import { resolveNarrSession } from './appUserAuth.ts';

export async function resolveInterfaceEditor(base44: any, body: any): Promise<{ email: string | null } | null> {
  try {
    const me = await base44.auth.me();
    if (me && me.role === 'admin') return { email: me.email || null };
  } catch { /* no Base44 session — fall through to the session-token path */ }

  const u = await resolveNarrSession(base44, body);
  if (!u) return null;
  if (u.role !== 'narrator' && u.role !== 'admin' && u.role !== 'super_admin') return null;
  return { email: u.email || null };
}