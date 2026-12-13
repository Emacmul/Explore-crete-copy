import { createClientFromRequest } from "npm:@base44/sdk@0.8.40";
import { internalError } from '../../shared/internalError.ts';
import { secrets } from "base44:runtime";
import {
  DEVICE_LIMIT, MAX_ATTEMPTS, LOCKOUT_MIN,
  isoNow, isoPlusMinutes, findDevice, listDevicesForUser, upsertSession,
  deactivateOtherSessions, fetchWpToken,
} from "../../shared/deviceAuth.ts";
import { matchesVerificationCode } from "../../shared/deviceCodeHash.ts";

export default async function (req: Request): Promise<Response> {
  try {
    const body = await req.json();
    const { email: rawEmail, password, device_id, code, device_label } = body;

    if (!rawEmail || !password || !device_id || !code) {
      return Response.json({ error: "Email, password, device_id and code are required" }, { status: 400 });
    }

    // Normalize for OUR OWN device/session records only (audit re-check, 2026-09-09 —
    // finding U-01) — see loginWithDeviceCheck/entry.ts for the full reasoning. Must match
    // the normalization used there, since this function looks up the SAME challenge/device
    // records that function created. The password check below still gets the exact,
    // as-typed email, unchanged.
    const email = String(rawEmail).toLowerCase().trim();

    const base44 = createClientFromRequest(req);
    const svc = base44.asServiceRole;
    const siteUrl = secrets.get("WC_SITE_URL");
    // Same key loginWithDeviceCheck hashed the stored code with (see shared/deviceCodeHash.ts).
    const codeHashSecret = secrets.get("DEVICE_CODE_HMAC_SECRET");

    // Find the newest pending challenge for this email+device.
    const challenges = await svc.entities.DeviceChallenge.filter({ user_email: email, device_id, status: "pending" });
    const challenge = challenges.sort((a: any, b: any) =>
      new Date(b.created_date).getTime() - new Date(a.created_date).getTime()
    )[0];

    if (!challenge) {
      return Response.json({ error: "No active verification code for this device. Please start sign-in again." }, { status: 400 });
    }

    // Lockout check.
    if (challenge.locked_until && new Date(challenge.locked_until).getTime() > Date.now()) {
      return Response.json({ error: "Too many incorrect attempts. Please wait 15 minutes and try again." }, { status: 429 });
    }

    // Expiry check.
    if (new Date(challenge.expires_at).getTime() < Date.now()) {
      await svc.entities.DeviceChallenge.update(challenge.id, { status: "expired" });
      return Response.json({ error: "This code has expired. Please start sign-in again." }, { status: 410 });
    }

    // Code comparison — constant time, against the keyed hash that is now the only form
    // stored (see shared/deviceCodeHash.ts). A code that was already pending when hashing
    // went live is still held in clear text; it is accepted only while unexpired (checked
    // above), so that compatibility ends by itself within the code's ten-minute life.
    const codeMatches = await matchesVerificationCode(challenge.code, code, email, device_id, codeHashSecret);
    if (!codeMatches) {
      const nextAttempts = (challenge.attempts || 0) + 1;
      if (nextAttempts >= MAX_ATTEMPTS) {
        await svc.entities.DeviceChallenge.update(challenge.id, {
          attempts: nextAttempts,
          locked_until: isoPlusMinutes(LOCKOUT_MIN),
          status: "locked",
        });
        return Response.json({ error: "Too many incorrect attempts. Please wait 15 minutes and try again." }, { status: 429 });
      }
      await svc.entities.DeviceChallenge.update(challenge.id, { attempts: nextAttempts });
      const remaining = MAX_ATTEMPTS - nextAttempts;
      return Response.json(
        { error: `Incorrect code. ${remaining} attempt${remaining !== 1 ? "s" : ""} remaining.` },
        { status: 400 }
      );
    }

    // Code correct — re-validate credentials to mint a fresh token.
    let wpData;
    try {
      wpData = await fetchWpToken(rawEmail, password, siteUrl);
    } catch (err: any) {
      // Same reasoning as loginWithDeviceCheck: the WordPress endpoint's own error text is
      // internal and never reaches the sign-in form (security review, 2026-12-12).
      console.error('[verifyDeviceCode] WordPress token fetch failed:', err);
      return Response.json({ error: "Invalid email or password" }, { status: 401 });
    }
    // No concurrent-session re-check (per Enda, 2026-11-21): a device that has just proved
    // control of the account with the emailed code takes over — the session rows it still
    // holds on other devices are ended below. See loginWithDeviceCheck for the full reason
    // the old "already in use" refusal was removed.

    await svc.entities.DeviceChallenge.update(challenge.id, { status: "verified" });

    // Register the device, evicting the oldest if at/over the limit.
    const devices = await listDevicesForUser(svc, email);
    const existing = devices.find((d: any) => d.device_id === device_id);
    if (!existing) {
      if (devices.length >= DEVICE_LIMIT) {
        const oldest = devices[0];
        await svc.entities.Device.delete(oldest.id);
        const oldSessions = await svc.entities.ActiveSession.filter({ user_email: email, device_id: oldest.device_id });
        for (const s of oldSessions) {
          await svc.entities.ActiveSession.delete(s.id);
        }
      }
      await svc.entities.Device.create({
        user_email: email,
        device_id,
        device_label: device_label || null,
        first_seen: isoNow(),
        last_used: isoNow(),
      });
    } else {
      await svc.entities.Device.update(existing.id, { last_used: isoNow(), device_label: device_label || existing.device_label });
    }

    // Activate the session, stamped with this login's token generation, and end any
    // session rows this account still holds on OTHER devices (audit U2 — same reasoning
    // as loginWithDeviceCheck's known-device path; this flow is customer-only).
    await upsertSession(svc, email, device_id, wpData.token);
    await deactivateOtherSessions(svc, email, device_id);

    return Response.json({ status: "ok", token: wpData.token, user: wpData.user });
  } catch (error) {
    return internalError('verifyDeviceCode', error);
  }
}