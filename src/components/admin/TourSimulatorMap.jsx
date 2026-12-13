import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, Polyline, Marker, Circle, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { calculateBearing, splitTrailRuns } from '@/lib/routeExport';
import { escapeHtml } from '@/lib/escapeHtml';
import { MAP_DEEP_ZOOM } from '@/lib/mapTiles';
import BaseTileLayer from '@/components/map/BaseTileLayer';

const R_EARTH = 6371000;

function haversine(lat1, lng1, lat2, lng2) {
  const toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(a));
}

function destinationPoint(lat, lng, bearingDeg, distanceM) {
  const brng = (bearingDeg * Math.PI) / 180;
  const lat1 = (lat * Math.PI) / 180;
  const lng1 = (lng * Math.PI) / 180;
  const dR = distanceM / R_EARTH;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(dR) + Math.cos(lat1) * Math.sin(dR) * Math.cos(brng)
  );
  const lng2 = lng1 + Math.atan2(
    Math.sin(brng) * Math.sin(dR) * Math.cos(lat1),
    Math.cos(dR) - Math.sin(lat1) * Math.sin(lat2)
  );
  return [
    (lat2 * 180) / Math.PI,
    (((lng2 * 180) / Math.PI + 540) % 360) - 180,
  ];
}

// Per Enda's report: the recorded route (trail_path) is what a waypoint must be
// dragged along — not literally a "road" (a walking tour's route can be miles from
// any road), and the fit must be hard-enforced, not just a warning. Finds the
// closest point ON the trail_path polyline itself (projected onto each short
// segment between two consecutive recorded points, not just snapped to the nearest
// recorded point) so a drag lands smoothly along the route rather than jumping
// between sparse GPS points. Longitude is scaled by cos(latitude) before the flat-
// plane projection maths so a degree of longitude and a degree of latitude are
// weighted as roughly equal real-world distances — otherwise, this far north (Crete,
// ~35°N), east-west stretches would under-count how far a point actually is. Same
// simplification level as the rest of this file's own geometry (straight-line
// interpolation, no true geodesic maths) — accurate enough at real trail-point
// spacing.
function nearestPointOnTrail(lat, lng, trailPath) {
  if (!trailPath || trailPath.length === 0) return { lat, lng };
  if (trailPath.length === 1) return { lat: trailPath[0].lat, lng: trailPath[0].lng };
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let best = { lat: trailPath[0].lat, lng: trailPath[0].lng };
  let bestDist = Infinity;
  for (let i = 1; i < trailPath.length; i++) {
    const a = trailPath[i - 1];
    const b = trailPath[i];
    const ax = a.lng * cosLat, ay = a.lat;
    const bx = b.lng * cosLat, by = b.lat;
    const px = lng * cosLat, py = lat;
    const dx = bx - ax, dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const candidate = { lat: a.lat + t * (b.lat - a.lat), lng: a.lng + t * (b.lng - a.lng) };
    const d = haversine(lat, lng, candidate.lat, candidate.lng);
    if (d < bestDist) { bestDist = d; best = candidate; }
  }
  return best;
}

// Per Enda's report (2026-09-19), the final word on this after three earlier attempts
// each only fixed one specific trigger (a field edit, clicking Test, ...): "if I, or
// any narrator, manually set the map to a certain zoom, it must stay there. It doesn't
// matter when or where we do this, it stays." So instead of chasing every individual
// caller that might re-fit the map, this tracks whether a REAL person has touched the
// map at all (wheel zoom, click-drag pan, pinch, or the +/- zoom control buttons —
// every one of these fires a genuine DOM event on the map's own container; Leaflet
// methods like fitBounds()/setView() never do) — and once that's happened even once,
// EVERY automatic re-fit below (FitBounds, FocusBounds — every caller of
// setMapFocusBounds in TourSimulator.jsx funnels through one or the other) is skipped
// for good, no matter what triggers it. Resets only when this map component itself
// remounts (leaving this walk's Narrate & Simulate tab and coming back, or opening a
// different tour) — never automatically "wins back" the zoom mid-session.
function ManualZoomTracker({ userZoomedRef }) {
  const map = useMap();
  useEffect(() => {
    const container = map.getContainer();
    const markManual = () => { userZoomedRef.current = true; };
    container.addEventListener('wheel', markManual, { passive: true });
    container.addEventListener('mousedown', markManual);
    container.addEventListener('touchstart', markManual, { passive: true });
    return () => {
      container.removeEventListener('wheel', markManual);
      container.removeEventListener('mousedown', markManual);
      container.removeEventListener('touchstart', markManual);
    };
  }, [map, userZoomedRef]);
  return null;
}

// Per Enda's follow-up 48 report: separate from the initial whole-trail fit above —
// this fires only when `focusBounds` itself changes (passed down from
// TourSimulator.jsx's jumpToLocation, a fresh array each time), zooming/centring on
// just one location's own waypoints without disturbing the whole-trail fit's own
// unrelated effect timing.
function FocusBounds({ focusBounds, userZoomedRef, locationKey, framedKeyRef }) {
  const map = useMap();
  // Kept in a ref (NOT in the effect's dependency list below) so this effect only ever
  // runs when `focusBounds` itself changes. If the key were a dependency, a render where
  // the key has changed but `focusBounds` hasn't caught up yet would frame the OLD bounds.
  const keyRef = useRef(locationKey);
  keyRef.current = locationKey;
  const settleCleanup = useRef(null);
  useEffect(() => () => settleCleanup.current?.(), []);
  useEffect(() => {
    if (!focusBounds || focusBounds.length === 0) return;
    // Per Enda's report (2026-09-20): the FIRST time a location is shown (the simulator
    // opening, or "Jump to location…"), the map must always centre on it and zoom so
    // every waypoint in that location is visible — even if the whole route already
    // happens to be on screen (the old "already visible, don't move" rule below skipped
    // exactly this case) and even if a manual zoom was done earlier on another location.
    // `locationKey` identifies "this showing of this location"; framedKeyRef remembers
    // the last one that was actually framed. Once framed, every later change to
    // focusBounds falls through to the ordinary rules below, so his own zoom/pan stays.
    const isNewLocation = keyRef.current != null && keyRef.current !== framedKeyRef.current;
    if (userZoomedRef.current && !isNewLocation) return;
    {
      // Per Enda's report: opening a location didn't actually zoom in tight — he had to
      // zoom in manually about 4x to reach the view this should already open with.
      // Leaflet computes fitBounds against whatever pixel size the map container has AT
      // THE MOMENT this runs; in a CSS grid layout like this one (the map is one column
      // of a two-column grid next to the script editor), that size can still be
      // settling for a frame or two right after mount, so the very first fit can be
      // computed against a container that isn't at its final size yet — a manual zoom
      // works fine because by then the layout has long since settled. invalidateSize()
      // forces Leaflet to re-measure the container right before fitting, and the
      // requestAnimationFrame defers this one extra frame so that re-measure happens
      // after the browser has actually finished laying the grid out — the standard fix
      // for a map mounted inside a layout whose size isn't known synchronously at mount.
      const frame = requestAnimationFrame(() => {
        map.invalidateSize();
        const targetBounds = L.latLngBounds(focusBounds);
        if (isNewLocation) {
          // Recorded here (when the fit really happens), not when the effect starts: if
          // a newer focusBounds arrives before this frame runs, this frame is cancelled
          // and the newer one must still count as the first framing.
          framedKeyRef.current = keyRef.current;
          // animate: false — Leaflet silently DROPS a zoom request that arrives while an
          // earlier animated zoom is still running (e.g. the opening whole-trail fit in
          // FitBounds a moment earlier), so an animated fit here could be lost.
          map.fitBounds(targetBounds, { padding: [30, 30], maxZoom: 19, animate: false });
          // Per Enda's report (2026-09-20): after "Jump to location" the map showed
          // roughly three locations instead of just the one. The page layout around the map
          // (the editor next to it) can still change size AFTER this first fit, and Leaflet
          // does not re-fit by itself when its box changes size. So for the first couple of
          // seconds after framing a location, if the map box changes size and he has not
          // touched zoom/pan himself, fit the same location again. His own zoom/pan
          // (wheel, drag, touch) switches this off immediately and permanently.
          userZoomedRef.current = false;
          settleCleanup.current?.();
          const el = map.getContainer();
          const refit = () => {
            if (userZoomedRef.current) return;
            map.invalidateSize();
            map.fitBounds(targetBounds, { padding: [30, 30], maxZoom: 19, animate: false });
          };
          let ro = null;
          if (typeof ResizeObserver !== 'undefined') {
            ro = new ResizeObserver(refit);
            ro.observe(el);
          }
          const t1 = setTimeout(refit, 350);
          const t2 = setTimeout(refit, 1000);
          const stop = setTimeout(() => settleCleanup.current?.(), 2500);
          settleCleanup.current = () => {
            ro?.disconnect(); clearTimeout(t1); clearTimeout(t2); clearTimeout(stop);
            settleCleanup.current = null;
          };
          return;
        }
        // Per Enda's report (2026-09-19): clicking "Test this subsegment" always re-fit
        // the map to the whole tested/target span, even when he'd already manually
        // zoomed in tight on exactly that area — undoing his zoom the moment he clicked,
        // right when he needed to watch the car closely against the audio. Only re-fit
        // when the target area genuinely ISN'T already visible — this is what the fit
        // exists for in the first place (without it, a test's own start point could end
        // up off-screen). If it's already on screen, leave his zoom/pan exactly as he
        // set it. (Does not apply to the first showing of a location — handled above.)
        if (map.getBounds().contains(targetBounds)) return;
        map.fitBounds(targetBounds, { padding: [60, 60], maxZoom: 19 });
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [map, focusBounds]);
  return null;
}

// Per Enda (2026-09-23): while a test is actually running (single-location, "Test this
// subsegment", or the whole "Play Tour So Far" drive — all the same tick engine), the map
// must follow the car by itself: in live car testing he cannot be reaching over to drag
// the map while driving, and without this the car simply drove off the bottom edge of
// the framed area. Whenever the marker leaves a comfortable inner zone (25% margin from
// every screen edge), the map pans to re-centre it — the user's own ZOOM level is never
// touched, only the pan, so a manually-chosen zoom still stays exactly where it was.
// Only active while `active` (isPlaying in TourSimulator); the moment a run pauses or
// completes, the map is left alone again, and an ordinary jump's own fitBounds still
// frames the whole span first. Deliberately NOT gated on userZoomedRef (the "never move
// the map again after a manual touch" rule from 2026-09-19): that rule is about passive
// browsing re-fits fighting a chosen view — this is the opposite situation, an explicit
// live-run requirement that the car never leave the screen, which by definition has to
// win over a manual pan made before/without the run. A manual touch during the run is
// still respected for zoom (never changed here), and any pan it displaced gets restored
// on the very next tick the car nears an edge.
function FollowMarker({ currentPos, active }) {
  const map = useMap();
  useEffect(() => {
    if (!active || !currentPos?.lat || !currentPos?.lng) return;
    // Guard against reading a stale pixel position while the map container is
    // mid-animation/mid-layout: latLngToContainerPoint is only meaningful once the
    // map has a real size, which it always does here after the first fit.
    const pt = map.latLngToContainerPoint([currentPos.lat, currentPos.lng]);
    const size = map.getSize();
    if (!size.x || !size.y) return;
    const mx = size.x * 0.25;
    const my = size.y * 0.25;
    const insideSafeZone = pt.x > mx && pt.x < size.x - mx && pt.y > my && pt.y < size.y - my;
    if (insideSafeZone) return;
    // animate rather than snap: at real driving speed the car moves only ~1.4 m per
    // tick (50 km/h at 100 ms), so a short eased pan keeps the tile grid visibly
    // gliding instead of stuttering, and repeats only once the car has driven from
    // the centre back out to the safe-zone edge — no per-tick pan fighting.
    map.panTo([currentPos.lat, currentPos.lng], { animate: true, duration: 0.5 });
  }, [map, currentPos, active]);
  return null;
}

// Per Enda's report (2026-12-13), comparing the BOR simulator with the WAR one: BOR's
// trigger circles are 100–280 m across, so they read as big soft red discs; WAR's are
// walking geofences of 5 m (the walker has to be standing right there), which at the
// tour-wide zoom are a single pixel — so WAR's map looked bare and "different" next to
// BOR's, even though nothing was broken. The circles are now never drawn smaller than
// ~9 px on screen (see the waypoint Circle below): zoomed in they show their true size,
// zoomed out they stay visible as a small disc around the stop. The stored radius, the
// numbers in the editor and the actual triggering are untouched — this is only how the
// circle is DRAWN.
function ZoomReporter({ onZoom }) {
  const map = useMap();
  useEffect(() => {
    const report = () => onZoom(map.getZoom());
    report();
    map.on('zoomend', report);
    return () => map.off('zoomend', report);
  }, [map, onZoom]);
  return null;
}

// Metres covered by one screen pixel at `zoom` for this latitude — the standard Web
// Mercator resolution at the equator (156543.03392 m/px at zoom 0) halved per zoom level
// and scaled by cos(latitude).
function metresPerPixel(zoom, lat) {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);
}

function FitBounds({ trailPath, waypoints, userZoomedRef, framedKeyRef }) {
  const map = useMap();
  // Per Enda: this used to re-fit (and so re-zoom/re-centre) the map on every single
  // render of the parent TourSimulator, because `waypoints` was in the dependency
  // array below and TourSimulator passes a freshly-filtered (i.e. a brand new,
  // never-the-same-object) waypoints array on every render — which happens on every
  // simulation tick while playing. That's why zooming in to fine-tune a waypoint and
  // then pressing Start immediately snapped the map back out to fit the whole trail:
  // this effect was firing again the instant the first tick's re-render happened.
  // `waypoints` is only needed as a fallback source of points when there's no trail
  // path at all yet, so it's read directly inside the effect (not via a dependency)
  // and the effect itself now only re-runs when the map instance or the trail path
  // itself actually changes — never on a normal playback tick — so a manual zoom/pan
  // is preserved through Start/Pause/Reset. Same invalidateSize()/requestAnimationFrame
  // reasoning as FocusBounds above — this is the very first fit to run at all, so it's
  // the one most likely to land before the grid layout has finished settling.
  useEffect(() => {
    // Also skipped once a location has been framed (see FocusBounds): the whole-trail
    // fit is only the opening view before any location is shown, never something that
    // may pull the map back out afterwards.
    if (userZoomedRef.current || framedKeyRef.current != null) return;
    const pts = trailPath?.length > 0
      ? trailPath.map(p => [p.lat, p.lng])
      : waypoints?.map(w => [w.lat, w.lng]);
    if (pts?.length > 0) {
      const frame = requestAnimationFrame(() => {
        if (framedKeyRef.current != null) return;
        map.invalidateSize();
        // animate: false — see the matching note in FocusBounds: an animated zoom still
        // running here would make Leaflet drop the location fit that follows it.
        map.fitBounds(L.latLngBounds(pts), { padding: [50, 50], animate: false });
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [map, trailPath]);
  return null;
}

const RED_CAR_SVG = `<svg width="36" height="44" viewBox="0 0 36 44" xmlns="http://www.w3.org/2000/svg">
  <ellipse cx="18" cy="23" rx="12" ry="14" fill="rgba(0,0,0,0.25)"/>
  <rect x="7" y="3" width="22" height="38" rx="9" fill="#ef4444" stroke="#b91c1c" stroke-width="2"/>
  <path d="M10,10 Q18,6 26,10 L24,15 Q18,12 12,15 Z" fill="#dbeafe" opacity="0.9"/>
  <rect x="10" y="15" width="16" height="12" rx="2" fill="#dc2626"/>
  <path d="M12,29 Q18,31 24,29 L26,34 Q18,36 10,34 Z" fill="#dbeafe" opacity="0.75"/>
  <circle cx="11" cy="6" r="1.5" fill="#fde68a"/>
  <circle cx="25" cy="6" r="1.5" fill="#fde68a"/>
</svg>`;

const RED_MAN_SVG = `<svg width="28" height="36" viewBox="0 0 28 36" xmlns="http://www.w3.org/2000/svg">
  <ellipse cx="14" cy="19" rx="8" ry="10" fill="rgba(0,0,0,0.25)"/>
  <path d="M14,12 C9,12 6,16 6,22 C6,28 9,32 14,32 C19,32 22,28 22,22 C22,16 19,12 14,12 Z" fill="#ef4444" stroke="#b91c1c" stroke-width="2"/>
  <circle cx="14" cy="7" r="5" fill="#fecaca" stroke="#b91c1c" stroke-width="2"/>
  <circle cx="14" cy="3" r="1.2" fill="#b91c1c"/>
</svg>`;

function moverIcon(bearing, isWalking) {
  const svg = isWalking ? RED_MAN_SVG : RED_CAR_SVG;
  const w = isWalking ? 28 : 36;
  const h = isWalking ? 36 : 44;
  return L.divIcon({
    className: '',
    html: `<div style="transform: rotate(${bearing}deg); transform-origin: center; transition: transform 0.15s linear; width:${w}px;height:${h}px;">${svg}</div>`,
    iconSize: [w, h],
    iconAnchor: [w / 2, h / 2],
  });
}

// Per Enda's follow-up 131 report: with a location sometimes holding 25 waypoints, there
// was no visual reference on the map for which ones had already been worked on — a way
// to follow progress at a glance and spot-check that the right dot has the right code.
// A near-identical request (follow-up 120) was tried once before and reverted the same
// day — Enda reported it broke waypoint SELECTION entirely, Admin or Narrator, straight
// after syncing. That attempt added a react-leaflet `<Tooltip>` element as a new child of
// each waypoint's `<Marker>` — a component type never used anywhere else in this
// codebase. The dropdown that broke has no code path through the map at all, which
// points to a genuine exception thrown while rendering that new element, taking down the
// whole tab's render tree with it (no error boundary sits between the map and the
// dropdown) — never conclusively root-caused before the revert, since Enda needed it
// working again immediately.
//
// This label is built entirely differently — no new react-leaflet component at all, no
// second element added to the Marker. It's a second `<div>` baked directly into THIS
// function's own HTML string, the exact same proven mechanism `wpIcon` already uses for
// every dot and its emoji, just one more piece of inline HTML. Confirmed against
// Leaflet's own stylesheet (leaflet/dist/leaflet.css) before writing this: nothing there
// clips a marker icon's content to its declared iconSize box, so a label positioned
// above the dot via ordinary absolute positioning renders in full, uncropped, exactly
// where placed. The dot marker itself has no click handler and isn't draggable (only the
// separate bearing/radius handle markers are), so unlike the reverted attempt, there is
// no interactive behaviour on this element at all for a new element to interfere with.
function wpIcon(colour, emoji, size, opacity = 1, label = null) {
  const half = size / 2;
  // The label is the waypoint's own name/code — narrator- and import-authored text — and
  // Leaflet puts this string into the DOM as innerHTML, so it is escaped first. Without
  // that, a waypoint title carrying markup would run as script inside whoever opens this
  // map (security review, 2026-12-12).
  const labelHtml = label
    ? `<div style="position:absolute;left:50%;bottom:100%;transform:translateX(-50%);margin-bottom:2px;white-space:nowrap;background:rgba(15,23,42,0.88);color:#fff;font-size:10px;font-weight:600;line-height:1;padding:2px 5px;border-radius:4px;pointer-events:none;">${escapeHtml(label)}</div>`
    : '';
  return L.divIcon({
    className: '',
    html: `<div style="position:relative;width:${size}px;height:${size}px;">${labelHtml}<div style="width:${size}px;height:${size}px;border-radius:50%;background:${colour};border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;font-size:${Math.round(size * 0.43)}px;opacity:${opacity};">${emoji}</div></div>`,
    iconSize: [size, size],
    iconAnchor: [half, half],
  });
}

// Per Enda's follow-up 48 report: "A Primary waypoint must be Green, as is its colour
// code throughout the app, and larger than a secondary waypoint. A secondary waypoint
// must be blue, and smaller." This is now the marker's BASE colour/size, unconditional
// on role — separate from the emoji overlay just below, which is what still shows
// triggered/has-audio state. Before this, colour itself flipped for triggered/has-audio
// (green when triggered, purple when it merely had audio) and every waypoint was drawn
// at the same fixed size — that meant a triggered SECONDARY waypoint turned the same
// green as an untriggered PRIMARY one, and a co-located primary_start/secondary pair
// (see the comment on locationKey below) was impossible to tell apart at all. Role
// colour/size is now the constant, primary signal; triggered/audio state moved onto the
// emoji instead of taking over the whole marker.
function roleMarkerStyle(role) {
  const isPrimary = role === 'primary_start' || role === 'primary_stop';
  return { colour: isPrimary ? '#22c55e' : '#3b82f6', size: isPrimary ? 34 : 22 };
}

function arrowIcon(bearing) {
  return L.divIcon({
    className: '',
    html: `<svg width="24" height="24" viewBox="0 0 24 24" style="transform: rotate(${bearing}deg); transform-origin: center;"><path d="M12,2 L18,16 L12,12 L6,16 Z" fill="white" stroke="#333" stroke-width="1.5"/></svg>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });
}

function handleIcon(colour) {
  return L.divIcon({
    className: '',
    html: `<div style="width:14px;height:14px;border-radius:50%;background:${colour};border:2px solid white;box-shadow:0 1px 4px rgba(0,0,0,0.5);cursor:grab;"></div>`,
    iconSize: [14, 14],
    iconAnchor: [7, 7],
  });
}

// Per Enda's report: when the map is scoped to just one location (focusRange, set by
// TourSimulator.jsx during ordinary script/audio browsing), the drawn road should only
// cover that location's own stretch — not the whole tour's trail. Finds the trail-path
// vertex nearest each end of the location (the same "nearest vertex" approach
// cumDistForWaypoint in TourSimulator.jsx uses for trigger-distance calculations) and
// slices the polyline between them. Falls back to the full trailPath whenever there's no
// focusRange, or the location's own waypoints can't be matched onto the trail for any
// reason — never silently draws nothing.
function sliceTrailToRange(trailPath, waypoints, focusRange) {
  if (!focusRange || !trailPath || trailPath.length < 2) return trailPath;
  const first = waypoints[focusRange.startIndex];
  const last = waypoints[Math.max(focusRange.startIndex, focusRange.endIndex - 1)];
  if (!first?.lat || !first?.lng || !last?.lat || !last?.lng) return trailPath;
  const nearestIndex = (lat, lng) => {
    let bestIdx = 0, bestD = Infinity;
    trailPath.forEach((pt, i) => {
      const d = haversine(lat, lng, pt.lat, pt.lng);
      if (d < bestD) { bestD = d; bestIdx = i; }
    });
    return bestIdx;
  };
  const startIdx = nearestIndex(first.lat, first.lng);
  const endIdx = nearestIndex(last.lat, last.lng);
  const lo = Math.min(startIdx, endIdx);
  const hi = Math.max(startIdx, endIdx);
  const slice = trailPath.slice(lo, hi + 1);
  return slice.length > 1 ? slice : trailPath;
}

export default function TourSimulatorMap({ trailPath, waypoints, triggered, currentPos, currentBearing, isWalkingTour, onWaypointUpdate, breaks, focusBounds, focusRange, dimWaypointIndex, isNarrator, locationKey, followActive }) {
  // Per Enda's report: general script/audio browsing should show only the current
  // location's own waypoints and road, not the whole multi-location tour. `waypoints`
  // itself is deliberately left untouched below (still the full array, so `i` in the
  // marker loop stays aligned with `triggered`'s keys and with onWaypointUpdate's
  // expected index) — only the drawn polyline is scoped here, and each marker below
  // checks focusRange itself before rendering.
  const displayTrailPath = useMemo(
    () => sliceTrailToRange(trailPath, waypoints, focusRange),
    [trailPath, waypoints, focusRange]
  );
  const center = trailPath.length > 0
    ? [trailPath[0].lat, trailPath[0].lng]
    : waypoints.length > 0
      ? [waypoints[0].lat, waypoints[0].lng]
      : [35.24, 24.81];

  // Per Enda's report (2026-09-19) — see ManualZoomTracker's own comment above for the
  // full reasoning: once he (or a narrator) touches the map's zoom/pan at all, nothing
  // here auto-moves it again for as long as this map stays mounted.
  const userZoomedRef = useRef(false);
  // Which showing of which location was last framed by FocusBounds (see there).
  const framedKeyRef = useRef(null);
  // Current zoom level, only used to keep each stop's trigger circle visible on screen
  // (see ZoomReporter/minCircleRadius above).
  const [zoom, setZoom] = useState(13);

  // zoomSnap 0.1 below: Leaflet normally only fits to WHOLE zoom levels, which can leave a
  // location showing up to twice as wide as needed (Enda, 2026-09-20). Fine steps fit it tightly.
  // maxZoom MAP_DEEP_ZOOM: a quay-wall/packed location needs to be zoomed right in for its
  // walkways to separate visually (Enda, 2026-10-17: WAR1), and a waypoint has to be
  // dropped on the exact spot (Enda, 2026-12-13). The base map itself is one single style at
  // every zoom (see BaseTileLayer): past level 16 the street picture is enlarged rather than
  // replaced, so zooming in never changes the map underneath the route and its circles.
  return (
    <MapContainer center={center} zoom={13} zoomSnap={0.1} maxZoom={MAP_DEEP_ZOOM} className="w-full h-full" style={{ minHeight: '350px' }}>
      <BaseTileLayer maxZoom={MAP_DEEP_ZOOM} />
      <ManualZoomTracker userZoomedRef={userZoomedRef} />
      <ZoomReporter onZoom={setZoom} />
      <FitBounds trailPath={trailPath} waypoints={waypoints} userZoomedRef={userZoomedRef} framedKeyRef={framedKeyRef} />
      <FocusBounds focusBounds={focusBounds} userZoomedRef={userZoomedRef} locationKey={locationKey} framedKeyRef={framedKeyRef} />
      {/* Auto-follow only during an actual run (see followActive in TourSimulator.jsx):
          paused/browsing still leaves the map exactly where the user put it. */}
      <FollowMarker currentPos={currentPos} active={!!followActive} />

      {displayTrailPath.length > 1 &&
        // `breaks` holds indices into the FULL trailPath — meaningless against a
        // location-scoped slice, so it's skipped whenever focusRange narrowed the
        // polyline (a break landing inside one location's own stretch is rare; drawing
        // that stretch as one continuous line in that case is a minor, honest trade-off,
        // not a data problem).
        splitTrailRuns(displayTrailPath, focusRange ? [] : breaks).map((run, i) =>
          run.length > 1 ? (
            <Polyline
              key={i}
              positions={run.map(([lat, lng]) => [lat, lng])}
              pathOptions={{ color: '#3b82f6', weight: 4, opacity: 0.7 }}
            />
          ) : null
        )}

      {waypoints.map((wp, i) => {
        // `i` is this waypoint's real position in the FULL array — deliberately never
        // filtered/re-indexed (see the note on `displayTrailPath` above) — so this is a
        // pure "skip drawing" check, not a slice; triggered[i] and onWaypointUpdate(i, …)
        // below both still line up correctly for whichever waypoints DO get drawn.
        if (focusRange && (i < focusRange.startIndex || i >= focusRange.endIndex)) return null;
        const isTriggered = triggered[i];
        const hasAudio = wp.trigger_audio && wp.audio_clip_url;
        const { colour, size } = roleMarkerStyle(wp.waypoint_role);
        const emoji = isTriggered ? '✅' : (hasAudio ? '🔊' : '');
        const radius = Number(wp.trigger_radius_m) || 30;
        const bearingDir = Number(wp.bearing_direction) || 0;
        // Per Enda's follow-up 52 report, correcting follow-up 50: a primary_start
        // point (e.g. BOR1a) being "static" only means there's no driving speed to
        // test its SPEECH against — it says nothing about its trigger geofence, which
        // still controls exactly when its (essential) audio starts playing, same as
        // any other waypoint. Follow-up 50 wrongly grouped the two together and made
        // bearing/trigger-radius here non-draggable for a primary_start too; reverted
        // — canEdit is back to being role-independent, so both handles work normally
        // regardless of role.
        //
        // NOTE — this also un-does the side effect follow-up 50 leaned on to resolve
        // changelog item 2 (a primary_start and its first secondary point sit at the
        // exact same lat/lng, so their markers/handles stack). With both editable
        // again, two co-located, both-draggable handles is a real open question once
        // more — Leaflet will just hand a drag to whichever marker happens to be on
        // top / gets clicked, which can make fine-tuning one of the pair fiddly. Not
        // a data risk like the editor-lockout was, just a UI-precision one — left
        // alone for now rather than guessing at a toggle/offset mechanism nobody's
        // asked for yet.
        const canEdit = !!onWaypointUpdate;
        const isMuted = wp.waypoint_role === 'primary_start';
        // Per Enda: location 1's Primary-Start (BOR1a-PS) and its very next waypoint
        // (BOR1b) always sit at the exact same coordinates — see TourSimulator.jsx's
        // dimWaypointIndex for the full explanation. Rendered noticeably fainter than
        // the ordinary primary_start mute (0.55) whenever this is that marker, so it
        // visibly recedes behind BOR1b instead of the two reading as one confusing
        // stacked blob — still on the map, just no longer competing for attention.
        const isOverlapDimmed = dimWaypointIndex != null && i === dimWaypointIndex;
        // Per Enda's follow-up 131 report: a label showing this waypoint's own code
        // (the same code already shown in the "Waypoint Audio & Break Tags" dropdown)
        // appears on the map once it's been marked Done — nothing else, so a blank map
        // still reads as "nothing processed yet" and labels fill in as real progress is
        // made, not before.
        const doneLabel = wp.waypoint_done ? (wp.name || wp.segment_id || '') : null;

        const bearingTipPos = destinationPoint(wp.lat, wp.lng, bearingDir, radius);
        const bearingTailPos = destinationPoint(wp.lat, wp.lng, bearingDir + 180, radius);
        const radiusHandlePos = destinationPoint(wp.lat, wp.lng, bearingDir + 90, radius);

        return (
          // The key MUST be unique per waypoint. Every waypoint at one location shares
          // the same segment_id (e.g. all nine BOR2 waypoints are "BOR2"), so segment_id
          // alone as the key made React treat them as duplicates. Whenever focusRange
          // toggled (or the list changed), React then failed to remove the old Leaflet
          // Circle layers and drew new ones on top — each translucent circle stacked
          // until the whole location looked solid red. `i` is the waypoint's stable
          // position in the full array, so it makes the key unique.
          <React.Fragment key={`${wp.segment_id || ''}-${i}`}>
            {/* Per Enda's follow-up request: the pin itself is now the drag handle for
                repositioning a waypoint — a separate satellite dot (tried first) sat
                awkwardly off to the side and was fiddlier to grab than just dragging the
                actual pin, the middle of the trigger circle, directly. Admin-only (never
                a narrator) and not on waypoint 0 (e.g. BOR1a-PS) — see the position-
                handle comment that used to live here, now folded into this one: waypoint
                0 always sits at the exact same coordinates as waypoint 1 (BOR1b) by
                design (a static "welcome" point with no driving leg before it — see
                dimWaypointIndex in TourSimulator.jsx), so letting it be dragged risks
                grabbing the wrong one of that co-located pair; it's the only waypoint
                excluded.
                Dragging still snaps hard onto the recorded route (trail_path) —
                nearestPointOnTrail below is what actually gets saved, never the raw drop
                point — so a waypoint can never end up off the route, while remaining
                completely free to move up/down the route by any distance (an overshoot
                can simply be dragged back). The pin's own colour is untouched by this —
                green/blue still means Primary/Secondary role (follow-up 48) regardless
                of whether this admin can currently drag it. */}
            <Marker
              position={[wp.lat, wp.lng]}
              icon={wpIcon(colour, emoji, size, isOverlapDimmed ? 0.2 : (isMuted ? 0.55 : 1), doneLabel)}
              draggable={canEdit && !isNarrator && i !== 0}
              eventHandlers={canEdit && !isNarrator && i !== 0 ? {
                dragend: (e) => {
                  const ll = e.target.getLatLng();
                  const snapped = nearestPointOnTrail(ll.lat, ll.lng, trailPath);
                  onWaypointUpdate(i, { lat: snapped.lat, lng: snapped.lng });
                },
              } : undefined}
            />

            {/* Pastel red radius circle — scales with zoom (uses metres). Per Enda's
                follow-up 49 report: shown for every waypoint now, not just ones that
                already have audio — the trigger radius should be visible at a glance,
                not something you only find out about as a number after opening the
                editor. Whether a circle can actually be DRAGGED to resize (the handle
                marker below) is a separate concern and stays tied to hasAudio — no
                point offering a resize handle for a radius that doesn't gate anything
                yet. */}
            {/* Drawn at the real geofence size once zoomed in, but never smaller than a
                ~9 px disc — a 5 m walking geofence would otherwise be invisible at the
                tour-wide zoom (see ZoomReporter's note above). */}
            <Circle
              center={[wp.lat, wp.lng]}
              radius={Math.max(radius, 9 * metresPerPixel(zoom, wp.lat))}
              pathOptions={{
                color: '#ff6b6b',
                fillColor: '#ff6b6b',
                fillOpacity: 0.1,
                weight: 1.5,
                dashArray: '4, 4',
              }}
            />

            {/* White bearing arrow through the circle + its own drag handle. Per Enda:
                bearing_direction/bearing_tolerance are Admin-only settings, set in the
                Waypoints tab — a narrator has no authority to activate, change, or even
                see this, whether they're just browsing here or actively pace-testing in
                "jump to" mode. Showing it to them anyway ("look, an arrow!" with no way
                to know what it means or why it's pointing that way) only confuses,
                since it's not theirs to touch. `isNarrator` hides the whole arrow (line
                + drag handle) for a narrator; an Admin still sees and can drag it
                exactly as before — this is a deliberate, established dual-editing
                convenience (see DrivingTourWaypointEditor.jsx's own hint text pointing
                Admins here), not something being removed. The trigger-radius handle
                just below is a completely separate concern (not mentioned in Enda's
                report) and stays visible/draggable for everyone, same as always. */}
            {hasAudio && !isNarrator && (
              <>
                <Polyline
                  positions={[bearingTailPos, [wp.lat, wp.lng], bearingTipPos]}
                  pathOptions={{ color: 'white', weight: 2.5, opacity: 0.9 }}
                />
                <Marker
                  position={bearingTipPos}
                  icon={arrowIcon(bearingDir)}
                  draggable={canEdit}
                  eventHandlers={canEdit ? {
                    dragend: (e) => {
                      const ll = e.target.getLatLng();
                      const newBearing = calculateBearing(wp.lat, wp.lng, ll.lat, ll.lng);
                      const normalized = Math.round(((newBearing % 360) + 360) % 360);
                      onWaypointUpdate(i, 'bearing_direction', normalized);
                    },
                  } : undefined}
                />
              </>
            )}
            {hasAudio && (
              <Marker
                position={radiusHandlePos}
                icon={handleIcon('#ff6b6b')}
                draggable={canEdit}
                eventHandlers={canEdit ? {
                  dragend: (e) => {
                    const ll = e.target.getLatLng();
                    const newRadius = haversine(wp.lat, wp.lng, ll.lat, ll.lng);
                    onWaypointUpdate(i, 'trigger_radius_m', Math.max(10, Math.round(newRadius)));
                  },
                } : undefined}
              />
            )}

          </React.Fragment>
        );
      })}

      {currentPos && (
        <Marker position={[currentPos.lat, currentPos.lng]} icon={moverIcon(currentBearing || 0, isWalkingTour)} />
      )}
    </MapContainer>
  );
}