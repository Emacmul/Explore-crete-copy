import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { internalError } from '../../shared/internalError.ts';
import { recordPurchase } from '../../shared/purchaseRecorder.ts';
import { recordMembership } from '../../shared/membershipRecorder.ts';
import { revokeAccess } from '../../shared/accessRevoker.ts';
import { resolveMainObjectMode, isProductionMode } from '../../shared/purchaseEnvironment.ts';
import { maybeGrantTourReward } from '../../shared/tourReward.ts';

// Creem webhook receiver (sandbox for now; live Creem or a Paddle receiver later).
//
// This file is the Creem-SPECIFIC part: it verifies the incoming request is genuinely
// from Creem, then routes the event. The actual data writing is delegated to shared,
// processor-agnostic recorders — recordPurchase() for one-time walk/tour purchases and
// recordMembership() for the annual membership subscription. Adding Paddle later is a
// second webhook receiver (with Paddle's own signature verification) calling the same
// recorders with processor: 'paddle'.
//
// Creem signs every webhook with HMAC-SHA256 over the raw request body, using the
// webhook secret as the key, sent in the "creem-signature" header
// (docs.creem.io/learn/webhooks/verify-webhook-requests). This verification is never
// skipped — without it anyone could POST a fake purchase or membership here.
//
// LIVE vs TEST (2026-12-03): Creem keeps the two environments completely separate, with
// their own endpoints and their own signing secrets. CREEM_LIVE_WEBHOOK_SECRET is the
// secret of the endpoint registered in Creem's LIVE dashboard; CREEM_WEBHOOK_SECRET is
// the test-mode endpoint's. Which secret verifies a delivery decides its environment, and
// an event must also report mode "prod" to be treated as live (see
// shared/purchaseEnvironment.ts). Everything else is acknowledged and ignored.
async function verifySignature(payload, signature, secret) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  const computed = Array.from(new Uint8Array(sigBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  // Timing-safe comparison (CWE-208): a plain `===` short-circuits at the first
  // differing byte, letting an attacker in principle probe the secret byte-by-byte
  // through response-time differences. XOR-accumulating over the FULL length keeps
  // the work done independent of where — or whether — the signatures differ.
  // Same defense passwordHash.ts applies to password hashes.
  const maxLen = Math.max(computed.length, signature.length);
  let diff = computed.length ^ signature.length; // unequal lengths differ in every position
  for (let i = 0; i < maxLen; i++) {
    diff |= (computed.charCodeAt(i) || 0) ^ (signature.charCodeAt(i) || 0);
  }
  return diff === 0;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const rawBody = await req.text();
    const signature = req.headers.get('creem-signature');
    const liveSecret = Deno.env.get('CREEM_LIVE_WEBHOOK_SECRET');
    const testSecret = Deno.env.get('CREEM_WEBHOOK_SECRET');

    if (!liveSecret && !testSecret) {
      console.error('Neither CREEM_LIVE_WEBHOOK_SECRET nor CREEM_WEBHOOK_SECRET is set — webhook cannot accept anything until one is configured.');
      return Response.json({ error: 'Webhook not configured' }, { status: 500 });
    }
    if (!signature) {
      return Response.json({ error: 'Missing creem-signature header' }, { status: 400 });
    }

    // Which environment signed this delivery? Live first: a test-mode delivery is signed
    // with the test endpoint's secret, so it can never verify against the live one.
    let environment = null;
    if (liveSecret && await verifySignature(rawBody, signature, liveSecret)) environment = 'live';
    else if (testSecret && await verifySignature(rawBody, signature, testSecret)) environment = 'test';
    if (!environment) {
      console.error('Creem webhook signature did not match either endpoint secret — request rejected (not from Creem, or the secret is wrong).');
      return Response.json({ error: 'Invalid signature' }, { status: 401 });
    }

    let event;
    try {
      event = JSON.parse(rawBody);
    } catch {
      return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const eventType = event.eventType || event.type;
    const payload = event.object || event.data || event;

    // PRODUCTION GATE (2026-12-04): a delivery is processed ONLY when its signature
    // verified against the LIVE endpoint's secret AND `mode` on the event's MAIN object is
    // exactly "prod". The mode is read from the main object only — never from a nested
    // order / product / checkout / subscription / transaction / customer object — so a
    // delivery whose main object carries no mode is refused even if something nested
    // claims "prod".
    //
    // Both checks happen BEFORE any write: a test event can create no purchase, change no
    // purchase, log no dispute and alter no membership. Nothing arriving on the test
    // endpoint touches live data at all.
    if (environment !== 'live') {
      console.error(`Creem event ${event.id || '(no id)'} (${eventType}) verified with the TEST secret — ignored, nothing written. Test deliveries never touch production data.`);
      return Response.json({ received: true, ignored: true, reason: 'test_endpoint_event' });
    }
    const mode = resolveMainObjectMode(event);
    if (!isProductionMode(mode)) {
      console.error(`Creem event ${event.id || '(no id)'} (${eventType}) verified with the LIVE secret but mode on the main object is "${mode}" — ignored, nothing written.`);
      return Response.json({ received: true, ignored: true, reason: 'not_production_mode', mode });
    }

    // ---- Annual membership: subscription.* lifecycle events ----
    // Creem fires these for recurring (membership) products. subscription.active /
    // subscription.paid cover a new membership starting AND each annual renewal (both just
    // confirm a paid period). subscription.canceled / subscription.scheduled_cancel mean
    // the member stopped recurring but the already-paid period continues until expires_at.
    // subscription.expired / subscription.paused / subscription.past_due / subscription.unpaid
    // mean access should end now.
    if (eventType && eventType.startsWith('subscription.')) {
      // Only production deliveries reach this point (see the gate above), so a test
      // subscription can never grant or change a live membership.
      const sub = payload || {};
      const customerEmail = (sub.customer?.email || sub.customer_email || '').toLowerCase().trim();
      const subscriptionId = sub.id || sub.subscription_id;
      if (!customerEmail || !subscriptionId) {
        console.error('Creem subscription event missing email or subscription id', JSON.stringify(event));
        return Response.json({ error: 'Missing customer email or subscription id' }, { status: 400 });
      }

      const expiresAt = sub.current_period_end_date || null;

      // Only events that confirm money (or a genuine trial) turned on should grant access.
      // subscription.active is NOT one of them — Creem's own docs warn active fires for
      // internal syncing and does NOT confirm a payment; only subscription.paid does.
      // subscription.update is a generic "something changed" event, not a payment, so it is
      // excluded too. subscription.trialing is a documented grant case (a real trial).
      const grantEvents = ['subscription.trialing', 'subscription.paid'];
      const cancelEvents = ['subscription.canceled', 'subscription.scheduled_cancel'];
      const revokeEvents = ['subscription.expired', 'subscription.paused', 'subscription.past_due', 'subscription.unpaid'];

      let status = null;
      if (grantEvents.includes(eventType)) status = 'active';
      else if (cancelEvents.includes(eventType)) status = 'canceled';
      else if (revokeEvents.includes(eventType)) status = 'expired';

      if (!status) {
        return Response.json({ received: true, skipped: true, reason: 'unhandled_subscription_event' });
      }

      // event.created_at is Creem's own timestamp for when IT generated this event (confirmed
      // against Creem's webhook docs, 2026-09-09) — passed through so recordMembership can
      // reject a genuinely older, out-of-order event arriving after a newer one already
      // applied (audit re-check — finding U-06, the general case). event.id is random, not
      // sequential, so it can't be used for ordering — only created_at can.
      const result = await recordMembership(base44, {
        buyerEmail: customerEmail,
        processor: 'creem',
        subscriptionId,
        status,
        expiresAt,
        eventCreatedAt: event.created_at || null,
      });
      return Response.json({
        received: true,
        recorded: result.recorded,
        action: result.action || null,
        reason: result.reason || null,
      });
    }

    // ---- Refund / chargeback: revoke the access that disputed payment granted ----
    // A refund or chargeback means the money came back out, so the access it granted must
    // come off too — otherwise someone who disputes the membership charge keeps 25%-off
    // access for the rest of the year. revokeAccess routes by the disputed product: a walk
    // product → its Purchase record is deleted (getOwnedProductIds drops it); the membership
    // product → the membership is marked expired (getMembershipStatus → not a member). Both
    // refund.created and dispute.created revoke immediately, by design.
    if (eventType === 'refund.created' || eventType === 'dispute.created') {
      const obj = payload || {};
      // The purchase may sit under the app account the Buy button labelled, not the email
      // typed at Creem (see checkout.completed below). The refund carries the original
      // checkout's id, which recordPurchase saved as transaction_id, so that finds the right
      // account first; then the label, then the typed email as before (2026-12-22).
      const typedEmail = (obj.customer?.email || obj.customer_email || '').toLowerCase().trim();
      const checkoutId = obj.checkout?.id || null;
      const byTransaction = checkoutId
        ? (await base44.asServiceRole.entities.Purchase.filter({ processor: 'creem', transaction_id: checkoutId }))
          .find((p) => p.environment !== 'test')
        : null;
      const labelled = String(obj.checkout?.metadata?.app_email || '').toLowerCase().trim();
      const customerEmail = byTransaction?.buyer_email
        || (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(labelled) ? labelled : typedEmail);
      const productId = obj.product?.id || obj.product_id || obj.order?.product || null;
      if (!customerEmail) {
        console.error('Creem refund/dispute event missing customer email', JSON.stringify(event));
        return Response.json({ error: 'Missing customer email' }, { status: 400 });
      }
      const result = await revokeAccess(base44, {
        buyerEmail: customerEmail,
        processor: 'creem',
        productId,
      });

      // A chargeback (dispute.created) is contested — it may later be resolved in our favor,
      // so log it so an admin can restore access once they see the win in Creem's dashboard
      // (Creem sends no "dispute won" event). A refund is final, so there's nothing to
      // restore later. Dedupe by the event id so a redelivered webhook doesn't double-log.
      if (eventType === 'dispute.created' && result.revoked && event.id) {
        const existingDispute = await base44.asServiceRole.entities.Dispute.filter({ creem_event_id: event.id });
        if (existingDispute.length === 0) {
          await base44.asServiceRole.entities.Dispute.create({
            buyer_email: customerEmail,
            processor: 'creem',
            product_id: productId,
            access_target: result.target,
            walk_id: result.walk_id || null,
            transaction_id: result.transaction_id || null,
            subscription_id: result.subscription_id || null,
            creem_event_id: event.id,
            reason: obj.reason || obj.dispute_reason || null,
            status: 'revoked',
          });
        }
      }

      return Response.json({
        received: true,
        revoked: result.revoked,
        target: result.target || null,
        count: result.count || 0,
        reason: result.reason || null,
      });
    }

    // ---- One-time walk/tour purchase: checkout.completed ----
    if (eventType !== 'checkout.completed') {
      return Response.json({ received: true, skipped: true });
    }

    const checkout = payload;
    // A membership (recurring) product ALSO fires checkout.completed, but the
    // subscription.* event above is what grants the membership — so don't also record it as
    // a one-time walk purchase (it would otherwise create a Purchase with no matching walk).
    const product = checkout.product || {};
    const isRecurring =
      product.billing_type === 'recurring' ||
      checkout.billing_type === 'recurring' ||
      !!checkout.subscription_id ||
      !!checkout.subscription?.id;
    if (isRecurring) {
      return Response.json({ received: true, skipped: true, reason: 'recurring_product_membership' });
    }

    // Who gets the tour: the signed-in app account the Buy button labelled the link with
    // (metadata.app_email, see BuyButton.jsx), not the email typed on Creem's payment page —
    // a different address or a typo there used to mean paid-but-never-delivered (Enda,
    // 2026-12-22). Without a usable label (a link opened outside the app, e.g. from the
    // website) it falls back to the typed email, as before.
    const typedEmail = (checkout.customer?.email || checkout.customer_email || '').toLowerCase().trim();
    const labelled = String(checkout.metadata?.app_email || checkout.order?.metadata?.app_email || '').toLowerCase().trim();
    const customerEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(labelled) ? labelled : typedEmail;
    if (customerEmail !== typedEmail) {
      console.log(`Creem checkout ${checkout.id || ''}: tour given to the app account ${customerEmail} (typed at Creem: ${typedEmail || 'none'}).`);
    }
    const productId = product.id || checkout.product_id;
    // Order/checkout id from Creem — used to dedupe redelivered webhooks.
    const transactionId = checkout.id || checkout.checkout_id || event.id || null;

    if (!customerEmail || !productId) {
      console.error('Creem webhook payload missing email or product ID', JSON.stringify(event));
      return Response.json({ error: 'Missing customer email or product ID' }, { status: 400 });
    }

    const result = await recordPurchase(base44, {
      buyerEmail: customerEmail,
      productId,
      processor: 'creem',
      transactionId,
      environment,
    });

    // Third-purchase free-tour reward (see shared/tourReward.ts). Runs on every delivery,
    // including a redelivery, because that is exactly the retry path for a reward that was
    // still pending — but it can never issue a second reward (one row per customer, taken
    // under a per-customer lock). Best-effort: the purchase above is already recorded, so a
    // reward problem must never fail or fail-and-retry this webhook.
    let reward = null;
    try {
      reward = await maybeGrantTourReward(base44, customerEmail);
    } catch (rewardError) {
      console.error('Free-tour reward check failed (purchase recorded regardless):', rewardError?.message || rewardError);
    }

    return Response.json({ received: true, recorded: result.recorded, environment, reason: result.reason || null, reward });
  } catch (error) {
    return internalError('creemWebhook', error);
  }
});