import React, { useEffect, useState } from 'react';
import { TileLayer, useMap } from 'react-leaflet';
import {
  MAP_TILE_URL,
  MAP_ATTRIBUTION,
  MAP_MAX_NATIVE_ZOOM,
  MAP_DEEP_ZOOM,
  MAP_DETAIL_TILE_URL,
  MAP_DETAIL_ATTRIBUTION,
  MAP_DETAIL_FROM_ZOOM,
} from '@/lib/mapTiles';

/**
 * The base map for the ADMIN editing screens (waypoint placement, trail points).
 *
 * One clean light-gray street map with no point-of-interest icons up to level 16 — the map
 * the whole app has always shown. From level 17 it hands over to aerial photography, because
 * the street service has no picture past 16 and enlarging it only produced giant blurry
 * street names. The aerial picture has no labels and no icons at all, so nothing competes
 * with the route line, the stop pins and their trigger circles.
 *
 * This is the same map BOR and WAR get — both use this component, so they cannot differ.
 */
function ZoomWatcher({ onZoom }) {
  const map = useMap();
  useEffect(() => {
    const report = () => onZoom(map.getZoom());
    report();
    map.on('zoomend', report);
    return () => map.off('zoomend', report);
  }, [map, onZoom]);
  return null;
}

export default function BaseTileLayer({ maxZoom = MAP_DEEP_ZOOM }) {
  const [zoom, setZoom] = useState(0);
  const showDetail = zoom >= MAP_DETAIL_FROM_ZOOM;

  return (
    <>
      <ZoomWatcher onZoom={setZoom} />
      {showDetail ? (
        <TileLayer
          url={MAP_DETAIL_TILE_URL}
          attribution={MAP_DETAIL_ATTRIBUTION}
          maxZoom={maxZoom}
          maxNativeZoom={MAP_DEEP_ZOOM}
        />
      ) : (
        <TileLayer
          url={MAP_TILE_URL}
          attribution={MAP_ATTRIBUTION}
          maxZoom={Math.min(maxZoom, MAP_MAX_NATIVE_ZOOM)}
          maxNativeZoom={MAP_MAX_NATIVE_ZOOM}
        />
      )}
    </>
  );
}