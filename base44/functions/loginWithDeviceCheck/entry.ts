import { createClientFromRequest } from "npm:@base44/sdk@0.8.40";
import { internalError } from '../../shared/internalError.ts';
import { secrets } from "base44:runtime";
import {
  CODE_EXPIRY_MIN, generateSixDigitCode, isoPlusMinutes, isoNow,
  findDevice, upsertSession, deactivateOtherSessions,
  sendDeviceCodeEmail, fetchWpToken,
} from "../../shared/deviceAuth.ts";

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

    // 1. Validate credentials against the WordPress JWT endpoint.
    let wpData;
    try {
      wpData = await fetchWpToken(rawEmail, password, siteUrl);
    } catch (err: any) {
      // WordPress's own wording (and the missing-config message) is internal detail on a
      // page anyone can reach before signing in, so it stays in the server log and the
      // person only learns the credentials were refused (security review, 2026-12-12).
      console.error('[loginWithDeviceCheck] WordPress token fetch failed:', err);
      return Response.json({ error: "Invalid email or password" }, { status: 401 });
    }
    if (!wpData || !wpData.token) {
      return Response.json({ error: wpData?.error || "Invalid email or password" }, { status: 401 });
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
    // Expire any prior pending challenge for this email+device so only the newest is valid.
    const prior = await svc.entities.DeviceChallenge.filter({ user_email: email, device_id, status: "pending" });
    for (const p of prior) {
      await svc.entities.DeviceChallenge.update(p.id, { status: "expired" });
    }

    const code = generateSixDigitCode();
    const expiresAt = isoPlusMinutes(CODE_EXPIRY_MIN);
    await svc.entities.DeviceChallenge.create({
      user_email: email,
      device_id,
      code,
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
      return Response.json(
        { error: "We could not send the verification email right now. Please try again in a moment." },
        { status: 503 }
      );
    }

    return Response.json({ status: "challenge_required", expires_at: expiresAt });
  } catch (error) {
    return internalError('loginWithDeviceCheck', error);
  }
}