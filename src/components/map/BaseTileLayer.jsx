import React from 'react';
import { TileLayer } from 'react-leaflet';
import {
  MAP_TILE_URL,
  MAP_ATTRIBUTION,
  MAP_MAX_NATIVE_ZOOM,
  MAP_DEEP_ZOOM,
} from '@/lib/mapTiles';

/**
 * The base map for the ADMIN editing screens (waypoint placement, trail points).
 *
 * One single layer, one single look, at every zoom level: the clean light-gray street map
 * with no point-of-interest icons and no colour.
 *
 * It used to swap to aerial photography from level 17 up (because the light-gray service
 * has no detail past 16). Enda, 2026-12-13: that swap is what made the map "look completely
 * different" the moment he zoomed in to place a waypoint, and the pale red trigger circles
 * and the blue route line all but vanished against dark rooftops. Consistency matters more
 * than sharpness here, so the street map now simply stays: past level 16 Leaflet enlarges
 * the level-16 picture (softer, never a different map), which is exactly how the screen
 * behaved for the first year of this app.
 */
export default function BaseTileLayer({ maxZoom = MAP_DEEP_ZOOM }) {
  return (
    <TileLayer
      url={MAP_TILE_URL}
      attribution={MAP_ATTRIBUTION}
      maxZoom={maxZoom}
      maxNativeZoom={MAP_MAX_NATIVE_ZOOM}
    />
  );
}