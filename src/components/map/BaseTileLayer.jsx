import React, { useEffect, useState } from 'react';
import { TileLayer, useMap, useMapEvents } from 'react-leaflet';
import {
  MAP_TILE_URL,
  MAP_DETAIL_TILE_URL,
  MAP_ATTRIBUTION,
  MAP_MAX_NATIVE_ZOOM,
  MAP_DEEP_ZOOM,
  MAP_DETAIL_FROM_ZOOM,
} from '@/lib/mapTiles';

// Watches the map's zoom so the layer below can swap between the clean street map and the
// aerial imagery. Kept in its own component so it never re-renders the map's contents.
function ZoomWatcher({ onChange }) {
  const map = useMap();
  useEffect(() => { onChange(map.getZoom()); }, [map, onChange]);
  useMapEvents({ zoomend: (e) => onChange(e.target.getZoom()) });
  return null;
}

/**
 * The base map for the ADMIN editing screens (waypoint placement, trail points).
 *
 * Level 16 and below: the clean light-gray street map — no point-of-interest icons, no
 * colour, nothing but streets and coastline.
 * Level 17 and up: Esri's aerial imagery, because the light-gray service simply has no
 * detail past 16 — enlarging it is what produced the giant blurry street names. Imagery
 * carries no labels and no icons either, and it lets a waypoint be dropped on the exact
 * spot. See lib/mapTiles.js for the full reasoning.
 */
export default function BaseTileLayer({ maxZoom = MAP_DEEP_ZOOM }) {
  const [zoom, setZoom] = useState(null);
  const detailed = zoom !== null && zoom >= MAP_DETAIL_FROM_ZOOM;

  return (
    <>
      <ZoomWatcher onChange={setZoom} />
      {detailed ? (
        <TileLayer
          key="detail"
          url={MAP_DETAIL_TILE_URL}
          attribution={MAP_ATTRIBUTION}
          maxZoom={maxZoom}
          maxNativeZoom={MAP_DEEP_ZOOM}
        />
      ) : (
        <TileLayer
          key="base"
          url={MAP_TILE_URL}
          attribution={MAP_ATTRIBUTION}
          maxZoom={maxZoom}
          maxNativeZoom={MAP_MAX_NATIVE_ZOOM}
        />
      )}
    </>
  );
}