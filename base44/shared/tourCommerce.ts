// Commercial information vs immutable published content (2026-12-13).
//
// A published version is an immutable snapshot of the CONTENT a customer is served. The
// commercial facts about selling that content — CREEM product id, checkout link, price and
// live/test status — are NOT content: they change whenever a product is created, corrected
// or repriced, and forcing a republish for each of those would pile up meaningless versions
// and risk serving stale (or test) checkout links from old snapshots.
//
// So commerce is read LIVE, per narration language, from that language's own WORKING record:
//   - a published version  -> the Walk record it was published from (version.source_walk_id);
//   - a legacy/tester serve -> the served Walk record itself.
// The website feed already worked this way; the in-app catalogue and the offline library now
// do too, so all three read one authoritative source.
//
// Rules this module enforces:
//   - never substitute another language's commerce (English may fall back to the master,
//     which IS the English record — never to a different narration language);
//   - a language without live commerce is simply not for sale (its product/checkout are
//     masked, so a test checkout can never be offered to a live customer);
//   - ownership is decided by tour family + narration language from the Purchase record, so
//     a purchase keeps granting access after its CREEM product id changes.

import { purchaseGrantsAccess } from './purchaseEnvironment.ts';

// The commerce a language is sold under right now, resolved from its working record.
//
// `product_id_current` / `checkout_url_current` are the record's raw values (used for
// matching historic purchase rows that predate family/language). `creem_product_id` /
// `checkout_url` are what a customer may actually be offered: both null unless the record
// is marked live AND carries both halves, so a test checkout is never offered.
export function commerceFromRecord(record: any, englishFallback: any = null) {
  const pick = (field: string) => {
    const own = record?.[field];
    if (own !== undefined && own !== null && String(own).trim() !== '') return own;
    const fallback = englishFallback?.[field];
    if (fallback !== undefined && fallback !== null && String(fallback).trim() !== '') return fallback;
    return null;
  };

  const productIdCurrent = pick('creem_product_id');
  const checkoutUrlCurrent = pick('checkout_url');
  const environment = pick('checkout_environment') || 'test';
  const live = environment === 'live';
  const forSale = !!(live && productIdCurrent && checkoutUrlCurrent);

  return {
    product_id_current: productIdCurrent,
    checkout_url_current: checkoutUrlCurrent,
    creem_product_id: forSale ? productIdCurrent : null,
    checkout_url: forSale ? checkoutUrlCurrent : null,
    price_eur: record?.price_eur ?? englishFallback?.price_eur ?? null,
    checkout_environment: environment,
    for_sale: forSale,
  };
}

// Does this purchase cover this exact tour family + narration language?
//
// A purchase row records the family id and the language bought (purchaseRecorder.ts). That
// pair is the entitlement — deliberately NOT "does its product id equal the language's
// current product id", which would revoke a customer's access the moment a CREEM product is
// replaced. A purchase that names NO language covers no language at all (2026-12-13): it
// used to fall back to the whole family, so any defect in what a payment recorded could
// unlock every narration of the tour. Such a row is resolved from the permanent product
// association register BEFORE this check (productRegister.ts
// resolvePurchaseAssociations), so a payment through a historical product id still grants
// exactly the language that id was registered for. Unresolved rows (no family recorded)
// fall back to matching the product id this language is sold under.
//
// Sandbox, refunded and revoked rows never count (purchaseGrantsAccess). Nothing here can
// grant another language of the same family.
export function purchaseCoversLanguage(
  purchase: any,
  { familyId, language, productIdCurrent }: { familyId: string; language: string; productIdCurrent?: string | null },
): boolean {
  if (!purchaseGrantsAccess(purchase)) return false;
  if (!familyId || !language) return false;

  if (purchase.walk_id && String(purchase.walk_id) === String(familyId)) {
    // A manual admin gift was given for the whole tour, every published language.
    if (purchase.processor === 'manual') return true;
    const bought = String(purchase.language || '').trim().toLowerCase();
    // No language recorded: covers NOTHING here (2026-12-13). The old family-wide fallback
    // is gone — a payment that names no language is instead resolved from its product
    // association before this check, so it grants exactly the language it was registered
    // for and never a sibling.
    if (!bought) return false;
    return bought === String(language).trim().toLowerCase();
  }

  // No family recorded (a product id that matched no tour when the payment arrived): only
  // the language whose product it actually carries, never a sibling language.
  if (!purchase.walk_id && productIdCurrent && purchase.creem_product_id === productIdCurrent) {
    return true;
  }
  return false;
}