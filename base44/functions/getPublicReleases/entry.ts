import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { internalError } from '../../shared/internalError.ts';
import { buildPublicReleases, ELIGIBLE_CATEGORIES } from '../../shared/publicReleases.ts';

// Public catalogue feed for magicalcrete.com (2026-12-04).
//
// One listing per PUBLISHED NARRATION — a (tour, language) release, not a tour. The website
// fills its category rails (ten newest eligible releases per category) and its shared Tour
// Details popup from this, so the contract is deliberately narrow and stable.
//
// The eligibility rules live in shared/publicReleases.ts (a release must be the active
// published version of a tour that isn't excluded from the public feed). A published
// narration is listed BEFORE it is on sale (2026-12-08): creem_product_id and checkout_url
// come back null until live commerce details exist, while a record that does carry commerce
// must carry both fields and a LIVE checkout link — a sandbox/test link is never published.
// Everything returned is an allowlist of public listing fields, so narration scripts/audio,
// waypoint photos, the route, the narration-source files and customer data can never leak
// through here.
//
// Anonymous: no token, no caller identity, no writes. Cached for 5 minutes so a newly
// published narration appears on the website shortly after publishing.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));

    const category = body.category ? String(body.category).toUpperCase() : null;
    if (category && !ELIGIBLE_CATEGORIES.includes(category)) {
      return Response.json({ error: `Unknown category "${body.category}"` }, { status: 400 });
    }

    const svc = base44.asServiceRole;
    const [walks, versions] = await Promise.all([
      svc.entities.Walk.list('-created_date', 1000),
      svc.entities.PublishedTour.list('-published_at', 1000),
    ]);

    const releases = buildPublicReleases({ walks, versions, category, limit: body.limit });

    return Response.json(
      { generated_at: new Date().toISOString(), count: releases.length, releases },
      { headers: { 'Cache-Control': 'public, max-age=300' } },
    );
  } catch (error) {
    return internalError('getPublicReleases', error);
  }
}