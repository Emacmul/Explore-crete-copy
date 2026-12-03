// Environment separation for Merchant-of-Record entitlements (Creem now, Paddle later).
//
// Creem's test environment is completely separate from production and the two never share
// webhook endpoints or signing secrets. On top of that, every Creem object carries a `mode`
// field — the SDK's EnvironmentMode, "test" | "prod" | "sandbox"
// (creem-sdk docs/models/components/environmentmode.md, checked 2026-12-03). PRODUCTION IS
// "prod", not "live": the public webhook docs' older samples still show "local", so only an
// exact "prod" is ever treated as production here.
//
// Two independent gates therefore protect live ownership:
//   1. creemWebhook verifies the signature against the LIVE endpoint's own secret, so a
//      test delivery (signed with the test endpoint's secret) never gets past it.
//   2. anything arriving on the live secret must also report mode "prod".
//
// Every Purchase then records which environment wrote it, and only a live purchase (or a
// row written before the field existed — including manual admin gifts) counts as owned.

export const CREEM_PRODUCTION_MODE = 'prod';

// The environment a Creem event belongs to, read off its payload. CheckoutEntity, Refund
// and Dispute all carry `mode` on the object itself, and on their nested order / product /
// checkout / subscription / transaction / customer — the first one present wins. Returns
// null when the payload carries no mode at all.
export function resolveCreemMode(event) {
  const payload = event?.object || event?.data || event || {};
  const candidates = [
    payload.mode,
    payload.order?.mode,
    payload.product?.mode,
    payload.checkout?.mode,
    payload.subscription?.mode,
    payload.transaction?.mode,
    payload.customer?.mode,
    event?.mode,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim().toLowerCase();
  }
  return null;
}

export function isProductionMode(mode) {
  return mode === CREEM_PRODUCTION_MODE;
}

// Does this Purchase record grant live access? A revoked purchase (refund/chargeback — see
// accessRevoker.ts) never does, and neither does one recorded in the test environment. Rows
// written before the environment field existed have no value and are live, so historic
// purchases and manual admin gifts keep working untouched.
export function purchaseGrantsAccess(purchase) {
  if (!purchase) return false;
  if (purchase.status === 'revoked') return false;
  if (purchase.environment === 'test') return false;
  return true;
}