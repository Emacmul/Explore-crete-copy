// Keyed hashing for device verification codes (Enda's request, 2026-12-13).
//
// Why this exists: every six-digit code was stored in the DeviceChallenge row exactly as it
// was emailed. Anyone able to read that table (an admin session, a support export, a
// misconfigured integration) could read a live code within its ten-minute life and use it
// together with the account's password. The code is now stored only as
//
//     hmac:v1:<HMAC-SHA256(key = DEVICE_CODE_HMAC_SECRET, message = email|device|code)>
//
// and compared in constant time. A plain hash would have been useless here: six digits is
// only a million possibilities, so anyone holding the stored value could reverse it
// instantly. The key lives only in the server-side secret, never in the database, so the
// stored value cannot be reversed without it.
//
// The message is bound to the account and the device as well as the code, so a stored value
// lifted from one row can never be replayed for a different account or device.
//
// Only the hashed form is ever written now. The one exception is a code that was already
// pending when this change went live: it is still held in plain text, and it is accepted only
// while it has not expired (verifyDeviceCode checks expiry before comparing), so that
// compatibility ends by itself within the ten-minute lifetime of a code. Nothing renews it,
// and the nightly clean-up removes spent rows within a day.

export const CODE_HASH_PREFIX = "hmac:v1:";

const encoder = new TextEncoder();

async function hmacHex(message: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Constant-time comparison: every character is compared and the result is folded together,
// so the time taken says nothing about how much of the value matched.
export function constantTimeEqual(a: string, b: string): boolean {
  const left = String(a ?? "");
  const right = String(b ?? "");
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    difference |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return difference === 0;
}

export function isHashedCode(stored: any): boolean {
  return typeof stored === "string" && stored.startsWith(CODE_HASH_PREFIX);
}

// The value that goes into DeviceChallenge.code — never the code itself.
export async function hashVerificationCode(
  code: string,
  email: string,
  deviceId: string,
  secret: string
): Promise<string> {
  // Fails closed: without the key nothing is stored at all, rather than the code in clear.
  if (!secret) throw new Error("DEVICE_CODE_HMAC_SECRET is not configured");
  const digest = await hmacHex(`${email}|${deviceId}|${String(code)}`, secret);
  return `${CODE_HASH_PREFIX}${digest}`;
}

// Does this entered code match what is stored for this account and device?
export async function matchesVerificationCode(
  stored: any,
  enteredCode: string,
  email: string,
  deviceId: string,
  secret: string
): Promise<boolean> {
  if (!stored) return false;
  if (!isHashedCode(stored)) {
    // A code issued before hashing existed. Reachable only while it is still unexpired
    // (the caller checks expiry first), so this path dies out within ten minutes.
    return constantTimeEqual(String(stored), String(enteredCode));
  }
  const expected = await hashVerificationCode(enteredCode, email, deviceId, secret);
  return constantTimeEqual(String(stored), expected);
}