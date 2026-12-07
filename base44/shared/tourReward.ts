// Third-purchase free-tour reward.
//
// THE RULE. A customer earns ONE free tour, once, when they reach their third qualifying
// paid tour purchase. Qualifying means: a real Creem payment recorded by the LIVE webhook
// (processor 'creem', environment live, not revoked), tied to a tour. Sandbox transactions,
// refunds/chargebacks, admin gifts ('manual') and earlier rewards ('reward') never count.
// Website checkouts land here too — they are the same Creem products through the same
// webhook, so they count identically.
//
// THE POOL. The categories of the first three qualifying purchases decide it:
//   all three the same category          -> that category
//   two of one, one of another           -> the category bought twice
//   one Walking/Hiking, one WalkAbout,
//   one DriveAbout                       -> all three categories
//
// THE GRANT. One tour is picked at random from the pool that is (a) published in the
// language of the third purchase, (b) sellable (that language carries a Creem product id),
// (c) not already owned by the customer, and (d) not a free sample they can already play.
// It is granted by recording a Purchase with processor 'reward' — the same table every
// access check already reads — so it simply appears in My Library, no checkout involved.
//
// IDEMPOTENCY. One TourReward row per customer, created BEFORE any grant, is the anchor.
// Every attempt runs under a per-customer lock (the same compare-and-swap lock the publish
// path uses, keyed on the customer rather than a tour/language pair), so simultaneous
// deliveries serialize; a repeat delivery finds the row and either retries it or reports
// 'already_rewarded'. If a grant landed but the row update did not, the next attempt finds
// the existing 'reward' Purchase and adopts it instead of granting a second tour.
//
// PENDING. An empty pool does not lose the reward: the row is kept 'pending' with its
// original category + language criteria, and fulfilment is retried when a tour is published
// (publishTourVersion) and on the customer's next qualifying webhook delivery.

import { purchaseGrantsAccess } from './purchaseEnvironment.ts';
import { recordPurchase } from './purchaseRecorder.ts';
import { acquirePairLock, releasePairLock } from './publishLock.ts';

export const REWARD_THRESHOLD = 3;
export const REWARD_CATEGORIES = ['WHT', 'WBT', 'DDV'];

// The lock's second key — the customer email is the first, so each customer has exactly
// one reward lock and different customers never wait for each other.
const REWARD_LOCK_KEY = 'once';

function timeOf(value: any): number {
  const t = new Date(value || 0).getTime();
  return Number.isFinite(t) ? t : 0;
}

// The purchases that count toward the reward, oldest first, one credit per distinct
// tour+language paid for. `categoryOf` maps a family id to its category (null when the
// tour record no longer exists — such a purchase cannot be categorised, so it is skipped).
export function qualifyingPurchases(purchases: any[], categoryOf: (familyId: string) => string | null): any[] {
  const rows = (Array.isArray(purchases) ? purchases : [])
    .filter((p) => p && p.processor === 'creem' && p.walk_id && purchaseGrantsAccess(p))
    .sort((a, b) => timeOf(a.purchased_at) - timeOf(b.purchased_at));

  const seen = new Set<string>();
  const qualifying: any[] = [];
  for (const p of rows) {
    const key = `${p.walk_id}||${p.language || ''}`;
    if (seen.has(key)) continue;
    const category = categoryOf(p.walk_id);
    if (!category) continue;
    seen.add(key);
    qualifying.push({ ...p, _category: category });
  }
  return qualifying;
}

// The reward pool from the first three qualifying categories — see the header table.
export function rewardPoolFor(categories: string[]): string[] {
  const counts = new Map<string, number>();
  for (const raw of (categories || [])) {
    const category = String(raw || '').trim().toUpperCase();
    if (!REWARD_CATEGORIES.includes(category)) continue;
    counts.set(category, (counts.get(category) || 0) + 1);
  }
  const distinct = [...counts.keys()];
  if (distinct.length === 0) return [];
  // One of each — every category is eligible.
  if (distinct.length === REWARD_CATEGORIES.length) return [...REWARD_CATEGORIES];
  // All the same category.
  if (distinct.length === 1) return [distinct[0]];
  // Two categories: the one bought twice wins.
  return [distinct.sort((a, b) => (counts.get(b) || 0) - (counts.get(a) || 0))[0]];
}

export function pickRewardTour(candidates: any[]): any | null {
  const list = Array.isArray(candidates) ? candidates : [];
  if (list.length === 0) return null;
  return list[Math.floor(Math.random() * list.length)];
}

// Tours this customer may be given: published in `language`, sellable in that language,
// in the pool's categories, and not already accessible to them.
export async function eligibleRewardTours(client: any, { email, pool, language }: any): Promise<any[]> {
  const svc = client.asServiceRole;
  const [walksRaw, versions, purchases, testerGrants] = await Promise.all([
    svc.entities.Walk.list('-created_date', 500),
    svc.entities.PublishedTour.filter({ status: 'active' }),
    svc.entities.Purchase.filter({ buyer_email: email }),
    svc.entities.TesterGrant.filter({ tester_email: email }),
  ]);

  const walks = Array.isArray(walksRaw) ? walksRaw : (walksRaw?.items || []);
  const masters = new Map<string, any>();
  const clonesByFamily = new Map<string, Map<string, any>>();
  for (const walk of walks) {
    if (!walk) continue;
    if (walk.clone_of) {
      if (!clonesByFamily.has(walk.clone_of)) clonesByFamily.set(walk.clone_of, new Map());
      clonesByFamily.get(walk.clone_of)!.set(String(walk.target_language || '').trim(), walk);
    } else {
      masters.set(walk.id, walk);
    }
  }

  const owned = new Set<string>();
  for (const p of (Array.isArray(purchases) ? purchases : [])) {
    if (p && p.walk_id && purchaseGrantsAccess(p)) owned.add(p.walk_id);
  }
  for (const g of (Array.isArray(testerGrants) ? testerGrants : [])) {
    if (g && g.walk_id) owned.add(g.walk_id);
  }

  const publishedPairs = new Set(
    (Array.isArray(versions) ? versions : [])
      .filter((v) => v && v.status === 'active')
      .map((v) => `${v.family_id}||${v.language}`),
  );

  const candidates: any[] = [];
  for (const [familyId, master] of masters) {
    const category = String(master.tour_category || 'WHT');
    if (pool.length > 0 && !pool.includes(category)) continue;
    // Only a tour customers can actually be served: approved, not a free sample, published
    // in the required language, and not already in their library.
    if (master.approved !== true) continue;
    if (master.is_sample_walk === true) continue;
    if (owned.has(familyId)) continue;
    if (!publishedPairs.has(`${familyId}||${language}`)) continue;

    const languageRecord = language === 'English' ? master : clonesByFamily.get(familyId)?.get(language);
    const productId = String(languageRecord?.creem_product_id || '').trim();
    if (!productId) continue;

    candidates.push({
      family_id: familyId,
      code: master.code || '',
      name: master.name || '',
      category,
      product_id: productId,
    });
  }
  return candidates;
}

export function rewardTransactionId(email: string, familyId: string, language: string): string {
  return `tour-reward:${email}:${familyId}:${language}`;
}

// Try to fulfil one reward row. Safe to call repeatedly.
export async function fulfilTourReward(client: any, reward: any) {
  const svc = client.asServiceRole;
  if (!reward || !reward.id) return { rewarded: false, reason: 'missing_reward' };
  if (reward.status === 'granted') return { rewarded: false, reason: 'already_rewarded', reward_id: reward.id };

  const email = String(reward.buyer_email || '').toLowerCase().trim();
  if (!email) return { rewarded: false, reason: 'missing_email', reward_id: reward.id };

  const language = String(reward.reward_language || 'English').trim() || 'English';
  const pool = String(reward.pool_categories || '').split(',').map((s) => s.trim()).filter(Boolean);
  const now = new Date().toISOString();
  const attempts = (reward.attempts || 0) + 1;

  // A previous attempt may have created the grant and then failed before stamping the row
  // (or the row update was lost). Adopt that grant instead of issuing a second tour.
  const existingGrants = await svc.entities.Purchase
    .filter({ buyer_email: email, processor: 'reward' })
    .catch(() => []);
  const landed = (Array.isArray(existingGrants) ? existingGrants : []).find((p) => purchaseGrantsAccess(p));
  if (landed) {
    await svc.entities.TourReward.update(reward.id, {
      status: 'granted',
      granted_walk_id: landed.walk_id || null,
      granted_language: landed.language || language,
      granted_product_id: landed.creem_product_id || null,
      granted_walk_name: landed.walk_name || null,
      granted_purchase_id: landed.id,
      granted_at: landed.purchased_at || now,
      attempts,
      last_attempt_at: now,
      last_result: 'granted (recovered from existing reward grant)',
    });
    return {
      rewarded: true,
      recovered: true,
      reward_id: reward.id,
      granted: {
        family_id: landed.walk_id || null,
        name: landed.walk_name || null,
        language: landed.language || language,
        product_id: landed.creem_product_id || null,
      },
    };
  }

  await svc.entities.TourReward.update(reward.id, { attempts, last_attempt_at: now, last_result: 'attempting' });

  const candidates = await eligibleRewardTours(client, { email, pool, language });
  const pick = pickRewardTour(candidates);
  if (!pick) {
    await svc.entities.TourReward.update(reward.id, { last_result: 'no_eligible_tour' });
    return { rewarded: false, reason: 'no_eligible_tour', reward_id: reward.id, pool, language };
  }

  const grant = await recordPurchase(client, {
    buyerEmail: email,
    productId: pick.product_id,
    processor: 'reward',
    transactionId: rewardTransactionId(email, pick.family_id, language),
    environment: 'live',
  });

  const grantedRows = await svc.entities.Purchase
    .filter({ buyer_email: email, creem_product_id: pick.product_id, processor: 'reward' })
    .catch(() => []);

  await svc.entities.TourReward.update(reward.id, {
    status: 'granted',
    granted_walk_id: pick.family_id,
    granted_walk_code: pick.code,
    granted_walk_name: pick.name,
    granted_category: pick.category,
    granted_language: language,
    granted_product_id: pick.product_id,
    granted_purchase_id: (Array.isArray(grantedRows) && grantedRows[0] && grantedRows[0].id) || grant.purchase_id || null,
    granted_at: now,
    last_attempt_at: now,
    last_result: grant.recorded ? 'granted' : `granted (${grant.reason || 'existing grant'})`,
  });

  return {
    rewarded: true,
    reward_id: reward.id,
    granted: {
      family_id: pick.family_id,
      code: pick.code,
      name: pick.name,
      category: pick.category,
      language,
      product_id: pick.product_id,
    },
    purchase_recorded: grant.recorded === true,
  };
}

// Called after every recorded (live) tour purchase: creates the reward row the first time a
// customer reaches the threshold, then fulfils it. Serialized per customer by the lock.
export async function maybeGrantTourReward(client: any, buyerEmail: string) {
  const svc = client.asServiceRole;
  const email = String(buyerEmail || '').toLowerCase().trim();
  if (!email) return { rewarded: false, reason: 'missing_email' };

  const token = await acquirePairLock(svc, `tour-reward:${email}`, REWARD_LOCK_KEY);
  if (!token) return { rewarded: false, reason: 'busy' };

  try {
    const existing = await svc.entities.TourReward.filter({ buyer_email: email });
    if (Array.isArray(existing) && existing.length > 0) {
      const reward = existing[0];
      if (reward.status === 'granted') {
        return { rewarded: false, reason: 'already_rewarded', reward_id: reward.id };
      }
      return await fulfilTourReward(client, reward);
    }

    const purchases = await svc.entities.Purchase.filter({ buyer_email: email });
    const familyIds = [...new Set(
      (Array.isArray(purchases) ? purchases : [])
        .filter((p) => p && p.walk_id)
        .map((p) => p.walk_id),
    )];
    const familyRows = familyIds.length > 0
      ? await svc.entities.Walk.filter({ id: { $in: familyIds } }).catch(() => [])
      : [];
    const categoryByFamily = new Map<string, string>(
      (Array.isArray(familyRows) ? familyRows : []).map((w) => [w.id, String(w.tour_category || 'WHT')]),
    );

    const qualifying = qualifyingPurchases(purchases, (id) => categoryByFamily.get(id) || null);
    if (qualifying.length < REWARD_THRESHOLD) {
      return { rewarded: false, reason: 'threshold_not_reached', qualifying: qualifying.length };
    }

    const firstThree = qualifying.slice(0, REWARD_THRESHOLD);
    const pool = rewardPoolFor(firstThree.map((p) => p._category));
    const third = firstThree[firstThree.length - 1];
    const language = String(third.language || 'English').trim() || 'English';

    // The row is written BEFORE any grant: it is the one-reward-per-customer anchor, and a
    // pending row keeps the criteria if nothing is available yet.
    const created = await svc.entities.TourReward.create({
      buyer_email: email,
      status: 'pending',
      pool_categories: pool.join(','),
      reward_language: language,
      qualifying_tours: firstThree.map((p) => ({
        family_id: p.walk_id,
        name: p.walk_name || '',
        category: p._category,
        language: p.language || '',
        product_id: p.creem_product_id || '',
        purchased_at: p.purchased_at || null,
      })),
      attempts: 0,
      last_attempt_at: new Date().toISOString(),
      last_result: 'created',
      description: `Free-tour reward earned on the ${REWARD_THRESHOLD}rd qualifying live purchase.`,
    });

    return await fulfilTourReward(client, created);
  } finally {
    await releasePairLock(svc, `tour-reward:${email}`, REWARD_LOCK_KEY, token);
  }
}

// Retry every pending reward — called after a tour is published, since a new publication is
// the one thing that can turn an empty pool into an eligible tour. Each retry goes back
// through maybeGrantTourReward, so it takes the same per-customer lock and can never double
// grant. Bounded so a large backlog can't run away.
export async function fulfilPendingTourRewards(client: any, limit = 25) {
  const pending = await client.asServiceRole.entities.TourReward.filter({ status: 'pending' }).catch(() => []);
  const results: any[] = [];
  for (const reward of (Array.isArray(pending) ? pending : []).slice(0, limit)) {
    try {
      results.push(await maybeGrantTourReward(client, reward.buyer_email));
    } catch (error: any) {
      results.push({ rewarded: false, reason: 'error', reward_id: reward.id, error: error?.message || String(error) });
    }
  }
  return results;
}