/**
 * The one base map every screen draws on (2026-12-13).
 *
 * Why this matters: the map used to come from OpenStreetMap's German tile server, whose
 * style renders every café, restaurant, shop, museum and monument in a town centre as a
 * coloured icon, plus business names in the local language. In a place like Rethymno's old
 * town that buried the route under hundreds of symbols that mean nothing to someone walking
 * a tour (Enda, 2026-12-13). This is the Humanitarian OpenStreetMap style instead: roads,
 * buildings and street names only, no points of interest, no business names — so the route
 * line and the tour's own stop pins are what the eye lands on.
 *
 * Street names are still the real local names (Greek in Crete): no free tile service offers
 * the same map with English labels, so that part is inherent to the base map, not to us.
 *
 * A FIXED subdomain ('a') rather than Leaflet's rotating {s}: the offline download caches
 * tiles by their exact URL, so every live request has to be the same URL the download
 * saved — otherwise a downloaded tour would have no matching tiles when it's opened with
 * no signal.
 */
export const MAP_TILE_URL = 'https://a.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png';

export const MAP_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, ' +
  'style by <a href="https://hot.openstreetmap.org/">Humanitarian OpenStreetMap Team</a>';

// The deepest zoom this style actually has tiles for. Past it, Leaflet enlarges the last
// real tile (blurry but still draggable — see TrailPathMapEditor's own maxZoom).
export const MAP_MAX_ZOOM = 20;