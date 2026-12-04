// Processor-agnostic access revocation after a refund or chargeback/dispute.
//
// Called by each Merchant-of-Record webhook receiver (Creem now, Paddle later) AFTER that
// receiver has verified the incoming webhook and parsed the refund/dispute event. Given
// the buyer and the disputed product, it revokes the right thing — because a chargeback
// means the money came back out, so whatever access that payment granted must come off too:
//
//  - if the disputed product is a one-time walk/tour product → mark the Purchase record(s)
//    for that buyer + product 'revoked' (not deleted — see U-05 note below), so
//    getOwnedProductIds/getWalkCatalog stop treating it as owned (walk access gone);
//  - otherwise (a membership product — no walk matches that product id) → mark the buyer's
//    membership(s) for this processor 'expired', so getMembershipStatus reports no current
//    membership.
//
// Routing by product id (rather than guessing from the event name) means a chargeback on a
// walk never touches someone's membership, and vice versa. Mirrors recordPurchase /
// recordMembership: the Creem- or Paddle-specific verification + parsing stays in the
// webhook; this is the one shared place that does the actual revocation.
import { recordPurchase } from './purchaseRecorder.ts';

export async function revokeAccess(base44, { buyerEmail, processor, productId }) {
  const email = (buyerEmail || '').toLowerCase().trim();
  if (!email) return { revoked: false, reason: 'missing_email' };
  if (!productId) return { revoked: false, reason: 'missing_product_id' };

  // Is the disputed product a walk/tour? Match by Walk.creem_product_id — the same field
  // recordPurchase uses to grant access.
  const walks = await base44.asServiceRole.entities.Walk.filter({ creem_product_id: productId });
  if (walks.length > 0) {
    const purchases = await base44.asServiceRole.entities.Purchase.filter({
      buyer_email: email,
      creem_product_id: productId,
    });
    // Marked 'revoked', never deleted (audit finding U-05, 2026-09-09 review): deleting the
    // row let a redelivered/retried checkout.completed webhook for the SAME transaction pass
    // recordPurchase's dedupe check (nothing left to match) and silently recreate access
    // after a legitimate refund. Keeping the row closes that gap, and recordPurchase already
    // knows how to re-activate a revoked row in place for the genuine "restore after a won
    // dispute" / "re-gift after a revoke" cases. Only touch rows not already revoked, so a
    // repeat delivery of this same refund/dispute event doesn't overwrite the original
    // revoked_at timestamp.
    const stillActive = purchases.filter((p) => p.status !== 'revoked');
    for (const p of stillActive) {
      await base44.asServiceRole.entities.Purchase.update(p.id, {
        status: 'revoked',
        revoked_at: new Date().toISOString(),
      });
    }
    return {
      revoked: true,
      target: 'purchase',
      count: purchases.length,
      // The STABLE family id (the master's own id), never a translation clone's id — so a
      // dispute record points at the tour, and restoring re-grants the right language.
      walk_id: walks[0] ? (walks[0].clone_of || walks[0].id) : null,
      language: walks[0] ? (walks[0].target_language || 'English') : null,
      transaction_id: purchases[0] ? purchases[0].transaction_id : null,
    };
  }

  // Not a walk product → it's the membership product. Revoke the buyer's membership(s) for
  // this processor. Setting status 'expired' is enough for getMembershipStatus to treat it
  // as no current access regardless of expires_at; `disputed: true` additionally blocks
  // recordMembership from letting an ordinary (non-admin) webhook event undo this — see
  // membershipRecorder.ts / audit finding U-06.
  const memberships = await base44.asServiceRole.entities.Membership.filter({
    buyer_email: email,
    processor,
  });
  for (const m of memberships) {
    await base44.asServiceRole.entities.Membership.update(m.id, { status: 'expired', disputed: true });
  }
  return {
    revoked: true,
    target: 'membership',
    count: memberships.length,
    subscription_id: memberships[0] ? memberships[0].subscription_id : null,
  };
}

// Restore access that revokeAccess took away — used when a chargeback dispute is later
// resolved in our favor. Creem sends no "dispute won" event, so today an admin triggers this
// from the Disputes panel once they see the win in the Creem dashboard; a future scheduled
// poll of Creem's API can call this same function automatically (so swapping to the polling
// option later needs no new restore path).
//
// Mirrors revokeAccess: membership → flip status back to 'active' (only if the paid period
// hasn't naturally ended while revoked); purchase → call recordPurchase with the SAME
// transaction id revokeAccess revoked, which re-activates that exact (now-revoked) row in
// place rather than creating a second one (see purchaseRecorder.ts). If no row is found at
// all — a dispute logged before the U-05 fix, back when revokeAccess still deleted the row
// outright — recordPurchase falls back to creating a fresh one, so old disputes still restore.
export async function restoreAccess(base44, { buyerEmail, processor, accessTarget, productId, transactionId, subscriptionId }) {
  const email = (buyerEmail || '').toLowerCase().trim();
  if (!email) return { restored: false, reason: 'missing_email' };

  if (accessTarget === 'membership') {
    const filter = subscriptionId
      ? { buyer_email: email, processor, subscription_id: subscriptionId }
      : { buyer_email: email, processor };
    const memberships = await base44.asServiceRole.entities.Membership.filter(filter);
    for (const m of memberships) {
      const stillValid = !m.expires_at || new Date(m.expires_at).getTime() > Date.now();
      if (m.status === 'expired' && stillValid) {
        // Clears the U-06 'disputed' guard too — this Super-Admin-gated restore is the one
        // path allowed to lift it, so ordinary webhooks resume working for this subscription.
        await base44.asServiceRole.entities.Membership.update(m.id, { status: 'active', disputed: false });
      }
    }
    return { restored: true, target: 'membership', count: memberships.length };
  }

  if (accessTarget === 'purchase') {
    // allowReactivate: true — this function is only ever reached from restoreDispute.ts,
    // which is already Super-Admin-gated, so it's trusted to bring a revoked row back.
    const res = await recordPurchase(base44, {
      buyerEmail: email,
      productId,
      processor,
      transactionId: transactionId || null,
      allowReactivate: true,
    });
    return { restored: res.recorded, target: 'purchase', reason: res.reason || null };
  }

  return { restored: false, reason: 'unknown_target' };
}