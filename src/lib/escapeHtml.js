/**
 * HTML-escapes a value before it is embedded in a string of markup.
 *
 * Needed wherever this app builds HTML as a string and hands it to a library that inserts
 * it as real markup — most notably Leaflet's L.divIcon({ html }) and bindPopup, which set
 * innerHTML. A waypoint's own name/title is typed by a narrator or arrives through the text
 * import, so it must never reach those sinks as raw markup: a title such as
 * `<img src=x onerror="...">` would otherwise run inside whoever opens the map (security
 * review, 2026-12-12 — the tour simulator's "Done" labels).
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}