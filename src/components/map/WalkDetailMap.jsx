import React, { useEffect } from 'react';
import { MapContainer, Marker, Popup, Polyline, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import OfflineTileLayer from './OfflineTileLayer';
import LiveGpsMarker from './LiveGpsMarker';
import { MAP_TILE_URL, MAP_ATTRIBUTION, MAP_MAX_ZOOM } from '@/lib/mapTiles';
import { splitTrailRuns } from '@/lib/routeExport';
import { useLanguage } from '@/lib/i18n/LanguageContext';

/**
 * A "flag" marker with a small caption chip underneath — the last point the walker
 * reached (green tick) and the one she is heading for (orange flag). Requested by a
 * test walker who could not tell where she was relative to the points on the route.
 */
const createFlagIcon = (color, symbol, caption) => L.divIcon({
  className: 'custom-flag-marker',
  html: `<div style="display:flex;flex-direction:column;align-items:center;">
      <div style="width:30px;height:30px;border-radius:50%;background:${color};border:3px solid #fff;display:flex;align-items:center;justify-content:center;font-size:15px;line-height:1;box-shadow:0 2px 8px rgba(0,0,0,0.45);">${symbol}</div>
      <div style="margin-top:2px;background:${color};color:#fff;font:700 10px/1.2 system-ui,-apple-system,sans-serif;padding:3px 6px;border-radius:999px;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,0.35);">${caption}</div>
    </div>`,
  iconSize: [84, 48],
  iconAnchor: [42, 15],
});

const waypointConfig = {
  start: { color: '#22c55e', icon: '🚩', label: 'Start' },
  end: { color: '#ef4444', icon: '🏁', label: 'End' },
  turnoff: { color: '#f59e0b', icon: '↪️', label: 'Turn' },
  danger: { color: '#dc2626', icon: '⚠️', label: 'Danger' },
  viewpoint: { color: '#8b5cf6', icon: '👁️', label: 'View' },
  water: { color: '#3b82f6', icon: '💧', label: 'Water' },
  rest_area: { color: '#10b981', icon: '🪑', label: 'Rest' },
  landmark: { color: '#6366f1', icon: '📍', label: 'Landmark' },
  kafeneon: { color: '#d97706', icon: '☕', label: 'Kafeneon' },
  wildlife_spot: { color: '#16a34a', icon: '🦋', label: 'Wildlife' },
  church: { color: '#ca8a04', icon: '⛪', label: 'Church' },
  ruins: { color: '#ea580c', icon: '🏛️', label: 'Ruins' },
  abandoned_settlement: { color: '#64748b', icon: '🏚️', label: 'Abandoned' },
};

const createWaypointIcon = (type) => {
  const config = waypointConfig[type] || waypointConfig.landmark;

  return L.divIcon({
    className: 'custom-waypoint-marker',
    html: `<div style="width:32px;height:32px;border-radius:50%;background:${config.color};display:flex;align-items:center;justify-content:center;font-size:16px;box-shadow:0 2px 6px rgba(0,0,0,0.3);">${config.icon}</div>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  });
};

function FitBoundsToTrail({ trailPath, waypoints }) {
  const map = useMap();

  useEffect(() => {
    const pts = trailPath?.length > 0
      ? trailPath.map(p => [p.lat, p.lng])
      : waypoints?.length > 0
        ? waypoints.map(w => [w.lat, w.lng])
        : null;

    if (pts) {
      map.fitBounds(L.latLngBounds(pts), { padding: [50, 50] });
    }
  }, [map, trailPath, waypoints]);

  return null;
}

const drivingRoleConfig = {
  primary_start: { color: '#22c55e', icon: '🚩', label: 'Start' },
  primary_stop: { color: '#ef4444', icon: '🏁', label: 'Stop' },
  secondary: { color: '#3b82f6', icon: '📍', label: 'Point' },
};

export default function WalkDetailMap({ walk, followGps = false, lastReachedIndex = -1, nextIndex = -1 }) {
  const { t } = useLanguage();
  const trailPath = walk.trail_path || [];
  const isDrivingTour = walk.route_type === 'driving_audio_tour';

  // For driving tours, only show primary_start markers (the -PS segment-start points)
  // on the user-facing map. Secondary waypoints are used internally for audio
  // triggering only. The route line (Polyline) follows trail_path which preserves
  // the full sorted waypoint sequence.
  const allWaypoints = walk.waypoints || [];
  const waypoints = isDrivingTour
    ? allWaypoints.filter(wp => wp.waypoint_role === 'primary_start')
    : allWaypoints;

  const center = trailPath.length > 0
    ? [trailPath[0].lat, trailPath[0].lng]
    : [Number(walk.start_lat), Number(walk.start_lng)];

  return (
    // The street picture has real detail down to level 16 and nothing beyond it, so the
    // customer's map stops there instead of enlarging a blank tile. This ceiling lives on
    // the map (not on the tile layer): a tile layer capped at its own maxZoom draws
    // nothing at all above it, which is what blanked this map (see OfflineTileLayer).
    <MapContainer
      center={center}
      zoom={14}
      maxZoom={MAP_MAX_ZOOM}
      className="w-full h-full"
      style={{ minHeight: '300px' }}
    >
      <OfflineTileLayer url={MAP_TILE_URL} attribution={MAP_ATTRIBUTION} />

      <FitBoundsToTrail trailPath={trailPath} waypoints={waypoints} />

      {/* The recorded route line, unless this tour's "Show route line to customers"
          switch is off (Walk.show_route_line, set on the General tab — see
          DrivingPlayerMapModal for the full reasoning). Absent means shown. */}
      {walk.show_route_line !== false && splitTrailRuns(trailPath, walk.trail_breaks).map((run, ri) => run.length > 1 && (
        <Polyline
          key={`run-${ri}`}
          positions={run}
          pathOptions={{
            color: '#3b82f6',
            weight: 4,
            opacity: 0.85,
            dashArray: '10, 5',
          }}
        />
      ))}

      {waypoints.map((wp, i) => {
        const roleConfig = isDrivingTour
          ? (drivingRoleConfig[wp.waypoint_role] || drivingRoleConfig.secondary)
          : null;
        // The coloured marker PIN on the map itself still varies by role (green for a
        // driving tour's Start point, red for Stop, blue for a plain Point) — Enda's
        // objection is specifically to the "Start" WORD and the waypoint CODE appearing
        // in the popup's own text, not to the pins being visually distinguishable on the
        // map at a glance. Nothing below this line still reads the role's own label text
        // (see wpLabel's removal) — only its colour/icon for the pin.
        const iconConfig = roleConfig
          ? { color: roleConfig.color, icon: roleConfig.icon }
          : (waypointConfig[wp.type] || waypointConfig.landmark);
        const wpIcon = L.divIcon({
          className: 'custom-waypoint-marker',
          html: `<div style="width:32px;height:32px;border-radius:50%;background:${iconConfig.color};display:flex;align-items:center;justify-content:center;font-size:16px;box-shadow:0 2px 6px rgba(0,0,0,0.3);">${iconConfig.icon}</div>`,
          iconSize: [32, 32],
          iconAnchor: [16, 16],
        });
        // Every tour type carries the GPX point name as segment_title ("API1a-PS Car
        // park") — shown first so a walk's popup reads the same as a driving tour's.
        let wpName = wp.segment_title || wp.name || wp.segment_id;
        // Per Enda (repeated, explicit, unconditional): the popup on ANY waypoint, on
        // ANY tour type (walk, walkabout, or driving tour), and on EVERY screen that
        // shows this map — the real customer-facing page and this same component's use
        // inside the admin's own "Map Preview" alike — must show ONLY the plain
        // waypoint name. No "Start"/"Stop"/"Point" badge, no internal waypoint code,
        // no exceptions for an admin's own convenience. An earlier version of this
        // component kept the badge + code for the admin's own preview only (behind a
        // showInternalLabels prop) as what seemed like a reasonable working aid — Enda
        // corrected that directly: he never asked for that split, and it meant this bug
        // kept resurfacing on the one screen he actually looks at. showInternalLabels
        // has been removed entirely so there is no toggle left that could silently
        // bring the badge/code back on any screen, now or in the future.
        //
        // Some driving-tour titles were typed/imported with the code stuck on the
        // front of the text itself (e.g. "BOR1a-PS Start at Lidl car park Tsesmes",
        // straight from the GPX file's raw point name) — strip it off the front when
        // it's there. `wp.segment_id` (e.g. "BOR1") only ever covers the tour code +
        // location number — it never includes the per-point letter or the "-PS"
        // suffix, so stripping just that much left a "a-PS Start at..." fragment
        // sitting in front of the real title, which is exactly what Enda caught. Match
        // the WHOLE leading code instead, using the exact same naming-convention regex
        // already proven elsewhere in this codebase (parseWpNameSortKey in
        // DrivingTourWaypointEditor.jsx / SegmentScriptManager.jsx) —
        // <3-letter-tour-code><location-number><letter>[-PS] — rather than inventing a
        // second, possibly-inconsistent way of recognising the same thing.
        const codeMatch = wpName?.match(/^[A-Z]{3}\d+[a-z](?:-PS)?(?:\s|$)/);
        if (codeMatch) {
          wpName = wpName.slice(codeMatch[0].length).trim();
        } else if (wp.segment_id && wpName?.startsWith(wp.segment_id)) {
          // Fallback for a title that doesn't follow the letter-suffix convention at
          // all (e.g. hand-typed rather than GPX-imported) but still happens to start
          // with the plain segment_id code.
          wpName = wpName.slice(wp.segment_id.length).trim();
        }

        return (
        <Marker
          key={wp.segment_id || `${wp.lat},${wp.lng},${i}`}
          position={[wp.lat, wp.lng]}
          icon={wpIcon}
        >
          <Popup minWidth={160} maxWidth={220}>
            <div style={{ textAlign: 'center', padding: '4px' }}>
              <p style={{ fontWeight: '600', marginTop: 0, marginBottom: 0 }}>
                {wpName}
              </p>

              {wp.description && (
                <p style={{ fontSize: '12px', color: '#666', marginTop: '4px', marginBottom: 0 }}>
                  {wp.description}
                </p>
              )}

              {wp.image_url && (
                <img
                  src={wp.image_url}
                  alt={wpName}
                  style={{
                    marginTop: '8px',
                    borderRadius: '6px',
                    width: '100%',
                    maxHeight: '120px',
                    objectFit: 'cover',
                    display: 'block',
                  }}
                />
              )}
            </div>
          </Popup>
        </Marker>
        );
      })}

      {/* Two flags (test-walker feedback, 2026-12-02): where she last was, and the point
          she is heading for — the plain markers alone didn't show her place on the route. */}
      {!isDrivingTour && waypoints[lastReachedIndex] && (
        <Marker
          position={[waypoints[lastReachedIndex].lat, waypoints[lastReachedIndex].lng]}
          icon={createFlagIcon('#16a34a', '✓', t('detail.flagLast'))}
          zIndexOffset={1000}
          interactive={false}
        />
      )}
      {!isDrivingTour && waypoints[nextIndex] && nextIndex !== lastReachedIndex && (
        <Marker
          position={[waypoints[nextIndex].lat, waypoints[nextIndex].lng]}
          icon={createFlagIcon('#ea580c', '🚩', t('detail.flagNext'))}
          zIndexOffset={1000}
          interactive={false}
        />
      )}

      <LiveGpsMarker followUser={followGps} />
    </MapContainer>
  );
}