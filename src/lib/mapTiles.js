/**
 * The one base map every screen draws on.
 *
 * History worth keeping, because the owner will ask again: the app has used OpenStreetMap's
 * standard rendering (tile.openstreetmap.de) since its first commit. That style bakes in
 * every shop, hotel and monument icon and every street name in the local language — the
 * owner reported that as useless clutter three times, and it cannot be turned off from our
 * side, because the icons are drawn into the picture by the map service itself.
 *
 * This is Esri's Light Gray Canvas instead: pale streets, building outlines and coastline,
 * and NOT ONE point-of-interest icon or coloured symbol anywhere. It needs no account, no
 * key and no payment, which was the owner's whole objection. The tour's own route line and
 * stop pins are drawn on top of it and stay perfectly sharp at every zoom level.
 *
 * Note the {y}/{x} order — that is this service's own convention, not a typo.
 */
export const MAP_TILE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}';

export const MAP_ATTRIBUTION =
  'Tiles &copy; <a href="https://www.esri.com/">Esri</a> — Esri, HERE, Garmin, &copy; OpenStreetMap contributors';

// This service draws real detail down to level 16 and nothing at all beyond it — levels 17,
// 18 and 19 come back as a blank tile, so Leaflet would stretch the level-16 picture over
// four, eight and sixteen times the area. That is what turned the WalkAbout Rethymno map
// into giant blurry street names when it zoomed in tight on the old town (Enda, 2026-12-13),
// while a wide tour like BOR sat at level 13–14 and looked perfect. So 16 is the hard
// ceiling everywhere: the picture is always sharp, never stretched.
export const MAP_MAX_ZOOM = 16;
export const MAP_MAX_NATIVE_ZOOM = 16;

/**
 * Deep zoom (the admin editors: placing waypoints and trail points on the exact spot).
 *
 * Past level 16 the light-gray service has nothing left, so there is a choice: stretch the
 * level-16 picture (giant blurry street names, which is what the owner rightly refused) or
 * show something that genuinely has detail at that scale. Level 17 and deeper therefore use
 * Esri's aerial imagery: real rooftops, paths and walls, with no labels and no icons of any
 * kind, so a marker can be dropped precisely. Level 16 and below stay the clean light-gray
 * street map, and the customer-facing maps never go past 16 at all.
 */
export const MAP_DETAIL_TILE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

export const MAP_DETAIL_FROM_ZOOM = 17;
export const MAP_DEEP_ZOOM = 19;