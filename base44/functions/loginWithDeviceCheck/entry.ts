import { createClientFromRequest } from "npm:@base44/sdk@0.8.40";
import { internalError } from '../../shared/internalError.ts';
import { secrets } from "base44:runtime";
import {
  CODE_EXPIRY_MIN, generateSixDigitCode, isoPlusMinutes, isoNow,
  findDevice, upsertSession, deactivateOtherSessions,
  sendDeviceCodeEmail, fetchWpToken,
} from "../../shared/deviceAuth.ts";
import {
  getClientIp, checkPasswordThrottle, recordPasswordFailure, clearPasswordFailures,
  checkSendThrottle, recordCodeSend, SEND_COOLDOWN_SEC,
} from "../../shared/authThrottle.ts";
import { hashVerificationCode } from "../../shared/deviceCodeHash.ts";

export default async function (req: Request): Promise<Response> {
  try {
    const body = await req.json();
    const { email: rawEmail, password, device_id, device_label } = body;

    if (!rawEmail || !password || !device_id) {
      return Response.json({ error: "Email, password and device_id are required" }, { status: 400 });
    }

    // Normalize for OUR OWN device/session records only (audit re-check, 2026-09-09 —
    // finding U-01). Matches the .toLowerCase().trim() convention already used everywhere
    // else in this app (purchaseRecorder.ts, membershipRecorder.ts, useOfflineWalks.jsx).
    // Without this, "Enda@x.com" and "enda@x.com" were treated as two different people for
    // the device limit and the one-session lock, so either could be sidestepped just by
    // varying how an email is capitalised between logins. The password check below still
    // gets the exact, as-typed email, unchanged, so this can't affect whether a correct
    // password is accepted.
    const email = String(rawEmail).toLowerCase().trim();

    const base44 = createClientFromRequest(req);
    const svc = base44.asServiceRole;
    const siteUrl = secrets.get("WC_SITE_URL");
    // Key for the device-code hash — a secret of its own, deliberately not the WordPress one
    // (security review, 2026-12-13). See shared/deviceCodeHash.ts.
    const codeHashSecret = secrets.get("DEVICE_CODE_HMAC_SECRET");

    // 0. Server-side throttle on repeated failed passwords (security review, 2026-12-13),
    // counted per account AND per IP address — see shared/authThrottle.ts. This runs BEFORE
    // WordPress is asked, so guessing is stopped here rather than at the site. Only failures
    // count, and every pause is temporary (15 minutes, and it is never extended by attempts
    // made while it is in force), so a correct password is never slowed down and no customer
    // can be locked out permanently.
    const clientIp = getClientIp(req);
    const pwGate = await checkPasswordThrottle(svc, email, clientIp);
    if (pwGate.blocked) {
      const waitMin = Math.max(1, Math.ceil(pwGate.retryAfterSeconds / 60));
      return Response.json(
        {
          error: `Too many failed sign-in attempts. Please try again in about ${waitMin} minute${waitMin === 1 ? '' : 's'}.`,
          retry_after_seconds: pwGate.retryAfterSeconds,
        },
        { status: 429 }
      );
    }

    // A throttle write must never mask the real answer to the caller.
    const recordFailureSafely = async () => {
      try {
        await recordPasswordFailure(svc, email, clientIp);
      } catch (e) {
        console.error('[loginWithDeviceCheck] could not record the failed attempt:', e);
      }
    };

    // 1. Validate credentials against the WordPress JWT endpoint.
    let wpData;
    try {
      wpData = await fetchWpToken(rawEmail, password, siteUrl);
    } catch (err: any) {
      // WordPress's own wording (and the missing-config message) is internal detail on a
      // page anyone can reach before signing in, so it stays in the server log and the
      // person only learns the credentials were refused (security review, 2026-12-12).
      console.error('[loginWithDeviceCheck] WordPress token fetch failed:', err);
      await recordFailureSafely();
      return Response.json({ error: "Invalid email or password" }, { status: 401 });
    }
    if (!wpData || !wpData.token) {
      await recordFailureSafely();
      return Response.json({ error: wpData?.error || "Invalid email or password" }, { status: 401 });
    }

    // Correct password: clear this account's failure counter straight away, so an earlier
    // typo never counts against a genuine sign-in later.
    try {
      await clearPasswordFailures(svc, email);
    } catch (e) {
      console.error('[loginWithDeviceCheck] could not clear the failure counter:', e);
    }

    // Staff bypass: admins, super admins and narrators always work from desktop/laptop and
    // are exempt from the device challenge and concurrent-session lock. super_admin was
    // originally omitted (audit N4, 2026-09-23), which put Super Admins under the customer
    // device restrictions — same backend role family as narrLogin's staff roles, so the
    // exemption deliberately matches it.
    const staffRecords = await svc.entities.AppUser.filter({ email });
    if (staffRecords.length > 0 && (staffRecords[0].role === "admin" || staffRecords[0].role === "super_admin" || staffRecords[0].role === "narrator")) {
      const existing = await findDevice(svc, email, device_id);
      if (existing) {
        await svc.entities.Device.update(existing.id, { last_used: isoNow(), device_label: device_label || existing.device_label });
      } else {
        await svc.entities.Device.create({ user_email: email, device_id, device_label: device_label || "Admin device", first_seen: isoNow(), last_used: isoNow() });
      }
      await upsertSession(svc, email, device_id, wpData.token);
      // Login log (2026-10-15): record every staff front-end login (who, when, which
      // device) — see Admin Panel → Login Log. Best-effort: a logging failure must
      // never block a real login.
      try {
        await svc.entities.LoginLog.create({
          user_email: email,
          role: staffRecords[0].role,
          login_type: "front_end",
          device_id,
          device_label: device_label || null,
          login_at: new Date().toISOString(),
        });
      } catch { /* best-effort audit log */ }
      return Response.json({ status: "ok", token: wpData.token, user: wpData.user });
    }

    // 2. No concurrent-session lock (per Enda, 2026-11-21). Signing in on a device always
    // works: whatever session the account still holds elsewhere is simply ended by the
    // login below (deactivateOtherSessions), so a new device takes over instead of being
    // refused. This replaced a hard 409 "already in use" refusal that could deadlock an
    // account: clearing site data gave the same phone a new device id, and the ghost row
    // left on the old id then blocked every sign-in with no way out but waiting or an admin.

    // 3. Known device? -> complete login immediately.
    const known = await findDevice(svc, email, device_id);
    if (known) {
      await svc.entities.Device.update(known.id, { last_used: isoNow(), device_label: device_label || known.device_label });
      await upsertSession(svc, email, device_id, wpData.token);
      // End any session rows this account still holds on OTHER devices (audit U2): a stale
      // row left active on another device kept that device's older token passing the
      // session-revocation check even after this newer login took over the account.
      await deactivateOtherSessions(svc, email, device_id);
      return Response.json({ status: "ok", token: wpData.token, user: wpData.user });
    }

    // 4. Unknown device -> issue a one-time code and email it via WordPress.
    const prior = await svc.entities.DeviceChallenge.filter({ user_email: email, device_id, status: "pending" });
    // A code that has not expired yet is still the valid code for this device.
    const stillValid = prior.find((p: any) => new Date(p.expires_at).getTime() > Date.now());

    // 60-second cooldown between verification emails, plus an hourly cap, per account and
    // per IP address (security review, 2026-12-13) — see shared/authThrottle.ts.
    const sendGate = await checkSendThrottle(svc, email, clientIp);
    if (!sendGate.allowed) {
      // Asking again too soon must NEVER invalidate the code already sent: nothing is
      // expired or replaced here, and the person simply enters the code they already have.
      if (stillValid) {
        // `reason` tells the sign-in screen which of the two limits it hit, so it can show
        // the right message with the server's own remaining time (display only — the
        // decision above is unchanged).
        return Response.json({
          status: "challenge_required",
          expires_at: stillValid.expires_at,
          already_sent: true,
          reason: sendGate.reason,
          retry_after_seconds: sendGate.retryAfterSeconds,
        });
      }
      const waitMin = Math.max(1, Math.ceil(sendGate.retryAfterSeconds / 60));
      return Response.json(
        {
          error: sendGate.reason === "hourly_cap"
            ? `Too many verification codes have been requested for this account. Please try again in about ${waitMin} minute${waitMin === 1 ? '' : 's'}.`
            : `A verification code was just sent. Please wait ${sendGate.retryAfterSeconds} seconds before asking for another.`,
          reason: sendGate.reason,
          retry_after_seconds: sendGate.retryAfterSeconds,
        },
        { status: 429 }
      );
    }

    // Expire any prior pending challenge for this email+device so only the newest is valid.
    for (const p of prior) {
      await svc.entities.DeviceChallenge.update(p.id, { status: "expired" });
    }

    const code = generateSixDigitCode();
    const expiresAt = isoPlusMinutes(CODE_EXPIRY_MIN);
    // Only the keyed hash is stored — the plain code exists only long enough to be emailed
    // and is never written to the database or to a log (see shared/deviceCodeHash.ts).
    const challenge = await svc.entities.DeviceChallenge.create({
      user_email: email,
      device_id,
      code: await hashVerificationCode(code, email, device_id, codeHashSecret),
      expires_at: expiresAt,
      attempts: 0,
      status: "pending",
    });

    let sent = false;
    try {
      sent = await sendDeviceCodeEmail(email, code, siteUrl, secrets.get("MC_DEVICE_CODE_SECRET"));
    } catch (e) {
      sent = false;
    }

    if (!sent) {
      // A code nobody received must not stay pending: the next attempt would otherwise be
      // treated as "a valid code is already out" and refuse to send a real one.
      try {
        await svc.entities.DeviceChallenge.update(challenge.id, { status: "expired" });
      } catch (e) {
        console.error('[loginWithDeviceCheck] could not expire the unsent challenge:', e);
      }
      return Response.json(
        { error: "We could not send the verification email right now. Please try again in a moment." },
        { status: 503 }
      );
    }

    // Only a send that really happened starts the cooldown and counts toward the hourly cap.
    try {
      await recordCodeSend(svc, email, clientIp);
    } catch (e) {
      console.error('[loginWithDeviceCheck] could not record the code send:', e);
    }

    // retry_after_seconds here is the cooldown that has just started, so the sign-in screen
    // can count the resend button down with the real server value rather than a guess.
    return Response.json({
      status: "challenge_required",
      expires_at: expiresAt,
      retry_after_seconds: SEND_COOLDOWN_SEC,
    });
  } catch (error) {
    return internalError('loginWithDeviceCheck', error);
  }
}