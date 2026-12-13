// Server-side throttles for the front-end sign-in flow (loginWithDeviceCheck).
//
// Why this exists (security review, 2026-12-13): the device login validated every password
// against WordPress but never limited how many times anyone could try. That made it an
// unlimited password-guessing surface, and it also allowed an account to be flooded with
// verification emails. Both are limited here, server-side, per account AND per IP address.
//
// Design rules, deliberately:
//  - Every limit is TEMPORARY. A lock is a fixed number of minutes and is never extended by
//    attempts made while it is in force, so nobody can be locked out permanently, and an
//    attacker hammering the form cannot hold a real customer out indefinitely.
//  - A successful sign-in clears that account's failure counter immediately.
//  - Limits are counted on FAILURES only: correct passwords are never slowed down.
//  - The per-IP failure threshold is much higher than the per-account one, because one IP
//    is often shared (a home, an office, a mobile carrier's gateway) and must not become a
//    way to lock out innocent people.
//  - Nothing is stored about the password itself, only counts and timestamps.

// ---- Tunables ----
export const PW_WINDOW_MIN = 15;            // failures are counted within this rolling window
export const PW_ACCOUNT_MAX_FAILURES = 5;   // failed passwords for one account before a pause
export const PW_IP_MAX_FAILURES = 25;       // failed passwords from one IP address before a pause
export const PW_LOCK_MIN = 15;              // how long that pause lasts (always temporary)
export const SEND_COOLDOWN_SEC = 60;        // minimum gap between verification emails
export const SEND_ACCOUNT_PER_HOUR = 5;     // verification emails per account per hour
export const SEND_IP_PER_HOUR = 20;         // verification emails per IP address per hour

const HOUR_MS = 60 * 60 * 1000;
const WINDOW_MS = PW_WINDOW_MIN * 60 * 1000;
const EPOCH = "1970-01-01T00:00:00.000Z";

function ms(value: any): number {
  if (!value) return 0;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

function iso(t: number): string {
  return new Date(t).toISOString();
}

// ---- Pure decision helpers (no storage, so they can be reasoned about and tested) ----

// Is this bucket currently paused?
export function evaluatePasswordGate(row: any, now: number = Date.now()) {
  const lockedUntil = ms(row?.locked_until);
  if (lockedUntil > now) {
    return { blocked: true, retryAfterSeconds: Math.ceil((lockedUntil - now) / 1000) };
  }
  return { blocked: false, retryAfterSeconds: 0 };
}

// The row update for one more failed password attempt.
export function applyPasswordFailure(row: any, maxFailures: number, now: number = Date.now()) {
  const windowStart = ms(row?.window_start);
  const inWindow = windowStart > 0 && now - windowStart < WINDOW_MS;
  const count = (inWindow ? Number(row?.fail_count || 0) : 0) + 1;
  const patch: any = {
    fail_count: count,
    window_start: inWindow ? row.window_start : iso(now),
  };
  if (count >= maxFailures) patch.locked_until = iso(now + PW_LOCK_MIN * 60 * 1000);
  return patch;
}

// The row update that clears a bucket after a successful sign-in.
export function clearedPasswordBucket() {
  return { fail_count: 0, window_start: EPOCH, locked_until: EPOCH };
}

// 60-second cooldown between verification emails.
export function evaluateSendCooldown(row: any, now: number = Date.now()) {
  const last = ms(row?.last_send_at);
  if (last > 0 && now - last < SEND_COOLDOWN_SEC * 1000) {
    return {
      allowed: false,
      reason: "cooldown" as const,
      retryAfterSeconds: Math.ceil((SEND_COOLDOWN_SEC * 1000 - (now - last)) / 1000),
    };
  }
  return { allowed: true, reason: null, retryAfterSeconds: 0 };
}

// Hourly cap on verification emails.
export function evaluateSendCap(row: any, perHour: number, now: number = Date.now()) {
  const windowStart = ms(row?.send_window_start);
  if (windowStart > 0 && now - windowStart < HOUR_MS && Number(row?.send_count || 0) >= perHour) {
    return {
      allowed: false,
      reason: "hourly_cap" as const,
      retryAfterSeconds: Math.ceil((windowStart + HOUR_MS - now) / 1000),
    };
  }
  return { allowed: true, reason: null, retryAfterSeconds: 0 };
}

// The row update for one verification email actually sent.
export function applyCodeSend(row: any, now: number = Date.now()) {
  const windowStart = ms(row?.send_window_start);
  const inWindow = windowStart > 0 && now - windowStart < HOUR_MS;
  return {
    last_send_at: iso(now),
    send_window_start: inWindow ? row.send_window_start : iso(now),
    send_count: (inWindow ? Number(row?.send_count || 0) : 0) + 1,
  };
}

// ---- Storage helpers (service-role client) ----

export async function getThrottleBucket(svc: any, key: string) {
  const rows = await svc.entities.AuthThrottle.filter({ key });
  return rows[0] || null;
}

async function writeBucket(svc: any, key: string, patch: any) {
  const row = await getThrottleBucket(svc, key);
  if (row) return svc.entities.AuthThrottle.update(row.id, patch);
  return svc.entities.AuthThrottle.create({ key, ...patch });
}

async function bumpFailures(svc: any, key: string, maxFailures: number, now: number) {
  const row = await getThrottleBucket(svc, key);
  await writeBucket(svc, key, applyPasswordFailure(row, maxFailures, now));
}

async function bumpSend(svc: any, key: string, now: number) {
  const row = await getThrottleBucket(svc, key);
  await writeBucket(svc, key, applyCodeSend(row, now));
}

// ---- Caller IP ----
// Best-effort: the platform proxy supplies x-forwarded-for. When no usable address is
// present the IP buckets are simply skipped (null) rather than all sharing one bucket,
// which would let one busy proxy lock out everybody.
export function getClientIp(req: any): string | null {
  try {
    const headers = req?.headers;
    const raw =
      headers?.get?.("x-forwarded-for") ||
      headers?.get?.("cf-connecting-ip") ||
      headers?.get?.("x-real-ip") ||
      headers?.get?.("x-client-ip") ||
      null;
    if (!raw) return null;
    const first = String(raw).split(",")[0].trim();
    return /^[0-9a-fA-F:.]{3,45}$/.test(first) ? first : null;
  } catch {
    return null;
  }
}

// ---- Password attempts ----

export async function checkPasswordThrottle(svc: any, email: string, ip: string | null) {
  const now = Date.now();
  const keys: Array<{ key: string }> = [{ key: `pw:acct:${email}` }];
  if (ip) keys.push({ key: `pw:ip:${ip}` });
  let retryAfterSeconds = 0;
  for (const { key } of keys) {
    const gate = evaluatePasswordGate(await getThrottleBucket(svc, key), now);
    if (gate.blocked) retryAfterSeconds = Math.max(retryAfterSeconds, gate.retryAfterSeconds);
  }
  return { blocked: retryAfterSeconds > 0, retryAfterSeconds };
}

export async function recordPasswordFailure(svc: any, email: string, ip: string | null) {
  const now = Date.now();
  await bumpFailures(svc, `pw:acct:${email}`, PW_ACCOUNT_MAX_FAILURES, now);
  if (ip) await bumpFailures(svc, `pw:ip:${ip}`, PW_IP_MAX_FAILURES, now);
}

// Account bucket only: an IP bucket is shared with other people, so someone else's
// successful sign-in must not wipe the record of failures coming from that address.
export async function clearPasswordFailures(svc: any, email: string) {
  const row = await getThrottleBucket(svc, `pw:acct:${email}`);
  if (!row) return;
  if (Number(row.fail_count || 0) > 0 || ms(row.locked_until) > 0) {
    await svc.entities.AuthThrottle.update(row.id, clearedPasswordBucket());
  }
}

// ---- Verification emails ----

export async function checkSendThrottle(svc: any, email: string, ip: string | null) {
  const now = Date.now();
  const accountRow = await getThrottleBucket(svc, `send:acct:${email}`);
  const cooldown = evaluateSendCooldown(accountRow, now);
  if (!cooldown.allowed) return cooldown;
  const cap = evaluateSendCap(accountRow, SEND_ACCOUNT_PER_HOUR, now);
  if (!cap.allowed) return cap;
  if (ip) {
    const ipCap = evaluateSendCap(await getThrottleBucket(svc, `send:ip:${ip}`), SEND_IP_PER_HOUR, now);
    if (!ipCap.allowed) return ipCap;
  }
  return { allowed: true, reason: null, retryAfterSeconds: 0 };
}

// Only ever called once the email really went out — a refused or failed send must not
// start a cooldown that would block the person's next, legitimate attempt.
export async function recordCodeSend(svc: any, email: string, ip: string | null) {
  const now = Date.now();
  await bumpSend(svc, `send:acct:${email}`, now);
  if (ip) await bumpSend(svc, `send:ip:${ip}`, now);
}

// ---- Pruning (daily clean-up, see functions/pruneAuthThrottle) ----

export const PRUNE_IDLE_HOURS = 24;   // a bucket untouched this long is safe to remove

// May this bucket be deleted? Only when it is doing nothing at all: untouched for a full
// day AND enforcing nothing right now. Each restriction is checked explicitly rather than
// trusting the idle period alone, so changing a window length later can never turn this
// into a way to wipe a pause that is still in force.
export function isPrunableBucket(row: any, now: number = Date.now()) {
  const touched = ms(row?.updated_date) || ms(row?.created_date);
  if (!touched) return false;                                             // unknown age: keep
  if (now - touched <= PRUNE_IDLE_HOURS * HOUR_MS) return false;           // not yet a full day idle
  if (ms(row?.locked_until) > now) return false;                          // password pause in force
  const failWindow = ms(row?.window_start);
  if (failWindow > 0 && now - failWindow < WINDOW_MS && Number(row?.fail_count || 0) > 0) return false;
  const lastSend = ms(row?.last_send_at);
  if (lastSend > 0 && now - lastSend < SEND_COOLDOWN_SEC * 1000) return false;  // email cooldown running
  const sendWindow = ms(row?.send_window_start);
  if (sendWindow > 0 && now - sendWindow < HOUR_MS && Number(row?.send_count || 0) > 0) return false;
  return true;
}