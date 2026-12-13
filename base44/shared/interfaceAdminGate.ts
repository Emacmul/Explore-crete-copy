// Who may change the app's SHARED INTERFACE wording (2026-12-13).
//
// Administrator-only. Editing the app's own UI strings is not part of translating a tour:
// a narrator translates their assigned tours, an Admin or Super Admin maintains the
// interface. So a narrator's Narr Studio session token is not accepted here, however valid
// it is — only:
//   - a genuine Base44 admin session (platform-level tooling / the builder's own session), or
//   - a Narr Studio session token issued by narrLogin for an AppUser whose role is
//     'admin' or 'super_admin'.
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
  // A narrator's token is refused here: this is the interface, not their tour.
  if (u.role !== 'admin' && u.role !== 'super_admin') return null;
  return { email: u.email || null };
}