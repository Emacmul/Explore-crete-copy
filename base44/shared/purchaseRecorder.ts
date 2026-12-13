// Processor-agnostic ownership recording.
//
// This is the ONE place that records "this person now owns this walk". It is called by
// each Merchant-of-Record webhook receiver (Creem now, Paddle later) AFTER that receiver
// has verified the incoming webhook is genuinely from its processor and extracted the
// buyer + product. Adding a new processor later is therefore just a second webhook
// receiver (with its own signature verification) feeding into this same function —
// not new ownership logic.
//
// PER-LANGUAGE PRODUCTS (2026-12-04): every narration language of a tour is its own
// product, stored on the tour record that carries that narration (the English master for
// English, the translation clone for its own language). So the record resolved from the
// product id tells us BOTH the tour family and the language bought:
//   - walk_id  = the STABLE family id (the master's id) — never a clone's own id, so
//                library/entitlement code keys on something that survives republishing;
//   - language = that record's narration language, so a refund can revoke exactly the
//                language it applies to and nothing else.
// A product id that matches no tour yet is still recorded (walk_id/language null), so
// support can see the payment and access starts working the moment the product id is
// attached to a tour.
//
// Idempotent: processors (Creem included) can redeliver the same webhook, so we dedupe
// by (processor, transaction_id); if a transaction id isn't available we fall back to
// (buyer_email + product_id) so a repeat still can't create a second record for the
// same person + product.
//
// A dedupe match that is currently REVOKED (see accessRevoker.ts / Purchase.jsonc, audit
// finding U-05) needs different handling depending on WHO is calling:
//
//  - the raw payment webhook (checkout.completed) must NEVER bring a revoked purchase back
//    on its own — a redelivered/retried webhook for a transaction that was already refunded
//    or charged back must stay blocked, full stop. That is the entire point of the U-05 fix.
//  - an explicit, already-authenticated admin action — restoring access after a won dispute,
//    or gifting a walk again after an earlier refund — is allowed to reactivate that exact
//    row in place (rather than piling up a second record for the same person + product).
//
// The `allowReactivate` flag is how a caller opts into the second behavior. It defaults to
// false, so a plain call (the webhook path) can never do it by accident; only
// accessRevoker.ts's restoreAccess() and grantWalk's re-gift path pass it explicitly, and
// both of those are Super-Admin-gated before they ever reach here. A genuine new purchase —
// a different transaction id — is unaffected either way and always creates its own fresh
// record.

import { loadProductRegister, resolveRegisteredProduct } from './productRegister.ts';

export async function recordPurchase(base44, { buyerEmail, productId, processor, transactionId, environment = 'live', allowReactivate = false }) {
  const email = (buyerEmail || '').toLowerCase().trim();
  if (!email || !productId) {
    return { recorded: false, reason: 'missing_email_or_product' };
  }

  // Idempotency check — has this exact purchase already been recorded?
  const dedupeFilter = transactionId
    ? { processor, transaction_id: transactionId }
    : { processor, buyer_email: email, creem_product_id: productId };

  const existing = await base44.asServiceRole.entities.Purchase.filter(dedupeFilter);
  // Only a record from the SAME environment can be the same purchase: a sandbox checkout
  // that reused a transaction id must never look like (or reactivate) a live record.
  const sameEnvironment = existing.filter((p) => (p.environment === 'test') === (environment === 'test'));
  const activeExisting = sameEnvironment.find((p) => p.status !== 'revoked');
  if (activeExisting) {
    return { recorded: false, reason: 'duplicate', purchase_id: activeExisting.id };
  }

  const revokedExisting = sameEnvironment.find((p) => p.status === 'revoked');
  if (revokedExisting) {
    if (!allowReactivate) {
      // Blocked, not reactivated — see the header comment above. This is the fix: an
      // ordinary (non-admin) call can find a revoked row here and must leave it revoked.
      return { recorded: false, reason: 'revoked', purchase_id: revokedExisting.id };
    }
    await base44.asServiceRole.entities.Purchase.update(revokedExisting.id, {
      status: 'active',
      revoked_at: null,
      purchased_at: new Date().toISOString(),
    });
    return { recorded: true, walk_id: revokedExisting.walk_id || null, language: revokedExisting.language || null, reactivated: true };
  }

  // Resolve which tour record this product belongs to — matched by creem_product_id (not a
  // loose text match on the code). That record is the master for English, or the
  // translation clone for any other language, so it also tells us the language bought.
  const walks = await base44.asServiceRole.entities.Walk.filter({ creem_product_id: productId });
  const walk = walks[0];
  let familyId = walk ? (walk.clone_of || walk.id) : null;
  let language = walk ? (walk.target_language || 'English') : null;

  // A product no tour carries any more — replaced, removed, or its tour deleted — still
  // belongs to the family and language it was registered for (shared/productRegister.ts).
  // Resolving through the register means a payment through an OLD checkout link still
  // records exactly what was bought, instead of a row with no owner that would grant
  // nothing. Environment-strict: a live payment only ever resolves a live association.
  if (!walk) {
    const registered = resolveRegisteredProduct(await loadProductRegister(base44), productId, environment);
    if (registered) {
      familyId = registered.family_id;
      language = registered.language;
    }
  }

  await base44.asServiceRole.entities.Purchase.create({
    buyer_email: email,
    creem_product_id: productId,
    walk_id: familyId,
    language,
    walk_name: walk ? walk.name : null,
    processor,
    environment,
    transaction_id: transactionId || null,
    purchased_at: new Date().toISOString(),
  });

  return { recorded: true, walk_id: familyId, language };
}