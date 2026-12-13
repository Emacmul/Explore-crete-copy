/**
 * The one base map every screen draws on.
 *
 * History worth keeping, because the owner will ask again: the app used OpenStreetMap's
 * standard rendering (tile.openstreetmap.de) from its first commit until 2026-12-13. That
 * style bakes in every shop, hotel and monument icon and every street name in the local
 * language — the owner reported that as useless clutter, and it cannot be turned off from our
 * side, because the icons are drawn into the picture by the map service itself.
 *
 * This is Esri's Light Gray Canvas instead: pale streets, building outlines and coastline,
 * and NOT ONE point-of-interest icon or coloured symbol anywhere. It needs no account, no
 * key and no payment. The tour's own route line and stop pins are drawn on top of it.
 *
 * Note the {y}/{x} order — that is this service's own convention, not a typo.
 */
export const MAP_TILE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}';

export const MAP_ATTRIBUTION =
  'Tiles &copy; <a href="https://www.esri.com/">Esri</a> — Esri, HERE, Garmin, &copy; OpenStreetMap contributors';

// This service draws real detail down to level 16 and nothing at all beyond it — levels 17,
// 18 and 19 come back as a blank tile. So 16 is the hard ceiling for the street picture
// itself, and the customer-facing maps never go past it.
export const MAP_MAX_ZOOM = 16;
export const MAP_MAX_NATIVE_ZOOM = 16;

/**
 * Deep zoom (the admin editors: placing waypoints and trail points on the exact spot).
 *
 * Past level 16 the light-gray service has nothing left, so there is a choice: stretch the
 * level-16 picture (giant blurry street names — refused, rightly) or show something that
 * genuinely has detail at that scale. Level 17 and deeper therefore use Esri's aerial
 * imagery: real rooftops, lanes and walls, no labels and no icons of any kind, so a stop can
 * be dropped precisely. Level 16 and below stay the clean light-gray street map.
 *
 * Free and keyless, same as the street map: no account, no payment, nothing to sign up for.
 */
export const MAP_DETAIL_TILE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

export const MAP_DETAIL_ATTRIBUTION =
  'Imagery &copy; <a href="https://www.esri.com/">Esri</a>, Maxar, Earthstar Geographics';

export const MAP_DETAIL_FROM_ZOOM = 17;
export const MAP_DEEP_ZOOM = 19;