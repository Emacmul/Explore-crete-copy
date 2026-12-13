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
 * The deepest zoom the admin map opens at — the same 16 as everywhere else.
 *
 * The light-gray service has no tiles past level 16: asked for 17, 18 or 19 it returns a
 * blank tile, so Leaflet can only enlarge the level-16 picture. That is what produced the
 * giant blurry street names Enda refused (2026-12-13) — and the aerial photography that was
 * tried instead made the map "look completely different" and hid the trigger circles against
 * dark rooftops, which he refused too. So the map simply stops where the sharp picture ends.
 * At 16 one pixel is about two metres on the ground, finer than the waypoint trigger circles
 * themselves, which is plenty for placing a stop.
 */
export const MAP_DEEP_ZOOM = MAP_MAX_ZOOM;