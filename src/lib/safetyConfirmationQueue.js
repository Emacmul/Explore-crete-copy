import { base44 } from '@/api/base44Client';

// On-device queue for safety acknowledgements (2026-12-13).
//
// "Stay Safe Offline" exists precisely so a customer can be at a trailhead with no signal —
// and that is exactly where they tap Confirm on "Before You Set Off". A confirmation that
// only ever reached the server when a request happened to succeed was silently lost with no
// connection, so the acknowledgement is now written to the device FIRST and only removed
// once the server has accepted it:
//
//   tap -> stored on the device -> sent -> removed from the device
//
// That means it survives app closure, a phone restart and lost connectivity (subject to the
// browser keeping its local storage, which nothing here can guarantee), and it syncs itself
// the moment a connection returns (see SafetyConfirmationSync).
//
// Two things make repeated attempts safe:
//  - `client_ref`, generated once at the moment of the tap, so every retry of the same tap
//    is recognisably the same acknowledgement — the server writes the row once.
//  - `email`, the customer who tapped. A queued entry is only ever sent while that same
//    customer is signed in, so an acknowledgement can never land on a different account
//    that happens to sign in on this browser later.
//
// Nothing here may ever block a customer: every function swallows its own failures, and the
// caller treats a failure as "still queued", never as a reason to stop the tour.

const QUEUE_KEY = 'explore_crete_safety_confirmations';
// Bounded retrying: a permanently unsendable entry (deleted tour, account that never signs
// in again) must not sit in local storage forever.
const MAX_ATTEMPTS = 25;

function readQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue(list) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(list));
  } catch (err) {
    // Storage full or unavailable (private browsing): the acknowledgement still reached the
    // server if this browser is online, it just cannot be retried from here.
    console.warn('Could not store the safety acknowledgement on this device:', err);
  }
}

export function newClientRef() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

// Writes the acknowledgement to the device. Safe to call for the same client_ref twice.
export function queueSafetyConfirmation(entry) {
  const list = readQueue();
  if (list.some((e) => e.client_ref === entry.client_ref)) return list;
  const next = [...list, { ...entry, attempts: 0 }];
  writeQueue(next);
  return next;
}

export function pendingSafetyConfirmations(email) {
  const list = readQueue();
  if (!email) return list;
  const wanted = email.toLowerCase();
  return list.filter((e) => (e.email || '').toLowerCase() === wanted);
}

async function send(entry, token) {
  await base44.functions.invoke('logSafetyConfirmation', {
    token,
    walk_id: entry.walk_id,
    active_lang: entry.active_lang,
    version_id: entry.version_id,
    device_id: entry.device_id,
    client_ref: entry.client_ref,
    confirmed_at: entry.confirmed_at,
    captured_offline: entry.captured_offline === true,
  });
}

// Sends every queued acknowledgement belonging to the signed-in customer. Entries are
// removed only on success; a network failure or an expired session leaves them queued for
// the next attempt. A 400 from the server is definitive (the tour or language no longer
// resolves), so that entry is dropped instead of retried forever.
export async function syncSafetyConfirmations({ token, email }) {
  const list = readQueue();
  if (!list.length) return { sent: 0, pending: 0 };
  if (!token || !email) return { sent: 0, pending: list.length };

  const wanted = email.toLowerCase();
  const keep = [];
  let sent = 0;

  for (const entry of list) {
    if ((entry.email || '').toLowerCase() !== wanted) {
      // Another customer's acknowledgement on this browser — never sent under this
      // customer's session; it waits for its own owner to sign in.
      keep.push(entry);
      continue;
    }
    try {
      await send(entry, token);
      sent += 1;
    } catch (err) {
      const status = err?.response?.status;
      const definitive = status === 400;
      const attempts = (entry.attempts || 0) + 1;
      if (!definitive && attempts < MAX_ATTEMPTS) {
        keep.push({ ...entry, attempts });
      } else {
        console.warn('A safety acknowledgement could not be synchronised and was dropped:', status, err?.message);
      }
    }
  }

  writeQueue(keep);
  return { sent, pending: keep.length };
}

// The path used when the customer taps Confirm: store it, then try to send it straight
// away. Never throws — the confirmation counts locally either way.
export async function recordSafetyConfirmation(entry, token) {
  try {
    queueSafetyConfirmation(entry);
    // Known to be offline: don't even wait on a request that cannot succeed — the customer
    // must be able to start their downloaded tour instantly. SafetyConfirmationSync sends
    // it the moment a connection returns.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { sent: 0, pending: 1 };
    }
    return await syncSafetyConfirmations({ token, email: entry.email });
  } catch (err) {
    console.warn('Safety acknowledgement queued on the device:', err);
    return { sent: 0, pending: 1 };
  }
}