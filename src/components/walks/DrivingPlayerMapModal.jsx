import React, { useEffect, useRef } from 'react';
import { MapContainer, Marker, Circle, Polyline, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import OfflineTileLayer from '@/components/map/OfflineTileLayer';
import { splitTrailRuns } from '@/lib/routeExport';
import { MAP_TILE_URL, MAP_ATTRIBUTION } from '@/lib/mapTiles';

// Blue position dot — the same visual language as WalkDetailMap's LiveGpsMarker, so the
// "you are here" meaning is identical everywhere in the app.
const positionIcon = L.divIcon({
  className: '',
  html: `<div style="
    width: 18px; height: 18px;
    background: #2563eb;
    border: 3px solid white;
    border-radius: 50%;
    box-shadow: 0 0 0 3px rgba(37,99,235,0.3);
  "></div>`,
  iconSize: [18, 18],
  iconAnchor: [9, 9],
});

// If the map opened before the first live fix arrived (GPS still settling), re-centre
// once on that first position; after that the driver pans/zooms freely and the map
// never fights them by re-centring on every subsequent fix.
function CenterOnFirstFix({ position }) {
  const map = useMap();
  const centeredRef = useRef(false);
  useEffect(() => {
    if (!position || centeredRef.current) return;
    centeredRef.current = true;
    map.setView([position[0], position[1]], Math.max(map.getZoom(), 16));
  }, [position, map]);
  return null;
}

/**
 * Full-screen "Show map" overlay for DrivingTourPlayer (Enda, 2026-10-24): a driver who
 * loses their bearings opens this straight from the player's control row. The parent
 * pauses the tour the moment this opens (exactly like the Pause button — narration stops
 * instantly), so there is no narration talking over the map. Closing it does NOT resume:
 * the driver lands back in the app and presses Resume themselves once oriented.
 *
 * Uses OfflineTileLayer (not a plain network TileLayer) so the map keeps working from the
 * same offline tile cache the downloaded tour already uses — a driver checking their
 * bearings is exactly the low-signal moment a network-only map would fail. A DriveAbout
 * also gets the tour's route line (same styling as WalkDetailMap) so "where am I relative
 * to the road" is answerable at a glance, plus a live position marker with its accuracy
 * circle. A WalkAbout does NOT get the line — see showRouteLine below.
 * currentPos/gpsAccuracy arrive as props from the player's own GPS watch (which stays
 * running while paused), so no second watcher is spawned here.
 */
export default function DrivingPlayerMapModal({ walk, currentPos, gpsAccuracy, focusPoint, onClose, t }) {
  const trailPath = walk?.trail_path || [];
  // Per Enda (2026-12-13): a WalkAbout is done stop by stop — nobody walks the recorded
  // track itself, and on the ground that track cuts across buildings and closes gaps where
  // the phone's GPS drifted, so on screen it reads as a badly drawn route rather than a
  // guide. It is therefore not drawn on a WalkAbout's customer map at all; the street map
  // and the position dot carry "where am I" on their own. Walks/Hikes and DriveAbouts keep
  // their line, because there the line IS the route you follow. The admin editors keep it
  // too — that line is the surface waypoints are placed on.
  const showRouteLine = walk?.tour_category !== 'WBT';
  // With no live fix (GPS lost, or the tour stopped), focusPoint is the last stop the
  // driver actually reached — the map opens there rather than jumping back to the tour's
  // very start, which is what made "where was I?" unanswerable before.
  const shownPos = currentPos || focusPoint || null;
  const center = shownPos
    || (trailPath.length > 0
      ? [trailPath[0].lat, trailPath[0].lng]
      : [Number(walk?.start_lat) || 35.24, Number(walk?.start_lng) || 24.81]);

  return (
    <div className="fixed inset-0 z-[80] bg-slate-950 flex flex-col">
      {/* Header — Close is a solid, high-contrast, bold button (the driver-controls
          house style) so it's findable at a glance and hard to miss-tap. */}
      <div className="flex items-center justify-between gap-3 px-4 py-3 bg-slate-900 border-b border-slate-700 shrink-0">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-100 truncate">{t('player.mapTitle')}</p>
          {walk?.name && <p className="text-xs text-slate-400 truncate">{walk.name}</p>}
        </div>
        <Button
          type="button"
          onClick={onClose}
          className="shrink-0 gap-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-base px-6 h-11 shadow-lg shadow-blue-900/40"
        >
          <X className="w-5 h-5" /> {t('player.closeMap')}
        </Button>
      </div>

      {/* The map itself. Leaflet's own zoom controls (+/-, top-left) adjust the zoom
          level, and pinch/scroll zoom work too; the driver pans freely. */}
      <div className="flex-1 min-h-0">
        <MapContainer center={center} zoom={16} className="w-full h-full">
          <OfflineTileLayer url={MAP_TILE_URL} attribution={MAP_ATTRIBUTION} />
          <CenterOnFirstFix position={shownPos} />

          {showRouteLine && splitTrailRuns(trailPath, walk?.trail_breaks).map((run, ri) => run.length > 1 && (
            <Polyline
              key={`run-${ri}`}
              positions={run}
              pathOptions={{ color: '#3b82f6', weight: 4, opacity: 0.85, dashArray: '10, 5' }}
            />
          ))}

          {shownPos && (
            <>
              {/* Accuracy circle only for a real live fix — a stale "last known" point has
                  no accuracy to draw. */}
              {currentPos && (
                <Circle
                  center={currentPos}
                  radius={gpsAccuracy || 20}
                  pathOptions={{ color: '#2563eb', fillColor: '#2563eb', fillOpacity: 0.1, weight: 1 }}
                />
              )}
              <Marker position={shownPos} icon={positionIcon} zIndexOffset={1000} />
            </>
          )}
        </MapContainer>
      </div>
    </div>
  );
}