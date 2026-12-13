// Public release catalogue — the rules behind getPublicReleases, extracted so they can be
// exercised against synthetic records (no database writes) as well as served live.
//
// ONE RELEASE = ONE (tour, narration language) pair that is published and sellable. Each
// narration language is its own Creem product, so the English release and the German release
// of the same tour are two separate listings, each with its own product and checkout link.
//
// A release is eligible only when ALL of these hold:
//   - it is the ACTIVE published version for its pair (drafts, withdrawn and superseded
//     versions are therefore never listed);
//   - the master tour is not flagged exclude_from_public_feed (demo/test tours).
//
// It does NOT have to be on sale yet (2026-12-08): a published narration is advertised on
// the website ahead of its Creem product, and its checkout_url / creem_product_id stay null
// until live commerce details exist. Commerce is all-or-nothing — when a source record
// carries either field, it must carry BOTH and its checkout_environment must be "live", so a
// half-filled record or a sandbox/test checkout link is still never published.
//
// The returned listing is an explicit allowlist of public fields — never the version
// snapshot wholesale — so narration scripts, narration audio, waypoint photos, the route,
// the narration-source depository and any customer data can never leak through the feed.

export const ELIGIBLE_CATEGORIES = ['WHT', 'WBT', 'DDV'];

function timeOf(value) {
  const n = new Date(value || 0).getTime();
  return Number.isFinite(n) ? n : 0;
}

// The winning ACTIVE version per (family, language) — the same deterministic total order
// every reader uses (latest status_changed_at, then published_at, then id), so the website
// and the app always agree on which version is current.
export function winnerPerPair(versions) {
  const byPair = new Map();
  for (const v of versions || []) {
    if (!v || v.status !== 'active') continue;
    const key = `${v.family_id}||${v.language}`;
    const prev = byPair.get(key);
    if (!prev) { byPair.set(key, v); continue; }
    const newer = timeOf(v.status_changed_at) > timeOf(prev.status_changed_at)
      || (timeOf(v.status_changed_at) === timeOf(prev.status_changed_at)
        && (timeOf(v.published_at) > timeOf(prev.published_at)
          || (timeOf(v.published_at) === timeOf(prev.published_at) && String(v.id).localeCompare(String(prev.id)) > 0)));
    if (newer) byPair.set(key, v);
  }
  return [...byPair.values()];
}

// The ORIGINAL publication date of each (family, language) pair: the earliest publish time
// across every version ever published for it, retired ones included. Version rows are
// retired, never deleted, so editing or republishing a narration cannot move this date.
export function firstPublishedByPair(versions) {
  const map = new Map();
  for (const v of versions || []) {
    if (!v) continue;
    const key = `${v.family_id}||${v.language}`;
    const time = timeOf(v.published_at);
    if (!time) continue;
    const prev = map.get(key);
    if (!prev || time < prev) map.set(key, time);
  }
  return map;
}

// Only the photos an admin explicitly selected for the public website; the main image is the
// fallback when none were selected. Waypoint photos are paid in-app content and never leave.
export function publicPhotos(master, content) {
  const selected = (master?.public_photos || []).filter((u) => typeof u === 'string' && u.trim());
  if (selected.length > 0) return selected;
  const main = content?.image_url || master?.image_url || null;
  return main ? [main] : [];
}

export function buildPublicReleases({ walks, versions, category = null, limit = 200 }) {
  const walkRows = Array.isArray(walks) ? walks : [];
  const versionRows = Array.isArray(versions) ? versions : [];
  const byId = new Map(walkRows.map((w) => [w.id, w]));
  const firstByPair = firstPublishedByPair(versionRows);
  const cap = Math.min(Math.max(Number(limit) || 200, 1), 500);

  const releases = [];
  for (const version of winnerPerPair(versionRows)) {
    const content = version.content || {};
    const master = byId.get(version.family_id) || null;
    const source = byId.get(version.source_walk_id) || null;
    if (!master) continue;

    // Demo / internal tours are never advertised, whatever their commerce says.
    if (master.exclude_from_public_feed === true) continue;

    const categoryOfRelease = content.tour_category || master.tour_category || null;
    if (!ELIGIBLE_CATEGORIES.includes(categoryOfRelease)) continue;
    if (category && categoryOfRelease !== category) continue;

    // Commerce belongs to the release's OWN source record (the master for English, the
    // translation clone otherwise). English may fall back to the master, which is the
    // English record in the normal case. No cross-language fallback.
    const english = version.language === 'English';
    const productId = source?.creem_product_id || (english ? (master.creem_product_id || null) : null);
    const checkoutUrl = source?.checkout_url || (english ? (master.checkout_url || null) : null);
    const checkoutEnvironment = source?.checkout_environment || (english ? (master.checkout_environment || null) : null);

    // Listed published-but-not-yet-on-sale: both fields stay null until live commerce exists.
    let saleProductId = null;
    let saleCheckoutUrl = null;
    if (productId || checkoutUrl) {
      if (!productId || !checkoutUrl) continue;     // half-filled commerce is never published
      if (checkoutEnvironment !== 'live') continue; // never publish a test checkout link
      saleProductId = productId;
      saleCheckoutUrl = checkoutUrl;
    }

    const firstPublished = firstByPair.get(`${version.family_id}||${version.language}`);

    releases.push({
      release_id: version.id,
      version_number: version.version_number || null,
      family_id: version.family_id,
      master_tour_id: version.family_id,
      code: content.code || master.code || null,
      language: version.language,
      category: categoryOfRelease,
      title: content.name || master.name || null,
      description: content.description || null,
      photos: publicPhotos(master, content),
      image_url: content.image_url || master.image_url || null,
      region: content.region || master.region || null,
      difficulty: content.difficulty || null,
      distance_km: content.distance_km ?? null,
      duration_hours: content.duration_hours ?? null,
      elevation_gain_m: content.elevation_gain_m ?? null,
      // Price is commercial information, read live from the release's own working record —
      // never another language's. The snapshot is only a fallback for a release whose
      // working record no longer exists.
      price_eur: source?.price_eur ?? content.price_eur ?? (english ? (master.price_eur ?? null) : null),
      creem_product_id: saleProductId,
      checkout_url: saleCheckoutUrl,
      // Original publication date for this language — never moves on edit/republish.
      published_at: firstPublished ? new Date(firstPublished).toISOString() : null,
      latest_version_published_at: version.published_at || null,
    });
  }

  releases.sort((a, b) => timeOf(b.published_at) - timeOf(a.published_at) || String(a.code || '').localeCompare(String(b.code || '')));
  return releases.slice(0, cap);
}