import React, { useState, useEffect } from 'react';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';
import { Loader2, LogOut, ShieldCheck, ArrowLeft, Mic, KeyRound, Languages, UserRoundCheck } from 'lucide-react';
import { createPageUrl } from '@/utils';
import { Link } from 'react-router-dom';
import WalkEditor from './WalkEditor';
import TourTextTools from './TourTextTools';
import CloneTourDialog from './CloneTourDialog';
import HandOverCloneDialog from '@/components/admin/HandOverCloneDialog';
import WalkAdminList from './WalkAdminList';
import WalksDashboard from './WalksDashboard';
import AdminStartScreen from './AdminStartScreen';
import UsersManager from './UsersManager';
import ApiKeysDialog from './ApiKeysDialog';
import { useNarratorApiKeys } from '@/lib/useNarratorApiKeys';
import DisputesManager from './DisputesManager';
import TranslationsManager from './TranslationsManager';
import PolishSettingsPanel from './PolishSettingsPanel';
import UpdateAudioTool from './UpdateAudioTool';
import PublishedVersionsPanel from './PublishedVersionsPanel';
import LoginLogPanel from './LoginLogPanel';
import PublishVersionDialog from './PublishVersionDialog';
import NarrationDownloadButton from './NarrationDownloadButton';
import { getRouteTypeForCategory, defaultPriceForCategory } from '@/lib/tourCategories';
import { toast } from '@/components/ui/use-toast';
import { translateWalkField } from '@/lib/fieldTranslation';
import { runPolishLoop, polishCall, isPolishEnabled } from '@/lib/polishApi';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { isRtlLanguage } from '@/lib/textDirection';
import { LANGUAGE_CODE_BY_NAME, getGoogleTranslateCode } from '@/lib/i18n';

/**
 * Shared back-end shell used by both the Admin route and the Narr route. Both
 * hats sign in with the backend password via narrLogin (Base44's own platform
 * sign-in is no longer used anywhere — retired 2026-09-23), so both arrive here
 * as narr-token sessions. The only differences are the role and the
 * logout handler — passed in as props. Everything below (tour list, editor,
 * save/delete, clone workflow) is identical so narrators get the full editing
 * toolset; the role just gates which start-screen sections and tools appear.
 */
export default function BackendShell({ user, userRole, isSuperAdmin, authMode, unrestricted, onLogout }) {
  const [editingWalk, setEditingWalk] = useState(null);
  // "Clone and translate" from inside an open English tour (Enda, 2026-12-12).
  const [cloneOpen, setCloneOpen] = useState(false);
  const [handOverOpen, setHandOverOpen] = useState(false);
  // Plain-language step the clone's translation is on right now ("Translating the stops —
  // 12 of 25 done…"), shown inside the clone dialog. A tour with 25 stops and long
  // narration takes several minutes, and the dialog used to sit on one unchanging line for
  // all of it, which reads as "nothing is happening" (Enda, 2026-12-12).
  const [cloneProgress, setCloneProgress] = useState('');
  const [view, setView] = useState('start');
  const [focusWaypointIndex, setFocusWaypointIndex] = useState(null);
  const [showApiKeysDialog, setShowApiKeysDialog] = useState(false);
  const [walks, setWalks] = useState([]);
  const [walksLoading, setWalksLoading] = useState(true);
  // Pending publish confirmation (published-versions plan): a Publish click first opens
  // the confirm dialog below — the version only goes out once the Admin explicitly
  // confirms they tested the tour in the real app. Holds
  // { kind: 'clone'|'master', walkId, name, language }.
  const [pendingPublish, setPendingPublish] = useState(null);
  // The tour review checkpoint before a narrator's hand-off — holds the clone being sent
  // while the narrator decides whether to mark it reviewed first.
  const [handOffCheck, setHandOffCheck] = useState(null);
  const [publishingVersion, setPublishingVersion] = useState(false);

  // Narr Studio sessions (real narrators, and admins wearing the Narr hat) carry
  // no real Base44 identity of their own — every Walk-related call below has to
  // prove who's asking by sending this along, the same way
  // TranslationsManager.jsx already does for saveTranslation. A real Admin
  // (authMode === 'base44') needs none of this — their Base44 session already
  // speaks for itself server-side.
  const narrAuth = authMode === 'narr' ? { email: user?.email, narrToken: user?.token } : {};

  // Every admin/narrator has their OWN Google TTS AND Groq keys (manageApiKeys is scoped
  // to the caller's own AppUser row — see that function and useNarratorApiKeys.js), never
  // a shared or fallback key, so nobody accidentally burns Enda's quota or a Base44 key.
  // This is a genuine hard lock, not a dismissable reminder: every narrator works across
  // all three tour types (walk/hike, WalkAbout, driving), so there's no "doesn't need a
  // key" case here — both keys are mandatory before anyone can use anything else in the
  // backend. `needsApiKeySetup` stays true until BOTH fields are actually saved; the
  // dialog itself (see ApiKeysDialog's `required` prop) can't be closed by the X button,
  // clicking outside, or Escape while it's true, and its own Save button won't submit
  // unless both fields have something in them. `reloadMyApiKeys` is threaded into the
  // dialog as `onSaved` so a successful save here unlocks the app immediately, with no
  // reload needed — the dialog itself uses a separate hook instance, so without this it
  // wouldn't know a save just happened.
  const { keys: myApiKeys, loadedOk: apiKeysLoadedOk, reload: reloadMyApiKeys } = useNarratorApiKeys();
  const needsApiKeySetup = apiKeysLoadedOk && (!myApiKeys.google_tts_api_key || !myApiKeys.groq_api_key);

  // All Walk reads/writes go through backend functions now, never the direct
  // client SDK — see base44/shared/backendActor.ts for why: a Narr Studio
  // session has no real Base44 auth to check, and some Admins are "promoted"
  // (native Base44 role 'user', app-level AppUser.role 'admin'), so a plain
  // entity-level permission rule can't correctly gate either case. The
  // function is the actual boundary; it decides what this caller is allowed
  // to see/change and does the filtering itself.
  const callWalkFn = async (fnName, payload) => {
    let res;
    try {
      res = await base44.functions.invoke(fnName, { ...payload, ...narrAuth });
    } catch (err) {
      // A refusal from one of this app's own functions comes back as a non-2xx response,
      // and functions.invoke rejects on those WITHOUT handing over the body — so the screen
      // only ever showed the bare status ("Request failed with status code 409") while the
      // actual explanation was thrown away. Per Enda's report (2026-10-28): a narrator
      // cloning a tour saw just "409" and had no idea her own unfinished translation was
      // the thing standing in the way. The server's own words are the useful part here.
      const serverMessage = err?.response?.data?.error;
      throw new Error(typeof serverMessage === 'string' && serverMessage ? serverMessage : (err?.message || 'Something went wrong.'));
    }
    const data = res?.data || {};
    if (data.error) throw new Error(data.error);
    return data;
  };

  useEffect(() => {
    let cancelled = false;
    callWalkFn('getWalksForBackend', {}).then((data) => {
      if (!cancelled) { setWalks(data.walks || []); setWalksLoading(false); }
    }).catch((err) => {
      console.error('Failed to load walks:', err);
      if (!cancelled) setWalksLoading(false);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshWalks = async () => {
    setWalksLoading(true);
    try {
      const data = await callWalkFn('getWalksForBackend', {});
      setWalks(data.walks || []);
      toast({ title: 'Tours reloaded', description: `${(data.walks || []).length} tours fetched fresh from the server.` });
    } catch (err) {
      console.error('Failed to refresh walks:', err);
      toast({ variant: 'destructive', title: 'Refresh failed', description: err?.message || 'Could not reload the tour list.' });
    }
    setWalksLoading(false);
  };

  // For a Narrator this only ever succeeds on their own clone, and only for a
  // whitelisted set of fields (narration, audio triggers, segment scripts,
  // finished) — enforced server-side in saveWalkForBackend, not here. For an
  // Admin it's an unrestricted write, same as the old direct entities.Walk
  // call. Either way, whatever `walkData` this screen builds is sent as-is;
  // the function decides what actually gets kept.
  const handleSave = async (walkData) => {
    const { id, ...patch } = walkData;
    const data = await callWalkFn('saveWalkForBackend', { id, patch });
    const saved = data.walk;
    if (id) {
      setWalks((prev) => prev.map(w => w.id === id ? { ...w, ...walkData, ...saved } : w));
    } else {
      setWalks((prev) => [{ ...walkData, ...saved }, ...prev]);
    }
    return saved;
  };

  // Shared by the Admin's own tour list (any tour) AND, now, a Narrator/admin-wearing-
  // the-Narr-hat abandoning their own translation clone to start it over from scratch
  // (see the "Clone in Progress" delete button in AdminStartScreen) — deleteWalkForBackend
  // itself is what actually restricts a narrator actor to their own, not-yet-approved
  // clone, so this one function safely covers both callers.
  const handleDelete = async (walkId) => {
    await callWalkFn('deleteWalkForBackend', { id: walkId });
    const data = await callWalkFn('getWalksForBackend', {});
    setWalks(data.walks || []);
  };

  // Admin-only action (WalkAdminList only ever renders this button for
  // isAdmin, and that whole screen is now admin-gated below) — routed through
  // the same save function, which happily does an unrestricted write for an
  // admin actor.
  const handleToggleFree = async (walkId, nextValue) => {
    await callWalkFn('saveWalkForBackend', { id: walkId, patch: { is_sample_walk: nextValue } });
    setWalks((prev) => prev.map(w => w.id === walkId ? { ...w, is_sample_walk: nextValue } : w));
  };

  const handleMarkChecked = async (walkId) => {
    const checkedAt = new Date().toISOString();
    await callWalkFn('saveWalkForBackend', { id: walkId, patch: { announced_at: checkedAt } });
    setWalks((prev) => prev.map(w => w.id === walkId ? { ...w, announced_at: checkedAt } : w));
  };

  // Clone a tour into a private translation copy owned by this Narr. The checks
  // below (one active clone per narrator, target language not already
  // published) are kept here too so the UI can react instantly — but they are
  // no longer the actual gate. cloneWalkForBackend re-derives clone_of /
  // assigned_narrator_email / finished / approved server-side and re-runs both
  // checks itself; a hand-crafted call that skips this client logic still gets
  // rejected there.
  // Per Enda (2026-10-22): translate EVERYTHING (tour-level fields + every walking-clone
  // waypoint name/description) in ONE parallel batch during clone creation, then save
  // ONCE. handleCloneTour awaits this, so the clone editor opens with every field already
  // in the target language — no "Preparing…" indicator, no fields appearing one-by-one, no
  // flicker between "saved" / "unsaved" as each field trickles in. Failed fields are left
  // in English (the clone stays fully usable); the narrator's own "Translate" buttons cover
  // anything this batch didn't finish. Driving-tour per-stop text still translates on demand
  // in TourSimulator (a driving tour can have dozens of stops, and firing that many Groq
  // calls at clone time would hit Groq's per-minute rate limit).
  const runCloneAutoTranslation = async (saved, walkingMaster, lang, report = () => {}) => {
    let current = saved;
    try {
      report('Translating the tour’s title, description and safety notes…');
      const tourFields = ['name', 'safety_notes', 'description', 'off_route_text', 'speed_hint_text'];

      // One translation task per TOUR-LEVEL field — all fired in parallel. Each task records
      // where its result goes so a single patch can be assembled and saved in ONE call.
      // Stops are not done this way any more: see the batched stop call further down.
      const tasks = [];
      for (const field of tourFields) {
        if (!walkingMaster[field]) continue; // master has no text here — nothing to translate
        tasks.push({ kind: 'tour', field, titleOnly: field === 'name' });
      }

      const results = await Promise.allSettled(tasks.map(t => translateWalkField({
        ...(t.kind === 'tour' ? (t.titleOnly ? { titleOnly: true } : { field: t.field }) : { field: t.field, waypointIndex: t.index }),
        walkId: current.id,
        targetLanguage: lang,
        apiKeys: myApiKeys,
        authPayload: narrAuth,
      })));

      const patch = {};
      const errors = [];
      results.forEach((r, i) => {
        const t = tasks[i];
        if (r.status === 'fulfilled') patch[t.field] = r.value;
        else errors.push(`${t.field}: ${r.reason?.message || r.reason}`);
      });

      // The three batched calls below (stops, photo captions, narration) each send ONE
      // request per slice, and each of those can land on a Groq minute whose 8,000-token
      // budget the tour-level burst above has already spent — or come back refused for any
      // other reason. The old code only ever read `.translated_waypoints` /
      // `.translated_captions` off the response: a refusal carries `{ error }` instead, so
      // the batch was quietly skipped, no error was recorded, and the clone kept the
      // master's English stops and captions with nothing on screen to say why (Enda's
      // French clone, 2026-12-12). This retries the SAME slice until Groq's own "try again
      // in Xs" has passed, and reports the failure if it truly cannot be translated —
      // nothing is skipped silently and nothing is translated twice.
      const invokeTranslationWithRetry = async (payload, attempts = 4) => {
        let lastMessage = '';
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          try {
            const res = await base44.functions.invoke('translateScript', {
              ...payload,
              // Per Enda: "whenever possible use the Groq key, but if that jams, switch to the
              // Google key." The batch calls never used to send the Google key at all, so the
              // function had nothing to fall back on when Groq refused — these two fields are
              // what let Google step in for a whole batch.
              googleApiKey: myApiKeys?.google_tts_api_key || undefined,
              target_lang_code: getGoogleTranslateCode(LANGUAGE_CODE_BY_NAME[lang] || ''),
              ...narrAuth,
            });
            const refusal = res?.data?.error;
            if (!refusal) return res;
            lastMessage = String(refusal);
          } catch (err) {
            lastMessage = String(err?.response?.data?.error || err?.message || '');
          }
          // Only a rate limit is worth waiting out — a refused key or a malformed answer
          // would fail again identically, so report that straight away instead of leaving
          // the narrator staring at a spinner for another minute.
          const rateLimited = /rate.?limit|too many requests|try again in|429/i.test(lastMessage);
          if (!rateLimited || attempt === attempts - 1) break;
          const asked = lastMessage.match(/try again in ([0-9.]+)s/i);
          const waitMs = asked ? Math.ceil(parseFloat(asked[1]) * 1000) + 1500 : 15000 * (attempt + 1);
          await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 70000)));
        }
        throw new Error(lastMessage || 'The translation service did not answer.');
      };

      // Every stop's title and short description, in ONE batched call (Enda, 2026-12-12):
      // a walk can carry 25+ stops and a DriveAbout 100+, so a call per stop walked straight
      // into Groq's per-minute limit — which is why driving-tour stops were skipped here
      // entirely and left in English. The batch covers BOTH tour types, so "Clone and
      // translate" leaves nothing in English.
      //
      // The three batches below (stops, photo captions, narration scripts) don't depend on
      // each other, so they run AT THE SAME TIME rather than one after another — a DriveAbout
      // with 120 stops would otherwise sit through three long queues in a row (Enda,
      // 2026-12-12). Each one only COLLECTS its translated texts here; they are all written
      // onto the clone's waypoints in a single pass further down, so they can never overwrite
      // each other. The status line names every batch that is still running.
      const collectStops = async () => {
        progressState.stops = 'Translating the stops';
        paintProgress();
        // The backend translates a bounded slice per call (a free Groq account allows only
        // 8,000 tokens a minute, and a DriveAbout can carry 100+ stops), so this walks
        // forward until every stop is done.
        try {
          const translatedStops = [];
          let fromIndex = 0;
          let total = null;
          let guard = 0;
          while (total === null || fromIndex < total) {
            const stopRes = await invokeTranslationWithRetry({
              field: 'waypoint_texts',
              walkId: current.id,
              target_language: lang,
              apiKey: myApiKeys?.groq_api_key,
              apiKey2: myApiKeys?.groq_api_key_2,
              fromIndex,
            });
            const batch = stopRes?.data?.translated_waypoints;
            if (!Array.isArray(batch) || batch.length === 0) break;
            total = Number(stopRes?.data?.total ?? 0);
            translatedStops.push(...batch);
            fromIndex = Number(stopRes?.data?.next_index ?? fromIndex + batch.length);
            progressState.stops = `Stops ${translatedStops.length} of ${total || '…'}`;
            paintProgress();
            guard += 1;
            if (guard > 60) break;
          }
          return translatedStops;
        } catch (err) {
          console.error('Stop translation failed (clone unaffected):', err);
          errors.push(`the stops: ${err?.message || err}`);
          return [];
        }
      };

      // Photo captions (Enda, 2026-12-12, section 2.3): the reference photos are shared
      // master content, but their captions are text and must be translated with
      // everything else. One call for the whole tour — the backend reads the MASTER's
      // captions and returns them in the same order, so each translated caption lands
      // back on the clone's own caption at the same position. Best-effort like every
      // other field here: on failure the English captions stay and the narrator can
      // correct them by hand.
      const collectCaptions = async () => {
        // Every language gets its captions translated (Enda, 2026-12-14): Hebrew and Arabic
        // are no longer the exception they used to be — they are translated like the rest.
        progressState.captions = 'Translating the photo captions';
        paintProgress();
        try {
          const captionRes = await invokeTranslationWithRetry({
            field: 'image_captions',
            walkId: current.id,
            target_language: lang,
            apiKey: myApiKeys?.groq_api_key,
            apiKey2: myApiKeys?.groq_api_key_2,
          });
          const translatedCaptions = captionRes?.data?.translated_captions;
          progressState.captions = 'Photo captions done';
          paintProgress();
          return Array.isArray(translatedCaptions) ? translatedCaptions : [];
        } catch (err) {
          console.error('Caption translation failed (clone unaffected):', err);
          errors.push(`the photo captions: ${err?.message || err}`);
          return [];
        }
      };

      // Narration scripts (Enda, 2026-12-12): the narration IS the text the audio is made
      // from, so a clone must arrive with it translated too — never left in the master's
      // English. The backend translates a bounded slice of stops per call (a script is far
      // longer than a title and description together), so this walks forward until every
      // stop with a script is done. Best-effort like everything else here: on failure the
      // master's script stays, and the Admin can still correct it through the text export.
      const collectNarrations = async () => {
        // Same for the narration scripts (Enda, 2026-12-14): a Hebrew or Arabic clone now
        // arrives with its narration translated, exactly like every other language.
        progressState.narration = 'Translating the narration scripts';
        paintProgress();
        try {
          const translatedNarrations = [];
          let fromIndex = 0;
          let total = null;
          let guard = 0;
          while (total === null || fromIndex < total) {
            const narrationRes = await invokeTranslationWithRetry({
              field: 'waypoint_narrations',
              walkId: current.id,
              target_language: lang,
              apiKey: myApiKeys?.groq_api_key,
              apiKey2: myApiKeys?.groq_api_key_2,
              fromIndex,
            });
            const batch = narrationRes?.data?.translated_narrations;
            if (!Array.isArray(batch) || batch.length === 0) break;
            total = Number(narrationRes?.data?.total ?? 0);
            translatedNarrations.push(...batch);
            fromIndex = Number(narrationRes?.data?.next_index ?? fromIndex + batch.length);
            progressState.narration = `Narration ${translatedNarrations.length} of ${total || '…'}`;
            paintProgress();
            guard += 1;
            if (guard > 80) break;
          }
          return translatedNarrations;
        } catch (err) {
          console.error('Narration translation failed (clone unaffected):', err);
          errors.push(`the narration scripts: ${err?.message || err}`);
          return [];
        }
      };

      const progressState = { stops: '', captions: '', narration: '' };
      const paintProgress = () => {
        const parts = [progressState.stops, progressState.captions, progressState.narration].filter(Boolean);
        report(parts.length ? `${parts.join(' · ')}…` : 'Translating the stops, photos and narration…');
      };

      const [stopsOutcome, captionsOutcome, narrationsOutcome] = await Promise.allSettled([
        collectStops(),
        collectCaptions(),
        collectNarrations(),
      ]);
      const translatedStops = stopsOutcome.status === 'fulfilled' ? stopsOutcome.value : [];
      const translatedCaptions = captionsOutcome.status === 'fulfilled' ? captionsOutcome.value : [];
      const translatedNarrations = narrationsOutcome.status === 'fulfilled' ? narrationsOutcome.value : [];

      // ONE pass over the clone's waypoints for all three batches together, so the stops,
      // the captions and the narration can never overwrite each other's work.
      if (translatedStops.length || translatedCaptions.length || translatedNarrations.length) {
        const nextWaypoints = (current.waypoints || []).map(wp => ({ ...wp }));
        const isDriving = current.route_type === 'driving_audio_tour';
        for (const stop of translatedStops) {
          const wp = nextWaypoints[stop.index];
          if (!wp) continue;
          if (stop.title) {
            // Write the title back to the field this tour type actually displays as the
            // stop's title (segment_title for a DriveAbout/WalkAbout, name otherwise).
            if (isDriving && String(wp.segment_title || '')) wp.segment_title = stop.title;
            else wp.name = stop.title;
          }
          if (stop.description) wp.description = stop.description;
        }
        if (translatedCaptions.length) {
          let nextCaption = 0;
          for (const wp of nextWaypoints) {
            const captions = Array.isArray(wp.image_captions) ? wp.image_captions : [];
            if (!captions.some((c) => String(c || '').trim())) continue;
            wp.image_captions = captions.map((c) => (
              String(c || '').trim() ? (translatedCaptions[nextCaption++] ?? c) : c
            ));
          }
        }
        for (const narration of translatedNarrations) {
          const wp = nextWaypoints[narration.index];
          if (wp && String(narration.text || '').trim()) wp.narration_script = narration.text;
        }
        patch.waypoints = nextWaypoints;
      }

      // Save everything in ONE call — one network round trip, one setWalks update, no flicker.
      report('Saving the translated tour…');
      if (Object.keys(patch).length > 0) {
        const saveResponse = await callWalkFn('saveWalkForBackend', { id: current.id, patch });
        current = saveResponse.walk;
        setWalks((prev) => prev.map(w => w.id === current.id ? current : w));
      }
      if (errors.length) {
        toast({
          variant: 'destructive',
          title: 'Some texts could not be translated',
          description: `${errors.slice(0, 3).join(' · ')}. Those are still in English — open the tour and use its "Translate" buttons to finish them. Everything else was translated and saved.`,
        });
      }
    } catch (err) {
      console.error('Clone auto-translation failed:', err);
    }
    return current;
  };

  const handleCloneTour = async (original, targetLanguage, polishModel) => {
    const lang = (targetLanguage || '').trim();
    if (!lang || !original) return null;
    setCloneProgress('');
    if (!unrestricted && hasActiveClone) {
      toast({ variant: 'destructive', title: 'Finish your current translation first', description: 'You already have a clone in progress. It needs to be finished before you can start another.' });
      return null;
    }
    // Per Enda: a real narrator may only ever clone a given master tour ONCE, no matter
    // the language, and no matter whether an earlier clone of it is finished or still in
    // progress. An admin wearing the Narr hat may clone it again, into another language,
    // once every clone they made of it is finished — it need not be published, because
    // that waits for the final audio (Enda, 2026-12-21). Checked here too (client-side, so the toast is
    // instant) as well as being the real, unbypassable gate inside cloneWalkForBackend.
    const myEmail = (user.email || '').toLowerCase();
    const myClonesOfThis = myEmail
      ? walks.filter(w => w.clone_of === original.id && (w.assigned_narrator_email || '').toLowerCase() === myEmail)
      : [];
    const mayCloneAgain = unrestricted;
    const allMyClonesFinished = myClonesOfThis.every(w => w.finished);
    const alreadyClonedByMe = myClonesOfThis.length > 0 && !(mayCloneAgain && allMyClonesFinished);
    if (alreadyClonedByMe) {
      toast({
        variant: 'destructive',
        title: mayCloneAgain ? 'Finish the other translation first' : 'Already cloned',
        description: mayCloneAgain
          ? `You are still working on the ${myClonesOfThis.find(w => !w.finished)?.target_language || 'other'} translation of “${original.name}”. Tick “Translation finished” on that one, then you can start the next language.`
          : `You've already cloned “${original.name}” once — it can only be translated by you into a single language.`,
      });
      return null;
    }
    const alreadyPublished = walks.some(w => w.clone_of === original.id && w.finished && w.approved && (w.target_language || '').toLowerCase() === lang.toLowerCase());
    if (alreadyPublished) {
      toast({ variant: 'destructive', title: 'Already published in this language', description: `“${original.name}” already has a finished, published ${lang} version — cloning it again would duplicate existing work.` });
      return null;
    }
    try {
      const data = await callWalkFn('cloneWalkForBackend', { originalId: original.id, targetLanguage: lang });
      let saved = data.walk;
      const walkingMaster = { ...original, waypoints: saved.waypoints };
      setWalks((prev) => [saved, ...prev.map(w => w.id === original.id && saved.route_type !== 'driving_audio_tour' ? { ...w, waypoints: (walkingMaster.waypoints || []).map(wp => ({ name: wp.name || '', description: wp.description || '' })) } : w)]);
      // Per Enda (2026-10-22): ALL translation (tour-level fields + walking-clone
      // waypoints) is done in ONE parallel batch here, and handleCloneTour AWAITS it —
      // the clone dialog stays up ("Translating into <language>…") until every field is
      // translated and saved in a single write, then the editor opens with everything
      // already in the target language. No per-field saves, no flicker, no fields
      // appearing one-by-one. Stop titles/descriptions and photo captions go through their
      // own batched calls inside runCloneAutoTranslation — one call for all stops, one for
      // all captions — because a call per stop hits Groq's per-minute limit and left tours
      // half in English (Enda, 2026-12-12: everything must be translated in one go, for
      // Walks, WalkAbouts and DriveAbouts alike). Failed fields are left in English and the
      // narrator's own "Translate" buttons cover them.
      if (lang.toLowerCase() !== 'english') {
        saved = await runCloneAutoTranslation(saved, walkingMaster, lang, (msg) => setCloneProgress(msg));
        // Claude polish (2026-12-13): straight after the raw translation, the whole tour
        // goes through the polish automatically — no export, no import, no button. It runs
        // without asking, and its estimated credits are reported afterwards (a manual
        // "Polish again" asks first — see PolishRunDialog).
        // Everything from here is behind the Polish Settings switch (2026-12-13). While it
        // is off, a new clone costs nothing beyond the translation itself — no Claude call
        // is made at all. The server enforces the same switch, so this is only what the
        // narrator is shown.
        if (await isPolishEnabled()) {
          setCloneProgress('Polishing with Claude…');
          try {
            // The model the narrator chose in the clone dialog (Sonnet unless they picked
            // Opus) is what this whole tour is polished with. It is recorded on the job row,
            // so a later "Polish again" keeps it too. This start is what gives the run a job
            // to drive — without it the loop had nothing to carry on.
            await polishCall('start', { walkId: saved.id, scope: 'all', model: polishModel });
            const last = await runPolishLoop(saved.id, (res) => {
              const p = res?.progress;
              if (p) setCloneProgress(`Polishing — ${p.polished} of ${p.total} texts…`);
            });
            const row = last?.row;
            if (row) {
              toast({
                title: 'Polish complete',
                description: `${row.texts_polished || 0} texts polished${row.texts_failed ? `, ${row.texts_failed} not polished` : ''} · about ${row.estimated_credits || 0} credits (estimate).${row.status === 'paused_cap' ? ' The credit allowance was reached — carry on from the Polish tab.' : ''}`,
              });
            }
            if (last?.protectionUnavailable) {
              toast({
                variant: 'destructive',
                title: 'Terminology protection did not run',
                description: 'The pronunciation dictionary could not be read, so protected words were not checked. Check them by hand, or polish again once the dictionary is reachable.',
              });
            }
          } catch (err) {
            toast({
              variant: 'destructive',
              title: 'The polish did not run',
              description: `${err?.message || 'Please try again.'} The translation itself is saved — open the tour's “Polish & review” tab to run it.`,
            });
          }
          // The polished texts were written server-side, so the editor must be handed the
          // stored tour rather than the pre-polish copy it is still holding.
          const refreshed = await callWalkFn('getWalksForBackend', {});
          const list = refreshed.walks || [];
          setWalks(list);
          saved = list.find((w) => w.id === saved.id) || saved;
        }
      }
      return saved;
    } catch (err) {
      setCloneProgress('');
      toast({ variant: 'destructive', title: 'Clone failed', description: err?.message || 'Could not create the clone. A tour with this code may already exist.' });
      return null;
    }
  };

  // After a successful text import (or an undo), the stored tour is the truth — pull it
  // back into the editor rather than leaving the texts that were just replaced on screen.
  // A plain export also comes back with the waypoint IDs it has just assigned.
  // Bumped after the server has changed a tour's texts (Word import undo, "Replace in
  // whole tour"), so the editor reopens with the new texts. The tour's own updated_date
  // already did this for an Admin, but a narrator's copy of the tour carries no
  // updated_date, so their editor kept showing the old words (2026-12-16).
  const [editorReloads, setEditorReloads] = useState(0);
  const handleTourTextsChanged = async (updated) => {
    if (updated?.waypoints) {
      setEditingWalk((w) => (w ? { ...w, waypoints: updated.waypoints } : w));
      return;
    }
    const data = await callWalkFn('getWalksForBackend', {});
    const list = data.walks || [];
    setWalks(list);
    setEditingWalk((w) => (w ? (list.find((x) => x.id === w.id) || null) : null));
    setEditorReloads((n) => n + 1);
  };

  // Ticking "finished" on a clone sends it to admins for review (and back, if unticked).
  // Per Enda: the one-clone-in-progress lock now stays held through this whole step —
  // it only releases once an Admin has actually published the clone (myClones below
  // already excludes approved rows, so it naturally empties out at that point, not
  // this one).
  const handleToggleFinished = async (walkId, finished) => {
    await callWalkFn('saveWalkForBackend', { id: walkId, patch: { finished } });
    setWalks((prev) => prev.map(w => w.id === walkId ? { ...w, finished } : w));
    toast({
      title: finished ? 'Published' : 'Reopened',
      description: finished ? 'Sent to the Admin for final review and the final audio update.' : 'This clone is back in your hands.',
    });
  };

  // The "Publish" button on a clone's row in the Narr Studio list (Clone in
  // Progress) — same underlying action as the "Translation finished" checkbox
  // inside the editor, just a second, more visible entry point for it. This is
  // NOT the Admin's real approve/go-live action (handlePublishClone) — a
  // Narrator hands off to the Admin here, nothing more; going live still needs
  // the Admin's own review and the Update Audio step.
  // Tour review checkpoint (2026-12-13, per the polish brief): marking the tour as reviewed
  // is an EXTRA step that sits before the hand-off, not a replacement for it. So the hand-off
  // asks the polish record first — if the narrator has already reviewed the tour it goes
  // straight through as it always did, and if not they are asked once, with the option to go
  // back and review properly or to send it anyway.
  const handleHandOffClone = async (walkId) => {
    const walk = walks.find(w => w.id === walkId);
    try {
      const state = await polishCall('state', { walkId });
      if (state?.row?.tour_reviewed) {
        await handleToggleFinished(walkId, true);
        return;
      }
    } catch {
      // A polish record that cannot be read (never polished, older clone, backend hiccup)
      // must not block the hand-off — fall through to the confirmation below.
    }
    setHandOffCheck({ walkId, name: walk?.name || 'this translation' });
  };

  // Reviewing is now a hard requirement, not a suggestion (Enda, 2026-12-14): a translation
  // cannot be handed to the Admin until it has been marked as reviewed. The dialog's only
  // action marks it reviewed and sends it; the narrator can still go back and review
  // properly first, and the hand-off itself waits for that.
  const confirmHandOff = async () => {
    if (!handOffCheck) return;
    const { walkId } = handOffCheck;
    setHandOffCheck(null);
    try {
      await polishCall('set_reviewed', { walkId, reviewed: true, kind: 'tour' });
    } catch (err) {
      toast({ variant: 'destructive', title: 'Could not mark it reviewed', description: err?.message || 'Please try again.' });
      return;
    }
    // The language notes learn from exactly this moment (Enda, 2026-12-15): every place the
    // narrator changed the polish's wording is compared with what was written, and Claude
    // turns the reusable differences into rules for that language. One call per tour. A
    // learning failure never blocks the hand-off — the narrator's work is already saved.
    let learned = null;
    try {
      learned = await polishCall('learn_rules', { walkId });
    } catch {
      learned = null;
    }
    await handleToggleFinished(walkId, true);
    if (learned && (learned.learned > 0 || learned.pending > 0)) {
      const n = learned.learned || 0;
      const p = learned.pending || 0;
      toast({
        title: `${n} rule${n === 1 ? '' : 's'} learned for ${learned.language}`,
        description: p > 0
          ? `${p} sent for your decision in Polish Settings → Learned rules.`
          : 'They are now sent with every polish of that language.',
      });
    }
  };

  // Shared by every "about to publish" action below. Per Enda: a tour — a
  // Narrator's clone OR a master tour an Admin builds directly — must NEVER go
  // live while its audio-triggered waypoints still carry the AI-drafted
  // narration; each one has to have gone through the Update Audio tool
  // (final_audio_applied: true) first. This is purely a fail-fast client-side
  // check with a clear message; the real, unbypassable gate is the same check
  // in saveWalkForBackend, which rejects any approved:true save that doesn't
  // satisfy it, no matter where the request comes from.
  const getAudioNotReadyWaypoints = (walkId) => {
    const walk = walks.find(w => w.id === walkId);
    const own = walk?.waypoints || [];
    // A translation starts with all its audio triggers off, so also count the stops that
    // speak in the English master but have no final audio here (same rule as
    // collectCloneAudioGaps in base44/shared/walkReadiness.ts).
    const master = walk?.clone_of ? (walks.find(w => w.id === walk.clone_of)?.waypoints || []) : [];
    const sharesUids = own.some(wp => wp.waypoint_uid && master.some(m => m.waypoint_uid === wp.waypoint_uid));
    const speaksInMaster = (wp, i) => !!(sharesUids && wp.waypoint_uid
      ? master.find(m => m.waypoint_uid === wp.waypoint_uid)
      : master[i])?.trigger_audio;
    return own.filter((wp, i) => !(wp.trigger_audio && wp.final_audio_applied) && (wp.trigger_audio || speaksInMaster(wp, i)));
  };

  // Publishing is the only thing that needs the final audio. "Publish" looks like the button
  // that hands a tour to the narrators, so the refusal says what does (Enda, 2026-12-21).
  const cloningHint = (walkId) => {
    const walk = walks.find(w => w.id === walkId);
    if (walk?.clone_of) return 'You can still finish this translation and start the next one.';
    return walk?.admin_completed
      ? 'Translating does not have to wait: this tour can already be cloned.'
      : 'Translating does not have to wait: click “Mark Admin Completed” and narrators can clone this tour.';
  };

  // Same idea as getAudioNotReadyWaypoints just above, but for the tour-level spoken
  // system alerts (off-route/GPS/speed) rather than per-waypoint narration — see
  // SystemMessagesPanel.jsx. Only meaningful for a driving_audio_tour (a plain Walk/Hike
  // has no GPS/off-route/speed alerts at all). Fail-fast client-side check only; the real,
  // unbypassable gate is the matching check in saveWalkForBackend.
  const SYSTEM_MESSAGE_AUDIO_FIELDS = ['off_route_audio_url', 'speed_hint_audio_url'];
  const getMissingSystemMessageAudio = (walkId) => {
    const walk = walks.find(w => w.id === walkId);
    if (!walk || walk.route_type !== 'driving_audio_tour') return [];
    return SYSTEM_MESSAGE_AUDIO_FIELDS.filter((f) => !walk[f]);
  };

  // Admin publishes a finished translation as its own standalone public tour. Also
  // clears any pushback reason — re-publishing confirms the correction was accepted.
  const handlePublishClone = async (walkId) => {
    const notReady = getAudioNotReadyWaypoints(walkId);
    if (notReady.length > 0) {
      toast({
        variant: 'destructive',
        title: 'Not published: the final audio is missing',
        description: `${notReady.length} waypoint${notReady.length === 1 ? ' does' : 's do'} not have the final audio yet. Customers cannot get this tour until then. ${cloningHint(walkId)}`,
      });
      return;
    }
    const missingSystemAudio = getMissingSystemMessageAudio(walkId);
    if (missingSystemAudio.length > 0) {
      toast({
        variant: 'destructive',
        title: 'Not published: spoken messages are missing',
        description: `${missingSystemAudio.length} spoken message${missingSystemAudio.length === 1 ? ' does' : 's do'} not have the final audio yet. Add ${missingSystemAudio.length === 1 ? 'it' : 'them'} on the General tab, under “Spoken System Messages”. ${cloningHint(walkId)}`,
      });
      return;
    }
    // Published-versions plan: publishing no longer just flips `approved` on the clone —
    // it freezes an immutable customer-facing version via publishTourVersion, behind the
    // explicit "tested in the real app" confirmation dialog below. The record flags are
    // still written alongside (display/bookkeeping only post-cutover) so the clone leaves
    // the review list and the badges stay truthful.
    const walk = walks.find(w => w.id === walkId);
    setPendingPublish({ kind: 'clone', walkId, name: walk?.name || 'this translation', language: walk?.target_language || '' });
  };

  // Publish/Unpublish for a master (non-clone) tour, from WalkEditor's top bar.
  // Unpublishing is always allowed (no audio check needed to hide a tour);
  // publishing runs the same check as handlePublishClone. Returns true only once
  // the save has actually gone through, so WalkEditor doesn't flip its local
  // badge until it's confirmed. Kept as a single toggle (rather than mirroring
  // handlePublishClone's clone-only finished/pushback_reason fields, which have
  // no meaning for a master tour).
  const handleTogglePublish = async (walkId, nextApproved) => {
    if (nextApproved) {
      const notReady = getAudioNotReadyWaypoints(walkId);
      if (notReady.length > 0) {
        toast({
          variant: 'destructive',
          title: 'Not published: the final audio is missing',
          description: `${notReady.length} waypoint${notReady.length === 1 ? ' does' : 's do'} not have the final audio yet. Customers cannot get this tour until then. ${cloningHint(walkId)}`,
        });
        return false;
      }
      const missingSystemAudio = getMissingSystemMessageAudio(walkId);
      if (missingSystemAudio.length > 0) {
        toast({
          variant: 'destructive',
          title: 'Not published: spoken messages are missing',
          description: `${missingSystemAudio.length} spoken message${missingSystemAudio.length === 1 ? ' does' : 's do'} not have the final audio yet. Add ${missingSystemAudio.length === 1 ? 'it' : 'them'} on the General tab, under “Spoken System Messages”. ${cloningHint(walkId)}`,
        });
        return false;
      }
    }
    // Published-versions plan:
    //  - Publish freezes an immutable customer-facing English version via
    //    publishTourVersion, behind the same "tested in the real app" confirmation as a
    //    clone publish; `approved` is kept in sync as a display flag only.
    //  - Unpublish withdraws the English pair's active version (customers stop seeing
    //    the English version — every other language keeps its own) and clears the display
    //    flag, which also closes the legacy fallback. Versions are retained, so an
    //    unpublish can be rolled back from the Published Versions panel.
    if (nextApproved) {
      const walk = walks.find(w => w.id === walkId);
      // A translation clone opened in the editor publishes in its own language, under
      // the clone publish flow; a master tour publishes its English version. Same
      // dialog, same audio gates, either way.
      setPendingPublish({
        kind: walk?.clone_of ? 'clone' : 'master',
        walkId,
        name: walk?.name || 'this tour',
        language: walk?.target_language || 'English',
      });
      // The dialog's confirm handler reports its own result; the editor's badge flips
      // there, only once the version is genuinely published.
      return false;
    }
    try {
      const walk = walks.find(w => w.id === walkId);
      await callWalkFn('withdrawTourVersion', { family_id: walk?.clone_of || walkId, language: walk?.target_language || 'English' });
      await callWalkFn('saveWalkForBackend', { id: walkId, patch: { approved: false } });
      setWalks((prev) => prev.map(w => w.id === walkId ? { ...w, approved: false } : w));
      setEditingWalk((prev) => (prev && prev.id === walkId ? { ...prev, approved: false } : prev));
      toast({
        title: 'Unpublished',
        description: 'This version is withdrawn from customers. Versions in other languages are not affected.',
      });
      return true;
    } catch (err) {
      toast({ variant: 'destructive', title: 'Unpublish failed', description: err?.message || 'Could not update this tour.' });
      return false;
    }
  };

  // Runs when the Admin confirms the "tested in the real app" dialog: publishes the new
  // customer-facing version (the record's display flags are written FIRST, so the frozen
  // snapshot is a clean record and the clone leaves the review list), then reports the
  // version number that just went live. On failure the display flags are reverted so the
  // list never shows a publish that didn't happen.
  const confirmPublishVersion = async () => {
    if (!pendingPublish || publishingVersion) return;
    setPublishingVersion(true);
    const { kind, walkId } = pendingPublish;
    try {
      if (kind === 'clone') {
        await callWalkFn('saveWalkForBackend', { id: walkId, patch: { approved: true, finished: true, pushback_reason: '' } });
        const data = await callWalkFn('publishTourVersion', { source_walk_id: walkId, preview_confirmed: true });
        setWalks((prev) => prev.map(w => w.id === walkId ? { ...w, approved: true, finished: true, pushback_reason: '' } : w));
        toast({
          title: `Published — version ${data?.published?.version_number}`,
          description: `${data?.published?.language || 'Translation'} customers now see this version. The narrator's clone stays as the editable source; changes reach customers when you publish again.`,
        });
      } else {
        await callWalkFn('saveWalkForBackend', { id: walkId, patch: { approved: true } });
        const data = await callWalkFn('publishTourVersion', { source_walk_id: walkId, preview_confirmed: true });
        setWalks((prev) => prev.map(w => w.id === walkId ? { ...w, approved: true } : w));
        setEditingWalk((prev) => (prev && prev.id === walkId ? { ...prev, approved: true } : prev));
        toast({
          title: `Published — version ${data?.published?.version_number}`,
          description: 'English customers now see this version. The master stays editable; changes reach customers when you publish again.',
        });
      }
    } catch (err) {
      toast({ variant: 'destructive', title: 'Publish failed', description: err?.message || 'Could not publish this version.' });
      try {
        // Revert the display flags so the review/draft lists reflect reality again. A
        // pushed-back clone keeps finished: true (still submitted/locked for its narrator).
        await callWalkFn('saveWalkForBackend', { id: walkId, patch: { approved: false } });
        setWalks((prev) => prev.map(w => w.id === walkId ? { ...w, approved: false } : w));
      } catch { /* the error toast above is the user-facing signal */ }
    }
    setPublishingVersion(false);
    setPendingPublish(null);
  };

  // Persists a single waypoint's replacement audio (Update Audio tool). Marking
  // final_audio_applied true here is the only place in the whole app allowed to
  // do that — see the reset in DrivingTourWaypointEditor.updateWaypoint, which
  // flips it back to false the moment audio_clip_url changes any other way.
  const handleUpdateWaypointAudio = async (walkId, waypointIndex, newAudioUrl) => {
    const walk = walks.find(w => w.id === walkId);
    if (!walk) throw new Error('Tour not found — try reloading.');
    const updatedWaypoints = (walk.waypoints || []).map((wp, i) =>
      i === waypointIndex ? { ...wp, audio_clip_url: newAudioUrl, final_audio_applied: true } : wp
    );
    await callWalkFn('saveWalkForBackend', { id: walkId, patch: { waypoints: updatedWaypoints } });
    setWalks((prev) => prev.map(w => w.id === walkId ? { ...w, waypoints: updatedWaypoints } : w));
  };

  // Admin sends an already-published translation clone back to its narrator for
  // correction. Unpublishing and un-finishing it here is what naturally re-triggers the
  // existing "one clone in progress" limit — the narrator can't start anything new until
  // this one is fixed, with no separate blocking logic needed for that.
  const handlePushBackClone = async (walkId, reason) => {
    await callWalkFn('saveWalkForBackend', { id: walkId, patch: { approved: false, finished: false, pushback_reason: reason } });
    setWalks((prev) => prev.map(w => w.id === walkId ? { ...w, approved: false, finished: false, pushback_reason: reason } : w));
    toast({ title: 'Sent back for correction', description: 'The narrator will see this the next time they open Narrator Studio.' });
  };

  // Marks (or unmarks) a master tour as ready for narrators to clone — deliberately
  // separate from handleTogglePublish/approved: per Enda, "fully edited by the Admin"
  // and "live for customer purchase" are two different moments, and a tour can be one
  // without the other in either direction. No audio-readiness check here (unlike
  // publish) — that gate only matters for going live, not for handing a tour to a
  // narrator to start translating.
  const handleToggleAdminCompleted = async (walkId, nextCompleted) => {
    // The master-release safety net (Enda, 2026-12-15): before an English master is offered
    // to narrators, list every non-English word or name in it that LinguaGloss does not
    // know, so an admin can add it themselves. It never blocks the release and never adds
    // anything — it only says what to check.
    if (nextCompleted) {
      try {
        const check = await polishCall('check_master_terms', { walkId });
        if (check?.unavailable) {
          toast({
            title: 'Could not check the protected words',
            description: 'The pronunciation dictionary could not be read, so this release was not checked. You can still go ahead.',
          });
        } else if (check?.missing?.length) {
          toast({
            title: `${check.missing.length} word${check.missing.length === 1 ? '' : 's'} may be missing from the pronunciation dictionary`,
            description: `Check these before narrators translate: ${check.missing.slice(0, 8).join(', ')}${check.missing.length > 8 ? ` and ${check.missing.length - 8} more` : ''}. Add the real names in LinguaGloss — this did not block the release.`,
          });
        }
      } catch {
        // The check is a courtesy; it must never stand between an admin and their release.
      }
    }
    try {
      await callWalkFn('saveWalkForBackend', { id: walkId, patch: { admin_completed: nextCompleted } });
      setWalks((prev) => prev.map(w => w.id === walkId ? { ...w, admin_completed: nextCompleted } : w));
      toast({
        title: nextCompleted ? 'Marked admin completed' : 'Marked back to in-progress',
        description: nextCompleted
          ? 'Narrators can now clone this tour to translate. It is NOT published for customer purchase — that’s a separate action.'
          : 'Hidden from narrators’ "Clone a tour to translate" list again until re-marked.',
      });
      return true;
    } catch (err) {
      toast({ variant: 'destructive', title: 'Could not update', description: err?.message || 'Try again.' });
      return false;
    }
  };

  // Per Enda: only a master tour the Admin has explicitly marked "admin completed" —
  // i.e. fully finished editing, ready for a narrator to work from — should ever be
  // offered for cloning. This is deliberately unrelated to `approved` (published for
  // customer purchase): a tour can be ready for narrators long before it's ready to go
  // live, and going live is a separate, later Admin action (see handleTogglePublish).
  // Per Enda: once this narrator identity has cloned a master tour, it must never show up
  // in their own "Clone a tour to translate" list again — regardless of whether that clone
  // is finished, published, or still untouched. A different narrator cloning the same
  // master doesn't affect this list for anyone else. See the matching, unbypassable check
  // in cloneWalkForBackend.
  //
  // An ADMIN wearing the Narr hat is the one exception (Enda, 2026-12-12, eased
  // 2026-12-21): once every clone they made of a master is FINISHED, that master comes back
  // into their list so they can translate it into the next language (API → Dutch, finished,
  // then API → German). It need not be published — that waits for the final audio. The
  // dialog hides the languages they already have, so the same one can't be cloned twice.
  // A real narrator is unaffected — one clone per master, ever.
  const myClonedMasterIds = new Set(
    walks
      .filter(w => w.clone_of && (w.assigned_narrator_email || '').toLowerCase() === (user.email || '').toLowerCase())
      .filter(w => !(unrestricted && w.finished))
      .map(w => w.clone_of)
  );
  // Narrators may only clone an ORIGINAL ENGLISH master marked Admin Completed
  // (2026-12-13). `!w.clone_of` already keeps every translation clone, another narrator's
  // clone and any published/historical version out of this list (published versions are not
  // Walk records at all); the language check makes sure a non-English source can never be
  // offered. Each master is one Walk record, so it appears exactly once however many
  // language versions exist. cloneWalkForBackend enforces the same rules server-side.
  //
  // The language must be EXPLICITLY English: getWalksForBackend now states each master's own
  // narration language (an original tour is English by the app's model; anything carrying a
  // different language is passed through as that language). A missing or unrecognised
  // language is NOT treated as English here — such a record is simply not offered.
  // An admin gets the stored records as they are, and an English master has no language
  // stored at all, so for an admin an empty language IS English (the same rule
  // pickNarratorMasterSummary and cloneWalkForBackend use). Without this an admin's list in
  // Narr Studio stayed empty (2026-12-21).
  const cloneableTours = walks.filter(w =>
    !w.clone_of
    && w.admin_completed
    && String(w.target_language || (unrestricted ? 'English' : '')).trim().toLowerCase() === 'english'
    && !myClonedMasterIds.has(w.id)
  );
  // For each master, the set of languages that are taken: a finished, published clone, or
  // any clone of this person's own — passed to the clone dialog so it can't even be selected there, not just blocked
  // after the fact.
  const publishedLanguagesByMaster = {};
  for (const w of walks) {
    const mine = (w.assigned_narrator_email || '').toLowerCase() === (user.email || '').toLowerCase();
    if (w.clone_of && w.target_language && ((w.finished && w.approved) || mine)) {
      (publishedLanguagesByMaster[w.clone_of] ||= new Set()).add(w.target_language.toLowerCase());
    }
  }
  // An unrestricted (admin-wearing-Narr-hat) user sees every translation clone, not just
  // their own — and can publish any of them directly (see AdminStartScreen).
  //
  // "Clone in Progress" lists every clone that isn't live yet — still being narrated,
  // handed off and sitting with the Admin for review, or sent back with a pushback to
  // fix. It can hold more than one row at once (see hasActiveClone below): once a
  // narrator hands a tour off, it stays here awaiting the Admin, but the narrator is
  // free to start a new clone straight away rather than waiting on the Admin's review.
  const myClones = (unrestricted
    ? walks.filter(w => w.clone_of)
    : walks.filter(w => w.clone_of && (w.assigned_narrator_email || '').toLowerCase() === (user.email || '').toLowerCase())
  ).filter(w => !w.approved);
  // NB: for a real (non-unrestricted) narrator session, `walks` only carries redacted
  // metadata for clones that aren't their own (see getWalksForBackend) — this list is
  // only ever displayed on the Admin side of AdminStartScreen, never the narrator side,
  // so that's fine; don't start rendering it for narrators without revisiting the data
  // this depends on (name/code/assigned_narrator_email aren't present on those rows).
  const reviewClones = walks.filter(w => w.clone_of && w.finished && !w.approved);
  // Same "not yet published" pool the Update Audio tool draws from, but widened
  // to also include a master tour an Admin is building directly (no clone_of, no
  // Narrator involved at all) — those never show up in reviewClones since that
  // list is clone-specific, but they need the exact same audio check before they
  // can go live. isAdmin-gated at the render site below, same as the tool itself.
  const audioUpdateTours = [...reviewClones, ...walks.filter(w => !w.clone_of && w.approved === false)];
  // Per Enda: once a narrator hands a tour off to the Admin (finished:true), it can sit
  // with the Admin for however long — a week or more — without blocking the narrator
  // from starting a new translation in the meantime. So the "one clone in progress"
  // limit is scoped to UNFINISHED clones only, not every not-yet-approved one: a clone
  // that's been handed off and is just waiting on the Admin's review doesn't count. A
  // pushback (see pendingPushback below) flips finished back to false, so it correctly
  // re-triggers this block — the narrator can't start a fresh clone while a pushback of
  // theirs still needs fixing, same as while an ordinary translation is still underway.
  const hasActiveClone = !unrestricted && myClones.some(w => !w.finished);
  // A pushback jumps the queue: it's a tour the Admin has already looked at and found a
  // problem with, unlike an ordinary in-progress translation nobody's reviewed yet. If a
  // narrator has one pending, it must take priority over any OTHER in-progress work —
  // per Enda, everything else they're mid-way through (any other unfinished clone) gets
  // temporarily locked until this one's fixed and handed back. Already-handed-off clones
  // sitting with the Admin for review aren't touched by this — there's nothing for the
  // narrator to do on those right now regardless.
  // Critically, "fixed" means the narrator's own part is done — once they've corrected it
  // and marked it finished (sent back for review), the lock releases immediately. It does
  // NOT wait for the admin to actually re-review and re-publish; `pushback_reason` itself
  // stays set until then (so the row still shows what was wrong), but that's an admin-side
  // detail — the narrator shouldn't be stuck unable to touch anything else just because
  // the admin hasn't reviewed their fix yet.
  const pendingPushback = !unrestricted ? myClones.find(w => w.pushback_reason && !w.finished) : null;

  const isAdmin = userRole === 'admin';
  const showBackToStart = editingWalk !== null || view !== 'start';
  // "Clone and translate" only appears once every waypoint of the English tour is marked
  // done (Enda, 2026-12-14) — a tour still being built has no business being cloned.
  const allWaypointsDone = (editingWalk?.waypoints || []).length > 0
    && (editingWalk.waypoints || []).every((wp) => wp.waypoint_done === true);

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <header className="bg-slate-900 border-b border-slate-700 sticky top-0 z-50">
        <div className="max-w-6xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-y-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className={`p-2 rounded-lg shrink-0 ${isAdmin ? 'bg-amber-500' : 'bg-purple-500'}`}>
              {isAdmin ? <ShieldCheck className="w-5 h-5 text-white" /> : <Mic className="w-5 h-5 text-white" />}
            </div>
            <div className="min-w-0">
              <h1 className="font-bold text-white">{isAdmin ? 'Admin Panel' : 'Narrator Studio'}</h1>
              <p className="text-xs text-slate-400 break-words">{user?.full_name || user?.email} · {isAdmin ? 'admin' : 'Narrator'}{unrestricted ? ' · Admin access' : ''}</p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {showBackToStart && (
              <Button variant="ghost" size="sm" onClick={() => { setEditingWalk(null); setView('start'); }} className="text-slate-300 hover:text-white gap-2">
                <ArrowLeft className="w-4 h-4" /> Start
              </Button>
            )}
            {/* Every admin AND narrator has their own keys to manage — this was previously
                admin-only, which meant a real narrator had no way at all to open this
                dialog, even though the backend (manageApiKeys) always supported them and
                the TTS/Translate panels explicitly tell narrators to "Add your own key
                under API Keys" when one's missing. */}
            <Button variant="ghost" size="sm" onClick={() => setShowApiKeysDialog(true)} className="text-slate-300 hover:text-white gap-2">
              <KeyRound className="w-4 h-4" /> API Keys
            </Button>
            <Link to={createPageUrl('Home')}>
              <Button variant="ghost" size="sm" className="text-slate-300 hover:text-white gap-2">Front End</Button>
            </Link>
            <Button variant="ghost" size="sm" onClick={onLogout} className="text-slate-300 hover:text-white gap-2">
              <LogOut className="w-4 h-4" /> Logout
            </Button>
          </div>
        </div>
      </header>

      <ApiKeysDialog
        open={needsApiKeySetup || showApiKeysDialog}
        onOpenChange={setShowApiKeysDialog}
        required={needsApiKeySetup}
        onSaved={reloadMyApiKeys}
      />

      {/* The explicit "tested in the real app" gate before any new customer-facing
          version is published — see handlePublishClone/handleTogglePublish above. */}
      {/* The review checkpoint before the hand-off — see handleHandOffClone above. */}
      <AlertDialog open={!!handOffCheck} onOpenChange={(open) => !open && setHandOffCheck(null)}>
        <AlertDialogContent className="bg-slate-800 border-2 border-purple-600 text-white">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-white">Has this translation been reviewed?</AlertDialogTitle>
            <AlertDialogDescription className="text-slate-300">
              Reviewing “{handOffCheck?.name}” means opening the tour, checking the polished
              wording stop by stop and ticking each one as reviewed. It is required before a
              translation goes to the Admin, and it also unlocks the audio tools. Go back to
              the “Polish &amp; review” tab if you want to check it properly first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="bg-slate-700 border-slate-600 text-white hover:bg-slate-600 hover:text-white">
              Not yet — take me back
            </AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); confirmHandOff(); }} className="bg-purple-600 hover:bg-purple-700 text-white">
              Mark reviewed &amp; send
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <PublishVersionDialog
        open={!!pendingPublish}
        tourName={pendingPublish?.name || ''}
        language={pendingPublish?.language || ''}
        loading={publishingVersion}
        onConfirm={confirmPublishVersion}
        onOpenChange={() => !publishingVersion && setPendingPublish(null)}
      />

      {!apiKeysLoadedOk ? (
        // Don't know yet whether this person has both keys saved — avoid flashing the
        // real tour list/editor for a moment before potentially locking it right back up.
        <main className="max-w-6xl mx-auto p-4 flex items-center justify-center py-24">
          <Loader2 className="w-6 h-6 animate-spin text-slate-500" />
        </main>
      ) : needsApiKeySetup ? (
        // The dialog above is doing the actual locking (can't be closed while required) —
        // this is just what sits behind it, so there's nothing real to interact with even
        // if the modal's overlay were somehow bypassed.
        <main className="max-w-6xl mx-auto p-4 flex flex-col items-center justify-center py-24 text-center gap-2">
          <KeyRound className="w-8 h-8 text-amber-400" />
          <p className="text-white font-medium">Add your API keys to continue</p>
          <p className="text-slate-400 text-sm max-w-sm">
            Every admin and narrator needs their own Google TTS and Groq keys before using
            any tour tools. Enter both in the dialog above to unlock the rest of this panel.
          </p>
        </main>
      ) : (
      // Per Enda: the Preview tab of the tour editor (Map Preview + Simulate Tour) was
      // still being squeezed narrow even after WalkEditor's own width was widened,
      // because THIS wrapper — used for every screen in the panel, not just the
      // editor — was independently capping everything at ~1152px. While a specific
      // walk is open for editing, width is left entirely to WalkEditor's own
      // per-tab sizing instead; every other screen (the tour list, dashboard, etc.)
      // keeps this reading-width cap unchanged.
      <main className={`${editingWalk !== null ? 'p-4' : 'max-w-6xl mx-auto p-4'}${editingWalk !== null && isRtlLanguage(editingWalk.target_language) ? ' rtl-fields' : ''}`}>
        {editingWalk !== null ? (
          <>
            <WalkEditor
              key={`${editingWalk.id}:${editingWalk.updated_date || ''}:${editorReloads}`}
              walk={editingWalk}
              onSave={handleSave}
              onCancel={() => { setEditingWalk(null); setFocusWaypointIndex(null); }}
              userRole={userRole}
              focusWaypointIndex={focusWaypointIndex}
              onToggleFinished={handleToggleFinished}
              onTogglePublish={handleTogglePublish}
              onToggleAdminCompleted={handleToggleAdminCompleted}
              onTextsChanged={handleTourTextsChanged}
              allWalks={walks}
              // Tour-level tools now sit UNDER the editor's tab bar instead of floating in
              // the top-left corner of the screen, where they were hard to find (Enda,
              // 2026-12-14). A translation clone's Word round trip lives in its Claude
              // polish box, so it is not repeated here; "Clone and translate" only appears
              // on an English master whose every waypoint is already marked done.
              underTabsActions={
                <>
                  {/* Export/Import corrected texts: admins only (Enda, 2026-12-14) — the
                      corrected texts now come back automatically, so narrators no longer
                      need these two buttons. */}
                  {(isAdmin || isSuperAdmin) && !editingWalk.clone_of && !isRtlLanguage(editingWalk.target_language) && (
                    <TourTextTools walk={editingWalk} onImported={handleTourTextsChanged} />
                  )}
                  {/* One-click narration download for ElevenLabs (Enda, 2026-12-15):
                      admins only, and only on an APPROVED translated WalkAbout or
                      DriveAbout — a Walk/Hike has no narration to hand over. */}
                  {(isAdmin || isSuperAdmin)
                    && editingWalk.clone_of
                    && ['WBT', 'DDV'].includes(editingWalk.tour_category)
                    && editingWalk.approved === true && (
                      <NarrationDownloadButton walk={editingWalk} />
                    )}
                  {!editingWalk.clone_of && allWaypointsDone && (
                    <Button
                      size="sm"
                      onClick={() => setCloneOpen(true)}
                      className="h-8 text-xs gap-1.5 bg-purple-600 hover:bg-purple-700"
                      title="Make a translation of this English tour. Only English tours can be cloned, and a clone is never a source for another clone."
                    >
                      <Languages className="w-3.5 h-3.5" /> Clone and translate
                    </Button>
                  )}
                  {/* Hand over (Enda, 2026-12-24): an admin clones for a narrator whose
                      connection can't manage the long translation + polish, then hands
                      the clone to them. */}
                  {(isAdmin || isSuperAdmin || unrestricted) && editingWalk.clone_of && !editingWalk.finished && (
                    <Button
                      size="sm"
                      onClick={() => setHandOverOpen(true)}
                      className="h-8 text-xs gap-1.5 bg-purple-600 hover:bg-purple-700"
                      title="Give this translation to a narrator, who carries on with it in their Narr Studio."
                    >
                      <UserRoundCheck className="w-3.5 h-3.5" /> Hand over to a narrator
                    </Button>
                  )}
                </>
              }
            />
            <HandOverCloneDialog
              open={handOverOpen}
              walk={editingWalk}
              narrAuth={narrAuth}
              onClose={() => setHandOverOpen(false)}
              onDone={(updated, person) => {
                setHandOverOpen(false);
                setWalks((prev) => prev.map((w) => (w.id === updated.id ? { ...w, ...updated } : w)));
                setEditingWalk(null);
                toast({
                  title: 'Handed over',
                  description: `${person?.name || updated.assigned_narrator_email} now has “${updated.name}” in their Narr Studio.`,
                });
              }}
            />
            <CloneTourDialog
              open={cloneOpen}
              tour={editingWalk}
              excludedLanguages={publishedLanguagesByMaster[editingWalk.id] || new Set()}
              progress={cloneProgress}
              onClose={() => setCloneOpen(false)}
              onConfirm={async (language, model) => {
                const created = await handleCloneTour(editingWalk, language, model);
                if (created) {
                  setCloneOpen(false);
                  setEditingWalk(created);
                }
              }}
            />
          </>
        ) : view === 'users' ? (
          <UsersManager isSuperAdmin={isSuperAdmin} narrAuth={narrAuth} />
        ) : view === 'loginlog' && isSuperAdmin ? (
          // Super Admin only (2026-10-15, Enda's request): the login audit shows every
          // staff sign-in and every rejected illegal-login attempt — too sensitive for a
          // plain admin. Both the button (AdminStartScreen) and this render gate are
          // super-admin-gated; the panel reads through the listLoginLogsAdmin
          // function (narrAuth session), because this browser has no Base44
          // session for the RLS-protected entity — a direct read returns nothing.
          <LoginLogPanel narrAuth={narrAuth} />
        ) : view === 'dashboard' ? (
          <WalksDashboard walks={walks} />
        ) : view === 'disputes' ? (
          <DisputesManager isSuperAdmin={isSuperAdmin} narrAuth={narrAuth} />
        ) : view === 'translations' ? (
          // Narrators and admins both (Enda, 2026-12-17: part of a narrator's job).
          <TranslationsManager authMode={authMode} user={user} />
        ) : view === 'polishSettings' && isAdmin ? (
          // Admin-only, like the wording it edits: a narrator polishes and reviews, but the
          // instruction Claude follows and the credit allowance are an administrator's call.
          <PolishSettingsPanel />
        ) : view === 'versions' && isAdmin ? (
          <PublishedVersionsPanel callWalkFn={callWalkFn} />
        ) : view === 'updateAudio' && isAdmin ? (
          // Admin-only, same defense-in-depth pattern as the 'walks' guard just below —
          // the real boundary is final_audio_applied never being a narrator-settable
          // field in saveWalkForBackend, not this render check.
          <UpdateAudioTool
            tours={audioUpdateTours}
            onReplaceAudio={handleUpdateWaypointAudio}
          />
        ) : view === 'walks' && isAdmin ? (
          // Admin-only, both in the nav (AdminStartScreen never offers this button to a
          // narrator) and here — this guard is the actual UI-level backstop for that;
          // the real boundary is still deleteWalkForBackend/saveWalkForBackend rejecting
          // a narrator actor outright, not this render check.
          <WalkAdminList
            walks={walks}
            isLoading={walksLoading}
            userRole={userRole}
            onEdit={(walk) => setEditingWalk(walk)}
            onDelete={handleDelete}
            onMarkChecked={handleMarkChecked}
            onToggleFree={handleToggleFree}
            onPushBack={handlePushBackClone}
            onRefresh={refreshWalks}
          />
        ) : (
          <AdminStartScreen
            userRole={userRole}
            unrestricted={unrestricted}
            isSuperAdmin={isSuperAdmin}
            user={user}
            works={walks}
            onNewTour={(categoryCode) => setEditingWalk({
              tour_category: categoryCode,
              route_type: getRouteTypeForCategory(categoryCode),
              // The category is already chosen here, before the editor opens — so the
              // editor's dropdown change-handler never fires. Seed the category default
              // price now (€12.50 WHT / €24.99 WBT & DDV, VAT included) so a brand-new
              // Walkabout or Driving Tour doesn't silently fall back to the €12.50
              // Walk/Hike baseline and launch at half price.
              price_eur: defaultPriceForCategory(categoryCode),
            })}
            onContinueTour={(walk, wpIndex) => {
              // Defense in depth: narrators must only ever open a clone, never the master
              // copy — enforced here even though the current UI never actually offers a
              // narrator a button that would call this with a master walk, since that
              // absence isn't the same as a real guard against it.
              if (userRole === 'narrator' && !unrestricted && !walk.clone_of) {
                toast({ variant: 'destructive', title: 'Not allowed', description: 'Narrators can only work on a cloned translation, never the master tour directly.' });
                return;
              }
              // A pending pushback takes priority over any OTHER unfinished work — it's
              // a tour the Admin already reviewed and found a problem with, so it can't
              // wait behind whatever else the narrator happens to be mid-way through. A
              // clone that's already been handed off and is just sitting with the Admin
              // for review isn't "in progress" work, so it's exempt from this block —
              // there's nothing for the narrator to do differently on it right now.
              if (pendingPushback && walk.id !== pendingPushback.id && !walk.finished) {
                toast({ variant: 'destructive', title: 'Fix your pushed-back translation first', description: `“${pendingPushback.name}” needs an urgent correction — it takes priority over your other in-progress work until it's fixed and re-published.` });
                return;
              }
              setEditingWalk(walk);
              setFocusWaypointIndex(wpIndex ?? null);
            }}
            onManageUsers={() => setView('users')}
            onLoginLog={() => setView('loginlog')}
            onDashboard={() => setView('dashboard')}
            onManageDisputes={() => setView('disputes')}
            onManageTranslations={() => setView('translations')}
            onUpdateAudio={() => setView('updateAudio')}
            onManageVersions={() => setView('versions')}
            onPolishSettings={isAdmin ? () => setView('polishSettings') : undefined}
            onManageWalks={() => setView('walks')}
            onCloneTour={handleCloneTour}
            onPublishClone={handlePublishClone}
            onHandOffClone={handleHandOffClone}
            onDeleteClone={handleDelete}
            cloneableTours={hasActiveClone ? [] : cloneableTours}
            publishedLanguagesByMaster={publishedLanguagesByMaster}
            hasActiveClone={hasActiveClone}
            cloneProgress={cloneProgress}
            pendingPushbackId={pendingPushback?.id || null}
            myClones={myClones}
            reviewClones={reviewClones}
          />
        )}
      </main>
      )}
    </div>
  );
}