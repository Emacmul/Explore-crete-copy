// Which device verification-code records may be permanently deleted.
//
// Why this exists (Enda's request, 2026-12-13): every verification code ever emailed left a
// DeviceChallenge row behind. Rows were only ever relabelled — pending -> expired / verified
// / locked — and never removed, so they accumulated forever, each one still holding the
// customer's email address, their device id and the six-digit code itself in plain text.
//
// The rule is deliberately conservative and mirrors the throttle clean-up:
//  - a record is only a candidate once it is MORE than 24 hours old;
//  - a genuinely active code is never touched — one still pending and not yet expired (it
//    could still be entered), or one whose attempt lock is still in force (deleting that
//    would wipe the failed-attempt counter and hand a guesser a fresh budget);
//  - a row whose age can't be read is kept.
//
// Nothing else is affected: registered devices, sessions, customer accounts, purchases and
// tester grants live in their own tables and are never touched here.

import { PRUNE_IDLE_HOURS } from "./authThrottle.ts";

export const PRUNE_CHALLENGE_HOURS = PRUNE_IDLE_HOURS;

const HOUR_MS = 60 * 60 * 1000;

// created_date is stored without a zone suffix (e.g. "2026-11-22T07:57:09.335000") while
// expires_at/locked_until carry one, so a bare new Date() would read the first as local
// time and shift its age by the server's offset. Treat a missing zone as UTC.
function ms(value: any): number {
  if (!value) return 0;
  const s = String(value);
  const withZone = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s}Z`;
  const t = new Date(withZone).getTime();
  return Number.isFinite(t) ? t : 0;
}

// Could this code still be used, or is it still enforcing an attempt lock?
export function isActiveChallenge(row: any, now: number = Date.now()) {
  if (!row) return false;
  if (ms(row.locked_until) > now) return true;                          // lock still in force
  if (String(row.status || "") === "pending" && ms(row.expires_at) > now) return true; // still enterable
  return false;
}

export function isPrunableDeviceChallenge(row: any, now: number = Date.now()) {
  if (!row) return false;
  const created = ms(row.created_date) || ms(row.expires_at);
  if (!created) return false;                                           // unknown age: keep
  if (now - created <= PRUNE_CHALLENGE_HOURS * HOUR_MS) return false;    // not yet a full day old
  if (isActiveChallenge(row, now)) return false;                        // genuinely active: keep
  return true;
}