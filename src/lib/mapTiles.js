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

// This style is drawn in detail down to level 16; past that Leaflet enlarges the last real
// tile, so pinching in still works (softer, but the route and pins stay sharp).
export const MAP_MAX_ZOOM = 19;
export const MAP_MAX_NATIVE_ZOOM = 16;