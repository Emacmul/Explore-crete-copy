// Environment separation for Merchant-of-Record entitlements (Creem now, Paddle later).
//
// Creem's test environment is completely separate from production and the two never share
// webhook endpoints or signing secrets. On top of that, every Creem object carries a `mode`
// field — the SDK's EnvironmentMode, "test" | "prod" | "sandbox"
// (creem-sdk docs/models/components/environmentmode.md, checked 2026-12-03). PRODUCTION IS
// "prod", not "live": the public webhook docs' older samples still show "local", so only an
// exact "prod" is ever treated as production here.
//
// PRODUCTION RULE (2026-12-04): an event is processed only when BOTH hold —
//   1. its signature verifies against CREEM_LIVE_WEBHOOK_SECRET (the live endpoint's own
//      secret), and
//   2. `mode` on the event's MAIN object is exactly "prod".
//
// The mode is read from the main object ONLY. There is deliberately no fallback to nested
// objects (order / product / checkout / subscription / transaction / customer): a delivery
// whose main object carries no mode is NOT production, even if some nested object says
// "prod". Test deliveries write nothing at all to production — no purchases, refunds,
// disputes or memberships — so nothing a test event carries can grant or revoke live access.
//
// Every Purchase then records which environment wrote it, and only a live purchase (or a
// row written before the field existed — including manual admin gifts) counts as owned.

export const CREEM_PRODUCTION_MODE = 'prod';

// The event's MAIN object. Creem's envelope is { eventType, object: {...}, ... }.
export function mainObjectOf(event: any) {
  return event?.object || event?.data || {};
}

// `mode` from the MAIN object only — no nested fallback. Returns null when absent.
export function resolveMainObjectMode(event: any): string | null {
  const mode = mainObjectOf(event)?.mode;
  if (typeof mode !== 'string') return null;
  const trimmed = mode.trim().toLowerCase();
  return trimmed || null;
}

export function isProductionMode(mode: any): boolean {
  return mode === CREEM_PRODUCTION_MODE;
}

// Does this Purchase record grant live access? A revoked purchase (refund/chargeback — see
// accessRevoker.ts) never does, and neither does one recorded in the test environment. Rows
// written before the environment field existed have no value and are live, so historic
// purchases and manual admin gifts keep working untouched.
export function purchaseGrantsAccess(purchase: any): boolean {
  if (!purchase) return false;
  if (purchase.status === 'revoked') return false;
  if (purchase.environment === 'test') return false;
  return true;
}