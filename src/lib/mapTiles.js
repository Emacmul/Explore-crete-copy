/**
 * The one base map every screen draws on.
 *
 * This is the map the app has always used: OpenStreetMap's German-rendered standard style.
 * It was briefly swapped for two other providers while chasing a "too cluttered" report and
 * then restored, unchanged, at the owner's request — "put it back the way it always was".
 *
 * Worth knowing, because it will be asked again: the shop, hotel and monument icons and the
 * street names in the local language are drawn BY THIS MAP SERVICE, not by the app. No free
 * tile provider serves the same streets without them (the key-less "no labels" styles were
 * all retired or moved behind a paid plan), so removing them means subscribing to a
 * commercial map plan and plugging its key in here.
 */
export const MAP_TILE_URL = 'https://tile.openstreetmap.de/{z}/{x}/{y}.png';

export const MAP_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

// How far the map can be zoomed, and the deepest level this style actually draws. Past the
// native level Leaflet enlarges the last real tile — softer, but it still zooms in when
// someone pinches on a packed old-town street.
export const MAP_MAX_ZOOM = 20;
export const MAP_MAX_NATIVE_ZOOM = 19;