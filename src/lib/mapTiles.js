/**
 * The one base map every screen draws on (2026-12-13).
 *
 * What went wrong twice before this: the map was first OpenStreetMap's German style, then
 * the Humanitarian style — and BOTH draw every café, hotel, shop and monument as a
 * coloured icon, plus business names in the local language. In Rethymno's old town that is
 * hundreds of symbols over the route, and Enda reported it twice as useless clutter that
 * would put customers off.
 *
 * There is no free tile service that serves a clean STREET map without those labels — every
 * key-less OSM style bakes them in, and the commercial "no labels" styles (CARTO, Stadia,
 * Thunderforest) all now require a paid API key. So the base map is plain satellite
 * imagery instead: Esri World Imagery has no labels, no icons and no names at all, ever, so
 * the tour's own route line and stop pins are the only things on it. Terrain also reads
 * better for a hiking route than a flat street map does.
 *
 * Note the {y}/{x} order — that is this service's own convention, not a typo.
 */
export const MAP_TILE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

export const MAP_ATTRIBUTION =
  'Imagery &copy; <a href="https://www.esri.com">Esri</a>, Maxar, Earthstar Geographics';

// How far the map itself can be zoomed, and the deepest level this imagery actually has
// for Crete. Past the native level Leaflet enlarges the last real tile — softer, but it
// still zooms in when a customer pinches on a packed old-town street.
export const MAP_MAX_ZOOM = 20;
export const MAP_MAX_NATIVE_ZOOM = 19;