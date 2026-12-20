import React, { useState, useEffect, useRef, useMemo } from 'react';
import { base44 } from '@/api/base44Client';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Loader2, LogOut, User, ShieldCheck, Mic, Library } from 'lucide-react';
import { Link } from 'react-router-dom';
import { createPageUrl } from '@/utils';
import { useAuth } from '@/lib/AuthContext';
import { motion, AnimatePresence } from 'framer-motion';
import CreteMap from '../components/map/CreteMap';
import WalkList from '../components/walks/WalkList';
import WalkDetail from '../components/walks/WalkDetail';
import UpdateInProgressModal from '../components/offline/UpdateInProgressModal';
import { isWalkOutdated, replaceWalkOffline, preCacheWalkTiles, preCacheWalkAudio, isWalkSavedOfflineFor, removeWalkFullyOffline, getAllOfflineWalks } from '../components/offline/offlineStorage';
import { langOf } from '@/lib/offlineKeys';
import SplashScreen from '../components/onboarding/SplashScreen';
import { TOUR_CATEGORIES } from '../lib/tourCategories';
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from '@/components/ui/select';
import InstallPrompt from '../components/InstallPrompt';
import PermissionSetup from '../components/onboarding/PermissionSetup';
import { requestPermissionSetup } from '../lib/permissionReset';
import { useLanguage } from '@/lib/i18n/LanguageContext';

export default function Home() {
  const { user, logout, token } = useAuth();
  const { t, effectiveNarrationLang, tourLangPicks, setTourLangPick } = useLanguage();
  // Languages (Enda, 2026-12-20): menus follow the phone; a tour is spoken in the phone's
  // language when that version exists, otherwise English (getWalkCatalog's own order). The
  // customer can pick another of a tour's languages on the tour itself — that per-tour pick
  // (tourLangPicks) is sent along, and the catalogue serves THAT language for that tour even
  // if they own a different one, so a teaser for it carries its own Buy button.
  const [isLoading, setIsLoading] = useState(true);
  const [selectedWalk, setSelectedWalk] = useState(null);
  const [showDetail, setShowDetail] = useState(false);
  // The set of walks WalkList's own filters (region, difficulty, distance, duration,
  // Buggy-Friendly, Route of Faith, search) currently match — reported up by WalkList
  // itself (see its own comment) since this component owns both the map and the detail
  // panel, and needs to know when a filter change leaves the walk currently open no
  // longer matching. Starts as an empty array; WalkList reports the real set the moment
  // it first renders, before anyone can interact with a filter.
  const [visibleWalks, setVisibleWalks] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [tapLocation, setTapLocation] = useState(null);
  const [updatingWalkName, setUpdatingWalkName] = useState(null);
  const [showSplash, setShowSplash] = useState(() => !sessionStorage.getItem('splash_seen'));
  const [selectedTourCategory, setSelectedTourCategory] = useState(() => sessionStorage.getItem('tour_category') || 'WHT');
  const [userRole, setUserRole] = useState(null); // 'admin' | 'narrator' | null — which back-end button (Admin or Narr) to show

  const updatingRef = useRef(false);
  // Per Enda (testing on phone): on a narrow screen the walk list and the map/detail panel
  // stack vertically instead of sitting side by side — selecting a walk from the list
  // opened its details, but they rendered further down the page, out of view, so the
  // customer had to notice and scroll down manually to see them. This ref/effect scrolls
  // that panel into view automatically the moment a walk's details are shown. On a wide
  // (desktop) screen the panel already sits fully in view beside the list, so this has
  // nothing to do there.
  const detailSectionRef = useRef(null);

  useEffect(() => {
    const checkRegistration = async () => {
      try {
        // Onboarding runs through a token-identified backend function (asServiceRole)
        // rather than direct client-SDK writes: real customers log in through
        // WordPress and have NO Base44 session, so RLS (which keys off the Base44
        // user) can't identify them. The function ensures their AppUser row exists
        // and is linked — and never touches role, which only changes via
        // saveAppUserAdmin (admin-gated).
        const res = await base44.functions.invoke('ensureAppUserOnboarding', {
          token,
          email: user.email,
          display_name: user.full_name || user.display_name,
        });
        const role = res.data?.role;
        if (role === 'admin' || role === 'narrator' || role === 'super_admin') {
          setUserRole(role);
        }
      } catch (error) {
        console.error('Registration check error:', error);
      } finally {
        setIsLoading(false);
      }
    };

    if (user) checkRegistration();
  }, [user]);

  // The catalogue comes from getWalkCatalog (not a raw Walk.list()) so the SERVER can
  // withhold protected content — narration scripts, audio URLs, the full route line and
  // the GPX — from walks the caller hasn't bought. Each walk carries `_accessible` (true if
  // it's a free sample or the caller owns its creem_product_id), so the client shows a Buy
  // button / paywall for the rest without ever receiving their protected data.
  //
  // The caller is identified from the WordPress-issued token the client already holds (the
  // same way syncLibrary does) — NOT Base44's own session, which real customers never have
  // (they log in through WordPress only). The server decides entitlement by email; the
  // browser never sees protected fields for walks it doesn't own.
  const { data: walks = [], isLoading: walksLoading, refetch: refetchWalks, isFetching: walksRefreshing } = useQuery({
    queryKey: ['walkCatalog', token, effectiveNarrationLang, tourLangPicks],
    queryFn: async () => (await base44.functions.invoke('getWalkCatalog', { token, narrationLang: effectiveNarrationLang, tourLangPicks })).data.walks || [],
    enabled: !!user && !!token,
  });

  // When the catalogue reloads (e.g. after picking another spoken language for the open
  // tour), the open tour is swapped for its fresh entry — same tour (the id is the tour's
  // stable family id in every language), now in the newly picked language.
  useEffect(() => {
    if (!selectedWalk) return;
    const fresh = walks.find(w => w.id === selectedWalk.id);
    if (fresh && fresh !== selectedWalk) setSelectedWalk(fresh);
  }, [walks]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!walks.length || updatingRef.current) return;

    const runUpdates = async () => {
      updatingRef.current = true;

      for (const serverWalk of walks) {
        // A walk the caller doesn't own has no protected content to cache — and if the
        // CALLER'S OWN earlier download of it exists here and access was since taken away
        // (a refund/chargeback — see accessRevoker.ts), that copy is removed right here
        // so it stops working once the device goes offline (audit finding U-04, 2026-09-09
        // review). This only runs while online (it needs the fresh catalogue to know access
        // changed), so it catches up the next time the app opens with a connection.
        // isWalkSavedOfflineFor (not plain isWalkSavedOffline): on a shared phone this
        // catalogue includes walks owned by OTHER accounts, and a saved copy of such a walk
        // belongs to whoever downloaded it — NOT to the caller. Deleting it here would
        // destroy the other account's offline tour; the check below only ever touches a
        // copy this very account saved, and each owner's own login cleans up their own.
        if (serverWalk._accessible === false) {
          // Scoped to the language ON SCREEN (per-language commerce): this entry is the
          // customer's SELECTED narration language, which can be one they don't own while
          // they still own — and must keep — a different language of the same tour. Removing
          // the whole tour here would delete the download they paid for just because they
          // looked at another language. The withdrawal catch-up below handles a tour whose
          // last owned language is gone.
          if (await isWalkSavedOfflineFor(serverWalk.id, user.email)) {
            await removeWalkFullyOffline(serverWalk.id, serverWalk._active_lang || 'English');
          }
          continue;
        }

        const outdated = await isWalkOutdated(serverWalk);

        if (outdated) {
          // Shared-phone guard (2026-09-25 review, "one account can replace another's
          // offline tour"): isWalkOutdated keys on the walk ID alone, but the saved copy
          // in that slot may belong to a DIFFERENT account on this phone — account B's
          // newer server copy must never replace account A's download (different
          // language, different audio) with B's version. A saved copy someone else owns
          // is left exactly as its owner left it; that owner's own login updates it.
          if (!(await isWalkSavedOfflineFor(serverWalk.id, user.email))) continue;
          setUpdatingWalkName(serverWalk.name);
          // Audio first, and the new version only replaces the saved one once EVERY clip is
          // proven complete (2026-09-21): this used to replace first and ignore the audio result,
          // which could leave a tour marked "saved" with cut-short clips in it.
          await preCacheWalkTiles(serverWalk, () => {});
          const audio = await preCacheWalkAudio(serverWalk, () => {});
          if (audio.cached >= audio.total) {
            await replaceWalkOffline(serverWalk, user.email);
          }
          setUpdatingWalkName(null);

          setSelectedWalk(prev => prev?.id === serverWalk.id ? serverWalk : prev);
        }
      }

      // Withdrawal catch-up (2026-09-25 review, "downloaded tours survive unpublishing"):
      // the loop above only ever examines tours the catalogue still returns, so a tour
      // that was unpublished (or deleted) server-side — and is therefore absent from the
      // catalogue entirely — could linger forever in this account's offline list and
      // keep playing from its download. Now that the fresh catalogue is in hand, every
      // saved tour of THIS account that it no longer contains at all is removed right
      // here (same owner discipline as the _accessible cleanup above: another account's
      // saved copy is never touched). This only runs online — there is no way to reach a
      // phone that never reconnects, and the next app open with a connection is when the
      // withdrawal lands; that's as immediate as offline withdrawal can ever be.
      const catalogIds = new Set(walks.map(w => String(w.id)));
      // Which narration languages this account may still play, per tour — built from
      // _owned_langs (what they own), NOT from whichever language browse mode happened to
      // serve: with a language selected, the served entry can be a teaser for a language they
      // don't own while another language of the same tour is still paid for and must keep its
      // download. A tour whose German was refunded therefore loses only German; a tour they no
      // longer own at all keeps an empty set, so every language of it goes.
      const servedLangs = new Map();
      for (const w of walks) {
        const id = String(w.id);
        if (!servedLangs.has(id)) servedLangs.set(id, new Set());
        const set = servedLangs.get(id);
        for (const l of (w._owned_langs || [])) set.add(l);
        // A free sample is playable in whatever language it is served in.
        if (w._accessible !== false && w.is_sample_walk === true) set.add(w._active_lang || 'English');
      }
      const savedWalks = await getAllOfflineWalks();
      for (const saved of savedWalks) {
        // A saved download is keyed per narration language, so compare on the STABLE tour
        // id — otherwise every download would look unknown to the catalogue and be deleted.
        const savedId = String(saved?._family_id || saved?.id || '');
        if (!savedId) continue;
        if (!(await isWalkSavedOfflineFor(savedId, user.email))) continue;
        if (!catalogIds.has(savedId)) {
          // The tour itself is gone from the catalogue (unpublished/deleted) — every
          // language of it goes.
          await removeWalkFullyOffline(savedId);
          continue;
        }
        // The tour is still sold, but this particular language is no longer served to this
        // account (a refund/chargeback on that language's product): remove exactly that
        // language's download, so the language they still own keeps working offline.
        const savedLang = langOf(saved);
        if (!servedLangs.get(savedId)?.has(savedLang)) {
          await removeWalkFullyOffline(savedId, savedLang);
        }
      }

      updatingRef.current = false;
    };

    runUpdates();
  }, [walks]);

  const handleWalkSelect = async (walk) => {
    // A locked walk has no protected content to cache — just open its paywall. Same
    // U-04 cleanup as the bulk update effect above (same owner check, same shared-phone
    // reason — see the comment there): only a copy THIS account downloaded is removed;
    // another account's saved copy of this walk on the same phone stays where it is.
    if (walk._accessible === false) {
      // Only THIS language's download is stale — the customer may own another language of
      // the same tour, and that download stays exactly where it is.
      if (await isWalkSavedOfflineFor(walk.id, user.email)) {
        await removeWalkFullyOffline(walk.id, walk._active_lang || 'English');
      }
      setSelectedWalk(walk);
      setShowDetail(true);
      return;
    }

    const outdated = await isWalkOutdated(walk);

    if (outdated) {
      // Same shared-phone guard as the bulk update effect above: the saved copy in this
      // slot may belong to another account on this phone — it is never replaced with
      // this account's version. Only this account's own copy (or a legacy unstamped one)
      // is refreshed.
      if (await isWalkSavedOfflineFor(walk.id, user.email)) {
        setUpdatingWalkName(walk.name);
        // Same rule as the bulk update above: only replace the saved copy once every clip is complete.
        await preCacheWalkTiles(walk, () => {});
        const audio = await preCacheWalkAudio(walk, () => {});
        if (audio.cached >= audio.total) {
          await replaceWalkOffline(walk, user.email);
        }
        setUpdatingWalkName(null);
      }
    }

    setSelectedWalk(walk);
    setShowDetail(true);
  };

  // Scrolls the map/detail panel into view the moment its details are actually showing —
  // covers every way a walk can become selected (the list, a map tap, jumping straight to
  // a different walk while one is already open), not just the one call site above.
  useEffect(() => {
    if (showDetail && selectedWalk && detailSectionRef.current) {
      detailSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [showDetail, selectedWalk?.id]);

  // Per Enda's report: ticking Buggy-Friendly (or narrowing by any other filter/search
  // in WalkList) left the previously-selected walk showing in the detail panel even once
  // it no longer matched — and the map never showed only the filtered walks at all, even
  // with nobody selected. Fixed by having WalkList report its own current filtered set up
  // here: it always drives the map now, and if the walk currently open has fallen out of
  // it, the view drops back to the map instead of leaving a stale selection on screen.
  const handleFilteredWalksChange = (visible) => {
    setVisibleWalks(visible);
    if (selectedWalk && !visible.some(w => w.id === selectedWalk.id)) {
      setSelectedWalk(null);
      setShowDetail(false);
    }
  };

  const handleMapClick = (latlng) => {
    setTapLocation(latlng);

    // Match against the walk's actual marker position (WP1, per follow-up 180) — not
    // start_lat/start_lng — so a tap near the icon the user actually SEES always finds it,
    // even for a walk whose start_lat/start_lng has drifted from its real route.
    const nearbyWalks = walks.filter(walk => {
      const markerLat = walk.marker_lat ?? walk.start_lat;
      const markerLng = walk.marker_lng ?? walk.start_lng;
      const distance = Math.sqrt(
        Math.pow(markerLat - latlng.lat, 2) +
        Math.pow(markerLng - latlng.lng, 2)
      );

      return distance < 0.2;
    });

    if (nearbyWalks.length > 0) {
      setSelectedWalk(nearbyWalks[0]);
    }
  };

  const handleLogout = () => {
    logout();
  };

  const handleCategorySelect = (code) => {
    sessionStorage.setItem('tour_category', code);
    setSelectedTourCategory(code);
    setSelectedWalk(null);
    setShowDetail(false);
    // Cleared here rather than waiting for WalkList to report the new category's filtered
    // set — avoids a brief flash of the OLD category's walks on the map before that report
    // arrives.
    setVisibleWalks([]);
  };

  // A draft tour an admin is previewing (w._is_draft_preview) has approved: false, but it
  // must still show up here — that's the whole point of the preview. Nobody else can ever
  // get one of these records back from getWalkCatalog (see that function's own comment).
  const accessibleWalks = walks.filter(w => w.approved !== false || w._is_draft_preview === true);
  const categoryWalks = selectedTourCategory
    ? accessibleWalks.filter(w => w.tour_category === selectedTourCategory)
    : accessibleWalks;
  // How many tours the customer actually owns (bought or free sample) — same filter as
  // the My Library page itself, so this badge count can never disagree with what's
  // actually shown when they click through to it.
  const ownedCount = walks.filter(w => w._accessible !== false).length;

  // Splash overlay first (2026-09-27): the app must OPEN on the Enter splash, not on a
  // brief loading-spinner/map screen before it — so it's rendered above even the loading
  // early-return below. Until the user taps Enter, nothing behind it (spinner, map,
  // update-available toast) is visible; SplashScreen's own opaque backdrop covers from
  // the first frame while its photo loads in.
  const splashOverlay = showSplash ? (
    <SplashScreen
      onDone={() => {
        sessionStorage.setItem('splash_seen', '1');
        setShowSplash(false);
      }}
    />
  ) : null;

  if (isLoading) {
    return (
      <>
        {splashOverlay}
        <div className="min-h-screen bg-gradient-to-br from-blue-50 to-amber-50 flex items-center justify-center">
          <div className="text-center">
            <Loader2 className="w-10 h-10 animate-spin text-blue-600 mx-auto mb-4" />
            <p className="text-gray-600">{t('common.loading')}</p>
          </div>
        </div>
      </>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 via-white to-amber-50">
      {splashOverlay}

      <UpdateInProgressModal walkName={updatingWalkName} />
      <InstallPrompt />
      {/* Location and camera are asked for once, as the app opens, instead of the first
          time a tour needs them — see PermissionSetup. Held back until the Enter splash
          is gone so the two never appear on top of each other. */}
      {!showSplash && <PermissionSetup />}

      <header className="bg-white/80 backdrop-blur-md border-b sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-y-2">
          <div className="flex items-center gap-3 min-w-0">
            <img src="/explore-crete-logo.png" alt="Explore Crete" className="w-10 h-10 rounded-xl shadow-lg object-contain shrink-0" />

            <div className="min-w-0">
              <h1 className="font-bold text-gray-900 truncate">{t('app.title')}</h1>
              <p className="text-xs text-gray-500 truncate">{t('app.tagline')}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="hidden sm:flex items-center gap-2 text-sm text-gray-600">
              <User className="w-4 h-4" />
              <span>{user?.full_name || user?.email}</span>
            </div>

            {selectedTourCategory && (
              <Select value={selectedTourCategory} onValueChange={handleCategorySelect}>
                <SelectTrigger className="h-8 w-auto max-w-full gap-2 text-xs border-blue-300 text-blue-700">
                  {/* One label on every screen (2026-12-18). There used to be a short "Change:" for
                      phones and a long one for computers, but the dropdown's own styling overrides
                      "hidden", so both always showed ("Change: Change tour type:"). Enda: keep the
                      clear wording everywhere. */}
                  <span className="shrink-0">{t('home.changeTourType')}:</span>
                  <SelectValue className="truncate" />
                </SelectTrigger>
                <SelectContent>
                  {[...TOUR_CATEGORIES]
                    .sort((a, b) => (a.code === selectedTourCategory ? -1 : b.code === selectedTourCategory ? 1 : 0))
                    .map(cat => (
                      <SelectItem key={cat.code} value={cat.code}>
                        {t('tour.' + cat.code + '.label')}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            )}

            <Link to={createPageUrl('MyWalks')}>
              <Button variant="outline" size="sm" className="gap-2 border-green-300 text-green-700 hover:bg-green-50 relative">
                <Library className="w-4 h-4" />
                <span className="hidden sm:inline">{t('home.myLibrary')}</span>

                {ownedCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 w-4 h-4 bg-green-500 text-white text-xs rounded-full flex items-center justify-center font-bold">
                    {ownedCount}
                  </span>
                )}
              </Button>
            </Link>

            {(userRole === 'admin' || userRole === 'super_admin') && (
              <Link to={createPageUrl('Admin')}>
                <Button variant="outline" size="sm" className="gap-2 border-amber-300 text-amber-600 hover:bg-amber-50">
                  <ShieldCheck className="w-4 h-4" />
                  <span className="hidden sm:inline">{t('home.admin')}</span>
                </Button>
              </Link>
            )}
            {(userRole === 'admin' || userRole === 'narrator' || userRole === 'super_admin') && (
              <Link to={createPageUrl('Narr')}>
                <Button variant="outline" size="sm" className="gap-2 border-purple-300 text-purple-600 hover:bg-purple-50">
                  <Mic className="w-4 h-4" />
                  <span className="hidden sm:inline">{t('home.narr')}</span>
                </Button>
              </Link>
            )}

            <Button
              variant="outline"
              size="sm"
              onClick={handleLogout}
              className="gap-2"
            >
              <LogOut className="w-4 h-4" />
              <span className="hidden sm:inline">{t('home.logout')}</span>
            </Button>
          </div>
        </div>
      </header>

      <footer className="border-t bg-white/60 py-3">
        <div className="max-w-7xl mx-auto px-4 flex items-center justify-center gap-4 text-xs text-gray-500">
          <Link to="/About" className="hover:text-gray-800 hover:underline">About</Link>
          <span>·</span>
          <Link to="/Contact" className="hover:text-gray-800 hover:underline">Contact</Link>
          <span>·</span>
          {/* Opens the location/camera card on demand — for anyone whose card was dismissed
              long ago, and the only dependable way to reach it on a phone (no address bar
              to type a reset link into). See PermissionSetup. */}
          <button
            onClick={requestPermissionSetup}
            className="inline-flex items-center gap-1.5 rounded-full bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-blue-700"
          >
            <ShieldCheck className="w-4 h-4" />
            {t('perm.settingsLink')}
          </button>
        </div>
      </footer>

      <main className="max-w-7xl mx-auto p-4">
        {/* One-screen-high layout on large screens (lg) only (2026-12-17). On a phone the
            list and the tour page sit under each other and the page scrolls — which is what
            Chrome already did. Firefox applied the one-screen height on phones too, boxing
            the tour page into it so the directions got only a tiny scroll box under the
            cover photo (a tester's report). */}
        <div className="grid lg:grid-cols-3 gap-4 lg:h-[calc(100vh-180px)]">
          <div className="lg:col-span-1 lg:h-full min-w-0">
            <WalkList
              walks={categoryWalks}
              selectedWalk={selectedWalk}
              onWalkSelect={handleWalkSelect}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onRefresh={refetchWalks}
              refreshing={walksRefreshing}
              tourCategoryCode={selectedTourCategory}
              onFilteredChange={handleFilteredWalksChange}
            />
          </div>

          <div className="lg:col-span-2 lg:h-full min-w-0 relative scroll-mt-32" ref={detailSectionRef}>
            <AnimatePresence mode="wait">
              {showDetail && selectedWalk ? (
                <motion.div
                  key="detail"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="lg:h-full"
                >
                  <WalkDetail
                    walk={selectedWalk}
                    onClose={() => setShowDetail(false)}
                    accessible={selectedWalk._accessible ?? true}
                    allWalks={walks}
                    onSelectRelatedWalk={handleWalkSelect}
                    // The spoken-language choice is for picking WHICH language to buy (Enda,
                    // 2026-12-20): once a customer owns a language of this tour, that is the
                    // one they hear, so the choice is gone. Admins keep it, to check every
                    // language version in the real app.
                    onPickLanguage={((userRole === 'admin' || userRole === 'super_admin') || !(selectedWalk._owned_langs || []).length)
                      ? (language) => setTourLangPick(selectedWalk.id, language)
                      : null}
                    languageLoading={walksRefreshing}
                  />
                </motion.div>
              ) : (
                <motion.div
                  key="map"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="lg:h-full"
                >
                  <div className="h-full rounded-2xl overflow-hidden shadow-xl border">
                    {walksLoading ? (
                      <div className="h-full bg-gray-100 flex items-center justify-center">
                        <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
                      </div>
                    ) : (
                      <CreteMap
                        walks={visibleWalks}
                        selectedWalk={selectedWalk}
                        onWalkSelect={handleWalkSelect}
                        onMapClick={handleMapClick}
                      />
                    )}
                  </div>

                  <div className="absolute bottom-4 left-4 right-4 bg-white/90 backdrop-blur-sm rounded-lg p-3 shadow-lg border">
                    <p className="text-sm text-gray-600 text-center">
                      {t('home.mapHint')}
                    </p>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </main>
    </div>
  );
}