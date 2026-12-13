// Cryptographic fingerprint of the safety wording stored on a safety acknowledgement
// (SafetyConfirmation.safety_notes_fingerprint).
//
// Why a hash as well as the text: the text itself is the evidence of what the customer
// read, but a text field can be altered by any later write to the record without leaving a
// trace. The fingerprint makes that detectable — recomputing it over safety_notes_snapshot
// and comparing tells an auditor whether the stored wording is still byte-for-byte the
// wording that was recorded at confirmation time.
//
// SHA-256, hex, prefixed with the algorithm so a future change of algorithm is visible in
// the record rather than silent. Computed SERVER-SIDE only: the wording the fingerprint
// covers is always resolved by the function from the published version (or the tour record
// for a legacy tour), never taken from the request, so a hand-crafted call cannot produce a
// fingerprint that "proves" wording the customer was never shown.
export async function safetyFingerprint(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `sha256:${hex}`;
}