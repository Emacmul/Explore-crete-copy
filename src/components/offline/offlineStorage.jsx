/**
 * Offline storage for walks.
 *
 * Platform-specific storage operations are delegated to offlineStorageService.
 * This module preserves the original API names as a thin facade so existing
 * consumers do not need to change their imports.
 */

import * as offlineStorageService from '@/lib/offlineStorageService';
import { splitTrailRuns } from '@/lib/routeExport';
import { ensureVerifiedClip } from '@/lib/audioIntegrity';
import { storageKeyFor, familyIdOf, langOf } from '@/lib/offlineKeys';
import { MAP_TILE_URL } from '@/lib/mapTiles';

export const saveWalkOffline = offlineStorageService.saveWalkData;
export const getOfflineWalk = offlineStorageService.getWalkData;
export const getAllOfflineWalks = offlineStorageService.getAllWalkData;
export const removeOfflineWalk = offlineStorageService.removeWalkData;
export const isWalkSavedOffline = offlineStorageService.isWalkDataSaved;

// True when the saved copy of `walkId` may be managed (replaced/removed) by THIS account.
// Every saved record carries the downloader's email as `_owner_email` (see saveWalkData),
// so on a shared phone a second account looking at a tour it doesn't own must NOT delete
// the first account's download — the record belongs to someone else, and that owner's own
// next login (where the access checks below actually apply to them) handles its cleanup.
// Records saved before owner-stamping existed have no `_owner_email`; those can only have
// been downloaded by whoever used this browser before, so they're treated as the current
// account's — keeping the original U-04 cleanup working for the owner's own login.
export async function isWalkSavedOfflineFor(walkId, ownerEmail) {
  // Every saved language of this tour counts: the question is whether THIS account may
  // manage the tour's downloads on this device.
  const owner = (ownerEmail || '').toLowerCase().trim() || null;
  const all = await offlineStorageService.getAllWalkData();
  const copies = all.filter((w) => familyIdOf(w) === walkId);
  if (copies.length === 0) return false;
  return copies.some((saved) => saved._owner_email == null || saved._owner_email === owner);
}
export const isWalkOutdated = offlineStorageService.isWalkDataOutdated;
export const cacheTile = offlineStorageService.cacheTile;
export const getCachedTile = offlineStorageService.getCachedTile;

/**
 * Pre-cache all map tiles for a given trail bounding box at zoom levels 12–16.
 * Returns { total, cached } counts.
 */
export async function preCacheWalkTiles(walk, onProgress) {
  // Exactly the URL the live map requests (see lib/mapTiles.js) — the cache is keyed by
  // URL, so a downloaded tour's tiles only match if both sides ask for the same address.
  const tileUrl = (z, x, y) =>
    MAP_TILE_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y);

  const lat2tile = (lat, zoom) =>
    Math.floor(((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2) * Math.pow(2, zoom));
  const lng2tile = (lng, zoom) =>
    Math.floor((lng + 180) / 360 * Math.pow(2, zoom));

  // One coverage box per trail run (broken at cuts) plus a box for the waypoints
  // and start point. A box per run — instead of one box over every trail point —
  // means a large gap between two cut sections doesn't pull in a huge rectangle
  // of irrelevant tiles over the gap; only the areas the hiker visits are cached.
  const PAD = 0.02; // degrees padding (~2km) around each box
  const boxes = [];
  for (const run of splitTrailRuns(walk.trail_path || [], walk.trail_breaks)) {
    if (run.length === 0) continue;
    boxes.push(run.map(([lat, lng]) => ({ lat, lng })));
  }
  const extraPoints = [
    ...(walk.waypoints || []),
    { lat: walk.start_lat, lng: walk.start_lng },
  ].filter(p => p.lat && p.lng);
  if (extraPoints.length) boxes.push(extraPoints);

  if (boxes.length === 0) return { total: 0, cached: 0 };

  const tileSet = new Set(); // dedupe "z:x:y" across overlapping boxes
  for (const pts of boxes) {
    const lats = pts.map(p => p.lat);
    const lngs = pts.map(p => p.lng);
    const minLat = Math.min(...lats) - PAD;
    const maxLat = Math.max(...lats) + PAD;
    const minLng = Math.min(...lngs) - PAD;
    const maxLng = Math.max(...lngs) + PAD;
    for (let z = 12; z <= 16; z++) {
      const x0 = lng2tile(minLng, z);
      const x1 = lng2tile(maxLng, z);
      const y0 = lat2tile(maxLat, z);
      const y1 = lat2tile(minLat, z);
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          tileSet.add(`${z}:${x}:${y}`);
        }
      }
    }
  }

  const tilesToFetch = [...tileSet].map(key => {
    const [z, x, y] = key.split(':').map(Number);
    return { z, x, y };
  });

  let cached = 0;
  const total = tilesToFetch.length;

  // Batch fetch with concurrency limit of 4
  const batchSize = 4;
  for (let i = 0; i < tilesToFetch.length; i += batchSize) {
    const batch = tilesToFetch.slice(i, i + batchSize);
    await Promise.all(batch.map(async ({ z, x, y }) => {
      const url = tileUrl(z, x, y);
      try {
        const res = await fetch(url);
        if (res.ok) {
          const blob = await res.blob();
          await offlineStorageService.cacheTile(url, blob);
          cached++;
        }
      } catch { /* skip on error */ }
      if (onProgress) onProgress(Math.round((cached / total) * 100));
    }));
  }

  return { total, cached };
}

export const getCachedAudio = offlineStorageService.getCachedAudio;
export const cacheAudio = offlineStorageService.cacheAudio;

/**
 * Every audio URL referenced by a walk — waypoint trigger clips plus all segment
 * narration audio (production finished audio, with draft/final audio as fallback).
 * Used both to pre-download for offline and to clean up when a walk is removed.
 */
export function collectWalkAudioUrls(walk) {
  const urls = new Set();
  (walk?.waypoints || []).forEach(wp => {
    if (wp.audio_clip_url) urls.add(wp.audio_clip_url);
  });
  (walk?.segment_scripts || []).forEach(s => {
    if (s.finished_audio_url) urls.add(s.finished_audio_url);
    if (s.final_audio_url) urls.add(s.final_audio_url);
    if (s.combined_audio_url) urls.add(s.combined_audio_url);
  });
  // The spoken system alerts (off-route, driving too fast; the GPS-lost and GPS-weak alerts
  // were removed on 2026-12-15 per Enda, so their audio is no longer downloaded) — the
  // driver's ONLY eyes-free warning that the tour has stopped triggering. Per Enda's BOR
  // road test (2026-10-24): GPS loss and cell-signal loss go together in a gorge, so a
  // no-signal alert that isn't in the "Stay Safe Offline" download can't stream while
  // it's needed most and falls back to the built-in voice (or nothing). Cached here,
  // the tour's own PCV (Professional Cloned Voice) alert plays offline exactly like the
  // narration. Cleanup paths (removeWalkFullyOffline/replaceWalkOffline) reuse this list,
  // so these files are removed/swapped with everything else automatically.
  [
    walk?.off_route_audio_url,
    walk?.speed_hint_audio_url,
  ].forEach(u => { if (u) urls.add(u); });
  return [...urls].filter(Boolean);
}

/**
 * Pre-download all narration audio for a walk into IndexedDB so it plays offline.
 *
 * Every clip is PROVEN complete before it counts (see lib/audioIntegrity.js): size, file header,
 * read-back from storage, and a test-load in the phone's own audio player. A clip already stored
 * from an earlier download is re-checked too, and replaced if it is cut short. A clip that never
 * passes is listed in `failed` (with the waypoint's name) and is NOT counted as cached, so the
 * tour is never marked "saved" with a bad clip in it.
 * Returns { total, cached, failed: [{ url, name, reason }] }.
 */
export async function preCacheWalkAudio(walk, onProgress) {
  const urls = collectWalkAudioUrls(walk);
  const total = urls.length;
  const nameFor = (url) => {
    const wp = (walk?.waypoints || []).find(w => w.audio_clip_url === url);
    return wp ? (wp.segment_title || wp.name || wp.segment_id || 'a stop') : 'a narration clip';
  };
  let done = 0;
  let cached = 0;
  const failed = [];

  for (const url of urls) {
    try {
      const result = await ensureVerifiedClip(url);
      if (result.ok) cached++;
      else failed.push({ url, name: nameFor(url), reason: result.reason });
    } catch (err) {
      failed.push({ url, name: nameFor(url), reason: err?.message || 'unknown' });
    }
    done++;
    if (onProgress) onProgress(total ? Math.round((done / total) * 100) : 100);
  }

  return { total, cached, failed };
}

/**
 * Remove a walk and its downloaded audio from offline storage. Tiles are left in
 * place — their bounding boxes overlap between walks, so they're harmless to keep
 * and expensive to re-fetch.
 */
// `lang` removes ONE narration language's download; without it, every language of the tour
// goes (used when access to the whole tour was withdrawn or refunded).
export async function removeWalkFullyOffline(walkId, lang = null) {
  const all = await offlineStorageService.getAllWalkData();
  const targets = all.filter((w) => familyIdOf(w) === walkId && (lang == null || langOf(w) === lang));
  for (const saved of targets) {
    await offlineStorageService.removeAudioUrls(collectWalkAudioUrls(saved));
    // `saved.id` is the stored slot key (a pre-per-language download keeps the plain tour id).
    await offlineStorageService.removeWalkData(saved.id);
  }
}

// Save a walk into its stable family slot, replacing the previous language record when the
// active narration has swapped. When the active record changes (a new translation became
// available for a tour the customer already owns), the previous record's narration audio is
// removed first so the swap genuinely replaces the download instead of leaving an
// orphaned, silently-useless copy beside it (point 5). `walk.id` is the stable family id
// (set by getWalkCatalog); `walk._active_id` identifies the specific language record.
//
// `ownerEmail` — the signed-in account doing the saving — is stamped on the record (see
// saveWalkData) so a different account signed in on the same browser later can't see or
// select this walk's protected content offline (audit finding U-04, 2026-09-09 review).
export async function replaceWalkOffline(walk, ownerEmail) {
  const key = storageKeyFor(walk);
  const existing = (await offlineStorageService.getWalkData(key))
    // A download saved before per-language slots existed lives under the plain tour id.
    || (await offlineStorageService.getWalkData(walk.id));
  // Only the SAME language is a replacement — another language is a separate download.
  if (existing && langOf(existing) === langOf(walk)) {
    const oldAudio = collectWalkAudioUrls(existing);
    // A swap is normally detected by the active-record marker changing. Downloads saved
    // before that marker existed have no _active_id, so for that legacy case fall back to
    // comparing the narration audio URL sets — if they differ, the language really did swap
    // and the old audio should be removed (otherwise the very first swap leaves an
    // orphaned, unused copy on device, once). A same-language refresh keeps matching URL
    // sets, so no cleanup runs and audio isn't needlessly re-downloaded.
    const newAudio = collectWalkAudioUrls(walk);
    const markerSwap = !!(existing._active_id && walk._active_id && existing._active_id !== walk._active_id);
    const legacySwap = !existing._active_id && !sameAudioSet(oldAudio, newAudio);
    if (markerSwap || legacySwap) {
      await offlineStorageService.removeAudioUrls(oldAudio);
    }
  }
  await offlineStorageService.saveWalkData(walk, ownerEmail);
  // Migrate a legacy slot: once this language is saved under its own key, the old
  // plain-tour-id row would otherwise linger as a duplicate.
  if (existing && existing.id === walk.id && key !== walk.id) {
    await offlineStorageService.removeWalkData(walk.id);
  }
}

function sameAudioSet(a, b) {
  if (a.length !== b.length) return false;
  const bs = new Set(b);
  return a.every(u => bs.has(u));
}