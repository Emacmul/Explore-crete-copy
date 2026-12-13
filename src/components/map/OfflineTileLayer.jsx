import { useEffect } from 'react';
import { useMap } from 'react-leaflet';
import L from 'leaflet';
import { cacheTile, getCachedTile } from '../offline/offlineStorage';
import { MAP_DEEP_ZOOM, MAP_MAX_NATIVE_ZOOM } from '@/lib/mapTiles';

// A 1x1 light-grey pixel — used only when a tile can be had neither from the network nor
// from the offline cache, so a missing tile reads as map background, not as a hole.
const BLANK_TILE =
  'data:image/gif;base64,R0lGODlhAQABAIAAAMLCwgAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==';

/**
 * A custom tile layer that:
 * 1. Loads tiles from the network (and keeps a copy in IndexedDB)
 * 2. Falls back to the cached copy when the network has nothing
 *
 * ZOOM CEILING — the bug that blanked the whole map (2026-12-13): this layer used to be
 * created with `maxZoom: MAP_MAX_ZOOM` (16), the level past which the street service has
 * no picture. Leaflet does NOT scale such a layer: in `GridLayer._setView` any zoom ABOVE
 * the layer's own maxZoom sets its tile zoom to `undefined`, and the layer then draws no
 * tiles at all. A compact old-town route fits the screen at zoom 17, so the customer map
 * went completely blank — no streets, no coastline — leaving only the route line and the
 * pins floating on nothing. The layer's maxZoom must therefore stay well above any zoom
 * the map can reach; `maxNativeZoom` (16) is what stops it asking the street service for
 * levels it has no picture for, and the customer-facing zoom ceiling belongs on each
 * MapContainer, not here.
 */
export default function OfflineTileLayer({ url, attribution }) {
  const map = useMap();

  useEffect(() => {
    const OfflineLayer = L.TileLayer.extend({
      createTile(coords, done) {
        const tile = document.createElement('img');
        tile.setAttribute('role', 'presentation');
        tile.alt = '';

        const tileUrl = this.getTileUrl(coords);

        // Leaflet keeps every tile hidden (visibility:hidden) until `done` is called for
        // it, so nothing below may ever leave it uncalled — an uncalled tile is an
        // invisible tile, and a screenful of them is what "no map at all" looks like.
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          done(null, tile);
        };
        const guard = setTimeout(finish, 10000);

        const showCachedOrBlank = () => {
          getCachedTile(tileUrl)
            .catch(() => null)
            .then((blob) => {
              if (!blob) {
                tile.src = BLANK_TILE;
                clearTimeout(guard);
                finish();
                return;
              }
              const objectUrl = URL.createObjectURL(blob);
              tile.onload = () => {
                URL.revokeObjectURL(objectUrl);
                clearTimeout(guard);
                finish();
              };
              tile.onerror = () => {
                URL.revokeObjectURL(objectUrl);
                tile.src = BLANK_TILE;
                clearTimeout(guard);
                finish();
              };
              tile.src = objectUrl;
            });
        };

        // The browser loads the picture itself, the way every other map on the web does,
        // so the tile appears as soon as the network has it.
        tile.onload = () => {
          clearTimeout(guard);
          finish();
          // Keep a copy for offline use, in the background. The browser normally answers
          // this second request from its own HTTP cache, so it costs nothing extra.
          fetch(tileUrl)
            .then((res) => (res.ok ? res.blob() : null))
            .then((blob) => blob && cacheTile(tileUrl, blob))
            .catch(() => {});
        };
        tile.onerror = () => {
          clearTimeout(guard);
          showCachedOrBlank();
        };

        tile.src = tileUrl;
        return tile;
      },
    });

    const layer = new OfflineLayer(url, {
      attribution,
      // See the note above: never the customer-facing ceiling.
      maxZoom: MAP_DEEP_ZOOM,
      maxNativeZoom: MAP_MAX_NATIVE_ZOOM,
      crossOrigin: true,
    });

    layer.addTo(map);
    return () => { map.removeLayer(layer); };
  }, [map, url, attribution]);

  return null;
}