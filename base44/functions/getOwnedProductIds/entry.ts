import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { internalError } from '../../shared/internalError.ts';
import { verifyEmailFromToken } from '../../shared/wpToken.ts';
import { isSessionRevoked } from '../../shared/deviceAuth.ts';
import { purchaseGrantsAccess } from '../../shared/purchaseEnvironment.ts';

// Returns the set of Merchant-of-Record product IDs the calling customer has purchased.
//
// IMPORTANT: the caller is identified from the WordPress-issued token the client already
// holds (passed in the body), NOT Base44's own auth session. Real customers only ever log
// in through WordPress, so base44.auth.me() would return nothing for them — which is why
// this reads the token instead, exactly like syncLibrary. The email is lowercased on both
// sides so email casing can't silently block a paying customer.
export default async function(req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));
    const email = await verifyEmailFromToken(body.token, Deno.env.get('WC_SITE_URL'));
    if (!email) return Response.json({ productIds: [] });

    // Session-revocation gate (audit N5, 2026-09-23) — see isSessionRevoked in
    // shared/deviceAuth.ts. A session explicitly ended (forceLogoutAdmin / logout) must
    // revoke ownership reads for as long as the old WordPress token stays valid.
    if (await isSessionRevoked(base44.asServiceRole, email, body.token)) {
      return Response.json({ productIds: [] });
    }

    // Service role: read this caller's Purchase records (the client only receives product
    // IDs, never raw purchase records, so other buyers' data is never exposed). A revoked
    // purchase (refund/chargeback — see accessRevoker.ts) is kept in the table but no longer
    // counts as owned; records from before that field existed have no status and are
    // treated as active.
    const purchases = await base44.asServiceRole.entities.Purchase.filter({ buyer_email: email });
    const productIds = [...new Set(
      purchases.filter(purchaseGrantsAccess).map(p => p.creem_product_id).filter(Boolean)
    )];

    return Response.json({ productIds });
  } catch (error) {
    return internalError('getOwnedProductIds', error);
  }
}