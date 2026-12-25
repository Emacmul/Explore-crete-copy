import React, { useState, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import AutoGrowTextarea from '@/components/admin/AutoGrowTextarea';
import { Slider } from '@/components/ui/slider';
import { Loader2, Play, AlertTriangle, Clock, Trash2, X, Check, BookOpen, CheckCircle2, Route, History } from 'lucide-react';
import { base44 } from '@/api/base44Client';
import { getNarratorAuthPayload, useNarratorApiKeys } from '@/lib/useNarratorApiKeys';
import { parseScript, rebuildScript } from '@/lib/ttsParser';
import { combineSegmentsToWav, blobToBase64 } from '@/lib/audioCombiner';
import { getFnErrorMessage, withTimeout } from '@/lib/utils';
import PronunciationDictionaryDialog from './PronunciationDictionaryDialog';
import { AUDIO_LOCK_MESSAGE } from '@/lib/tourAudioGate';

// Kept as its own small copy rather than importing NarrationTtsEditor's own
// LANG_TO_CODE (not exported, and this component is deliberately self-contained —
// see the file comment below for why it doesn't reach into that file at all).
const LANG_TO_CODE = {
  English: 'en-US', Dutch: 'nl-NL', Czech: 'cs-CZ', German: 'de-DE',
  French: 'fr-FR', Italian: 'it-IT', Arabic: 'ar-XA', Hebrew: 'he-IL',
  Polish: 'pl-PL', Spanish: 'es-ES', Portuguese: 'pt-PT', Turkish: 'tr-TR',
  Russian: 'ru-RU', Hungarian: 'hu-HU',
};

const TTS_CALL_TIMEOUT_MS = 30000;
// Voice is fixed rather than offered as a picker — per Enda, this screen is scoped to
// wording and pause timing (see the file comment below), nothing about voice/language.
// Nothing about a waypoint's originally-chosen voice/gender is persisted anywhere once
// its audio has been finalized (see NarrationTtsEditor's finalizeAndSave — only the
// combined file survives), so there is no real "original" value to default to here
// either way.
const VOICE = 'NEUTRAL';

/**
 * Per Enda: the old "Waypoint Audio & Break Tags" panel embedded the FULL Narration
 * Script & TTS editor right here beside the map — import/translate, voice/language
 * pickers, per-line wording edits, the whole Parse & Generate / Build & Play / Mark as
 * Done review cycle. That's the same tool used to WRITE a waypoint's script in the
 * first place (Waypoints tab). By the time a narrator is here, tuning a waypoint's
 * timing against a real drive, the wording is already final — "that should have
 * happened in the first editing session" — the only thing left to adjust is how long
 * each pause between lines runs, against how long the real drive to the next waypoint
 * actually takes. The full wording editor gave far more controls than this task needs,
 * and — per Enda's report — no real way to see the pause sliders and the driving time
 * to compare them against side by side with a leg-scoped map at all.
 *
 * This is that purpose-built replacement. It shows the waypoint's own script, broken
 * into its text/pause pieces exactly like NarrationTtsEditor already does elsewhere
 * (parseScript) — no import, no translate, no voice/language picker. A pause's own
 * duration slider is adjustable, same as always.
 *
 * Per Anoushka (relayed by Enda, follow-up 77), each text piece is ALSO directly
 * editable here now — the one deliberate reversal of this file's original "wording is
 * already final by the time you reach this screen" design (see the still-true
 * reasoning about pause timing above). Her observation: for some languages (she
 * narrates Czech), the same meaning and speech cadence can often be said in far fewer
 * words — matching a subsegment's speech against the real driving time it has to fit
 * is frequently better solved by shortening the WORDING than by only stretching or
 * shrinking pauses, and doing that right here, immediately re-testable via "Test this
 * subsegment", is far more useful than having to go back to the Waypoints tab, edit
 * blind, and return to re-check the timing.
 *
 * Editing a segment's text immediately clears ITS OWN cached audio (handleTextChange
 * below) — that cached clip was generated for whatever the wording used to be, and
 * combining it against the new text on screen would produce a real mismatch between
 * what's heard and what's written, completely silently. handleTest/runSave both
 * run through ensureFreshSegmentAudio first, which regenerates real TTS audio for
 * every text segment missing from segmentAudios (precisely the ones just edited, and
 * only those) before ever combining anything, so a stale clip can never be used by
 * accident, on either action. Pause segments are untouched by any of this — only text
 * segments ever have cached audio to invalidate in the first place.
 *
 * Audio for the (initially unedited) text pieces is regenerated automatically the
 * moment a waypoint is opened here — a mechanical necessity: only the FINAL combined
 * file is ever persisted anywhere (see NarrationTtsEditor's own finalizeAndSave), so
 * there is no already-generated per-line audio left over from the original writing
 * session to reuse. Deliberately self-contained rather than sharing NarrationTtsEditor's
 * own state machine — that file has been through 30+ rounds of careful, narrow bug
 * fixes around its own listen/edit-phase locking, none of which is relevant to this
 * screen's much smaller, single-waypoint scope.
 *
 * "Test this subsegment" (rename of the old "Test this waypoint") builds a LIVE
 * preview — combining the current, possibly-still-unsaved wording/pause durations with
 * fresh, text-accurate line audio into one WAV, entirely in-browser
 * (combineSegmentsToWav, the exact same renderer NarrationTtsEditor's own Mark Segment
 * as Done uses) — and hands its object URL up to the parent (onTestSubsegment), which
 * plays it through the Simulator's own proven drive/geofence engine via
 * jumpToWaypoint's audioOverrideUrl, scoped to just this waypoint's own leg. Nothing is
 * saved by testing — repeatable as many times as it takes, including after editing
 * text.
 *
 * Saving is manual (follow-up 129 made it automatic; per Enda's later, much stronger
 * correction: "I said, it should not happen. Saving is the choice of the narrator, not
 * the system." — reverting that design entirely). A text edit, a pause-slider nudge, or
 * removing a pause all just update what's on screen and mark it unsaved (see saveStatus
 * below) — nothing is written anywhere until the narrator clicks "Save" (or "Mark
 * segment as done", which saves AND finalizes in one click). Save runs the same pipeline
 * either way — render the combined file again, upload it for real (uploadNarrationAudio
 * — the exact same call finalizeAndSave uses), then call onSave with the real, uploaded
 * URL plus the updated script text (so the new wording and pause durations are both
 * reflected in narration_script, not just the audio) — followed immediately by
 * onAutoSave(), the same "tell the parent a save happened" signal WalkEditor's own Save
 * Route button relies on elsewhere. See runSave below for how overlapping clicks are
 * handled without ever dropping one.
 *
 * Per Enda's earlier report (back when saving was still automatic): a save used to also
 * mark the waypoint Done every single time it ran, whether or not "Test this
 * subsegment" had ever been clicked — an edit left alone for a couple of seconds was
 * enough, on its own, to mark it finished. runSave still takes an optional { markDone }
 * for this reason — false for a plain "Save" click, true ONLY for an explicit "Mark
 * segment as done" click, and that click is itself disabled until this exact content
 * has been tested and that test has actually finished playing (see readyToMarkDone,
 * further down).
 *
 * doneLocked (per Enda's report): true whenever this waypoint is marked Done — the
 * same wp.waypoint_done the Waypoints tab already locks on. Before this, nothing here
 * checked it at all, so a "finished" waypoint's wording, pause timing, and audio could
 * still be silently rewritten from this screen with no unlock step. Disables every
 * mutating control below (text/pause edits, and saving itself — see runSave's own
 * doneLocked check) the same way TourSimulator.jsx
 * (this component's only caller) already disables the Waypoints tab's own fields —
 * the actual unlock action (persisted untick of waypoint_done) lives up there, shared
 * with NarrationTtsEditor, since both editors sit under the same waypoint picker.
 * "Test this subsegment" deliberately stays available regardless — it only builds an
 * in-browser preview and never saves anything, same reasoning as leaving read-only
 * actions like Download unlocked elsewhere in this codebase.
 */
export default function WaypointPaceEditor({ waypoint, fixedLanguage, onSave, onAutoSave, onTestSubsegment, testDisabled, testDisabledReason, maxTestSpan = 1, doneLocked = false, onTestLocation, testLocationDisabled = false, testLocationDisabledReason, maxLocationTestSpan = 1, onTestTourSoFar, testTourSoFarDisabled = false, testTourSoFarDisabledReason, testCompleted = false, autoScrollToTest = false, audioLocked = false }) {
  // Per Enda's report (follow-up 59): this panel opened straight to "No Google TTS API
  // key found for your account yet" even with a real key saved. Follow-up 59 fixed the
  // FIRST cause (reading the key before its own async fetch had resolved at all — see
  // keysLoading below) but Enda reported the exact same message again after that fix
  // shipped. Verified with an isolated, executed simulation of this exact race (not
  // just re-reading the code) before writing this comment: follow-up 59's own fix DOES
  // correctly wait out a slow-but-successful load, at any delay tested. What it didn't
  // cover — and what the simulation caught — is a load that FAILS outright (a network
  // hiccup, or the browser session not being fully established yet on an eager,
  // automatic-on-mount fetch like this one, unlike the old editor's fetch which always
  // had a manual click's worth of extra time to settle first). `useNarratorApiKeys`
  // already distinguishes this case for exactly this reason — `loading:false` does NOT
  // mean the load succeeded, only `loadedOk:true` does (see that hook's own comments,
  // and the 2026-08-19 API key audit in CLAUDE_CHANGELOG.md, which hit this identical
  // false-negative shape in ApiKeysDialog and fixed it the same way). This component
  // was checking `apiKeys.google_tts_api_key` without ever checking `loadedOk` first,
  // so a genuinely FAILED fetch looked byte-for-byte identical to "no key exists" —
  // actively misleading when a real key IS saved and the check itself just failed.
  const { keys: apiKeys, loading: keysLoading, loadedOk: keysLoadedOk, error: keysError, reload: reloadKeys } = useNarratorApiKeys();
  const [segments, setSegments] = useState(null);
  const [segmentAudios, setSegmentAudios] = useState({});
  const [loading, setLoading] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  // Per Enda: "Mark segment as done" must require this exact wording/pause content to
  // have been tested first. Holds a snapshot (JSON) of the segments as they were the
  // moment the last successful "Test this subsegment" run was kicked off — compared
  // against the CURRENT segments below (readyToMarkDone) on every render, so ANY edit
  // made since — text, a pause duration, a removed pause — automatically invalidates
  // it again with no separate "mark stale" step to remember at each edit site. null
  // means nothing has been tested yet this time the panel was opened (see
  // key={selectedWpIndex} in TourSimulator.jsx — a fresh mount per waypoint, so this
  // never carries over from a different waypoint).
  const [testedSnapshot, setTestedSnapshot] = useState(null);
  // Per Enda's follow-up 170 report: having tested BOR1a, BOR1b and BOR1c one at a
  // time, he had no way to check that BOR1c's own trigger radius fires correctly as
  // soon as BOR1b finishes — driving each one separately never shows that handoff.
  // Per Enda's follow-up 171 correction: this must run BACKWARD from here, not
  // forward — a span of 2 replays from the PREVIOUS waypoint through to this one
  // (e.g. testing BOR1c means driving BOR1b → BOR1c), not this one through the next,
  // because the next waypoint's own wording/audio may not be finished yet. Either
  // way the run always stops just past THIS waypoint, at the very next one, so its
  // trigger radius can be checked against this waypoint's audio finishing in time.
  // testSpan picks how many CONSECUTIVE waypoints, ENDING here, "Test this
  // subsegment" drives through in one continuous run before stopping — 1 is the
  // original single-waypoint behaviour, unchanged. Capped by maxTestSpan (how many
  // of the PRECEDING waypoints actually have saved audio to play — see
  // TourSimulator's maxWaypointTestSpan), so this can never be set higher than
  // what's genuinely testable right now.
  const [testSpan, setTestSpan] = useState(1);
  // Per Enda (2026-10-07): the same 1/2/3-in-a-row choice "Test this subsegment" offers
  // at individual-waypoint granularity (testSpan above) is wanted at whole-location
  // granularity too — test the location being worked on PLUS the one or two complete
  // locations before it in one continuous drive, for the same continuity reasons. The
  // parent (TourSimulator.jsx) caps this at however many consecutive locations ending
  // at the current one are actually fully Done (maxLocationTestSpan), since a drive
  // through a still-unfinished earlier location would just play silence, not a real
  // test — the same rule "Play Tour So Far" already enforces. 1 is the original
  // single-location "Test Location" behaviour, unchanged.
  const [locationTestSpan, setLocationTestSpan] = useState(1);
  const [error, setError] = useState('');
  // True only for the "the key CHECK ITSELF failed" case above — distinct from a plain
  // "no key saved" error, since only this one can be fixed by simply trying again
  // (retryable via reloadKeys, wired to a visible Retry button below) rather than by
  // adding a key that may already be there.
  const [keyCheckFailed, setKeyCheckFailed] = useState(false);
  // Per Enda's report (2026-09-20): an error that only says what went wrong, with nothing
  // to click, leaves a narrator stuck ("telling Enda" fixes nothing). retryInfo remembers
  // WHICH action failed ('load' | 'preview' | 'save') together with the exact error text
  // it produced; the red error box below shows a one-click retry button only while that
  // same text is still the one on screen — so any other message, or clearing the error,
  // automatically hides the button again, with no other setError call needing to know.
  // loadAttempt is bumped by "Reload audio" so the audio-loading effect runs again.
  const [retryInfo, setRetryInfo] = useState(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Per Anoushka/Enda: removing a pause entirely used to mean leaving this screen,
  // going back to the Waypoints tab, scrolling to the big combined script box there,
  // and deleting the <break> tag by hand — slow, easy to delete the WRONG one once
  // there are several, and it broke a narrator's editing flow every time. This screen
  // has no such fallback text box at all (see the file header comment above), so
  // there was previously no way to remove a pause from here whatsoever, only nudge
  // its duration. confirmRemoveId tracks which single pause segment (by id) is
  // currently showing its "Remove this pause?" confirmation, so a stray click can
  // never delete one by accident — only one segment's confirm is ever open at a time.
  const [confirmRemoveId, setConfirmRemoveId] = useState(null);

  // Per Enda's later, explicit correction reverting follow-up 129's automatic saving:
  // "Saving is the choice of the narrator, not the system." A small status readout,
  // shown alongside the manual "Save" button below:
  //   'idle'    — nothing edited yet this visit to this waypoint.
  //   'pending' — an edit just happened; nothing will save until Save (or Mark segment
  //               as done) is actually clicked.
  //   'saving'  — the real save pipeline (regen audio / combine / upload) is running.
  //   'saved'   — the last save attempt finished with no error.
  //   'error'   — the last save attempt failed; the error banner above says why.
  const [saveStatus, setSaveStatus] = useState('idle');

  // segmentsRef/segmentAudiosRef mirror the segments/segmentAudios state above, kept in
  // sync EXPLICITLY at every point those are set (not via a separate useEffect) — a
  // Save (or Mark segment as done) click reads these refs rather than the
  // segments/segmentAudios React state variables directly, so it always saves exactly
  // what's on screen right now, not a stale snapshot from whenever the click handler's
  // closure happened to be created.
  const segmentsRef = useRef(null);
  const segmentAudiosRef = useRef({});

  // out of date, so THAT run loops once more on completion and picks up whatever is
  // newest, rather than the later click being silently dropped.
  const saveInFlightRef = useRef(false);
  const savePendingRef = useRef(false);
  // Per Enda: only an explicit "Mark segment as done" click may ever set
  // waypoint_done: true — a plain "Save" click must not. If a markDone request (the
  // button) arrives while a plain save is already mid-upload, that intent can't just
  // be dropped — this OR's it into whatever the NEXT queued save iteration will run
  // with, so it's never silently downgraded to a plain save by a Save click that was
  // already queued behind it.
  const pendingMarkDoneRef = useRef(false);
  // Whichever markDone value the most recent save ATTEMPT actually ran with (set right
  // before that attempt, success or failure) — "Retry now" (below, on a failed save)
  // replays this exact intent rather than silently always retrying as a plain save,
  // which would quietly drop a failed "Mark segment as done" click down to just saving.
  const lastSaveMarkDoneRef = useRef(false);

  // Per Enda: the same LinguaGloss pronunciation-dictionary pop-up as TtsSegmentCard.jsx
  // (see that file's own comment), offered here too since this screen has its own,
  // separate set of text boxes — one at a time (dictOpenForId holds whichever segment's
  // Dictionary button was clicked; only that segment's Insert applies), same as
  // confirmRemoveId above only ever tracking one open confirm. Every text box here is
  // always directly editable (no separate "open this line's editor" step the way
  // TtsSegmentCard has), so Insert is offered whenever the box itself isn't disabled.
  const [dictOpenForId, setDictOpenForId] = useState(null);
  const textareaRefs = useRef({});
  const insertAtCursor = (segmentId, word) => {
    const el = textareaRefs.current[segmentId];
    const seg = segments?.find((s) => s.id === segmentId);
    const current = seg?.content || '';
    if (!el) {
      handleTextChange(segmentId, (current ? current.replace(/\s+$/, '') + ' ' : '') + word);
      return;
    }
    const start = el.selectionStart ?? current.length;
    const end = el.selectionEnd ?? current.length;
    const next = current.slice(0, start) + word + current.slice(end);
    handleTextChange(segmentId, next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + word.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const lastPreviewUrlRef = useRef(null);
  // Guards the generation pass below to actually running at most once per mount, now
  // that the effect can no longer rely on `[]` deps alone to mean "exactly once" — it
  // must also re-run the instant keysLoading flips from true to false, or when a retry
  // (see handleRetryKeyCheck below) resets it back to false deliberately.
  const startedRef = useRef(false);

  // Per Enda's report: "After editing a WP, the 'Test this segment' button appears on
  // top of the text boxes and pause sliders. Clicking this should bring the narrator to
  // the bottom where the actual 'test this segment' button is. It doesn't. It requires
  // the narrator to manually scroll down." "Test this segment" (in NarrationTtsEditor)
  // switches this whole panel in fresh (this component always fully remounts when that
  // happens — see the parent's own key={selectedWpIndex} comment above), landing back
  // at the very top of the page, with the actual "Test this subsegment" button (below
  // this waypoint's own text boxes and pause sliders) off-screen below the fold —
  // exactly the same "narrator has to go find the button themselves" problem
  // NarrationTtsEditor.jsx already solved for "Parse & Generate" (see that file's own
  // parseGenerateRef/justImportedTick). testControlsRef/autoScrollToTest below is meant
  // to be the same fix, here.
  //
  // First attempt used an empty dep array (scroll once, right on mount) on the theory
  // that this component always mounts fresh. Enda reported it still wasn't scrolling.
  // Checked properly rather than guessed again: the text boxes/pause sliders/test
  // button are ALL inside `{segments && segments.length > 0 && (...)}` — see the render
  // below — and `segments` starts out null on every mount. It's only filled in once the
  // async TTS-loading effect below finishes fetching this waypoint's line audio, which
  // is a real network round trip. The empty-dep-array scroll ran on the FIRST render,
  // while segments was still null and testControlsRef's own div hadn't rendered at all
  // yet — `testControlsRef.current` was null, so `?.scrollIntoView` silently did
  // nothing. By the time the div actually appeared a moment later, the effect had
  // already fired once and, with `[]`, never runs again.
  //
  // Fixed the same way NarrationTtsEditor's own justImportedTick does it: a tick that
  // only bumps once the content the scroll target lives inside has actually finished
  // loading (see contentReadyTick, set alongside setSegments/setSegmentAudios in that
  // effect's success path below) — not `[segments]` directly, since segments also
  // changes on every later text/pause edit, which must NOT re-trigger a scroll.
  const testControlsRef = useRef(null);
  const [contentReadyTick, setContentReadyTick] = useState(0);
  useEffect(() => {
    if (autoScrollToTest && contentReadyTick > 0) {
      testControlsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [contentReadyTick, autoScrollToTest]);

  const script = waypoint?.narration_script || '';

  // Runs once per mount (or once per retry — see handleRetryKeyCheck), as soon as the
  // API key fetch above has actually resolved ONE WAY OR THE OTHER — the parent renders
  // this component with `key={selectedWpIndex}` (see TourSimulator.jsx), so switching to
  // a different waypoint in the dropdown fully remounts this component fresh rather
  // than this effect needing to re-detect a waypoint change itself. Loads (regenerates)
  // audio for every text piece in this waypoint's own script, exactly once, so the
  // pause sliders below have something real to preview and combine against straight
  // away.
  useEffect(() => {
    if (keysLoading || startedRef.current) return;
    startedRef.current = true;
    let cancelled = false;
    const parsed = parseScript(script);
    if (parsed.length === 0) return;
    // Audio gate (Enda, 2026-12-12) — this panel's previews are generated audio too, so
    // it waits for the edited text file's import like every other audio tool.
    if (audioLocked) {
      setError(typeof audioLocked === 'string' ? audioLocked : AUDIO_LOCK_MESSAGE);
      return;
    }
    if (!keysLoadedOk) {
      setKeyCheckFailed(true);
      setError(`Could not check your saved API key (${keysError || 'unknown error'}) — this is NOT the same as having no key saved, the check itself just failed. Try again below.`);
      return;
    }
    if (!apiKeys.google_tts_api_key) {
      setError('No Google TTS API key found for your account yet. Add your own key via "API Keys" in the header.');
      return;
    }
    setLoading(true);
    const languageCode = LANG_TO_CODE[fixedLanguage] || 'en-US';
    (async () => {
      const audios = {};
      for (const seg of parsed) {
        if (seg.type !== 'text') continue;
        try {
          const response = await withTimeout(
            base44.functions.invoke('generateTts', {
              text: seg.content,
              gender: VOICE,
              language_code: languageCode,
              apiKey: apiKeys.google_tts_api_key,
              ...getNarratorAuthPayload(),
            }),
            TTS_CALL_TIMEOUT_MS,
            "Loading this waypoint's audio took too long. Click Reload audio to try again."
          );
          if (response.data?.url) audios[seg.id] = response.data.url;
        } catch (err) {
          if (!cancelled) {
            const msg = `Could not load audio for editing: ${getFnErrorMessage(err)}`;
            setError(msg);
            setRetryInfo({ action: 'load', message: msg });
          }
        }
      }
      if (!cancelled) {
        segmentsRef.current = parsed;
        segmentAudiosRef.current = audios;
        setSegments(parsed);
        setSegmentAudios(audios);
        setLoading(false);
        // Per the auto-scroll fix above (contentReadyTick/testControlsRef): the text
        // boxes, pause sliders, and "Test this subsegment" button only exist in the DOM
        // from this point on — this is the one place that's actually true, so this is
        // the one place that bumps the tick.
        setContentReadyTick((n) => n + 1);
      }
    })();
    return () => {
      // Per Enda's report (2026-10-05): jumping to any waypoint spun
      // "Loading this waypoint's audio for editing…" forever, with no error. A
      // dependency changing mid-load used to leave `loading` stuck true for good:
      // the loop's own result block is skipped when `cancelled` is true, while
      // startedRef (still true) blocked every later re-run from starting a fresh
      // load — so the spinner never ended. And this fires on every SECOND and
      // later mount of this panel in a browser session: useNarratorApiKeys
      // re-fetches on mount even when cached keys are present (a deliberate
      // freshness revalidation), and with cached keys its first render already
      // has keysLoading=false, so this effect starts BEFORE that refetch flips
      // keysLoading/loadedOk — cancelling this very loop a moment later. Reset
      // the guard and the spinner here, so the load simply starts over once the
      // keys have settled.
      cancelled = true;
      startedRef.current = false;
      setLoading(false);
    };
  }, [keysLoading, keysLoadedOk, keysError, apiKeys.google_tts_api_key, script, fixedLanguage, loadAttempt]);

  // Undoes the guard above so the effect runs again — used only for the "the key check
  // itself failed" case (keyCheckFailed), never for "no key saved" (adding a key
  // doesn't need a retry click here; it needs the API Keys dialog). Calls the hook's
  // own reload(), which flips keysLoading back to true and then, on completion, false
  // again — startedRef being reset first is what lets that second "false" actually be
  // acted on instead of being swallowed by the same-run guard.
  const handleRetryKeyCheck = () => {
    startedRef.current = false;
    setKeyCheckFailed(false);
    setError('');
    reloadKeys();
  };

  // "Reload audio" — same idea as handleRetryKeyCheck above, for a failed audio LOAD:
  // resets the once-per-mount guard and bumps loadAttempt (a dependency of the loading
  // effect), so that effect runs its whole load again from scratch.
  const handleReloadAudio = () => {
    startedRef.current = false;
    setError('');
    setRetryInfo(null);
    setLoadAttempt((n) => n + 1);
  };

  // Revoke whatever live-preview blob URL this component created, on unmount (switching
  // waypoints) or before building a fresh one — an object URL left un-revoked keeps its
  // whole audio blob alive in memory for as long as the tab stays open.
  useEffect(() => () => {
    if (lastPreviewUrlRef.current) URL.revokeObjectURL(lastPreviewUrlRef.current);
  }, []);

  // onValueChange fires on every pause-slider movement (in practice, per Enda, an
  // arrow-key nudge, 0.1s at a time) — just updates local state and marks the change
  // unsaved; nothing is saved until "Save" is actually clicked.
  const handleDurationChange = (segmentId, newDuration) => {
    if (!segments) return;
    const next = segments.map((seg) => (seg.id === segmentId ? { ...seg, duration: newDuration } : seg));
    segmentsRef.current = next;
    setSegments(next);
    setSaveStatus('pending');
  };

  // Per Anoushka/Enda (follow-up 77) — see the file header comment above. Updates
  // just this one segment's own wording, and immediately drops its cached audio: that
  // clip was generated for the OLD text, and leaving it in segmentAudios would let
  // handleTest/handleSave silently combine it against the NEW text now on screen.
  // ensureFreshSegmentAudio (below) regenerates real audio for exactly the segments
  // missing from segmentAudios — i.e. exactly the ones edited since the last
  // Test/Save — the next time either button runs, so this never needs to trigger a
  // TTS call itself, on every keystroke, here.
  const handleTextChange = (segmentId, newContent) => {
    if (!segments) return;
    const nextSegments = segments.map((seg) => (seg.id === segmentId ? { ...seg, content: newContent } : seg));
    segmentsRef.current = nextSegments;
    setSegments(nextSegments);
    setSaveStatus('pending');
    if (segmentId in segmentAudios) {
      const nextAudios = { ...segmentAudios };
      delete nextAudios[segmentId];
      segmentAudiosRef.current = nextAudios;
      setSegmentAudios(nextAudios);
    }
    // Per Enda: saving is manual now — this just marks the edit unsaved (setSaveStatus
    // above). Nothing saves until "Save" (or "Mark segment as done") is clicked.
  };

  // Per Anoushka/Enda — see confirmRemoveId above. Deletes the pause segment entirely
  // (not just shrinking its duration towards the 0.1s floor, which would still leave a
  // real, audible micro-pause). Only ever called after the two-step confirm below has
  // actually resolved to "yes".
  const handleRemoveSegment = (segmentId) => {
    if (!segments) return;
    const nextSegments = segments.filter((seg) => seg.id !== segmentId);
    segmentsRef.current = nextSegments;
    setSegments(nextSegments);
    if (segmentId in segmentAudios) {
      const nextAudios = { ...segmentAudios };
      delete nextAudios[segmentId];
      segmentAudiosRef.current = nextAudios;
      setSegmentAudios(nextAudios);
    }
    setConfirmRemoveId(null);
    // Per Enda: saving is manual now, same as a text or duration edit — a removal is
    // already a deliberate, discrete action (behind its own two-step confirm above),
    // but it still just marks the change unsaved rather than saving itself.
    setSaveStatus('pending');
  };

  // Per Enda's follow-up 35 report (same reasoning as NarrationTtsEditor's own
  // regenerateSegmentAudio): a segment's audio URL can go stale between when it was
  // generated and when it's actually needed for combining/preview. Self-heals by
  // re-requesting fresh audio for just the one piece that failed to fetch.
  const regenerateSegmentAudio = async (seg) => {
    if (audioLocked) return null;
    if (seg.type !== 'text' || !apiKeys.google_tts_api_key) return null;
    try {
      const languageCode = LANG_TO_CODE[fixedLanguage] || 'en-US';
      const response = await withTimeout(
        base44.functions.invoke('generateTts', {
          text: seg.content,
          gender: VOICE,
          language_code: languageCode,
          apiKey: apiKeys.google_tts_api_key,
          ...getNarratorAuthPayload(),
        }),
        TTS_CALL_TIMEOUT_MS,
        "Re-generating this line's audio took too long — try again."
      );
      const freshUrl = response.data?.url;
      if (!freshUrl) return null;
      setSegmentAudios((prev) => ({ ...prev, [seg.id]: freshUrl }));
      return freshUrl;
    } catch {
      return null;
    }
  };

  // Per Anoushka/Enda (follow-up 77) — see the file header comment above. Builds a
  // fresh lookup object rather than trusting segmentAudios state directly: any
  // segment just edited was already stripped out of it by handleTextChange, and a
  // regenerate call here needs to hand combineSegmentsToWav the REAL, just-fetched
  // URL immediately — reading segmentAudios back inside the same synchronous handler
  // that calls setSegmentAudios wouldn't see that update yet (React batches state
  // updates), so this reads the return value of each regenerateSegmentAudio call
  // directly instead. A segment that already has cached audio (untouched since the
  // last Test/Save) is left completely alone — no wasted TTS calls for wording that
  // hasn't changed.
  const ensureFreshSegmentAudio = async (segs, audios) => {
    const updated = { ...audios };
    for (const seg of segs) {
      if (seg.type !== 'text' || updated[seg.id]) continue;
      const freshUrl = await regenerateSegmentAudio(seg);
      if (freshUrl) updated[seg.id] = freshUrl;
    }
    return updated;
  };

  // Per NarrationTtsEditor's own established rule for a per-line edit ("A line can't
  // be saved empty") — this screen has no equivalent of that file's larger script box
  // to delete a line through, so an emptied-out line here has no way to become a real,
  // intentional removal; it can only ever be a stray edit. Shared by handleTest and
  // runSave so testing catches this exactly as early as saving does, rather than
  // building a preview around a blank line only for the auto-save to refuse it later.
  const findEmptyTextSegment = (segs) => segs.find((seg) => seg.type === 'text' && !seg.content.trim());

  // Matches ANY <break .../> tag regardless of attribute form — the same broad check
  // narrationUtils.js's parseSSMLBreaks and odtExporter.js's export already use for
  // "does this look like a break tag at all", not ttsParser.js's narrower one.
  const BREAK_TAG_LOOKS_LIKE = /<break\b[^>]*\/?>/i;

  // Per Anoushka's own follow-up to follow-up 77: "I'll type a <break> tag in it for
  // 0.1s. Will that work?" — checked rather than assumed, and as originally built, no:
  // a text segment's content is sent to Google TTS completely literally (see
  // regenerateSegmentAudio above), so typing a break tag into one would make the
  // narrator audibly SAY the tag's own text out loud — a worse outcome than the
  // empty-line block she was trying to get around, not a fix for it.
  //
  // This makes her actual intent genuinely work instead: if a text segment's content,
  // once trimmed, is EXACTLY one break tag and nothing else, it's converted into a
  // real pause segment here — parseScript (the app's own canonical break-tag reader,
  // already used to parse the whole document) reads whatever attribute form was typed
  // and returns its duration, reused rather than re-implementing that parsing.
  // Content and any cached audio are dropped, since a pause never needs TTS audio —
  // genuinely equivalent to deleting the line: nothing is spoken there any more, only
  // the pause plays. The now-converted segment re-renders as an ordinary pause slider,
  // same as any other, giving a clear visual confirmation the conversion happened.
  //
  // If a break tag is typed alongside other text instead — mixed in, more than one
  // tag, or a malformed one — this deliberately does NOT attempt to re-split that one
  // box into several real segments (a much bigger feature nobody has asked for), and
  // instead blocks with a clear explanation, so a stray "<break...>" can never
  // silently reach Google TTS as literal words to pronounce.
  const collapseBreakTagOnlySegments = (segs) => {
    let blockedError = null;
    let changed = false;
    const collapsed = segs.map((seg) => {
      if (seg.type !== 'text' || blockedError) return seg;
      const trimmed = seg.content.trim();
      if (!trimmed || !BREAK_TAG_LOOKS_LIKE.test(trimmed)) return seg;
      const parsed = parseScript(trimmed);
      if (parsed.length === 1 && parsed[0].type === 'pause') {
        changed = true;
        return { id: seg.id, type: 'pause', duration: parsed[0].duration };
      }
      blockedError = "A break tag needs to be the ONLY thing in that box to turn the line into a pause — remove the extra text around it, or remove the tag and just leave real words.";
      return seg;
    });
    return { segments: collapsed, blockedError, changed };
  };

  const handleTest = async () => {
    if (!segments || testing || saving) return;
    const { segments: normalized, blockedError, changed } = collapseBreakTagOnlySegments(segments);
    if (blockedError) {
      setError(blockedError);
      return;
    }
    const empty = findEmptyTextSegment(normalized);
    if (empty) {
      setError("A line can't be left empty — type something back in, or undo the edit, or type a <break time=\"0.1s\"/> tag (and nothing else) into it to turn it into a pause instead.");
      return;
    }
    if (changed) {
      segmentsRef.current = normalized;
      setSegments(normalized);
    }
    setTesting(true);
    setError('');
    try {
      const freshAudios = await ensureFreshSegmentAudio(normalized, segmentAudios);
      const wavBlob = await combineSegmentsToWav(normalized, freshAudios, undefined, { onRegenerateAudio: regenerateSegmentAudio });
      const blobUrl = URL.createObjectURL(wavBlob);
      if (lastPreviewUrlRef.current) URL.revokeObjectURL(lastPreviewUrlRef.current);
      lastPreviewUrlRef.current = blobUrl;
      // Snapshot the NORMALIZED content this run is actually built from (see
      // testedSnapshot's own comment above) — read alongside the parent's own
      // testCompleted prop (true once this run has actually finished playing, not
      // merely started) to gate "Mark segment as done" below.
      setTestedSnapshot(JSON.stringify(normalized));
      onTestSubsegment(blobUrl, testSpan);
    } catch (err) {
      const msg = `Could not build a preview: ${getFnErrorMessage(err)}`;
      setError(msg);
      setRetryInfo({ action: 'preview', message: msg });
    }
    setTesting(false);
  };

  // The actual save pipeline — runs ONLY on an explicit click now (a plain "Save", or
  // "Mark segment as done" — see below), never on its own. Safe to call from more than
  // one place in quick succession — a fast double-click, or Mark-as-done clicked right
  // after Save — because of the in-flight/pending refs above: a call that arrives while
  // one is already running doesn't start a second, overlapping upload, it just makes
  // the running one loop once more afterwards so the latest click is never the one
  // silently dropped.
  // markDone: true ONLY on an explicit "Mark segment as done" click (or a "Retry now"
  // replaying one — see lastSaveMarkDoneRef) — a plain "Save" click calls this with no
  // argument, so it defaults to false. Per Enda's earlier report (back when saving was
  // still automatic): this used to set waypoint_done: true unconditionally, every
  // single time it ran — including a routine background save that fired a couple of
  // seconds after ANY edit, with no click and no test ever required. That's the actual
  // bug that led to markDone existing as its own separate flag in the first place.
  const runSave = async ({ markDone = false } = {}) => {
    if (doneLocked) return;
    if (saveInFlightRef.current) {
      savePendingRef.current = true;
      pendingMarkDoneRef.current = pendingMarkDoneRef.current || markDone;
      return;
    }
    saveInFlightRef.current = true;
    setSaving(true);
    setSaveStatus('saving');
    let hadError = false;
    let nextMarkDone = markDone;
    try {
      let keepGoing = true;
      while (keepGoing) {
        savePendingRef.current = false;
        const thisMarkDone = nextMarkDone;
        pendingMarkDoneRef.current = false;
        lastSaveMarkDoneRef.current = thisMarkDone;
        const currentSegments = segmentsRef.current;
        if (!currentSegments) break;

        const { segments: normalized, blockedError, changed } = collapseBreakTagOnlySegments(currentSegments);
        if (blockedError) {
          setError(blockedError);
          hadError = true;
          break;
        }
        const empty = findEmptyTextSegment(normalized);
        if (empty) {
          setError("A line can't be left empty — type something back in, or undo the edit, or type a <break time=\"0.1s\"/> tag (and nothing else) into it to turn it into a pause instead.");
          hadError = true;
          break;
        }
        if (changed) {
          segmentsRef.current = normalized;
          setSegments(normalized);
        }

        const freshAudios = await ensureFreshSegmentAudio(normalized, segmentAudiosRef.current);
        const wavBlob = await combineSegmentsToWav(normalized, freshAudios, undefined, { onRegenerateAudio: regenerateSegmentAudio });
        const audioBase64 = await blobToBase64(wavBlob);
        const response = await withTimeout(
          base44.functions.invoke('uploadNarrationAudio', {
            audioBase64,
            mimeType: 'audio/wav',
            filename: `narration_${Date.now()}.wav`,
            ...getNarratorAuthPayload(),
          }),
          TTS_CALL_TIMEOUT_MS * 2,
          'Saving the updated audio took too long (check your connection). Click Try again.'
        );
        if (!response.data?.url) throw new Error('Upload did not return a file URL.');
        // One atomic update — per follow-up 53's own fix (see CLAUDE_CHANGELOG.md), three
        // separate onWaypointUpdate calls for audio_clip_url/trigger_audio/waypoint_done
        // in a row silently raced each other and only the LAST one survived. Still done
        // here as one single call, same as before. waypoint_done is only ever included
        // when THIS specific attempt was an explicit markDone one (see thisMarkDone
        // above) — WalkEditor.jsx's onWaypointUpdate merges this object shallowly over
        // the existing waypoint (`{ ...wp, ...fields }`), so leaving the key out
        // entirely here correctly leaves whatever waypoint_done already was untouched,
        // rather than this silently resetting it to some default.
        const payload = {
          narration_script: rebuildScript(normalized),
          audio_clip_url: response.data.url,
          trigger_audio: true,
        };
        if (thisMarkDone) payload.waypoint_done = true;
        onSave(payload);
        onAutoSave?.();

        keepGoing = savePendingRef.current;
        nextMarkDone = pendingMarkDoneRef.current;
      }
    } catch (err) {
      const msg = `Could not save: ${getFnErrorMessage(err)}`;
      setError(msg);
      setRetryInfo({ action: 'save', message: msg });
      hadError = true;
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
      setSaveStatus(hadError ? 'error' : 'saved');
    }
  };

  // Per Enda's explicit correction: nothing here saves on its own any more (see the
  // file header comment above), so switching to a different waypoint (the dropdown, or
  // "Back 1 Waypoint") while saveStatus is 'pending' now leaves that edit unsaved — the
  // same risk WalkEditor.jsx's own "Save Route" button already carries for the whole
  // route, surfaced the same way it already is there: a plain, visible "Unsaved
  // changes — click Save" indicator (below), not a blocking confirm dialog. There used
  // to be a flush-on-unmount safety net here for the old debounced auto-save; it's
  // removed along with the debounce itself, since saving is now the narrator's own
  // decision to make, not something to force on their way out.

  // Per Enda: "Mark segment as done" must require the CURRENT wording/pause content to
  // have already been tested, and that test to have actually finished playing — not
  // just started. testDisabled (the tour's very own first waypoint — the one genuinely
  // static "welcome, get ready" point heard before any driving has started at all; see
  // TourSimulator.jsx's own comment on this prop for why that's index 0 only, not every
  // location's own primary_start) is the one deliberate exception: there is genuinely
  // nothing to test there, so it was never gated on testing in the first place and
  // still isn't. Otherwise both halves must hold: the parent's testCompleted
  // prop (the last scoped test run for THIS waypoint actually reached its boundary),
  // AND testedSnapshot still matches the CURRENT segments (recomputed fresh every
  // render, so any edit made since that test — even a single character, or nudging one
  // pause slider — correctly requires testing again).
  const testedSnapshotMatchesCurrent = testedSnapshot !== null && segments !== null && testedSnapshot === JSON.stringify(segments);
  const readyToMarkDone = testDisabled || (testCompleted && testedSnapshotMatchesCurrent);

  return (
    <div className="space-y-3">
      {!script && (
        <div className="text-sm text-slate-500 italic border border-dashed border-slate-600 rounded-lg p-4">
          No narration script for this waypoint yet — write it in the Waypoints tab first.
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 bg-red-900/30 border border-red-700/50 rounded-lg px-3 py-2 text-red-300 text-sm">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span className="flex-1">{error}</span>
          {keyCheckFailed && (
            <Button size="sm" variant="outline" onClick={handleRetryKeyCheck} className="bg-red-900/30 border-red-500 text-red-200 hover:bg-red-900/50 shrink-0">
              Retry
            </Button>
          )}
          {!keyCheckFailed && retryInfo && retryInfo.message === error && (
            <Button
              size="sm"
              variant="outline"
              disabled={loading || testing || saving}
              onClick={() => {
                const action = retryInfo.action;
                setError('');
                setRetryInfo(null);
                if (action === 'load') handleReloadAudio();
                else if (action === 'preview') handleTest();
                else if (action === 'save') runSave({ markDone: lastSaveMarkDoneRef.current });
              }}
              className="bg-red-900/30 border-red-500 text-red-200 hover:bg-red-900/50 shrink-0"
            >
              {retryInfo.action === 'load' ? 'Reload audio' : 'Try again'}
            </Button>
          )}
        </div>
      )}

      {loading && (
        <div className="flex items-center gap-2 text-slate-400 text-sm">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading this waypoint's audio for editing…
        </div>
      )}

      {segments && segments.length > 0 && (
        <div className="space-y-2">
          {segments.map((seg) => (
            seg.type === 'chime' ? (
              // The GPS chime marker (2026-12-25) — nothing to adjust here.
              <div key={seg.id} className="bg-slate-800 rounded-lg border border-sky-700/60 p-2.5 text-xs text-slate-300">
                🔔 GPS chime
              </div>
            ) : seg.type === 'text' ? (
              <div key={seg.id} className="space-y-1">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setDictOpenForId(seg.id)}
                    title="Check the pronunciation dictionary"
                    className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200 transition-colors"
                  >
                    <BookOpen className="w-3 h-3" /> Dictionary
                  </button>
                </div>
                {/* Per Anoushka/Enda (follow-up 77): editable, not just displayed —
                    same pastel yellow as every other editable script box in this app,
                    so it's never ambiguous this one can be typed into. */}
                <AutoGrowTextarea
                  ref={(el) => { textareaRefs.current[seg.id] = el; }}
                  value={seg.content}
                  onChange={(e) => handleTextChange(seg.id, e.target.value)}
                  disabled={loading || saving || testing || doneLocked}
                  rows={Math.max(2, Math.ceil(seg.content.length / 60))}
                  className="bg-amber-100 border-amber-300 text-black placeholder:text-amber-900/50 text-sm resize-y focus-visible:ring-amber-400"
                />
                {!segmentAudios[seg.id] && !loading && (
                  <p className="text-xs text-amber-400/80 italic">Edited — audio will regenerate the next time you Test or Save.</p>
                )}
                <PronunciationDictionaryDialog
                  open={dictOpenForId === seg.id}
                  onClose={() => setDictOpenForId(null)}
                  onInsert={(loading || saving || testing || doneLocked) ? undefined : (word) => insertAtCursor(seg.id, word)}
                />
              </div>
            ) : (
              <div key={seg.id} className="bg-slate-800 rounded-lg border border-slate-600 p-2.5">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs text-slate-400 flex items-center gap-1">
                    <Clock className="w-3 h-3" /> Pause
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-amber-400">{seg.duration.toFixed(1)}s</span>
                    {/* Per Anoushka/Enda: a real, complete removal — not just dragging
                        the slider down towards its 0.1s floor, which still leaves an
                        audible micro-pause behind. Two-step confirm (this button just
                        opens it; nothing is deleted until "Yes, remove" below is
                        actually clicked) so a stray click can't silently drop a pause
                        a narrator meant to keep. */}
                    {confirmRemoveId !== seg.id && (
                      <button
                        type="button"
                        onClick={() => setConfirmRemoveId(seg.id)}
                        disabled={loading || saving || testing || doneLocked}
                        title="Remove this pause completely"
                        className="text-slate-500 hover:text-red-400 disabled:opacity-30 disabled:hover:text-slate-500 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                {confirmRemoveId === seg.id ? (
                  <div className="flex items-center justify-between gap-2 bg-red-900/20 border border-red-700/50 rounded-md px-2.5 py-2">
                    <span className="text-xs text-red-300">Remove this pause? This can't be undone.</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setConfirmRemoveId(null)}
                        className="flex items-center gap-1 text-xs px-2 py-1 rounded bg-blue-700/30 hover:bg-blue-700/50 border border-blue-600/50 text-slate-200"
                      >
                        <X className="w-3 h-3" /> Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveSegment(seg.id)}
                        className="flex items-center gap-1 text-xs px-2 py-1 rounded bg-red-700/40 hover:bg-red-700/60 border border-red-600/50 text-red-100"
                      >
                        <Check className="w-3 h-3" /> Yes, remove
                      </button>
                    </div>
                  </div>
                ) : (
                  <Slider
                    value={[seg.duration]}
                    min={0.1}
                    max={120}
                    step={0.1}
                    onValueChange={(val) => handleDurationChange(seg.id, val[0])}
                    disabled={loading || saving || testing || doneLocked}
                  />
                )}
              </div>
            )
          ))}
        </div>
      )}

      {segments && segments.length > 0 && (
        // Per Enda's follow-up report: "Mark segment as done" sitting right next to
        // "Test this subsegment" made it easy to mis-click one for the other. Split
        // into two groups with justify-between so Test stays on the left and Mark-as-
        // done (with its save-status readout) sits on the far right of the block —
        // physically apart, not just visually distinct.
        <div ref={testControlsRef} className="flex items-center justify-between gap-3 pt-1 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            {/* Per Enda's follow-up 170 report: only offered when there's genuinely
                more than one waypoint available to span (maxTestSpan > 1) — otherwise
                this is just clutter for the ordinary one-at-a-time case. */}
            {maxTestSpan > 1 && (
              <select
                value={testSpan}
                onChange={(e) => setTestSpan(Number(e.target.value))}
                disabled={loading || testing || saving || testDisabled}
                title="How many segments back to start the test from — the car returns to that earlier waypoint, drives through to this one, and stops just past it, so you can hear whether this segment's audio finishes before the next waypoint's trigger radius is reached"
                className="bg-slate-700 border border-slate-500 text-white text-sm rounded px-2 h-9 min-w-0"
              >
                <option value={1}>Test 1 segment</option>
                {maxTestSpan >= 2 && <option value={2}>Test 2 in a row</option>}
                {maxTestSpan >= 3 && <option value={3}>Test 3 in a row</option>}
              </select>
            )}
            <Button
              size="sm"
              onClick={handleTest}
              disabled={loading || testing || saving || testDisabled}
              title={testDisabled ? testDisabledReason : testSpan > 1 ? `Drive from the waypoint ${testSpan - 1 === 1 ? 'just before this one' : `${testSpan - 1} segments before this one`}, straight through to this one, and stop just past it — playing this exact wording and pause timing — click again any time to re-test` : 'Drive from this waypoint to the next one, playing this exact wording and pause timing — click again any time, including after editing text or moving a slider, to re-test'}
              className="bg-blue-700/30 hover:bg-blue-700/50 border border-blue-600/50 text-white gap-2"
            >
              {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
              {testSpan > 1 ? `Test ${testSpan} subsegments` : 'Test this subsegment'}
            </Button>
            {/* Per Enda's report while finishing BOR1: testing 1-3 segments at a time here
                never told him whether the audio actually works properly all the way through
                a whole location, start to finish. Only rendered on a location's own LAST
                waypoint (onTestLocation is only ever passed then — see TourSimulator.jsx's
                isLastWaypointOfLocation) — never anywhere else in it, exactly as he asked.
                Per his own choice: this uses the SAME "every waypoint in the location must
                already be marked Done" gate "Jump to location…" already enforces, not a
                looser one — testLocationDisabled/testLocationDisabledReason are computed
                from that same rule in the parent. */}
            {onTestLocation && (
              <>
                {/* Per Enda (2026-10-07): the span choice for "Test Location" — offered
                    whenever at least one complete location sits immediately before the
                    current one (maxLocationTestSpan > 1), otherwise it's just clutter,
                    same reasoning as the subsegment span picker above. */}
                {maxLocationTestSpan > 1 && (
                  <select
                    value={locationTestSpan}
                    onChange={(e) => setLocationTestSpan(Number(e.target.value))}
                    disabled={loading || testing || saving || testLocationDisabled}
                    title="How many locations back to start the test from — the car starts at that earlier location's trigger point and drives straight through to here, so you can hear how this location flows on from the one before it"
                    className="bg-slate-700 border border-slate-500 text-white text-sm rounded px-2 h-9 min-w-0"
                  >
                    <option value={1}>Test 1 location</option>
                    {maxLocationTestSpan >= 2 && <option value={2}>Test 2 in a row</option>}
                    {maxLocationTestSpan >= 3 && <option value={3}>Test 3 in a row</option>}
                  </select>
                )}
                <Button
                  size="sm"
                  onClick={() => onTestLocation(locationTestSpan)}
                  disabled={loading || testing || saving || testLocationDisabled}
                  title={testLocationDisabled ? testLocationDisabledReason : locationTestSpan > 1 ? `Drive from ${locationTestSpan - 1 === 1 ? 'the location just before this one' : `the ${locationTestSpan - 1} locations before this one`}, straight through to here, playing every waypoint's real saved audio — the full listen-through check that everything flows properly.` : "Drive through this entire location, from its own start to its end, playing every waypoint's real saved audio — the full listen-through check that everything flows properly."}
                  className="bg-purple-700/30 hover:bg-purple-700/50 border border-purple-600/50 text-white gap-2"
                >
                  <Route className="w-4 h-4" />
                  {locationTestSpan > 1 ? `Test ${locationTestSpan} locations` : 'Test Location'}
                </Button>
              </>
            )}
            {/* Per Anoushka (relayed by Enda): audio problems become most apparent when
                hearing the WHOLE tour drive through, not just one location in isolation.
                Only rendered from location 2's own last waypoint onwards (onTestTourSoFar
                is only ever passed then — see TourSimulator.jsx's currentLocationPosition)
                — on location 1 it would be identical to "Test Location" above, so it's
                left out there entirely. Same "every location up to and including this one
                must already be marked Done" gate as "Test Location", per Enda's own
                choice — an unfinished earlier location would otherwise just play silently
                mid-drive. */}
            {onTestTourSoFar && (
              <Button
                size="sm"
                onClick={onTestTourSoFar}
                disabled={loading || testing || saving || testTourSoFarDisabled}
                title={testTourSoFarDisabled ? testTourSoFarDisabledReason : "Drive the whole tour from its very first waypoint, straight through every finished location, all the way to here — the full listen-through check for how everything flows together so far."}
                className="bg-purple-700/30 hover:bg-purple-700/50 border border-purple-600/50 text-white gap-2"
              >
                <History className="w-4 h-4" />
                Play Tour So Far
              </Button>
            )}
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            {/* Per Enda's explicit correction: saving is the narrator's own decision,
                never the system's — so this status readout no longer describes an
                automatic save in progress, only what's actually happened so far.
                doneLocked hides it entirely since no edits are possible there. */}
            {!doneLocked && saveStatus !== 'idle' && (
              <div className="text-xs">
                {saveStatus === 'pending' && (
                  <span className="flex items-center gap-1.5 text-amber-400">
                    <Clock className="w-3.5 h-3.5" /> Unsaved changes — click Save
                  </span>
                )}
                {saveStatus === 'saving' && (
                  <span className="flex items-center gap-1.5 text-slate-400">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Saving…
                  </span>
                )}
                {saveStatus === 'saved' && (
                  <span className="flex items-center gap-1.5 text-emerald-400">
                    <Check className="w-3.5 h-3.5" /> All changes saved
                  </span>
                )}
                {saveStatus === 'error' && (
                  <span className="flex items-center gap-1.5 text-red-400">
                    <AlertTriangle className="w-3.5 h-3.5" /> Not saved — see error above
                    {/* Replays whatever this LAST failed attempt actually was — a plain
                        save stays a plain save, but a failed "Mark segment as done"
                        click retries as a markDone attempt too, not silently downgraded
                        to just saving (see lastSaveMarkDoneRef above). */}
                    <button type="button" onClick={() => runSave({ markDone: lastSaveMarkDoneRef.current })} className="underline hover:text-red-300 ml-1">
                      Retry now
                    </button>
                  </span>
                )}
              </div>
            )}

            {/* Per Enda's explicit correction reverting follow-up 129's automatic
                saving: an explicit "Save" click, matching WalkEditor.jsx's own "Save
                Route" button/banner convention. Only enabled while there's actually
                something unsaved (saveStatus === 'pending') — once it's saved, or
                nothing has been touched yet, there's nothing for this click to do. A
                failed save is retried via "Retry now" above instead (it preserves
                whether that failed attempt was a plain save or a Mark-as-done one —
                see lastSaveMarkDoneRef — which a second plain Save click here would
                not), so this button is disabled on 'error' too rather than offering a
                second, weaker way to retry. */}
            {!doneLocked && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => runSave()}
                disabled={loading || testing || saveStatus !== 'pending'}
                title={saveStatus === 'pending' ? 'Save this wording and pause timing' : 'No unsaved changes to save'}
                className="bg-emerald-700/30 hover:bg-emerald-700/50 border-emerald-600/50 text-emerald-300 hover:text-emerald-200 gap-2"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                Save
              </Button>
            )}

            {/* Per Enda's report ("no way to...finalize the segment from here"): testing
                alone never edits anything, so runSave (which is what actually sets
                waypoint_done: true) was never being called from this panel unless the
                narrator also happened to change some text. This button calls that same
                save pipeline directly, so listening back and confirming it's good is
                enough on its own to finalise — no throwaway edit needed first, and it
                saves whatever's currently on screen at the same time, same as Save
                above but also marking done. Hidden once doneLocked is already true
                since there's nothing left to finalise.
                Per Enda's later report: this — and the automatic background save that
                used to run after every edit — used to let a waypoint be marked Done
                without "Test this subsegment" ever having been run at all. Disabled
                until readyToMarkDone (see its own comment above) — the tooltip
                explains exactly why whenever it's blocked, rather than the button just
                quietly not working.
                Per Enda's later report: this must NOT also disable while `saving` is
                true — `saving` goes true for ANY save this panel runs, not just one
                this button started. A click that arrives while some other save is
                still running is already handled safely (see pendingMarkDoneRef
                above): it queues rather than starting a second, overlapping upload, so
                there's no correctness reason for it to be disabled during one. */}
            {!doneLocked && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => runSave({ markDone: true })}
                disabled={loading || testing || !readyToMarkDone}
                title={readyToMarkDone ? 'Save this wording and pacing as the finished version for this waypoint' : 'Test this subsegment first, and let it finish, before marking it done — so every change is actually heard before it\'s marked as finished.'}
                className="bg-blue-700/30 hover:bg-blue-700/50 border-blue-600/50 text-amber-400 hover:text-amber-300 gap-2"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                Mark segment as done
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}