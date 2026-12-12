import { createClientFromRequest } from 'npm:@base44/sdk@0.8.38';
import { verifyPassword, hashPassword } from '../../shared/passwordHash.ts';

/**
 * Narr Studio login.
 *
 * A Narr (narrator role) reaches the back end through the "Narr" button on the
 * front end, NOT through Base44's native sign-in. Since 2026-09-23 the ADMIN
 * page signs in through this same function — Base44's own platform sign-in is
 * no longer used anywhere in the app. This function validates the Narr's backend password, which an admin set for
 * them in the EditAppUser section — it is deliberately separate from the
 * WordPress password that gets them into the front end.
 *
 * Runs with the service role because the requesting browser has only a
 * WordPress session (no Base44 user), so it cannot read the AppUser table
 * directly. Returns only { ok, email, role, name } — never the password.
 *
 * SECURITY (2026-09-02 audit): previously there was no limit on wrong-password
 * attempts (any number could be tried, as fast as a connection allowed), and
 * three different error messages let a caller work out which email addresses
 * even have backend accounts before guessing a single password. Both are fixed
 * below: a lockout after MAX_ATTEMPTS wrong tries (same pattern already used
 * for device-login codes, see shared/deviceAuth.ts), and one identical generic
 * error for "no such account" / "not a Narrator" / "wrong password" alike.
 */
const MAX_ATTEMPTS = 5;
const LOCKOUT_MIN = 15;
const GENERIC_ERROR = 'Invalid email or password.';

// Failed-login audit (2026-10-15): a rejected attempt — an email with no account
// at all, an account that has no Narrator/Admin role, a locked account, or a
// wrong password — is logged with status 'failed' so the Login Log shows illegal
// login attempts too, not just successful sign-ins. The caller IP is recorded
// when the platform passes an x-forwarded-for header (best-effort: it may be
// empty or a load balancer's address). Best-effort overall: logging must never
// block, delay or break the response.
async function logFailedAttempt(base44: any, email: string, ip: string | null, reason: string) {
  try {
    await base44.asServiceRole.entities.LoginLog.create({
      user_email: email,
      role: '',
      login_type: 'narr_studio',
      login_at: new Date().toISOString(),
      status: 'failed',
      failure_reason: reason,
      ip: ip || null,
    });
  } catch { /* best-effort audit log */ }
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const { email, password } = body;
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null;

    if (!email || !password) {
      return Response.json({ ok: false, error: 'Email and password are required' }, { status: 400 });
    }

    const normalizedEmail = String(email).trim().toLowerCase();

    const matches = await base44.asServiceRole.entities.AppUser.filter({ email: normalizedEmail });
    const rows = Array.isArray(matches) ? matches : [];

    // Per the Inbar report (2026-10-28): one person can end up with TWO AppUser rows for one
    // email — a hand-created Narrator row, plus a stray plain-'user' row that the front-end
    // onboarding created beside it. Blindly taking rows[0] meant that as soon as the stray
    // row sorted first, the real account was never even looked at: a narrator whose backend
    // password was perfectly valid was told "Invalid email or password" on every attempt,
    // with nothing she could do about it. The staff row that actually holds a backend
    // password IS the account here.
    const STAFF_ROLES = ['narrator', 'admin', 'super_admin'];
    const staffRows = rows.filter((r) => STAFF_ROLES.includes(r.role));
    const match = staffRows.find((r) => !!r.password) || staffRows[0] || null;

    // Same message whether the account doesn't exist at all or just isn't a
    // Narrator/Admin — nothing to lock either way, since there's no real account
    // password to be guessed against here.
    if (!match) {
      await logFailedAttempt(base44, normalizedEmail, ip, rows.length ? 'not_staff' : 'unknown_account');
      return Response.json({ ok: false, error: GENERIC_ERROR });
    }

    if (match.login_locked_until && new Date(match.login_locked_until).getTime() > Date.now()) {
      await logFailedAttempt(base44, normalizedEmail, ip, 'account_locked');
      return Response.json({ ok: false, error: 'Too many incorrect attempts. Please wait 15 minutes and try again.' });
    }

    const { valid, needsRehash } = await verifyPassword(String(password), String(match.password || ''));

    if (!valid) {
      const nextAttempts = (match.login_failed_attempts || 0) + 1;
      const patch: Record<string, unknown> = { login_failed_attempts: nextAttempts };
      if (nextAttempts >= MAX_ATTEMPTS) {
        patch.login_locked_until = new Date(Date.now() + LOCKOUT_MIN * 60000).toISOString();
      }
      await base44.asServiceRole.entities.AppUser.update(match.id, patch);
      await logFailedAttempt(base44, normalizedEmail, ip, 'wrong_password');
      return Response.json({ ok: false, error: GENERIC_ERROR });
    }

    // An admin (or super admin) may also enter through the "Narr" button to wear the
    // Narr hat; they get the narrator workflow but without the narrator-only limits
    // (see Narr.jsx + BackendShell `unrestricted`). The Admin page signs in here too
    // and checks isAdmin/isSuperAdmin on this response (Admin.jsx). Their existing
    // backend password is reused either way.

    // Issue a fresh session token — verified against a real password check right here,
    // not a bypass of it. Lets the rest of this Narr Studio visit (saving translations,
    // etc.) skip re-asking for the password, without trusting an unverifiable client
    // claim of identity the way skipping this check entirely would.
    const token = crypto.randomUUID() + crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(); // 12 hours

    const patch: Record<string, unknown> = {
      login_failed_attempts: 0,
      login_locked_until: null,
      narr_session_token: token,
      narr_session_expires_at: expiresAt,
    };
    // Transparent migration off plain-text storage: a password that only matched
    // because it was still stored in plain text gets rehashed right here, the
    // moment it's proven correct — the person logging in sees nothing different.
    if (needsRehash) {
      patch.password = await hashPassword(String(password));
    }
    await base44.asServiceRole.entities.AppUser.update(match.id, patch);

    // Login log (2026-10-15): every successful Narrator/Admin backend login is recorded
    // so admins can see who signed in and when (Admin Panel → Login Log). Logging must
    // never block or break a login, so a failure here is swallowed — the login itself
    // has already fully succeeded by the time this runs.
    try {
      await base44.asServiceRole.entities.LoginLog.create({
        user_email: normalizedEmail,
        role: match.role,
        login_type: 'narr_studio',
        login_at: new Date().toISOString(),
        status: 'success',
        ip: ip || null,
      });
    } catch { /* best-effort audit log */ }

    const name = `${match.first_name || ''} ${match.last_name || ''}`.trim();
    const isAdmin = match.role === 'admin' || match.role === 'super_admin';
    const isSuperAdmin = match.role === 'super_admin';
    return Response.json({ ok: true, email: match.email, role: 'narrator', name, isAdmin, isSuperAdmin, token });
  } catch (error) {
    // Generic on purpose: an unexpected failure's own text can carry internals, and this
    // form is reachable before anyone has signed in (security review, 2026-12-12). The
    // curated login refusals above are unaffected — they are returned deliberately.
    console.error('[narrLogin] unexpected failure:', error);
    return Response.json({ ok: false, error: 'Something went wrong. Please try again.' }, { status: 200 });
  }
});