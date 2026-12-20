import React from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  X, Clock, Route, TrendingUp, MapPin, AlertTriangle,
  Eye, Droplets, TreePine, Navigation, Crosshair, ShieldAlert,
  CheckCircle2, Circle, RotateCcw, Mountain, FlaskConical, Home, ChevronRight, Camera, Languages
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import WalkDetailMap from '../map/WalkDetailMap';
import DownloadButton from './DownloadButton';
import { preCacheWalkAudio } from '../offline/offlineStorage';
import WalkProgressBar from './WalkProgressBar';
import DrivingModeNotice from './DrivingModeNotice';
import DrivingTourPlayer from './DrivingTourPlayer';
import SafetyNotesCard from './SafetyNotesCard';
import InAppCamera from './InAppCamera';
import { getWaypointImages, getWaypointCaptions } from '@/lib/waypointImages';
import WaypointPhotoLightbox from './WaypointPhotoLightbox';
import WalkPaywall from './WalkPaywall';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { UI_LANGUAGES } from '@/lib/i18n';
import { useOfflineWalks } from '../offline/useOfflineWalks';
import { useAuth } from '@/lib/AuthContext';
import { getDeviceId } from '@/lib/deviceId';
import { recordSafetyConfirmation, queueSafetyConfirmation, newClientRef } from '@/lib/safetyConfirmationQueue';

const difficultyColors = {
  easy: 'bg-green-100 text-green-700',
  moderate: 'bg-amber-100 text-amber-700',
  challenging: 'bg-orange-100 text-orange-700',
  difficult: 'bg-red-100 text-red-700',
};

const waypointIcons = {
  start: { icon: Navigation, color: 'text-green-600', bg: 'bg-green-100' },
  end: { icon: MapPin, color: 'text-red-600', bg: 'bg-red-100' },
  turnoff: { icon: Navigation, color: 'text-amber-600', bg: 'bg-amber-100' },
  danger: { icon: AlertTriangle, color: 'text-red-600', bg: 'bg-red-100' },
  viewpoint: { icon: Eye, color: 'text-purple-600', bg: 'bg-purple-100' },
  water: { icon: Droplets, color: 'text-blue-600', bg: 'bg-blue-100' },
  rest_area: { icon: TreePine, color: 'text-emerald-600', bg: 'bg-emerald-100' },
  landmark: { icon: MapPin, color: 'text-indigo-600', bg: 'bg-indigo-100' },
  kafeneon: { icon: TreePine, color: 'text-amber-600', bg: 'bg-amber-100' },
  wildlife_spot: { icon: Eye, color: 'text-green-600', bg: 'bg-green-100' },
  church: { icon: MapPin, color: 'text-yellow-600', bg: 'bg-yellow-100' },
  ruins: { icon: MapPin, color: 'text-orange-600', bg: 'bg-orange-100' },
  abandoned_settlement: { icon: MapPin, color: 'text-slate-600', bg: 'bg-slate-100' },
};

// Haversine distance between two {lat,lng} points in km — used only to auto-detect when the
// walker's GPS position comes close to a waypoint, so it can be ticked off automatically.
function haversineKm(a, b) {
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLon = (b.lng - a.lng) * Math.PI / 180;
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) *
    Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

const REACHED_PROXIMITY_KM = 0.06; // ~60m — close enough to count as "you were here"

function reachedStorageKey(walkId) {
  return `explore_crete_reached__${walkId}`;
}

// A stable per-waypoint key for tracking "reached" state. Waypoints don't carry their own id
// field, only a segment_id (e.g. "MXR14"), so fall back to position in the list if that's ever
// missing rather than breaking the whole feature.
function waypointKey(waypoint, index) {
  return waypoint.segment_id || `idx-${index}`;
}

// If a walker's last tick on this walk was longer ago than this, treat it as a new attempt and
// start with a clean slate rather than resuming old progress — many walkers (flower enthusiasts
// especially, per Anoushka) repeat the same walk several times a month and each time is a fresh
// go, not a continuation. Set generously long (18h) so a single long day-hike, or briefly
// backgrounding the app for a phone call, never gets mistaken for "a different day".
const REACHED_STALE_MS = 18 * 60 * 60 * 1000;

// previewMode: used by the Admin/Narrator editor's Preview tab. There, the customer
// "Start Tour" gate (saved offline + safety notes confirmed) can never be satisfied —
// the editor has no offline download and no safety-confirmation flow — so without this
// the map and waypoint list never rendered at all (Enda's report on KIS, 2026-10-12).
// In preview mode both are always shown; nothing customer-facing changes.
export default function WalkDetail({ walk, onClose, accessible = true, allWalks = [], onSelectRelatedWalk, previewMode = false, onPickLanguage = null, languageLoading = false }) {
  const [followGps, setFollowGps] = React.useState(false);
  const [started, setStarted] = React.useState(false);
  // GUIDE tour (Enda, 2026-12-20): the app's own help guide, "Exploring Explore Crete", is
  // watched at home as one short video per stop. It has no route to walk, so it has no Stay
  // Safe Offline download, no safety notes, no map and no GPS ticking, and it opens with its
  // stops already showing. Only an Admin can mark a tour as a guide tour (TourDisplayToggles;
  // the server never accepts guide_tour from a narrator), and only a Walk/Hike-type tour: every
  // REAL tour keeps the full Stay Safe Offline + safety-notes gate below, which no customer
  // can ever switch off.
  const isGuideTour = walk?.guide_tour === true && walk?.route_type !== 'driving_audio_tour';
  // Admin/narrator preview bypasses the Start gate entirely (see previewMode above).
  const effectiveStarted = started || previewMode || isGuideTour;
  const { t } = useLanguage();
  const { token, user } = useAuth();
  const { isDownloaded } = useOfflineWalks();
  const savedOffline = isDownloaded(walk.id, walk._active_lang);

  // Re-check of the saved narration clips (2026-09-21). A tour saved on an earlier version, or on
  // a shaky connection, may hold clips that are cut short - the phone would play them cut short
  // (Enda's BOR road tests: 3 and 5 seconds of long clips). Whenever a saved tour is opened with a
  // connection, every stored clip is proven complete, and any bad one is downloaded again. Runs
  // once per tour per opening. A clip that cannot be repaired is named on screen.
  const [audioCheck, setAudioCheck] = React.useState({ state: 'idle', failed: [] });
  const [audioCheckNonce, setAudioCheckNonce] = React.useState(0);
  React.useEffect(() => {
    if (!savedOffline || typeof navigator === 'undefined' || navigator.onLine === false) return undefined;
    let cancelled = false;
    setAudioCheck({ state: 'checking', failed: [] });
    preCacheWalkAudio(walk, () => {})
      .then((res) => { if (!cancelled) setAudioCheck({ state: res.failed.length ? 'problem' : 'ok', failed: res.failed }); })
      .catch(() => { if (!cancelled) setAudioCheck({ state: 'idle', failed: [] }); });
    return () => { cancelled = true; };
  }, [walk?.id, savedOffline, audioCheckNonce]);

  // Per Enda (follow-up 184): "Before You Set Off" is easy to scroll past without reading
  // — until something goes wrong. The customer must tap Confirm before Start Walk/Start
  // Tour becomes active, and every tap is logged to the database (logSafetyConfirmation),
  // snapshotting the exact safety_notes text they saw. Deliberately asked fresh every time
  // a walk's details are opened, not remembered — so it resets both on a genuine fresh
  // mount AND when switching directly from one open walk to a different one without
  // closing first (the list stays visible beside the detail panel on a wide screen, so
  // that direct switch is a real path, not just a remount).
  const [safetyConfirmed, setSafetyConfirmed] = React.useState(false);
  const [confirmSubmitting, setConfirmSubmitting] = React.useState(false);
  React.useEffect(() => {
    setSafetyConfirmed(false);
  }, [walk?.id]);

  // Per Enda: tapping "Start Walk" should scroll straight to the progress view (map +
  // Key Points) that replaces the button — it didn't, leaving the screen sitting on the
  // now-gone Start Walk button with the new content rendered below, out of view. The
  // progress section doesn't exist in the DOM until `started` actually flips true and
  // React re-renders with it, so this has to be an effect (fires right after that render)
  // rather than something done inline in the button's own click handler.
  const progressSectionRef = React.useRef(null);
  React.useEffect(() => {
    if (started && progressSectionRef.current) {
      progressSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [started]);

  const handleConfirmSafety = () => {
    if (safetyConfirmed || confirmSubmitting) return;
    setConfirmSubmitting(true);
    // Only the tour identity, the language being read and which downloaded version this is
    // are sent — the server reads the tour's own code, name and safety-notes text (and the
    // fingerprint of that text) from the pinned published version itself, so the stored
    // record can never be a client-forged "confirmed text" (2026-09-25 review, "safety
    // record can be falsified").
    //
    // `walk._active_id` is the exact published version this downloaded copy was made from,
    // so a confirmation of an older version still points at that version's wording after a
    // newer one is published.
    const entry = {
      client_ref: newClientRef(),
      email: user?.email || '',
      walk_id: walk._family_id || walk.id,
      active_lang: walk._active_lang || 'English',
      version_id: walk._active_id || '',
      device_id: getDeviceId(),
      confirmed_at: new Date().toISOString(),
      captured_offline: typeof navigator !== 'undefined' && navigator.onLine === false,
    };
    // Written to the device SYNCHRONOUSLY first, and only removed once the server accepts it
    // (2026-12-13) — so the acknowledgement survives app closure, a restart and lost
    // connectivity. That is also why the gate opens right away: someone at a trailhead with
    // no signal must never wait on a request to start their downloaded tour.
    queueSafetyConfirmation(entry);
    setConfirmSubmitting(false);
    setSafetyConfirmed(true);
    // Sends now if there is a connection; otherwise it waits on the device for
    // SafetyConfirmationSync to send when one returns. Never throws.
    recordSafetyConfirmation(entry, token).catch(() => {});
  };

  // Start Walk/Start Tour needs BOTH: the tour saved offline (so it keeps working with no
  // signal) AND the safety notes actively confirmed (so it's a genuine, logged read, not
  // just something scrolled past).
  const canStart = savedOffline && safetyConfirmed;

  // Per Enda (2026-09-27): waypoint photos were shown as static thumbnails only.
  // A customer mid-tour needs to tap one for a closer look — it opens as a
  // full-screen viewer OVERLAYING the current screen (WaypointPhotoLightbox),
  // so the tour, the narration audio and the GPS watch all keep running
  // underneath instead of the app navigating away. Null when closed.
  const [photoViewer, setPhotoViewer] = React.useState(null); // { images: string[], index: number }

  // In-app camera for walks/hikes (Enda, 2026-11-19): exactly the overlay the driving player
  // already offers, so taking a photo never means leaving the app — on many Android phones
  // the phone's own camera app discards the browser tab, which would lose this walk, its map
  // and its GPS tracking.
  const [cameraOpen, setCameraOpen] = React.useState(false);

  // If the offline copy is removed (e.g. from "My Library", to free up phone storage)
  // while this exact tour is still open and already started, the gate must re-lock
  // immediately, not just the next time this screen happens to be opened fresh — someone
  // could otherwise keep using the map/tracking on a tour they just removed, until they
  // navigated away. Re-downloading later correctly requires going through this same gate
  // again, since `started` only reflects the CURRENT session's offline status.
  React.useEffect(() => {
    if (!savedOffline) setStarted(false);
  }, [savedOffline]);

  const isDrivingTour = walk?.route_type === 'driving_audio_tour';

  // Per Enda: on a driving tour the Start Tour button lives at the TOP of this screen, but
  // the two things that unlock it (Stay Safe Offline, and confirming the safety notes) are
  // further down — so after finishing both he was left at the bottom and had to scroll all
  // the way back up. The moment the tour becomes startable (offline saved AND safety
  // confirmed, in either order), scroll the player back into view. Fires only on the
  // not-ready -> ready change, so it never yanks the screen around afterwards.
  const drivingPlayerWrapRef = React.useRef(null);
  const wasCanStartRef = React.useRef(false);
  React.useEffect(() => {
    const was = wasCanStartRef.current;
    wasCanStartRef.current = canStart;
    if (!isDrivingTour || !canStart || was) return;
    const el = drivingPlayerWrapRef.current;
    if (el && typeof el.scrollIntoView === 'function') {
      // Wait one frame so the confirmed/offline banners have finished re-rendering first.
      requestAnimationFrame(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  }, [canStart, isDrivingTour]);
  // Opening a different tour starts the "was ready" memory afresh.
  React.useEffect(() => {
    wasCanStartRef.current = false;
  }, [walk?.id]);

  // For driving tours, only show primary_start (the -PS segment-start points) to users.
  // Secondary waypoints are used internally for audio triggering only and are never
  // exposed in the user-facing UI. The route line still follows the full waypoint
  // sequence via trail_path.
  const waypoints = isDrivingTour
    ? (walk?.waypoints || []).filter(wp => wp.waypoint_role === 'primary_start')
    : (walk?.waypoints || []);

  // Reached-waypoint tracking (Walk/Hike only) — lets a walker tick off each point as they pass
  // it, so on a long route (some have 50-60 waypoints) they can always find their way back to
  // the last point they recognise if they lose the trail. Saved to this device so it survives
  // closing and reopening the app mid-walk. Not used for driving tours, which navigate by audio
  // instead.
  const [reachedIds, setReachedIds] = React.useState(() => {
    if (!walk?.id) return new Set();
    try {
      const raw = localStorage.getItem(reachedStorageKey(walk.id));
      if (!raw) return new Set();
      const saved = JSON.parse(raw);
      // Old format was a plain array with no timestamp — treat that as fresh rather than
      // discarding it, since we can't tell its age.
      if (Array.isArray(saved)) return new Set(saved);
      if (saved && Array.isArray(saved.ids)) {
        const age = Date.now() - (saved.updatedAt || 0);
        if (age > REACHED_STALE_MS) {
          localStorage.removeItem(reachedStorageKey(walk.id));
          return new Set();
        }
        return new Set(saved.ids);
      }
      return new Set();
    } catch (err) {
      return new Set();
    }
  });

  const persistReached = React.useCallback((nextSet) => {
    if (!walk?.id) return;
    try {
      localStorage.setItem(
        reachedStorageKey(walk.id),
        JSON.stringify({ ids: Array.from(nextSet), updatedAt: Date.now() })
      );
    } catch (err) {
      // Storage full or unavailable — not fatal, the walker just loses the saved tick-marks
      // if they close the app, ticking still works for the rest of this session.
    }
  }, [walk?.id]);

  const toggleReached = (key) => {
    setReachedIds(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      persistReached(next);
      return next;
    });
  };

  const resetProgress = () => {
    setReachedIds(new Set());
    persistReached(new Set());
  };

  // Automatically tick off any waypoint the walker's GPS passes close to. This only adds
  // ticks, never removes one — if GPS is unreliable in the mountains (as it often is on
  // Crete) the walker's own manual taps always take priority and are never overridden.
  React.useEffect(() => {
    if (!walk?.id || isDrivingTour || isGuideTour) return;
    if (!navigator.geolocation) return;

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const userPos = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setReachedIds(prev => {
          let changed = false;
          const next = new Set(prev);
          waypoints.forEach((wp, index) => {
            if (wp.lat == null || wp.lng == null) return;
            const key = waypointKey(wp, index);
            if (next.has(key)) return;
            if (haversineKm({ lat: wp.lat, lng: wp.lng }, userPos) <= REACHED_PROXIMITY_KM) {
              next.add(key);
              changed = true;
            }
          });
          if (changed) {
            persistReached(next);
            return next;
          }
          return prev;
        });
      },
      () => { /* GPS unavailable — manual ticking still works fine without it */ },
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 }
    );

    return () => navigator.geolocation.clearWatch(watchId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walk?.id, isDrivingTour, isGuideTour]);

  if (!walk) return null;

  // Related tours (per Enda, 2026-09-22) — walk.related_tour_codes is an admin-entered,
  // comma-separated list of OTHER tours' `code` values. Each code is looked up against
  // allWalks (the same catalogue the tour list uses) and kept only if that tour exists
  // AND is itself published (`approved`) — a code with no match yet (the related tour
  // hasn't been built) or one that's still a draft is silently skipped, never shown as
  // locked or "coming soon" (a new tour can take 6-7 months to go from idea to published,
  // so a permanent "coming soon" chip would just be misleading for all that time).
  const relatedCodes = (walk.related_tour_codes || '').split(',').map(c => c.trim()).filter(Boolean);
  const relatedWalks = relatedCodes
    .map(code => allWalks.find(w => w.code === code && w.approved !== false && w.id !== walk.id))
    .filter(Boolean);

  // The furthest-along waypoint reached so far, so it can be highlighted distinctly — this is
  // the point a lost walker is most likely to recognise and be able to navigate back to.
  const lastReachedIndex = waypoints.reduce((last, wp, index) => (
    reachedIds.has(waypointKey(wp, index)) ? index : last
  ), -1);

  // The point straight after the last one reached — the map flags that one as "Next stop",
  // so a walker can see both where she was and what she is heading for (test-walker
  // feedback, 2026-12-02). Before anything is ticked this is the route's own first point.
  const nextWaypointIndex = lastReachedIndex + 1 < waypoints.length ? lastReachedIndex + 1 : -1;

  // Highest point on the route — shown in the header for walk/hike tours so walkers with
  // blood-pressure or altitude concerns can judge the route before they set off.
  const maxElevation = isDrivingTour ? null
    : waypoints.reduce((max, wp) => (wp.elevation != null && wp.elevation > max ? wp.elevation : max), -Infinity);
  const hasMaxElevation = !isDrivingTour && maxElevation !== -Infinity && maxElevation > 0;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0, x: 20 }}
        animate={{ opacity: 1, x: 0 }}
        exit={{ opacity: 0, x: 20 }}
        className="h-full flex flex-col bg-white rounded-2xl shadow-xl overflow-hidden"
      >
        <div className="p-4 border-b bg-gradient-to-r from-blue-600 to-blue-700 text-white">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <span className="font-mono text-xs bg-white/20 px-2 py-1 rounded">
                {walk.code}
              </span>
              <h2 className="text-xl font-bold mt-2 break-words">{walk.name}</h2>
              {walk.region && (
                <p className="text-blue-100 text-sm mt-1 break-words">{walk.region}</p>
              )}
            </div>

            <div className="flex items-center gap-1 -mt-1 -mr-1 shrink-0">
              {/* No location button on the app help guide: it has no map or route. */}
              {!isGuideTour && <Button
                variant="ghost"
                size="icon"
                onClick={() => setFollowGps(f => !f)}
                title={followGps ? t('detail.stopFollowingGps') : t('detail.followMyLocation')}
                className={`${followGps ? 'bg-white/30 text-white' : 'text-white/70 hover:bg-white/20'}`}
              >
                <Crosshair className="w-5 h-5" />
              </Button>}

              <Button
                variant="ghost"
                size="icon"
                onClick={onClose}
                className="text-white hover:bg-white/20"
              >
                <X className="w-5 h-5" />
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 mt-4 text-sm">
            {walk.difficulty && (
              <Badge className={`${difficultyColors[walk.difficulty]} border-0`}>
                {t('diff.' + walk.difficulty)}
              </Badge>
            )}

            {walk.distance_km && (
              <div className="flex items-center gap-1.5">
                <Route className="w-4 h-4" />
                <span>{walk.distance_km} km</span>
              </div>
            )}

            {walk.duration_hours && (
              <div className="flex items-center gap-1.5">
                <Clock className="w-4 h-4" />
                <span>{walk.duration_hours}h</span>
              </div>
            )}

            {walk.elevation_gain_m && (
              <div className="flex items-center gap-1.5" title={t('detail.totalAscent')}>
                <TrendingUp className="w-4 h-4" />
                <span>{walk.elevation_gain_m}m</span>
              </div>
            )}

            {hasMaxElevation && (
              <div className="flex items-center gap-1.5" title={t('detail.highestPoint')}>
                <Mountain className="w-4 h-4" />
                <span>{t('detail.max', { n: Math.round(maxElevation) })}</span>
              </div>
            )}
          </div>
        </div>

        {/* Tour cover image — the one image admins set on the General tab, shown
            full-width at the top of the tour page (phone/tablet/PC) the same way
            VoiceMap presents its tours. Hidden when a tour has no cover image yet. */}
        {walk.image_url && (
          <div className="shrink-0">
            <img
              src={walk.image_url}
              alt={walk.name || 'Tour cover'}
              className="w-full h-48 sm:h-64 object-cover"
            />
          </div>
        )}

        <ScrollArea className="flex-1">
          <div className="p-4 space-y-4">
            {/* Admin-only draft preview banner (follow-up 159) — always shown, whether or
                not the tour is otherwise "accessible", so it's never possible to mistake a
                draft for a real published tour while testing it. Only ever set for an
                admin caller viewing a tour nobody else can see yet (getWalkCatalog). */}
            {walk._is_draft_preview && (
              <div className="bg-violet-50 border border-violet-300 rounded-xl p-3 flex items-center gap-2">
                <FlaskConical className="w-5 h-5 text-violet-600 shrink-0" />
                <div className="min-w-0">
                  <p className="text-violet-900 text-sm font-semibold break-words">{t('detail.draftPreviewTitle')}</p>
                  <p className="text-violet-800 text-sm break-words">{t('detail.draftPreviewMessage')}</p>
                </div>
              </div>
            )}

            {/* Spoken language of THIS tour (Enda, 2026-12-20). Menus follow the phone; the tour
                is shown in the phone's language when that version exists, otherwise English.
                Before buying, the customer can pick any other language THIS tour exists in (a
                Polish tester who prefers French to English, say) — that is the language they
                then buy. Once they own a language of the tour, that is what they hear, and Home
                no longer passes onPickLanguage (Admins keep it, to check each version). Only
                offered where the tour has more than one language; My Library never passes it. */}
            {onPickLanguage && (walk._available_langs || []).length > 1 && (
              <div className="flex items-center gap-2 flex-wrap">
                <Languages className="w-4 h-4 text-gray-500 shrink-0" />
                <label htmlFor="tour-spoken-language" className="text-sm text-gray-700">{t('detail.spokenLanguage')}</label>
                <select
                  id="tour-spoken-language"
                  value={walk._active_lang || 'English'}
                  disabled={languageLoading}
                  onChange={(e) => onPickLanguage(e.target.value)}
                  className="h-9 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-900 disabled:opacity-60"
                >
                  {[...walk._available_langs].sort((a, b) => a.localeCompare(b)).map((name) => {
                    const def = UI_LANGUAGES.find((l) => l.name === name);
                    return <option key={name} value={name}>{def ? def.native : name}</option>;
                  })}
                </select>
                {languageLoading && <span className="text-xs text-gray-500">{t('common.loading')}</span>}
              </div>
            )}

            {accessible ? (
            <>
            {/* DriveAbouts only (DDV) — a WalkAbout is a driving_audio_tour internally but is
                done on foot, so the "Driving Mode" warning has no bearing on it (Enda, 2026-12-02). */}
            {walk.tour_category === 'DDV' && (
              <DrivingModeNotice />
            )}

            {/* Driving tours: the safety notes come BEFORE the Start Tour panel, since
                confirming them is what unlocks Start Tour at all. */}
            {walk.route_type === 'driving_audio_tour' && (
              <SafetyNotesCard
                safetyNotes={walk.safety_notes}
                confirmed={safetyConfirmed}
                submitting={confirmSubmitting}
                onConfirm={handleConfirmSafety}
              />
            )}

            {walk.route_type === 'driving_audio_tour' && (
              <div ref={drivingPlayerWrapRef}>
                <DrivingTourPlayer walk={walk} safetyConfirmed={safetyConfirmed} onClose={onClose} />
              </div>
            )}

            {/* Legal/safety compliance banner — required every time this tour is opened,
                per Creem/Paddle conditions and applicable law around remote-area
                connectivity. Not dismissible, re-evaluated fresh every open. The one
                exception is the app's help guide (isGuideTour, above), which has no route. */}
            {!isGuideTour && (<>
            {savedOffline ? (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <p className="text-emerald-800 text-sm min-w-0 break-words">{t('detail.offlineThankYou')}</p>
              </div>
            ) : (
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                <p className="text-amber-800 text-sm min-w-0 break-words">{t('detail.offlineWarning')}</p>
              </div>
            )}

            {savedOffline && audioCheck.state === 'checking' && (
              <p className="text-xs text-gray-500">{t('download.checking')}</p>
            )}
            {savedOffline && audioCheck.state === 'problem' && (
              <div className="bg-red-50 border border-red-300 rounded-xl p-3 space-y-2">
                <p className="text-red-800 text-sm font-semibold">{t('download.problemTitle')}</p>
                <p className="text-red-700 text-sm">
                  {t('download.problemBody', { names: audioCheck.failed.map(f => f.name).join(', ') })}
                </p>
                <button
                  type="button"
                  onClick={() => setAudioCheckNonce(n => n + 1)}
                  className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-sm font-medium hover:bg-red-700"
                >
                  {t('download.checkAgain')}
                </button>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <DownloadButton walk={walk} />
              </div>

              {followGps && (
                <span className="text-xs text-blue-600 font-medium flex items-center gap-1">
                  <Crosshair className="w-3.5 h-3.5" /> {t('detail.trackingLocation')}
                </span>
              )}
            </div>
            </>)}

            {/* Per Enda (follow-up 184): "About this walk" now comes BEFORE "Before You Set
                Off" — read the walk, then the safety notes, then confirm them. */}
            {walk.description && (
              <div>
                <h3 className="font-semibold text-gray-900 mb-2">{t('detail.aboutThisWalk')}</h3>
                {/* Per Enda (2026-09-22): the description is written and saved as separate
                    paragraphs (blank-line-separated), but a plain <p> collapses every line
                    break, so it used to show as one run-on block in the app while the
                    website (which does respect line breaks) showed proper paragraphs.
                    whitespace-pre-line keeps the paragraph breaks without needing to touch
                    any already-saved description text. */}
                <p className="text-gray-600 text-sm leading-relaxed whitespace-pre-line">
                  {walk.description}
                </p>
              </div>
            )}

            {/* Related tours — per Enda (2026-09-22): cross-links to other tours, matching
                the "Related tours" links on the website product page, but pointing at that
                tour's own page IN THE APP (not the website) so the Buy button there is the
                app's own purchase flow. A related tour is only ever shown once it is itself
                published (`approved`) — an unpublished or not-yet-existing code is silently
                skipped, never shown as locked/"coming soon", since a tour can take six or
                seven months to go from idea to published and a permanent "coming soon" chip
                would be misleading for that whole time. */}
            {relatedWalks.length > 0 && (
              <div>
                <h3 className="font-semibold text-gray-900 mb-2">{t('detail.relatedTours')}</h3>
                <div className="space-y-2">
                  {relatedWalks.map(rw => (
                    <button
                      key={rw.id}
                      type="button"
                      onClick={() => onSelectRelatedWalk?.(rw)}
                      className="w-full flex items-center justify-between gap-3 bg-gray-50 hover:bg-gray-100 border border-gray-200 rounded-lg px-3 py-2.5 text-left transition-colors"
                    >
                      <span className="text-sm font-medium text-gray-800 min-w-0 break-words">{rw.name}</span>
                      <ChevronRight className="w-4 h-4 text-gray-400 shrink-0" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Walk/Hike and WalkAbout: same card, sitting directly above Start Walk. */}
            {!isDrivingTour && !isGuideTour && (
              <SafetyNotesCard
                safetyNotes={walk.safety_notes}
                confirmed={safetyConfirmed}
                submitting={confirmSubmitting}
                onConfirm={handleConfirmSafety}
              />
            )}

            {/* Walk/Hike and WalkAbout tours have no equivalent of the driving tour's
                explicit "Start Tour" button — the interactive part of the tour is now
                gated behind a real Start action here too, disabled until BOTH saved
                offline AND the safety notes are confirmed (canStart, above). Removing the
                offline copy (e.g. from My Library) resets `started` via the effect above,
                so re-downloading later correctly requires going through this same gate
                again, not a one-time unlock. */}
            {!isDrivingTour && !effectiveStarted ? (
              <div className="bg-white border-2 border-dashed border-gray-300 rounded-xl p-5 text-center space-y-3">
                {!savedOffline && (
                  <p className="text-xs text-amber-700">{t('player.mustSaveFirst')}</p>
                )}
                {savedOffline && !safetyConfirmed && (
                  <p className="text-xs text-amber-700">{t('detail.mustConfirmSafetyFirst')}</p>
                )}
                <button
                  onClick={() => canStart && setStarted(true)}
                  disabled={!canStart}
                  className="w-full sm:w-auto px-6 py-3 rounded-xl bg-blue-600 text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed hover:bg-blue-700 transition-colors"
                >
                  {t('detail.startWalk')}
                </button>
              </div>
            ) : !isDrivingTour && !isGuideTour ? (
              <div ref={progressSectionRef} className="space-y-4">
                <WalkProgressBar walk={walk} />

                {/* In-app camera for walks/hikes (Enda, 2026-11-19) — the same overlay the
                    driving player offers, right beside the map where a walker would reach for
                    it. Kept identical across all three tour types so the tour carries on
                    underneath while photos are taken. */}
                <Button
                  type="button"
                  onClick={() => setCameraOpen(true)}
                  className="w-full h-auto min-h-12 gap-2 px-3 py-3 whitespace-normal text-center leading-tight bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm shadow-lg shadow-indigo-900/20"
                >
                  <Camera className="w-5 h-5 shrink-0" /> {t('player.camera')}
                </Button>

                <div className="h-64 rounded-xl overflow-hidden border">
                  <WalkDetailMap
                    walk={walk}
                    followGps={followGps}
                    lastReachedIndex={lastReachedIndex}
                    nextIndex={nextWaypointIndex}
                  />
                </div>
              </div>
            ) : null}

            {/* Per Enda (2026-11-18): the Tour Stops list is gone for driving tours. Its
                per-stop Play buttons duplicated the player's own "Next stop" Play card, and
                its Start/Stop pills looked like buttons that did nothing when tapped. A
                driver who loses GPS now taps the "last known position" card in the player to
                see that spot on the map instead of hunting through a list. Walk/Hike tours
                keep their Key Points list, which is the progress-tick feature, not this. */}
            {!isDrivingTour && waypoints.length > 0 && effectiveStarted && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <h3 className="font-semibold text-gray-900">
                    {t('detail.keyPoints')}
                  </h3>
                  {!isDrivingTour && reachedIds.size > 0 && (
                    <button
                      onClick={resetProgress}
                      className="flex items-center gap-1 text-xs text-gray-400 hover:text-gray-600"
                    >
                      <RotateCcw className="w-3 h-3" /> {t('detail.resetProgress')}
                    </button>
                  )}
                </div>
                {!isDrivingTour && !isGuideTour && (
                  <p className="text-xs text-gray-500 mb-3">
                    {t('detail.tapInstructions')}
                  </p>
                )}

                <div className="space-y-2">
                  {waypoints.map((waypoint, index) => {
                    const config = waypointIcons[waypoint.type] || waypointIcons.landmark;
                    const Icon = config.icon;

                    // For driving tours, use role-based styling
                    const roleConfig = isDrivingTour ? {
                      primary_start: { icon: Navigation, color: 'text-green-600', bg: 'bg-green-100', label: t('detail.roleStart') },
                      primary_stop: { icon: MapPin, color: 'text-red-600', bg: 'bg-red-100', label: t('detail.roleStop') },
                    }[waypoint.waypoint_role] : null;
                    const displayIcon = roleConfig ? roleConfig.icon : Icon;
                    const displayBg = roleConfig ? roleConfig.bg : config.bg;
                    const displayColor = roleConfig ? roleConfig.color : config.color;
                    // Every tour type now carries the GPX point name as segment_title
                    // ("API1a-PS"), so the list shows the real location code first — a
                    // walk's points used to fall back to the plain running code (API1).
                    const displayName = waypoint.segment_title
                      || (waypoint.segment_id && waypoint.name ? `${waypoint.segment_id} — ${waypoint.name}` : (waypoint.segment_id || waypoint.name));
                    const displayLabel = roleConfig ? roleConfig.label : (waypoint.type ? t('wpType.' + waypoint.type) : null);

                    const key = waypointKey(waypoint, index);
                    const isReached = !isDrivingTour && reachedIds.has(key);
                    const isLastReached = !isDrivingTour && index === lastReachedIndex;

                    return (
                      <motion.div
                        key={index}
                        initial={{ opacity: 0, x: -10 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ delay: index * 0.05 }}
                        className={`flex items-start gap-3 p-3 rounded-lg transition-colors ${
                          isLastReached
                            ? 'bg-blue-50 border-2 border-blue-400'
                            : isReached
                            ? 'bg-gray-100 opacity-60'
                            : waypoint.type === 'danger'
                            ? 'bg-red-50 border border-red-200'
                            : 'bg-gray-50'
                        }`}
                      >
                        {!isDrivingTour && (
                          <button
                            onClick={() => toggleReached(key)}
                            className="shrink-0 mt-2"
                            title={isReached ? t('detail.markNotReached') : t('detail.markReached')}
                          >
                            {isReached
                              ? <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                              : <Circle className="w-5 h-5 text-gray-300" />}
                          </button>
                        )}

                        <div className={`p-2 rounded-lg ${displayBg}`}>
                          <displayIcon className={`w-4 h-4 ${displayColor}`} />
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className={`font-medium ${isReached ? 'text-gray-500 line-through' : 'text-gray-900'}`}>
                              {displayName}
                            </span>

                            {displayLabel && (
                              <Badge variant="outline" className="text-xs capitalize">
                                {displayLabel}
                              </Badge>
                            )}

                            {!isDrivingTour && waypoint.elevation != null && (
                              <span className="inline-flex items-center gap-0.5 text-xs font-medium text-slate-600 bg-slate-100 border border-slate-200 rounded-full px-2 py-0.5">
                                <TrendingUp className="w-3 h-3" /> {Math.round(waypoint.elevation)}m
                              </span>
                            )}

                            {isLastReached && (
                              <Badge className="text-xs bg-blue-600 hover:bg-blue-600">{t('detail.youWereLastHere')}</Badge>
                            )}

                          </div>

                          {waypoint.description && (
                            <p className="text-sm text-gray-600 mt-1 whitespace-pre-line">
                              {waypoint.description}
                            </p>
                          )}

                          {/* Guide tour: this stop's how-to video, played over the internet
                              (never part of an offline download). */}
                          {isGuideTour && waypoint.video_url && (
                            <video
                              src={waypoint.video_url}
                              controls
                              playsInline
                              preload="metadata"
                              className="mt-2 w-full max-w-sm rounded-lg border bg-black"
                            />
                          )}

                          {getWaypointImages(waypoint).length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-3 items-start">
                              {getWaypointImages(waypoint).map((url, i) => {
                                const cap = getWaypointCaptions(waypoint)[i];
                                return (
                                  <div key={i} className="flex flex-col gap-1 w-24 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => setPhotoViewer({ images: getWaypointImages(waypoint), captions: getWaypointCaptions(waypoint), index: i })}
                                      className="w-24 h-24 rounded-lg border overflow-hidden focus:outline-none focus:ring-2 focus:ring-blue-500"
                                    >
                                      <img
                                        src={url}
                                        alt={displayName}
                                        className="w-full h-full object-cover"
                                      />
                                    </button>
                                    {cap ? (
                                      <p className="text-xs text-gray-600 leading-tight break-words">{cap}</p>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </motion.div>
                    );
                  })}
                </div>

                {/* Per Enda (follow-up 187): don't gate "Return to Home" behind every point
                    being ticked/triggered — for a driving tour that means asking someone to
                    watch the screen for a full tick-count while driving, which isn't safe,
                    and (seen on the Genna walk) the ticks and the GPS-based progress bar
                    above can disagree anyway, so the button might never appear. Simplest and
                    safest fix: always show it here, right after the last stop's own
                    description, in all three tour types — no condition to satisfy at all. */}
                <Button
                  type="button"
                  variant="outline"
                  onClick={onClose}
                  className="mt-4 w-full gap-2"
                >
                  <Home className="w-4 h-4" /> {t('detail.returnHome')}
                </Button>
              </div>
            )}

            {/* Driving tours: the list is gone, but "Return to Home" still belongs on the
                page — the player only offers it once the tour is finished. */}
            {isDrivingTour && (
              <Button
                type="button"
                variant="outline"
                onClick={onClose}
                className="w-full gap-2"
              >
                <Home className="w-4 h-4" /> {t('detail.returnHome')}
              </Button>
            )}
            </>
            ) : (
              <WalkPaywall walk={walk} />
            )}
          </div>
        </ScrollArea>

        {/* Full-screen photo viewer — overlays the current screen, so narration
            and GPS tracking continue untouched while it is open. */}
        {photoViewer && (
          <WaypointPhotoLightbox
            images={photoViewer.images}
            captions={photoViewer.captions}
            startIndex={photoViewer.index}
            onClose={() => setPhotoViewer(null)}
          />
        )}

        {/* In-app camera — fixed-position overlay, so the walk, its GPS tracking and its
            progress all keep running underneath. */}
        {cameraOpen && (
          <InAppCamera t={t} onClose={() => setCameraOpen(false)} />
        )}
      </motion.div>
    </AnimatePresence>
  );
}