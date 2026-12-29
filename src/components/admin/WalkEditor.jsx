import React, { useState, useRef, useEffect } from 'react';
import { getNarratorAuthPayload, useNarratorApiKeys } from '@/lib/useNarratorApiKeys';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ArrowLeft, Save, Loader2, Pencil, Check, X, Upload, FileUp, CheckCircle2, AlertTriangle, FileDown, RefreshCw, Send, EyeOff, Languages, ChevronDown, Images, FileText } from 'lucide-react';
import { isRtlLanguage } from '@/lib/textDirection';
import { useEnglishReferenceHidden } from '@/lib/englishReference';
import EnglishReferenceBar from './EnglishReferenceBar';
import OriginalEnglishText from './OriginalEnglishText';
import { base44 } from '@/api/base44Client';
import { LANGUAGE_CODE_BY_NAME, getGoogleTranslateCode } from '@/lib/i18n';
import { getFnErrorMessage } from '@/lib/utils';
import { translateWalkField, stillMatchesMaster } from '@/lib/fieldTranslation';
import FitParser from 'fit-file-parser';
import WalkingCloneWaypointEditor from '@/components/admin/WalkingCloneWaypointEditor';
import AutoGrowTextarea from '@/components/admin/AutoGrowTextarea';
import TourDisplayToggles from '@/components/admin/TourDisplayToggles';
import TourPricingPanel from '@/components/admin/TourPricingPanel';
import PolishReviewPanel from '@/components/admin/PolishReviewPanel';
import ClaudePolishBox from '@/components/admin/ClaudePolishBox';
import useTourPolish from '@/hooks/useTourPolish';
import useStopPolish from '@/hooks/useStopPolish';
import DrivingTourWaypointEditor from './DrivingTourWaypointEditor';
import WholeTourAudio from './WholeTourAudio';
import DrivingTourExportPanel from './DrivingTourExportPanel';
import TourSimulator from './TourSimulator';
import TrailPathEditor from './TrailPathEditor';
import TrailPathMapEditor from './TrailPathMapEditor';
import WalkDetail from '../walks/WalkDetail';
import { generateWalkGpx, downloadTextFile, buildSegmentId, getRoleColour, generateWaypointUid } from '@/lib/routeExport';
import { getRouteTypeForCategory, defaultPriceForCategory } from '@/lib/tourCategories';
import { MAX_WAYPOINT_IMAGES, compressImage } from '@/lib/waypointImages';
import { buildImportedWaypoints } from '@/lib/gpxWaypoints';
import { applyWaypointFields, importFinalAudio, undoFinalAudio } from '@/lib/finalAudio';
import { toast } from '@/components/ui/use-toast';
import { buildTourBackupZip } from '@/lib/tourBackupZip';
import { DEFAULT_SAFETY_NOTES, WALK_SAFETY_NOTES } from '@/lib/defaultSafetyNotes';
import SystemMessagesPanel from './SystemMessagesPanel';
import AudioLockedNotice from './AudioLockedNotice';
import { audioLockForWaypoint, audioLockForTour } from '@/lib/tourAudioGate';
import { DEFAULT_INTERESTS, INTEREST_ICON_MAP } from '@/lib/interestIcons';
import InterestIcon from '@/components/ui/InterestIcon';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { Checkbox } from '@/components/ui/checkbox';

// Exact English wording used by DrivingTourPlayer.jsx's speechSynthesis fallback (see
// lib/i18n/index.js: player.offRouteSpoken, player.speedHintSpoken) — kept in sync by hand, since
// these are the seed text a brand-new tour's spoken-alert boxes start with (see
// SystemMessagesPanel.jsx), same starting point the backend's translateScript also falls
// back to for an older tour that never explicitly saved these fields.
const DEFAULT_OFF_ROUTE_TEXT = "It looks like you've gone off the planned route. Please check your map to get back on track. I'll carry on with the tour once you're back on the route.";
const DEFAULT_SPEED_HINT_TEXT = "A friendly note: you're driving a little faster than this tour is timed for. If you ease off a bit, the story will stay in step with the road. You can switch these reminders off on the screen, and I won't mention it again for a good while.";

const EMPTY_WALK = {
  tour_category: '', // WHT | WBT | DDV — no silent default, must be chosen
  route_type: 'walk', // 'walk' | 'driving_audio_tour'
  code: '',
  name: '',
  description: '',
  // Per Enda (follow-up 190): a brand-new tour now starts with the general safety list
  // already in the box — real, visible, editable content from the start, not an empty
  // required field an admin has to type from scratch (or, as happened before this, fill
  // with placeholder text just to get past the required-field check). Tour-specific
  // measures are then added on top of this by hand, same as always.
  safety_notes: DEFAULT_SAFETY_NOTES,
  // Spoken system alerts (off-route / driving-too-fast; the no-GPS and weak-GPS alerts were
  // removed on 2026-12-15 per Enda) — default to
  // the exact English wording used by the phone's built-in voice (see lib/i18n/index.js)
  // so a brand-new driving tour starts with real, editable text rather than an empty box.
  // Same "real tour-design content, same regardless of language" idea as safety_notes.
  off_route_text: DEFAULT_OFF_ROUTE_TEXT,
  speed_hint_text: DEFAULT_SPEED_HINT_TEXT,
  difficulty: 'moderate',
  is_sample_walk: false,
  buggy_friendly: false,
  manual_only_tour: false,
  show_route_line: true,
  distance_km: '',
  duration_hours: '',
  elevation_gain_m: '',
  start_lat: '',
  start_lng: '',
  region: '',
  main_interest: '',
  // Admin-only curation field (same idea as Region/Difficulty — not per-language).
  // Comma-separated `code` values of OTHER tours to suggest from this tour's page.
  // Only shown to customers once the target tour is itself published — see WalkDetail.jsx.
  related_tour_codes: '',
  trail_path: [],
  trail_breaks: [],
  waypoints: [],
  segment_scripts: [],
};

function SaveButton({ onSave, saving, canSave }) {
  return (
    <div className="border-t border-slate-700 pt-4 flex flex-col items-end gap-1.5">
      <Button onClick={onSave} disabled={saving || !canSave} className="bg-amber-500 hover:bg-amber-600 gap-2 disabled:opacity-40 disabled:cursor-not-allowed">
        {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
        Save Route
      </Button>
      {!canSave && !saving && (
        <p className="text-xs text-slate-500">Fill in Code, Name, Route Type, Region, Difficulty (where shown), Description, Safety Notes, and the Starting Point coordinates to enable saving.</p>
      )}
    </div>
  );
}

export default function WalkEditor({ walk, onSave, onCancel, userRole = 'admin', canDownloadAudio = userRole !== 'narrator', focusWaypointIndex, onToggleFinished, onTogglePublish, onToggleAdminCompleted, onTextsChanged, allWalks = [], underTabsActions = null }) {
  const isNarrator = userRole === 'narrator';
  console.log('WalkEditor mounted/rendering');
  const [form, setForm] = useState({ ...EMPTY_WALK, ...walk });
  // Snapshot of the trail line as it stood at the last successful save (or at load).
  // Distance/Elevation auto-recompute on save ONLY when the trail line has actually
  // changed since then — so an admin can type a corrected figure (e.g. a real walked
  // distance longer than the raw GPX line, per the KIS report) and have it stick,
  // while an actual trail edit still refreshes the stats automatically.
  const lastSavedTrailKeyRef = useRef(JSON.stringify(walk?.trail_path || []));
  // The true master tour this clone was made from, if any — used only to show a plain
  // "still shows the English original" warning next to Description/Safety Notes (see
  // fieldEditor below), by comparing this clone's current text against it. Best-effort:
  // allWalks may not (yet) include the master on a very fresh clone, in which case the
  // warning simply doesn't show rather than showing something wrong.
  const masterWalk = form.clone_of ? allWalks.find(w => w.id === form.clone_of) : null;
  // Per the Hebrew narrator's request (2026-11-12): the English original stays beside her
  // translation on every tab of a clone until she removes it from the whole clone, in one
  // action (EnglishReferenceBar). This is the same flag the waypoint and script reference
  // panels read, so one click clears it everywhere.
  const [englishReferenceHidden] = useEnglishReferenceHidden(form.id);
  const [saving, setSaving] = useState(false);
  // Per Enda's follow-up 39 report: a full morning of editing BOR1 (scripts, audio,
  // "Mark Waypoint as Done") never reached the server. "Save this line" and "Mark
  // Waypoint as Done" both sound final but only ever update this in-memory `form` —
  // the actual Save Route action (below) is a separate step, and the Narration &
  // Simulate tab didn't even have one to reach (see the onSave prop added to
  // TourSimulator further down). `dirty` tracks whether anything has changed since
  // the last successful save, so that gap is now visible instead of silent: a banner
  // in the top bar (below) and a close-tab/refresh warning (see the effect below) —
  // rather than everyone just having to trust that clicking Save Route wasn't
  // necessary.
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) return;
    const handler = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);
  // Per Enda's follow-up 124 report: a clone's Tour Name box starts out as a placeholder
  // (the master's English title plus "(<language>)" — see cloneWalkForBackend/entry.ts) and
  // is meant to be overwritten with the real translated title by hand, same as any other
  // manual field — but Enda found that left too much room for a narrator to simply forget,
  // AND (the bigger problem) the master's title also appears INSIDE the narration itself,
  // more than once, with nothing making sure each mention gets translated consistently. This
  // button gives a one-click starting point for the title box specifically; once it holds a
  // real translation (not the placeholder), translateScript automatically finds and swaps in
  // that same translated title everywhere the English title is mentioned inside a waypoint's
  // narration — see translateScript/entry.ts and protectedPhrases.ts for that half of it.
  const { keys: titleTranslateApiKeys } = useNarratorApiKeys();
  const [translatingTitle, setTranslatingTitle] = useState(false);
  const [titleTranslateError, setTitleTranslateError] = useState('');
  const handleTranslateTitle = async () => {
    if (!form.id || !form.clone_of || !form.target_language) return;
    setTitleTranslateError('');
    if (!titleTranslateApiKeys.groq_api_key) {
      setTitleTranslateError('No Groq API key found for your account yet. Add your own key via "API Keys" in the header.');
      return;
    }
    setTranslatingTitle(true);
    try {
      const response = await base44.functions.invoke('translateScript', {
        titleOnly: true,
        walkId: form.id,
        target_language: form.target_language,
        apiKey: titleTranslateApiKeys.groq_api_key,
        apiKey2: titleTranslateApiKeys.groq_api_key_2,
        googleApiKey: titleTranslateApiKeys.google_tts_api_key || undefined,
        target_lang_code: getGoogleTranslateCode(LANGUAGE_CODE_BY_NAME[form.target_language] || ''),
        ...getNarratorAuthPayload(),
      });
      if (response?.data?.error) throw new Error(response.data.error);
      if (response?.data?.translated_text) {
        set('name', response.data.translated_text);
      } else {
        setTitleTranslateError('Translation returned no text.');
      }
    } catch (err) {
      setTitleTranslateError(getFnErrorMessage(err, 'Could not translate the title.'));
    }
    setTranslatingTitle(false);
  };

  // Per Enda's follow-up 126 report: he tested this on his own Dutch clone and couldn't
  // find the "Translate" button at all — it turned out to be sitting in the admin General
  // tab's Tour Name field, hidden from narrators entirely (follow-up 46). Fixed first by
  // handing it down to TourSimulator as `titleEditor`, then (2026-09-29) by giving
  // narrators their own condensed General tab (see the `tabs` array below), where this
  // same title box + button now lives — same state, same handler, one place for all of a
  // tour's translatable non-location text. Only built for a clone (nothing to translate
  // on a master); renders as nothing otherwise.
  const tourTitleEditor = form.clone_of && (
    <div className="flex items-center gap-2 bg-slate-800/60 border border-amber-600/30 rounded-lg px-3 py-2">
      <Languages className="w-4 h-4 text-amber-400 shrink-0" />
      <span className="text-xs text-slate-400 shrink-0">Tour Title:</span>
      {/* Per Enda's report: with the Input sitting between the label and this button
          (the original layout, Translate all the way at the far right), the button
          read as disconnected from what it does — "almost impossible to see" as
          belonging to the title box next to it. Moved so it sits directly beside its
          own label, before the field it fills in, per his own instruction. */}
      {form.target_language && (
        <Button
          type="button" size="sm" variant="outline"
          onClick={handleTranslateTitle}
          disabled={translatingTitle}
          title={`Translate the original tour's title into ${form.target_language} and fill this box with it.`}
          className="bg-blue-700/30 hover:bg-blue-700/50 border-blue-600/50 text-amber-400 hover:text-amber-300 shrink-0 gap-1.5 h-8"
        >
          {translatingTitle ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Languages className="w-3.5 h-3.5" />}
          Translate
        </Button>
      )}
      <Input
        value={form.name}
        onChange={e => set('name', e.target.value)}
        placeholder="Translated tour title"
        className="bg-slate-700 border-slate-600 text-white h-8 text-sm flex-1"
      />
      {titleTranslateError && <span className="text-xs text-red-400 shrink-0">{titleTranslateError}</span>}
    </div>
  );

  // Per Enda: "About this walk" and "Before You Set Off" (Description/Safety Notes) live
  // on the General tab, which — same as the Tour Name field used to be (follow-up 126) —
  // is hidden from narrators entirely (follow-up 46). The backend has always allowed a
  // narrator to read and save both fields on their own clone (see
  // NARRATOR_WALK_WRITE_FIELDS/NARRATOR_WALK_READ_FIELDS in narratorWalkFields.ts — this
  // was never actually blocked server-side), but hiding the whole tab left no screen for a
  // narrator to actually reach them. Fixed the same way the title box was: built once here,
  // rendered on the narrator's General tab (2026-09-29 — previously the Preview tab). Each
  // "Translate"
  // button calls translateScript with a `field` param (new — see that function's own
  // comment) so it always translates the TRUE master's current text, not whatever this
  // clone's box currently holds (which may already be a half-finished translation).
  // Cover Image — one image per tour, shown as the cover at the top of the customer's
  // tour page (phone/tablet/PC), the same way VoiceMap presents its tours. Admin-only:
  // it lives on the admin General tab; a narrator's clone simply inherits it and has
  // nothing to translate here, so it never appears on the narrator's General tab.
  const [coverUploading, setCoverUploading] = useState(false);
  const handleCoverUpload = async (file) => {
    if (!file) return;
    setCoverUploading(true);
    try {
      const compressed = await compressImage(file);
      const { file_url } = await base44.integrations.Core.UploadPublicFile({ file: compressed });
      set('image_url', file_url);
    } catch (err) {
      toast({ variant: 'destructive', title: 'Cover image upload failed', description: getFnErrorMessage(err) });
    } finally {
      setCoverUploading(false);
    }
  };

  const [translatingField, setTranslatingField] = useState(null); // 'description' | 'safety_notes' | null
  const [fieldTranslateError, setFieldTranslateError] = useState({});
  const handleTranslateField = async (field) => {
    if (!form.id || !form.clone_of || !form.target_language) return;
    setFieldTranslateError(prev => ({ ...prev, [field]: '' }));
    if (!titleTranslateApiKeys.groq_api_key) {
      setFieldTranslateError(prev => ({ ...prev, [field]: 'No Groq API key found for your account yet. Add your own key via "API Keys" in the header.' }));
      return;
    }
    setTranslatingField(field);
    try {
      const translated = await translateWalkField({
        field,
        walkId: form.id,
        targetLanguage: form.target_language,
        apiKeys: titleTranslateApiKeys,
        authPayload: getNarratorAuthPayload(),
      });
      set(field, translated);
    } catch (err) {
      setFieldTranslateError(prev => ({ ...prev, [field]: getFnErrorMessage(err, 'Could not translate this text.') }));
    }
    setTranslatingField(null);
  };

  function fieldEditor(field, label, rows) {
    if (!form.clone_of) return null;
    // Per Enda (follow-up 245): this clone is auto-translated the moment it's created
    // (see handleCloneTour in BackendShell.jsx) — but that's best-effort (a rate limit,
    // a missing API key, etc. can silently leave it untranslated), so this box still
    // needs its own visible check. If the text here still exactly matches the master's
    // English original, it hasn't actually been translated yet, whatever it looks like —
    // flagged plainly rather than left silent, same idea as the "unsaved changes"
    // banner elsewhere in this editor.
    const notYetTranslated = form.target_language
      && form.target_language !== 'English'
      && masterWalk
      && stillMatchesMaster(form[field], masterWalk[field]);
    return (
      <div className="bg-slate-800/60 border border-amber-600/30 rounded-lg px-3 py-2 space-y-1.5">
        <div className="flex items-center gap-2">
          <Languages className="w-4 h-4 text-amber-400 shrink-0" />
          <span className="text-xs text-slate-400 shrink-0">{label}:</span>
          {form.target_language && (
            <Button
              type="button" size="sm" variant="outline"
              onClick={() => handleTranslateField(field)}
              disabled={translatingField === field}
              title={`Translate the original tour's ${label.toLowerCase()} into ${form.target_language} and fill this box with it.`}
              className="bg-blue-700/30 hover:bg-blue-700/50 border-blue-600/50 text-amber-400 hover:text-amber-300 shrink-0 gap-1.5 h-8"
            >
              {translatingField === field ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Languages className="w-3.5 h-3.5" />}
              Translate
            </Button>
          )}
          {notYetTranslated && (
            <span className="flex items-center gap-1 text-xs font-medium text-amber-400 bg-amber-900/30 border border-amber-700/50 rounded-full px-2 py-0.5 shrink-0">
              <AlertTriangle className="w-3 h-3" /> Still English — not translated yet
            </span>
          )}
        </div>
        {/* Per Enda (2026-11-05): a Hebrew/Arabic narrator sees this box already filled
            with the auto-translated text and nothing to check it against — the read-only
            English original from the master tour sits directly above the editable box.
            Per the Hebrew narrator's request (2026-11-12) it stays on screen until she
            removes it from the whole clone — see EnglishReferenceBar. */}
        {isRtlLanguage(form.target_language) && !englishReferenceHidden && (
          <OriginalEnglishText text={masterWalk?.[field]} unavailable={!masterWalk} />
        )}
        <AutoGrowTextarea
          value={form[field] || ''}
          onChange={e => set(field, e.target.value)}
          rows={rows}
          // Always tall enough for the whole text — no scrollbar; the bottom-right
          // corner can still be dragged to make the box bigger (Enda's request).
          className="bg-slate-700 border-slate-600 text-white text-sm min-h-[120px] leading-relaxed"
        />
        {fieldTranslateError[field] && <p className="text-xs text-red-400">{fieldTranslateError[field]}</p>}
      </div>
    );
  }
  const tourDescriptionEditor = fieldEditor('description', 'About this walk', 4);
  const tourSafetyNotesEditor = fieldEditor('safety_notes', 'Before You Set Off', 5);

  // Per Enda: once a tour has been cloned for translation, opening it should land
  // straight on "Narration & Simulate" — that's the working screen for the whole
  // translation job — rather than anywhere else. Only applies to a driving tour clone;
  // everything else keeps its previous default.
  const isClonedDrivingTour = walk?.route_type === 'driving_audio_tour' && !!walk?.clone_of;
  // Per Enda's follow-up 46 report: General, Route Path (GPS), and Waypoints are admin
  // tools and must never be reachable by a narrator — Narration & Simulate and Preview
  // are the only two tabs a narrator gets (see the `tabs` array below, which is what
  // actually controls which tab buttons render). This default has to agree with that:
  // 'waypoints' used to be the narrator default here, which doesn't exist as a button
  // for them any more — defaulting to it would land a narrator on a tab with no way
  // back to it via the tab bar.
  const [activeTab, setActiveTab] = useState(
    isClonedDrivingTour ? 'narrate'
      : isNarrator ? (walk?.route_type === 'driving_audio_tour' ? 'narrate' : 'general')
      : (walk?.id ? 'waypoints' : 'details')
  );
  // Per Enda's request: the "Narrate & Simulate" buttons in the Waypoints tab's location
  // dividers set this to the raw index of that location's first waypoint and switch to
  // the Narration & Simulate tab in one go; TourSimulator consumes it on open (jumping
  // straight to that location, exactly like its own "Jump to location…") and hands back
  // through onJumpRequestHandled so the same button can be clicked again later.
  const [simulatorJumpIndex, setSimulatorJumpIndex] = useState(null);
  // Claude polish (2026-12-13): this clone's polish record — the raw machine translation,
  // what the polish last wrote, the glossary and the review state. Loaded once per tour and
  // refreshed after every polish, review tick or unlock. A master tour has none, and asking
  // for one is pointless (the English original is never polished).
  const { polishRow, polishProgress, polishGate, refreshPolish, setStopReviewed } = useTourPolish(form, dirty);
  // Audio rule (Enda, 2026-12-24): per waypoint — its audio can be made once that waypoint
  // is polished; the spoken messages once the tour's own texts are. See tourAudioGate.js.
  const audioLocked = (i) => audioLockForWaypoint(form, form.waypoints?.[i], i, polishGate);
  const tourAudioLock = audioLockForTour(form, polishGate);
  const [interests, setInterests] = useState(DEFAULT_INTERESTS);
  const [editingInterests, setEditingInterests] = useState(false);
  const [newInterest, setNewInterest] = useState('');
  const fileInputRef = useRef(null);

  // helpers for multi-select interests (stored as comma-separated string)
  const selectedInterests = form.main_interest
    ? form.main_interest.split(',').map(s => s.trim()).filter(Boolean)
    : [];

  // Per Enda's "interest icons" request: the old 3-tag cap made sense for the
  // original 6 options, but with Buggy Friendly, Mountain Biking, Driving Tour,
  // Hiking and Historical joining the list, a tour can genuinely have more than 3
  // real attributes at once — so this now allows picking as many as apply, not just
  // the 3 most defining ones.
  const toggleInterest = (value) => {
    const current = selectedInterests;
    if (current.includes(value)) {
      set('main_interest', current.filter(i => i !== value).join(', '));
    } else {
      set('main_interest', [...current, value].join(', '));
    }
  };

  // Per Enda's follow-up 43 report: bumped on every single local edit. handleSave
  // reads this at the moment it starts and compares it again when the server call
  // returns — if it's changed in between, some OTHER edit landed in `form` while
  // this save was still talking to the server, so this save's success does NOT
  // mean everything currently in `form` is safely persisted. See the comment on
  // `setDirty(false)` inside handleSave for why this matters — it's the fix for a
  // real, confirmed silent-data-loss race, not defensive extra code.
  const editVersionRef = useRef(0);
  const set = (field, value) => { setForm(prev => ({ ...prev, [field]: value })); editVersionRef.current += 1; setDirty(true); };
  const setWaypoints = (change) => { setForm(prev => ({ ...prev, waypoints: change(prev.waypoints || []) })); editVersionRef.current += 1; setDirty(true); };
  const isDrivingAudioTour = form.route_type === 'driving_audio_tour';
  // Per Enda's report: a WalkAbout (tour_category 'WBT') shares this exact same
  // route_type ('driving_audio_tour') and waypoint/trigger-radius data shape with a
  // real Driving Tour ('DDV') — both go through the Speech/Speed Route Checker — but a
  // WalkAbout is WALKED, not driven. Importing 123 WalkAbout Rethymno waypoints gave
  // every one of them the driving-speed default (150m), and with waypoints that close
  // together on a walking route, their trigger-radius circles overlapped into a solid
  // red mass covering the map. Same DDV-vs-not distinction already used a few lines
  // below for the routing profile (`form.tour_category === 'DDV' ? 'driving' : 'foot'`)
  // — reused here so a real driving tour still defaults to 150m (its own trigger needs
  // to fire well before a car arrives) while a WalkAbout defaults to the tight 5m Enda
  // asked for, since a pedestrian can be positioned far more precisely.
  const DEFAULT_TRIGGER_RADIUS_M = form.tour_category === 'DDV' ? 150 : 5;
  // Per Enda's front-end audit (2026-09-05): every Primary-Start waypoint created by a
  // GPX import, a FIT/Garmin import, or the no-waypoints-in-file auto-generate fallback
  // below used to get `avg_segment_speed_kmh: null` unconditionally — the same "a
  // Primary-Start waypoint with no real driving speed" problem already fixed for the
  // role-change case in DrivingTourWaypointEditor.jsx (see that file's updateWaypoint),
  // just hit at CREATION time instead of via an edit. A Primary-Start segment's speed
  // silently defaulting to whatever the PREVIOUS segment used, with no visible sign
  // anything was wrong, is exactly the same risk either way. Mirrors that file's own
  // defaultSpeed formula (WBT walks at a fixed pace; DDV falls back to this tour's own
  // configured default, or 50 as a last resort) so both places agree on what "the
  // default" actually is.
  const DEFAULT_SEGMENT_SPEED_KMH = form.tour_category === 'WBT' ? 3.5 : (Number(form.default_driving_speed_kmh) || 50);
  // Per Enda: a soft heads-up only, not a hard block — "Translation finished" can still
  // be ticked at any point even if some waypoints aren't marked done yet (useful for a
  // demo, or a tour that's deliberately being sent for review early).
  const doneWaypointCount = isDrivingAudioTour ? form.waypoints.filter(wp => wp.waypoint_done).length : 0;
  const allWaypointsDone = isDrivingAudioTour && form.waypoints.length > 0 && doneWaypointCount === form.waypoints.length;

  const [gpxImporting, setGpxImporting] = useState(false);
  const [gpxImportDone, setGpxImportDone] = useState(false);
  const [elevFetching, setElevFetching] = useState(false);
  const [routeFetching, setRouteFetching] = useState(false);
  const gpxInputRef = useRef(null);
  const canImportGpx = !!(form.code?.trim() && form.name?.trim() && form.tour_category);
  const isDrivingAudioTourForGate = form.route_type === 'driving_audio_tour';
  const canSave = !!(
    form.code?.trim() &&
    form.name?.trim() &&
    form.tour_category &&
    form.start_lat !== '' && form.start_lat != null && !isNaN(Number(form.start_lat)) &&
    form.start_lng !== '' && form.start_lng != null && !isNaN(Number(form.start_lng)) &&
    form.region?.trim() &&
    (isDrivingAudioTourForGate || !!form.difficulty) &&
    // Per Enda: "About this walk" and "Before You Set Off" are customer-facing texts a
    // customer reads on every single tour before setting off — required now, the same way
    // Tour Name/Code/Region already are, rather than something that can silently stay blank
    // (Description previously could; Safety Notes previously wasn't even shown as a field
    // for a WalkAbout or Driving Tour at all — see the field itself, below).
    form.description?.trim() &&
    form.safety_notes?.trim()
  );

  // Shared helper: compute distance + elevation from a trailPath array + elevations array
  const computeStats = (trailPath, elevations, breaks = []) => {
    const breakSet = new Set(breaks);
    let distanceKm = 0;
    for (let i = 1; i < trailPath.length; i++) {
      if (breakSet.has(i - 1)) continue; // skip cut segments — they aren't walked
      const R = 6371;
      const dLat = (trailPath[i].lat - trailPath[i-1].lat) * Math.PI / 180;
      const dLon = (trailPath[i].lng - trailPath[i-1].lng) * Math.PI / 180;
      const a = Math.sin(dLat/2)**2 + Math.cos(trailPath[i-1].lat * Math.PI/180) * Math.cos(trailPath[i].lat * Math.PI/180) * Math.sin(dLon/2)**2;
      distanceKm += R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    }
    let elevGain = 0;
    for (let i = 1; i < elevations.length; i++) {
      if (i - 1 < trailPath.length && breakSet.has(i - 1)) continue;
      if (elevations[i] > elevations[i-1]) elevGain += elevations[i] - elevations[i-1];
    }
    return { distanceKm, elevGain };
  };

  const generateIntermediateWaypoints = (trailPath) => {
    // If no waypoints from file, auto-generate start, end, and ~5 intermediate points
    if (trailPath.length < 3) return [];

    if (isDrivingAudioTour) {
      const wps = [];
      const makeDrivingWp = (lat, lng, role, segNum) => {
        const segId = buildSegmentId(form.code, segNum) || '';
        return {
          lat, lng,
          // Per Enda's follow-up (2026-09-06): a permanent per-waypoint ID, generated
          // once here and never recomputed — see generateWaypointUid's own comment for
          // why (keeps this waypoint's shared-depository file correctly attached to it
          // even if waypoints are later reordered).
          waypoint_uid: generateWaypointUid(),
          waypoint_role: role,
          segment_number: segNum,
          segment_id: segId,
          segment_title: role === 'primary_start' ? 'Start' : role === 'primary_stop' ? 'End' : `Point ${segNum}`,
          avg_segment_speed_kmh: role === 'primary_start' ? DEFAULT_SEGMENT_SPEED_KMH : null,
          description: '',
          narration_script: '',
          trigger_audio: false,
          audio_clip_url: '',
          trigger_radius_m: DEFAULT_TRIGGER_RADIUS_M,
          trigger_once: true,
          use_bearing: false,
          bearing_direction: 0,
          bearing_tolerance: 30,
          waypoint_colour: getRoleColour(role),
          name: segId ? `${segId} — ${role === 'primary_start' ? 'Start' : role === 'primary_stop' ? 'End' : `Point ${segNum}`}` : (role === 'primary_start' ? 'Start' : role === 'primary_stop' ? 'End' : `Point ${segNum}`),
          type: role,
        };
      };

      wps.push(makeDrivingWp(trailPath[0].lat, trailPath[0].lng, 'primary_start', '01'));

      const step = Math.max(1, Math.floor(trailPath.length / 6));
      let segIdx = 2;
      for (let i = step; i < trailPath.length - step; i += step) {
        const segNum = String(segIdx).padStart(2, '0').slice(-2);
        wps.push(makeDrivingWp(trailPath[i].lat, trailPath[i].lng, 'secondary', segNum));
        segIdx++;
      }

      const endSegNum = String(segIdx).padStart(2, '0').slice(-2);
      wps.push(makeDrivingWp(trailPath[trailPath.length - 1].lat, trailPath[trailPath.length - 1].lng, 'primary_stop', endSegNum));
      return wps;
    }

    const wps = [];
    wps.push({
      lat: trailPath[0].lat,
      lng: trailPath[0].lng,
      name: 'Start',
      description: '',
      type: 'start',
    });

    // Add intermediate waypoints every ~100 points or fewer if trail is short
    const step = Math.max(1, Math.floor(trailPath.length / 6));
    for (let i = step; i < trailPath.length - step; i += step) {
      wps.push({
        lat: trailPath[i].lat,
        lng: trailPath[i].lng,
        name: `Waypoint ${wps.length}`,
        description: '',
        type: 'landmark',
      });
    }

    wps.push({
      lat: trailPath[trailPath.length - 1].lat,
      lng: trailPath[trailPath.length - 1].lng,
      name: 'End',
      description: '',
      type: 'end',
    });

    return wps;
  };

  const applyImportedData = (trailPath, waypoints, elevations) => {
    const startPt = trailPath[0] || waypoints[0];
    const { distanceKm, elevGain } = computeStats(trailPath, elevations);
    const finalWaypoints = waypoints.length > 0 ? waypoints : generateIntermediateWaypoints(trailPath);
    setForm(prev => ({
      ...prev,
      trail_path: trailPath,
      trail_breaks: [], // fresh import — no cuts yet
      waypoints: finalWaypoints.length > 0 ? finalWaypoints : prev.waypoints,
      start_lat: startPt ? startPt.lat : prev.start_lat,
      start_lng: startPt ? startPt.lng : prev.start_lng,
      distance_km: distanceKm > 0 ? Math.round(distanceKm * 10) / 10 : prev.distance_km,
      elevation_gain_m: elevGain > 0 ? Math.round(elevGain) : prev.elevation_gain_m,
    }));
    setGpxImporting(false);
    setGpxImportDone(true);
    setActiveTab('details');
    setTimeout(() => setGpxImportDone(false), 4000);
  };

  const fetchElevations = async (points) => {
    const res = await base44.functions.invoke('fetchElevations', { points, ...getNarratorAuthPayload() });
    return res.data.elevations;
  };

  // Build a road-following polyline between ordered waypoints (OSRM) for driving tours
  // whose GPX import had no recorded track/route line.
  const routeWaypoints = async (points, profile) => {
    const res = await base44.functions.invoke('routeWaypoints', { points, profile, ...getNarratorAuthPayload() });
    return res.data.trail;
  };

  // Re-runs road routing on the waypoints already loaded in the form — for when the free
  // routing service fails (a real, known possibility, not hypothetical — this hit twice in
  // a row on a 124-point tour) and produces the straight-line fallback. Lets that be retried
  // directly, without needing to re-import the whole GPX file from scratch.
  const handleRetryRouting = async () => {
    if (!form.waypoints || form.waypoints.length < 2) return;
    setRouteFetching(true);
    try {
      const profile = form.tour_category === 'DDV' ? 'driving' : 'foot';
      const ordered = form.waypoints.map(wp => ({ lat: wp.lat, lng: wp.lng }));
      const routed = await routeWaypoints(ordered, profile);
      if (routed && routed.length > 1) {
        set('trail_path', routed);
        toast({ title: 'Route rebuilt', description: 'The road-following path has been regenerated from the current waypoints.' });
      } else {
        toast({ variant: 'destructive', title: 'Road routing returned no path', description: 'Still falling back to straight lines. Try again in a moment.' });
      }
    } catch (err) {
      toast({ variant: 'destructive', title: 'Road routing failed', description: err?.message || 'Could not reach the routing service. Try again in a moment.' });
    }
    setRouteFetching(false);
  };

  // Accepts 1 or 2 GPX files. With 2 (an Activity file with the recorded track, and a
  // separate Waypoints file with named points — exactly what an eTrex produces as two
  // files), their track points and waypoints are combined before anything else happens,
  // so the rest of this function — sorting, segment building, elevation, everything below
  // — runs completely unchanged, exactly as it always has for a single file. This is what
  // used to require manually merging the two files outside the app first.
  const handleGpxImport = (files) => {
    const fileList = Array.from(files).filter(Boolean);
    if (fileList.length === 0) return;
    setGpxImporting(true);

    Promise.all(fileList.map(file => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (ev) => resolve(ev.target.result);
      reader.onerror = reject;
      reader.readAsText(file);
    }))).then(async (texts) => {
      const parser = new DOMParser();
      const docs = texts.map(text => parser.parseFromString(text, 'application/xml'));

      // Combine across however many files were given — normally 1, or 2 when an eTrex's
      // separate Activity and Waypoints files are both selected at once.
      const trkpts = docs.flatMap(doc => Array.from(doc.querySelectorAll('trkpt')));
      const rtepts = docs.flatMap(doc => Array.from(doc.querySelectorAll('rtept')));
      const wpts = docs.flatMap(doc => Array.from(doc.querySelectorAll('wpt')));

      // Sort waypoints by naming convention (XXX<segment><letter>[-PS]) so that
      // BOTH the route line and the waypoint list follow the correct sequence
      // (1a, 1b, 1c, 2a, 2b, ...). This prevents the route from being drawn in
      // GPX file order, which may differ from the intended tour sequence.
      wpts.sort((a, b) => {
        const na = a.querySelector('name')?.textContent?.trim() || '';
        const nb = b.querySelector('name')?.textContent?.trim() || '';
        // Letter suffix is optional: WRC1a (driving/WalkAbout) and MXR1 (plain walk/hike) both match
        const ka = na.match(/^\D*(\d+)([a-z]?)/i);
        const kb = nb.match(/^\D*(\d+)([a-z]?)/i);
        if (ka && kb) {
          const sa = parseInt(ka[1], 10), sb = parseInt(kb[1], 10);
          if (sa !== sb) return sa - sb;
          return (ka[2] || '').localeCompare(kb[2] || '');
        }
        if (ka) return -1;
        if (kb) return 1;
        return 0;
      });

      const pts = trkpts.length > 0 ? trkpts : rtepts.length > 0 ? rtepts : wpts;

      let trailPath = pts.map(pt => ({
        lat: parseFloat(pt.getAttribute('lat')),
        lng: parseFloat(pt.getAttribute('lon')),
      })).filter(p => !isNaN(p.lat) && !isNaN(p.lng));

      // Waypoint building lives in lib/gpxWaypoints (see its own comment): a driving
      // tour keeps every point, a plain walk keeps one marker per location.
      const waypoints = buildImportedWaypoints(wpts, {
        code: form.code,
        isDrivingAudioTour,
        // A walk is paced on foot, a DriveAbout at driving speed — same field, sensible default.
        defaultSegmentSpeedKmh: isDrivingAudioTour ? DEFAULT_SEGMENT_SPEED_KMH : 3.5,
        defaultTriggerRadiusM: DEFAULT_TRIGGER_RADIUS_M,
      });

      // If the GPX had no recorded track/route (only sparse waypoints), build a
      // path-following line between the ordered waypoints instead of straight lines.
      // Walks and Walkabouts use the foot router; driving tours use the driving router.
      if (trkpts.length === 0 && rtepts.length === 0 && waypoints.length >= 2) {
        const profile = form.tour_category === 'DDV' ? 'driving' : 'foot';
        setGpxImporting(false);
        setRouteFetching(true);
        try {
          const ordered = waypoints.map(wp => ({ lat: wp.lat, lng: wp.lng }));
          const routed = await routeWaypoints(ordered, profile);
          if (routed && routed.length > 1) {
            trailPath = routed;
          } else {
            toast({ variant: 'destructive', title: 'Road routing returned no path', description: 'Falling back to straight lines between waypoints. Check that the waypoints are on or near drivable roads.' });
          }
        } catch (err) {
          console.warn('Road routing failed:', err);
          toast({ variant: 'destructive', title: 'Road routing failed', description: err?.message || 'Could not reach the routing service. Falling back to straight lines between waypoints.' });
        }
        setRouteFetching(false);
      }

      // Try embedded elevations first, otherwise fetch from Open Topo Data
      let elevations = pts.map(pt => parseFloat(pt.querySelector('ele')?.textContent || 'NaN')).filter(e => !isNaN(e));
      // Treat all-zero elevations (Garmin Explore placeholder) as missing
      const hasRealElevation = elevations.length >= 2 && elevations.some(e => e > 1);

      // Check which waypoints are missing elevation (null or 0 = Garmin placeholder)
      const waypointsMissingEle = waypoints.filter(wp => wp.elevation == null || wp.elevation === 0);

      if ((!hasRealElevation && trailPath.length > 0) || waypointsMissingEle.length > 0) {
        setGpxImporting(false);
        setElevFetching(true);
        try {
          // Fetch trail elevations if needed
          if (!hasRealElevation && trailPath.length > 0) {
            elevations = await fetchElevations(trailPath);
          }
          // Fetch waypoint elevations if any are missing. A 0 from the elevation service is a
          // real sea-level reading, not a Garmin placeholder (that concern only applies to the
          // embedded <ele> tag checked above) — so save it, otherwise coastal walks end up with
          // no elevation shown to walkers at all.
          if (waypointsMissingEle.length > 0) {
            const wpElevs = await fetchElevations(waypointsMissingEle);
            waypointsMissingEle.forEach((wp, i) => {
              if (wpElevs[i] != null) wp.elevation = Math.round(wpElevs[i]);
            });
          }
        } catch (err) {
          console.warn('Elevation fetch failed:', err);
        }
        setElevFetching(false);
      }

      applyImportedData(trailPath, waypoints, elevations);
    }).catch((err) => {
      console.error('GPX import failed:', err);
      setGpxImporting(false);
      toast({ variant: 'destructive', title: 'Could not read file(s)', description: err?.message || 'Please check the file(s) and try again.' });
    });
  };

  const handleFitImport = (e) => {
    console.log('handleFitImport called');
    const file = e.target.files[0];
    console.log('File selected:', file?.name);
    if (!file) return;
    setGpxImporting(true);
    console.log('Starting FIT import...');
    const reader = new FileReader();
    reader.onerror = (err) => {
      console.error('FileReader error:', err);
      setGpxImporting(false);
      alert('Error reading file: ' + err.message);
    };
    reader.onload = (ev) => {
      try {
        const arrayBuffer = ev.target.result;
        console.log('File loaded, size:', arrayBuffer.byteLength);
        
        console.log('FitParser:', FitParser);
        const fitParser = new FitParser({ force: true, speedUnit: 'km/h', lengthUnit: 'km', elapsedRecordField: true });
        console.log('Parser created, about to parse...');
        fitParser.parse(arrayBuffer, (error, data) => {
          console.log('Parse callback fired!');
          if (error) { 
            console.error('FIT parse error:', error);
            setGpxImporting(false); 
            alert('Could not read FIT file: ' + error); 
            return; 
          }

          console.log('Full FIT data keys:', Object.keys(data || {}));
          console.log('Full data:', data);

        // Try multiple locations where records can live in FIT structure
        const records = (
          data?.activity?.sessions?.flatMap(s => s.laps?.flatMap(l => l.records || []) || []) ||
          data?.records ||
          []
        );

        const trailPath = records
          .filter(r => r.position_lat != null && r.position_long != null)
          .map(r => ({ lat: r.position_lat, lng: r.position_long }));

        const elevations = records
          .filter(r => r.altitude != null)
          .map(r => r.altitude);

        // FIT course points — Garmin saves named waypoints here
        // Try all possible locations
        let coursePoints = [];
        if (data?.course_points?.length > 0) coursePoints = data.course_points;
        else if (data?.course?.course_points?.length > 0) coursePoints = data.course.course_points;
        else if (data?.activity?.course_points?.length > 0) coursePoints = data.activity.course_points;
        else if (data?.activity?.sessions?.length > 0) {
          for (const session of data.activity.sessions) {
            if (session.course_points?.length > 0) {
              coursePoints = session.course_points;
              break;
            }
          }
        }

        console.log('Course points found:', coursePoints.length);
        if (coursePoints.length > 0) console.log('First course point:', coursePoints[0]);

        const waypoints = coursePoints.map((cp, i) => {
          const cpName = cp.name || `Waypoint ${i + 1}`;
          const cpDesc = cp.type ? `Type: ${cp.type}` : '';

          if (isDrivingAudioTour) {
            const role = i === 0 ? 'primary_start' : (i === coursePoints.length - 1 ? 'primary_stop' : 'secondary');
            const segNum = String(i + 1).padStart(2, '0').slice(-2);
            const segId = buildSegmentId(form.code, segNum) || '';
            return {
              lat: cp.position_lat || cp.positionLat,
              lng: cp.position_long || cp.positionLong,
              waypoint_uid: generateWaypointUid(),
              waypoint_role: role,
              segment_number: segNum,
              segment_id: segId,
              segment_title: cpName,
              avg_segment_speed_kmh: role === 'primary_start' ? DEFAULT_SEGMENT_SPEED_KMH : null,
              description: cpDesc,
              narration_script: '',
              trigger_audio: false,
              audio_clip_url: '',
              trigger_radius_m: DEFAULT_TRIGGER_RADIUS_M,
              trigger_once: true,
              use_bearing: false,
              bearing_direction: 0,
              bearing_tolerance: 30,
              waypoint_colour: getRoleColour(role),
              name: segId ? `${segId} — ${cpName}` : cpName,
              type: role,
            };
          }

          return {
            lat: cp.position_lat || cp.positionLat,
            lng: cp.position_long || cp.positionLong,
            name: cpName,
            description: cpDesc,
            type: 'landmark',
            image_urls: [],
          };
        }).filter(p => p.lat != null && p.lng != null);

        applyImportedData(trailPath, waypoints, elevations);
        });
      } catch (err) {
        console.error('FIT import exception:', err);
        setGpxImporting(false);
        alert('Error parsing FIT file: ' + err.message);
      }
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  const handleFileImport = (e) => {
    if (!canImportGpx) {
      toast({
        variant: 'destructive',
        title: 'Cannot import yet',
        description: 'Please select a Route Type and fill in the Code and Name first.',
      });
      e.target.value = '';
      return;
    }
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    // A FIT file needs its own binary parser and can't be combined with a GPX in the same
    // pass — only supported one at a time, exactly as before.
    if (files.length > 1 && files.some(f => f.name.toLowerCase().endsWith('.fit'))) {
      toast({ variant: 'destructive', title: 'Cannot combine a FIT file with another file', description: 'Select either one FIT file, or one or two GPX files (an Activity file and a Waypoints file).' });
      e.target.value = '';
      return;
    }

    if (files.length === 1 && files[0].name.toLowerCase().endsWith('.fit')) {
      handleFitImport(e);
    } else {
      handleGpxImport(files);
      e.target.value = '';
    }
  };

  // Re-record-and-refix (Enda's Meronas report, 2026-11-01): his eTrex Solar failed to record
  // the track, leaving a tour whose route line is wrong — but the waypoints, narration scripts
  // and generated audio on it are all real work that must survive. The full GPX import above
  // can't be used for that: it replaces the waypoint list, and every waypoint it builds starts
  // with an empty narration_script and no audio. So this is a deliberately narrow import: it
  // reads ONLY the recorded track (or route) line from a GPX and writes nothing but trail_path,
  // the cleared trail cuts and the two numbers derived from them. Waypoints, scripts, audio,
  // photos and pricing are not touched at all.
  const handleLineOnlyImport = (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    setGpxImporting(true);

    Promise.all(files.map(file => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (ev) => resolve(ev.target.result);
      reader.onerror = reject;
      reader.readAsText(file);
    }))).then(async (texts) => {
      const parser = new DOMParser();
      const docs = texts.map(text => parser.parseFromString(text, 'application/xml'));

      // A recorded Activity gives <trkpt>; a planned route gives <rtept>. A waypoints-only
      // file has neither — the one thing this mode genuinely cannot work from.
      const trkpts = docs.flatMap(doc => Array.from(doc.querySelectorAll('trkpt')));
      const rtepts = docs.flatMap(doc => Array.from(doc.querySelectorAll('rtept')));
      const pts = trkpts.length > 0 ? trkpts : rtepts;

      if (pts.length < 2) {
        setGpxImporting(false);
        toast({
          variant: 'destructive',
          title: 'No recorded track in that file',
          description: 'This needs a GPX with a recorded activity track or a route line in it. A waypoints-only file cannot replace the route.',
        });
        return;
      }

      const trailPath = pts.map(pt => ({
        lat: parseFloat(pt.getAttribute('lat')),
        lng: parseFloat(pt.getAttribute('lon')),
      })).filter(p => !isNaN(p.lat) && !isNaN(p.lng));

      // Elevations for the new line only — used for the distance/elevation figures, never
      // written back onto the existing waypoints.
      let elevations = pts.map(pt => parseFloat(pt.querySelector('ele')?.textContent || 'NaN')).filter(x => !isNaN(x));
      const hasRealElevation = elevations.length >= 2 && elevations.some(x => x > 1);
      if (!hasRealElevation && trailPath.length > 0) {
        setGpxImporting(false);
        setElevFetching(true);
        try {
          elevations = await fetchElevations(trailPath);
        } catch (err) {
          console.warn('Elevation fetch failed during line-only import:', err);
          elevations = [];
        }
        setElevFetching(false);
      }

      const { distanceKm, elevGain } = computeStats(trailPath, elevations);

      setForm(prev => ({
        ...prev,
        trail_path: trailPath,
        // The old cut indices point into the OLD line, so they can't carry over.
        trail_breaks: [],
        distance_km: distanceKm > 0 ? Math.round(distanceKm * 10) / 10 : prev.distance_km,
        elevation_gain_m: elevGain > 0 ? Math.round(elevGain) : prev.elevation_gain_m,
        // Waypoints, narration_script, audio_clip_url, photos and everything else are
        // deliberately left exactly as they were.
      }));

      setGpxImporting(false);
      setGpxImportDone(true);
      setTimeout(() => setGpxImportDone(false), 4000);
      toast({
        title: 'Route line replaced',
        description: `${trailPath.length} recorded points loaded. Waypoints, narration and audio are untouched — press Save to keep it.`,
      });
    }).catch((err) => {
      console.error('Line-only GPX import failed:', err);
      setGpxImporting(false);
      toast({ variant: 'destructive', title: 'Could not read the file', description: err?.message || 'Please check the file and try again.' });
    });
  };

  const handleSave = async () => {
    // Per Enda's follow-up 51 report: the old guard here (`if (saving) return
    // false`) checked React's own `saving` STATE — fine for a plain double-click,
    // but this function is now only ever called from triggerSave's retry loop
    // (see saveInFlightRef/handleSaveRef below), back-to-back with no render in
    // between guaranteed to have landed yet. `saving` lagging by even one render
    // behind could make this trip on a legitimate retry and silently skip it —
    // dirty would stay correctly true so nothing would be falsely reported as
    // saved, but the edit would just sit there unsaved until something else
    // happened to trigger another save. saveInFlightRef (a ref, updated
    // synchronously, not on a render) is the real guard against overlapping
    // saves now, so this state-based one was removed rather than left as a
    // second, less reliable copy of the same check.
    //
    // Snapshot of editVersionRef the moment THIS save starts reading `form` — see
    // the comment on setDirty(false) below for what this is for.
    const editVersionAtSaveStart = editVersionRef.current;
    if (!canSave) {
      toast({
        variant: 'destructive',
        title: 'Cannot save yet',
        description: 'Please fill in Route Type, Code, Name, Region, Difficulty (where shown), and the Starting Point coordinates before saving.',
      });
      // A narrator has no 'details' tab to be sent to (see the tabs array below) — this
      // should be unreachable for one in practice (an existing tour they're narrating
      // already has these fields filled in), but redirect somewhere that actually
      // exists for them regardless, rather than assume it can never happen.
      setActiveTab(isNarrator ? (isDrivingAudioTour ? 'narrate' : 'general') : 'details');
      return false;
    }

    setSaving(true);

    // Walk/Hike tours: always recompute Distance from the current trail line at save time,
    // rather than trusting whatever number was calculated at the original GPX import. This is
    // what was wrong with Plakias Koules Walk — a rogue waypoint had inflated the distance to
    // 46.6km at import time, and removing that waypoint later never re-ran the calculation, so
    // the old wrong number just sat there. Recalculating on every save closes that gap for any
    // future edit (adding/removing waypoints, fixing a bad point, re-routing).
    let recalculatedDistanceKm = form.distance_km ? Number(form.distance_km) : undefined;
    // Only auto-recompute when the trail line was actually changed since the last save —
    // a manual correction typed into the Distance field (real walked distance vs. the raw
    // GPX line's length) must survive the save untouched.
    const trailChangedSinceSave = lastSavedTrailKeyRef.current !== JSON.stringify(form.trail_path || []);
    if (!isDrivingAudioTour && trailChangedSinceSave && form.trail_path && form.trail_path.length > 1) {
      const { distanceKm } = computeStats(form.trail_path, [], form.trail_breaks || []);
      if (distanceKm > 0) {
        recalculatedDistanceKm = Math.round(distanceKm * 10) / 10;
      }
    }

    // Elevation Gain has the same staleness problem as Distance did — and getting it right
    // matters even more, since walkers with heart, joint, or other physical conditions rely on
    // it to judge whether a route is safe for them. Refetch real elevation heights for the
    // current trail line and recompute it fresh on every save, same as Distance. This needs a
    // network call (heights aren't stored anywhere between saves), so if that call fails for any
    // reason, saving still goes ahead with the old figure rather than blocking the admin's work —
    // but they're warned afterwards so they know to double-check it.
    let recalculatedElevationGainM = form.elevation_gain_m ? Number(form.elevation_gain_m) : undefined;
    let elevationRecalcFailed = false;
    // Same rule as Distance: only recompute when the trail line itself changed —
    // also skips a pointless elevation network call when nothing on the trail moved.
    if (!isDrivingAudioTour && trailChangedSinceSave && form.trail_path && form.trail_path.length > 1) {
      try {
        const elevations = await fetchElevations(form.trail_path);
        const { elevGain } = computeStats(form.trail_path, elevations, form.trail_breaks || []);
        if (elevGain > 0) {
          recalculatedElevationGainM = Math.round(elevGain);
        }
      } catch (err) {
        console.warn('Elevation recalculation failed, keeping previous value:', err);
        elevationRecalcFailed = true;
      }
    }

    const data = {
      ...form,
      distance_km: recalculatedDistanceKm,
      duration_hours: form.duration_hours ? Number(form.duration_hours) : undefined,
      elevation_gain_m: recalculatedElevationGainM,
      default_driving_speed_kmh: form.default_driving_speed_kmh ? Number(form.default_driving_speed_kmh) : undefined,
      price_eur: form.price_eur ? Number(form.price_eur) : undefined,
      // Commerce flags for the public website feed (2026-12-04). Default 'test' keeps a
      // tour out of the website until someone deliberately marks the link live.
      checkout_environment: form.checkout_environment || 'test',
      exclude_from_public_feed: form.exclude_from_public_feed === true,
      public_photos: (form.public_photos || []).filter(Boolean),
      start_lat: Number(form.start_lat),
      start_lng: Number(form.start_lng),
    };

    try {
      const wasNewTour = !form.id;
      const saved = await onSave(data);
      // Per Enda's follow-up 43 report: "Mark Waypoint as Done" clicked from the
      // Narration & Simulate tab, hard refresh + republish done exactly as always,
      // and it still wasn't showing as done after reopening the live app. Traced
      // to a real race in follow-up 40's own auto-save design: firing "Save this
      // line" and then, a few seconds later — well within a TTS-generation-plus-
      // upload round trip — "Mark Waypoint as Done", queued a SECOND handleSave()
      // call while the FIRST was still talking to the server. That second call
      // used to hit the `if (saving) return false` guard just above and do
      // NOTHING AT ALL — no error, no retry — while the first call's own success
      // handler unconditionally cleared `dirty` to false the moment IT finished,
      // making the top-bar banner say "All changes saved" even though the
      // waypoint_done edit made after that first call started had never been sent
      // anywhere. `form` itself still had the edit in memory (so it could
      // misleadingly look fine for as long as the tab stayed open), but reopening
      // the live app re-fetches from the server, which never received it — exactly
      // what got reported. Two changes close this: `requestAutoSave` (below) no
      // longer lets a save request get silently dropped while another is already
      // in flight — it queues and reruns once the current one finishes, reading
      // `form` fresh at that point — and THIS check makes sure `dirty` itself
      // never claims "saved" for an edit this particular save call didn't actually
      // capture: only clear it if no further edit landed in `form` (editVersionRef
      // hasn't moved) since this call started reading it.
      if (editVersionRef.current === editVersionAtSaveStart) {
        setDirty(false);
      }
      // Remember this save's trail line, so the next save only auto-recomputes
      // Distance/Elevation when the trail itself has changed since now.
      lastSavedTrailKeyRef.current = JSON.stringify(form.trail_path || []);
      // Keep the form's own id in sync with what was actually persisted, so the *next* save
      // updates this same record instead of accidentally creating a second one.
      if (saved?.id && saved.id !== form.id) {
        setForm(prev => ({ ...prev, id: saved.id }));
      }
      // A brand-new tour's `approved` isn't set locally at all until the server
      // assigns its real default (see saveWalkForBackend) — pick that up now so
      // the Publish/Unpublish control below reflects the tour's actual state
      // instead of showing stale/undefined right after the first save.
      if (typeof saved?.approved === 'boolean' && saved.approved !== form.approved) {
        setForm(prev => ({ ...prev, approved: saved.approved }));
      }
      if (recalculatedDistanceKm !== form.distance_km) {
        setForm(prev => ({ ...prev, distance_km: recalculatedDistanceKm }));
      }
      if (recalculatedElevationGainM !== form.elevation_gain_m) {
        setForm(prev => ({ ...prev, elevation_gain_m: recalculatedElevationGainM }));
      }
      if (elevationRecalcFailed) {
        toast({
          variant: 'destructive',
          title: 'Saved, but Elevation Gain could not be re-checked',
          description: 'Could not reach the elevation service, so the previous Elevation Gain figure was kept as-is. Please check it manually before this route goes live.',
        });
      }
      if (wasNewTour && !isNarrator) {
        // First save after import — the tour now exists, so jump straight to describing waypoints
        // rather than leaving the admin sitting on the General tab wondering what happened.
        // Admin-only in practice (narrators don't create brand-new tours), and 'waypoints'
        // isn't a tab a narrator has anyway — guarded so this can't send one there.
        setActiveTab('waypoints');
        toast({ title: 'Tour saved', description: 'Now add descriptions for the imported waypoints below.' });
      }
      return true;
    } catch (err) {
      console.error('Save failed:', err);
      toast({
        variant: 'destructive',
        title: 'Save failed — nothing was saved',
        description: err?.message || 'An unexpected error occurred while saving. Please try again.',
      });
      return false;
    } finally {
      setSaving(false);
    }
  };

  // Per Enda's follow-up 40 report: "Save this line", "Save This Part" and "Mark
  // Waypoint as Done" all sound final, but none of them used to call the server at
  // all — they only ever updated this component's own `form` state (see `dirty`
  // above). Rather than leaving that gap to be closed by remembering to click Save
  // Route afterwards, those three actions now request a real save automatically.
  //
  // This can't just call handleSave() directly from inside updateWaypoint/onChange —
  // those run inside the SAME synchronous handler that just called setForm, and
  // setForm's update hasn't been applied to `form` yet at that point (React batches
  // it) — calling handleSave() there would read the OLD, pre-edit `form` and silently
  // persist stale data while looking exactly like a real, successful save of the NEW
  // edit. Queuing a flag and acting on it in an effect avoids that: this effect only
  // runs AFTER the state update that set the flag has actually committed, so by the
  // time it calls handleSave(), `form` in this render is guaranteed to already include
  // whatever change requested the save.
  // Per Enda's follow-up 43 report: this used to call handleSave() directly, which
  // has its own `if (saving) return false` guard against two saves running at
  // once — necessary so they can't race each other's server writes, but it meant
  // a second auto-save request arriving while an earlier one was still in flight
  // (very easy to do from this screen: "Save this line" on one segment, then
  // "Mark Waypoint as Done" a few seconds later, well within a TTS-generation-
  // plus-upload round trip) got silently thrown away — no error, no retry, and
  // the earlier save's own success handler would then clear `dirty` and make the
  // top bar say "All changes saved" with that second edit never having reached
  // the server at all. See the long comment on setDirty(false) inside handleSave
  // for the full trace — this is the other half of that same fix. `saveInFlightRef`
  // is a ref, not state, because it has to be checked and set synchronously, in
  // the same tick a request comes in — React state updates aren't visible until
  // the next render, which would let two requests slip through before either saw
  // the other's flag.
  //
  // Per Enda's follow-up 51 report ("properly fix" the save mechanism): audited
  // this again from scratch rather than trust follow-up 43's own account of it,
  // and found a real, still-live version of the exact same bug, one layer deeper.
  // `handleSave` is a brand-new function every render (it closes over THAT
  // render's own `form`) — and so is `triggerSave`. The retry below used to read
  // `triggerSave()` — but a function calling itself by name always re-invokes the
  // SAME closure it's already running as, not "whichever render's triggerSave is
  // current". So if a second edit landed while a save was still talking to the
  // server, the retry meant to pick that edit up actually re-ran the ORIGINAL,
  // stale `handleSave` — re-persisting the form as it was when the FIRST save
  // started. The second edit never reached the server, and the version-check
  // below only catches an edit that lands DURING the retry's own round trip, not
  // the fact that the retry itself was already working from old data — so "All
  // changes saved" still showed. Confirmed with an isolated closure
  // reproduction (outside this app) before writing this fix, matching Enda's
  // actual workflow exactly: an edit auto-saves, another edit lands moments
  // later — well within a TTS-generation-plus-upload round trip — and the second
  // one silently never reaches the server.
  //
  // Fix: `handleSaveRef` always points at the CURRENT render's `handleSave`
  // (reassigned every render, below), so any call to `handleSaveRef.current()` —
  // whether the first attempt or a retry — always closes over the freshest
  // `form`, never a stale one. `triggerSave` is also restructured from
  // self-recursion into a loop inside one async call, and now returns a real
  // Promise<boolean> every caller can await instead of firing into the void —
  // needed so `handleSaveAndDownloadGpx` below can wait for a real save to
  // finish instead of calling `handleSave()` directly, which was its own
  // separate way of bypassing this whole mechanism.
  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;

  const saveInFlightRef = useRef(false);
  const queuedSaveRef = useRef(false);
  const inFlightSaveRef = useRef(null);
  const triggerSave = () => {
    if (saveInFlightRef.current) {
      // A save is already running — flag that it needs to run again once it
      // finishes (it will re-read `form` fresh at that point, via handleSaveRef,
      // so this caller's own edit is guaranteed to be included), and hand back
      // that SAME cycle's promise so this caller finds out the real outcome too,
      // rather than this call silently doing nothing.
      queuedSaveRef.current = true;
      return inFlightSaveRef.current;
    }
    const run = async () => {
      saveInFlightRef.current = true;
      let result = await handleSaveRef.current();
      while (queuedSaveRef.current) {
        queuedSaveRef.current = false;
        result = await handleSaveRef.current(); // always the latest form, never stale
      }
      saveInFlightRef.current = false;
      inFlightSaveRef.current = null;
      return result;
    };
    inFlightSaveRef.current = run();
    return inFlightSaveRef.current;
  };

  const [pendingAutoSave, setPendingAutoSave] = useState(false);
  useEffect(() => {
    if (!pendingAutoSave) return;
    setPendingAutoSave(false);
    triggerSave();
  }, [pendingAutoSave]);
  const requestAutoSave = () => setPendingAutoSave(true);

  // Final (PCV) audio of one waypoint: import and Undo (Enda, 2026-12-26). Works on the
  // latest form (`prev`), never on a copy from when the upload started: importing several
  // clips quickly after each other, or typing while one uploads, must not undo anything.
  // The waypoint is found by its permanent id, so reordering meanwhile is safe as well.
  const changeFinalAudio = (uid, index, change) => {
    setWaypoints(current => current.map((wp, i) => ((uid ? wp.waypoint_uid === uid : i === index) ? change(wp) : wp)));
    requestAutoSave();
  };

  // Publish / Republish / Unpublish for any tour an Admin has open in the editor —
  // a master (non-clone) tour they built directly, or a narrator's translation clone.
  // The same "must not go live with AI-drafted audio still in place" rule applies to
  // both (a Narrator's clone gets it via the Review/Publish flow). onTogglePublish in
  // BackendShell does the actual audio check + dialog + version publish (and its own
  // error toast on failure), returning true only once an Unpublish is genuinely
  // persisted — don't flip the local badge optimistically before that's confirmed.
  // Republish is the everyday action once a tour is live: master edits and narrator
  // corrections only reach customers when a new version is published, and this makes
  // that one click in the editor instead of unpublish-then-publish or the review list.
  const [togglingPublish, setTogglingPublish] = useState(false);
  const handleTogglePublish = async (nextApproved) => {
    if (!form.id || !onTogglePublish || togglingPublish) return;
    setTogglingPublish(true);
    const ok = await onTogglePublish(form.id, nextApproved);
    if (ok) setForm(prev => ({ ...prev, approved: nextApproved }));
    setTogglingPublish(false);
  };

  // "Admin Completed" — a master tour is ready for a narrator to clone and translate.
  // Deliberately separate from Publish/Unpublish above: per Enda, finishing the
  // English edit and going live for customer purchase are two different moments, and
  // this one has to come first (narrators can only clone tours marked this way — see
  // cloneableTours in BackendShell.jsx). No audio-readiness check here — that only
  // matters for actually going live.
  const [togglingAdminCompleted, setTogglingAdminCompleted] = useState(false);
  const handleToggleAdminCompleted = async () => {
    if (!form.id || !onToggleAdminCompleted || togglingAdminCompleted) return;
    const nextCompleted = !form.admin_completed;
    setTogglingAdminCompleted(true);
    const ok = await onToggleAdminCompleted(form.id, nextCompleted);
    if (ok) setForm(prev => ({ ...prev, admin_completed: nextCompleted }));
    setTogglingAdminCompleted(false);
  };

  // "Push Images to Clones" — a manual, on-demand run of the same waypoint-image
  // propagation that already fires automatically on every save of this master tour
  // (see propagateWaypointImages in base44/shared/waypointImageSync.ts). Handy right
  // after uploading a batch of photos: instead of re-saving just to trigger the
  // automatic push, one click sends the master's current images to every clone —
  // in-progress or already submitted alike. Idempotent on the server (already-matching
  // clones are skipped), so clicking it repeatedly is harmless.
  const [syncingImages, setSyncingImages] = useState(false);
  const handleSyncCloneImages = async () => {
    if (!form.id || syncingImages) return;
    setSyncingImages(true);
    try {
      const res = await base44.functions.invoke('syncCloneImages', { walk_id: form.id, ...getNarratorAuthPayload() });
      const { touched, clone_count } = res.data || {};
      toast({ title: 'Images synced to clones', description: `Pushed to ${touched} of ${clone_count} translation clone(s). Clones that already matched were skipped.` });
    } catch (e) {
      toast({ title: 'Image sync failed', description: getFnErrorMessage(e), variant: 'destructive' });
    } finally {
      setSyncingImages(false);
    }
  };

  const [downloadingGpx, setDownloadingGpx] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [backupProgress, setBackupProgress] = useState(null); // { done, total } while running

  // Bundles every waypoint's and every segment's current script (.docx) and audio
  // clip into one "<tour>-backup.zip", entirely client-side. Not a merge — every
  // file stays exactly as separate as it already is on the tour, just gathered into
  // one download instead of clicking through each waypoint/segment individually.
  // Per Enda: with the PCV (Professional Cloned Voice) audio produced per waypoint
  // and the live app already playing per-waypoint clips, there's no production need
  // for one combined file (WholeTourAudio.jsx makes one to listen to) — this is purely a "grab everything, just in case" safety copy.
  const handleDownloadBackup = async () => {
    if (downloadingBackup) return;
    setDownloadingBackup(true);
    setBackupProgress({ done: 0, total: (form.waypoints?.length || 0) + (form.segment_scripts?.length || 0) });
    try {
      const { blob, includedCount, skipped } = await buildTourBackupZip(form, (done, total) => {
        setBackupProgress({ done, total });
      });

      const safeName = (form.name || form.code || 'tour').trim().replace(/[\\/:*?"<>|]+/g, '-') || 'tour';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeName}-backup.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      if (skipped.length > 0) {
        toast({
          variant: 'destructive',
          title: `Backup downloaded with ${skipped.length} file(s) skipped`,
          description: skipped.slice(0, 3).join('; ') + (skipped.length > 3 ? '…' : ''),
        });
      } else {
        toast({ title: 'Backup downloaded', description: `${includedCount} file(s) zipped into ${safeName}-backup.zip.` });
      }
    } catch (err) {
      toast({ variant: 'destructive', title: 'Backup failed', description: err?.message || 'Could not build the backup zip.' });
    } finally {
      setDownloadingBackup(false);
      setBackupProgress(null);
    }
  };

  // Saves the whole tour first (same as the regular Save), then — only if that save
  // actually succeeded — builds a GPX file from the just-saved data and downloads it
  // to the user's Downloads folder. Walk/Hike only; driving tours have their own
  // export panel already.
  //
  // Per Enda's follow-up 51 report: this used to call handleSave() directly — the
  // one other place in this file doing that, and it had the exact same problem
  // triggerSave exists to prevent. Clicking this while an auto-save was already
  // mid-flight (e.g. right after editing something) relied on the `saving` REACT
  // STATE check just below to catch it — but that's a step behind the real,
  // synchronous guard (saveInFlightRef) triggerSave actually uses, so a genuine
  // race could still slip two saves at the server at once. Routed through the
  // same triggerSave() every other save path uses instead, so this is
  // coordinated with everything else rather than its own separate hole.
  const handleSaveAndDownloadGpx = async () => {
    // Per Enda's GPX/KML audit (follow-up 143): a second, belt-and-suspenders check —
    // the actual gate is at the call site below (onSaveAndDownload isn't even passed
    // to WaypointEditor for a narrator), but this function itself refuses too, so it
    // can never produce a GPX for a narrator no matter how it ends up being called.
    if (isNarrator) return;
    if (downloadingGpx || saving) return;
    setDownloadingGpx(true);
    try {
      const success = await triggerSave();
      if (!success) return;

      const gpxContent = generateWalkGpx(form);
      const safeName = (form.name || 'Route').trim().replace(/[\\/:*?"<>|]+/g, '-') || 'Route';
      const dateStr = new Date().toISOString().slice(0, 10);
      downloadTextFile(gpxContent, `${safeName}-updated-${dateStr}.gpx`, 'application/gpx+xml');
      toast({ title: 'GPX downloaded', description: 'The updated route was saved and a GPX backup was sent to your Downloads folder.' });
    } finally {
      setDownloadingGpx(false);
    }
  };

  // The Route Path map editor is admin-only (narrators never see it). It's used for
  // Walks (WHT), WalkAbouts (WBT) AND Driving Tours (DDV). For DDV the main use is the
  // Cut tool, which removes the straight "bridge" lines that appear when a GPX
  // recording has a gap (GPS dropped out and resumed elsewhere) and the trail line is
  // drawn straight across the gap. Admins don't trace DDV trails from scratch (those
  // come from the recorded drive), so the editor opens in Cut mode for DDV.
  const showTrailTab = !isNarrator;
  // Per Enda: for a driving tour, "Narration & Simulate" (break-tag script editing next
  // to the moving-marker map) is its own dedicated, full-width tab — separated from the
  // Waypoints list and from the static Map Preview — since it's the screen a narrator
  // (or an admin wearing the Narr hat) actually lives in once a tour has been cloned.
  // Per Enda's follow-up 46 report: General, Route Path (GPS), and Waypoints are admin
  // tools — a narrator must never be able to reach any of them. Route Path was already
  // gated (showTrailTab, above); General and Waypoints were not — both rendered
  // unconditionally regardless of role, so a narrator could open either one.
  // Per Enda's request (2026-09-29): narrators now get their OWN condensed 'General'
  // tab (id 'general', below) — NOT the admin one (id 'details'): it holds only the
  // customer-facing pieces a narrator translates (Tour Title, About this walk, Before
  // You Set Off, and the Spoken System Messages for a driving tour) and nothing else.
  // Everything on the admin General tab that isn't translatable text (Route Type, Code,
  // GPX import, pricing/checkout, Region/Difficulty, interests, coordinates) stays
  // invisible to narrators, exactly as before.
  const tabs = [
    ...(isNarrator ? [{ id: 'general', label: 'General' }] : [{ id: 'details', label: 'General' }]),
    ...(showTrailTab ? [{ id: 'trail', label: 'Route Path (GPS)' }] : []),
    ...(!isNarrator || (form.clone_of && !isDrivingAudioTour) ? [{ id: 'waypoints', label: `Waypoints${form.waypoints.length ? ` (${form.waypoints.length})` : ''}` }] : []),
    ...(isDrivingAudioTour ? [{ id: 'narrate', label: 'Narration & Simulate' }] : []),
    // Claude polish (2026-12-13): a translation clone gets its own review screen — the
    // English original, the polished text, the raw text folded away, and the Reviewed tick.
    ...(form.clone_of ? [{ id: 'polish', label: 'Polish & review' }] : []),
    { id: 'preview', label: 'Preview' },
  ];
  const isFullWidthTab = activeTab === 'preview' || activeTab === 'narrate';

  // "Replace in whole tour" (Claude polish box) changes the texts on the server and sends
  // back exactly which ones; they go straight into this open copy of the tour, without
  // marking it unsaved (it now matches what is saved) and without reloading the editor,
  // so the narrator stays on the same tab and the same stop (Enda, 2026-12-16).
  const applyServerTextChanges = (changes) => {
    if (!Array.isArray(changes) || changes.length === 0) return;
    setForm((prev) => {
      const next = { ...prev };
      const waypoints = (prev.waypoints || []).map((wp) => ({ ...wp }));
      const indexByUid = new Map();
      (prev.waypoints || []).forEach((wp, i) => indexByUid.set(String(wp?.waypoint_uid || `idx${i}`), i));
      for (const c of changes) {
        if (c.kind === 'tour' && c.field) { next[c.field] = c.text; continue; }
        const i = indexByUid.get(String(c.uid));
        if (i == null) continue;
        if (c.kind === 'caption') {
          const captions = Array.isArray(waypoints[i].image_captions) ? [...waypoints[i].image_captions] : [];
          captions[c.captionIndex] = c.text;
          waypoints[i].image_captions = captions;
        } else if (c.field) {
          waypoints[i][c.field] = c.text;
        }
      }
      next.waypoints = waypoints;
      return next;
    });
  };

  // "Polish this waypoint" (2026-12-24) — see hooks/useStopPolish.jsx.
  const { polishStop, stopPolishDialog } = useStopPolish({ form, polishRow, dirty, refreshPolish, applyChanges: applyServerTextChanges });

  // The collapsible Claude polish box (Enda, 2026-12-16), shown above the stops on the
  // Waypoints and Narration & Simulate tabs of a translation clone, and above the tour
  // texts on the Polish & review tab — so polishing and "Replace in whole tour" are at hand
  // while working through the stops, without switching tabs.
  const claudePolishBox = form.clone_of ? (
    <ClaudePolishBox
      walk={form}
      polishRow={polishRow}
      polishProgress={polishProgress}
      onRefresh={refreshPolish}
      onTextsChanged={onTextsChanged}
      onApplyTextChanges={applyServerTextChanges}
      isAdmin={!isNarrator}
      disabled={!!form.finished}
      hasUnsavedChanges={dirty}
    />
  ) : null;

  return (
    // Per Enda: the Preview tab (Map Preview) and the Narration & Simulate tab both need
    // the full width of a PC/laptop screen, with no side-margin cap at all — neither is
    // ever seen by a mobile customer, and admins/narrators only ever edit from a computer
    // anyway, so there's no mobile layout being protected by keeping either one narrow.
    // (The outer panel shell in BackendShell.jsx no longer imposes its own cap here
    // either, once a walk is open for editing — see the comment there.) Every other tab
    // keeps the original, narrower reading width since ordinary form fields don't
    // benefit from stretching edge-to-edge.
    <div className={isFullWidthTab ? 'w-full' : 'max-w-4xl mx-auto'}>
      {/* Top bar */}
      <div className="flex items-center justify-between mb-6 mt-2">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onCancel} className="text-slate-300 hover:text-white gap-2">
            <ArrowLeft className="w-4 h-4" /> Back
          </Button>
          <h2 className="text-xl font-bold text-white">
            {form.id ? `Editing: ${form.code || form.name}` : 'New Route'}
          </h2>
          {/* Per Enda's follow-up 39 report: a morning of edits (scripts, audio, "Mark
              Waypoint as Done") never reached the server, and there was no way to tell
              from the screen that anything was still unsaved — every tab's individual
              "Save this line"/"Mark ... Done" controls sound final but only change what's
              in this browser tab's memory (see the `dirty` state above). This is always
              visible, on every tab, not just the ones with their own Save Route button —
              closing the tab or navigating away is also now blocked with a browser
              confirmation while this reads "Unsaved changes" (see the beforeunload effect
              above). */}
          {form.id && (
            dirty
              // The notice is now the save control itself (Enda, 2026-12-12): the old
              // pill only told him something was unsaved and left him to find a Save
              // Route button on the current tab — which the Narration & Simulate tab
              // doesn't even have. Clicking this saves the whole tour from any tab, the
              // same action as every tab's own Save Route button. It is NOT disabled when
              // the tour can't be saved yet, so the click explains what's still missing
              // (handleSave's "Cannot save yet" toast) instead of doing nothing.
              ? <Button
                  onClick={triggerSave}
                  disabled={saving}
                  size="sm"
                  className="gap-1.5 text-xs font-medium text-amber-300 bg-amber-900/20 border border-amber-700/50 hover:bg-amber-800/40 hover:text-amber-200 rounded-full px-2.5 h-7 disabled:opacity-60"
                >
                  {saving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                  Unsaved changes - Click here to save
                </Button>
              : <span className="flex items-center gap-1.5 text-xs font-medium text-emerald-400 bg-emerald-900/20 border border-emerald-700/40 rounded-full px-2.5 py-1"><CheckCircle2 className="w-3 h-3" /> All changes saved</span>
          )}
          {form.clone_of && (
            <div className="flex items-center gap-2 ml-2 bg-slate-700/60 border border-purple-700/50 rounded-lg px-3 py-1.5">
              {/* Reviewing is required before the hand-off (Enda, 2026-12-14): the box stays
                  locked until "Mark tour as reviewed" has been ticked on the Polish & review
                  tab. Un-ticking an already-finished clone is always allowed. */}
              <input
                type="checkbox"
                id="finished-checkbox"
                checked={!!form.finished}
                disabled={!form.finished && polishRow?.tour_reviewed !== true}
                title={polishRow?.tour_reviewed === true
                  ? 'Sends this clone to the admins for review.'
                  : 'Mark the tour as reviewed on the “Polish & review” tab first — reviewing is the checkpoint before the hand-off.'}
                onChange={(e) => {
                  set('finished', e.target.checked);
                  if (onToggleFinished && form.id) onToggleFinished(form.id, e.target.checked);
                }}
                className="w-4 h-4 accent-purple-500 disabled:opacity-40 disabled:cursor-not-allowed"
              />
              <label
                htmlFor="finished-checkbox"
                className={`text-sm select-none ${(!form.finished && polishRow?.tour_reviewed !== true) ? 'text-slate-400 cursor-not-allowed' : 'text-slate-200 cursor-pointer'}`}
              >
                Translation finished
              </label>
              {!form.finished && polishRow?.tour_reviewed !== true && (
                <span className="hidden md:inline text-xs text-amber-400" title="Reviewing the tour is required before it can be handed to the Admin.">
                  — review it first
                </span>
              )}
              <span className="hidden sm:inline text-xs text-slate-500">— sends this clone to admins for review</span>
              {isDrivingAudioTour && !allWaypointsDone && (
                <span className="hidden md:inline text-xs text-amber-400" title="Not every waypoint is marked Done yet — this can still be ticked, this is just a heads-up.">
                  ⚠ {doneWaypointCount}/{form.waypoints.length} waypoints done
                </span>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          {!isNarrator && !form.clone_of && form.id && onToggleAdminCompleted && (
            <div className="flex items-center gap-2 bg-slate-700/60 border border-slate-600 rounded-lg px-3 py-1.5">
              <span className={`text-xs font-medium ${form.admin_completed ? 'text-emerald-300' : 'text-amber-300'}`}>
                {form.admin_completed ? 'Admin Completed' : 'Still in edit'}
              </span>
              <Button
                size="sm"
                onClick={handleToggleAdminCompleted}
                disabled={togglingAdminCompleted}
                className={`h-7 text-xs gap-1.5 ${form.admin_completed ? 'bg-slate-600 hover:bg-slate-500' : 'bg-emerald-600 hover:bg-emerald-700'}`}
                title={form.admin_completed
                  // Per Enda's report: "Mark In Edit" read as unclear — he went looking
                  // for a separate "edit" tab instead of realising this button itself
                  // was the undo action. "Undo" reads clearly right next to the green
                  // "Admin Completed" badge it sits beside — no separate tab exists;
                  // this button IS the only way back. Full explanation kept in the
                  // hover title for anyone who wants it.
                  ? 'Undo — hides this tour from narrators’ "Clone a tour to translate" list again.'
                  : 'Mark admin completed — makes this tour available for narrators to clone and translate. Does NOT publish it for customer purchase; that’s the separate Publish action.'}
              >
                {togglingAdminCompleted
                  ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  : <CheckCircle2 className="w-3.5 h-3.5" />}
                {form.admin_completed ? 'Undo' : 'Mark Admin Completed'}
              </Button>
            </div>
          )}
          {!isNarrator && !form.clone_of && form.id && (
            <div className="flex items-center gap-2 bg-slate-700/60 border border-slate-600 rounded-lg px-3 py-1.5">
              <Button
                size="sm"
                onClick={handleSyncCloneImages}
                disabled={syncingImages}
                className="h-7 text-xs gap-1.5 bg-slate-600 hover:bg-slate-500"
                title="Push this tour's current waypoint photos into every translation clone now — clones being edited and clones already submitted alike. Also runs automatically on every save of this tour; this button is for when you've just added a batch of photos and don't want to re-save to trigger it."
              >
                {syncingImages
                  ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  : <Images className="w-3.5 h-3.5" />}
                Push Images to Clones
              </Button>
            </div>
          )}
          {!isNarrator && form.id && onTogglePublish && (
            <div className="flex items-center gap-2 bg-slate-700/60 border border-slate-600 rounded-lg px-3 py-1.5">
              <span className={`text-xs font-medium ${form.approved === false ? 'text-red-300' : 'text-emerald-300'}`}>
                {form.approved === false ? 'Draft — not visible to customers' : 'Published'}
              </span>
              {form.approved === false ? (
                <Button
                  size="sm"
                  onClick={() => handleTogglePublish(true)}
                  disabled={togglingPublish}
                  className="h-7 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-700"
                  title="Publish — blocked until every audio-triggered waypoint has its final PCV audio applied (the “Final audio” button on each waypoint)."
                >
                  {togglingPublish
                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    : <Send className="w-3.5 h-3.5" />}
                  Publish
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    onClick={() => handleTogglePublish(true)}
                    disabled={togglingPublish}
                    className="h-7 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-700"
                    title="Republish — freezes the current content as a new customer-facing version. The old version is kept so you can roll back. Master edits and narrator corrections only reach customers through this."
                  >
                    {togglingPublish
                      ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      : <Send className="w-3.5 h-3.5" />}
                    Republish
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => handleTogglePublish(false)}
                    disabled={togglingPublish}
                    className="h-7 text-xs gap-1.5 bg-slate-600 hover:bg-slate-500"
                    title="Unpublish — hides this version from customers again. Already-downloaded offline copies are NOT removed instantly: they stop working the next time that phone opens the app with a connection (it cannot be forced while the phone is offline)."
                  >
                    {togglingPublish
                      ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      : <EyeOff className="w-3.5 h-3.5" />}
                    Unpublish
                  </Button>
                </>
              )}
            </div>
          )}
          {/* Per Enda's follow-up 47 report: found while auditing what narrators can
              still reach after the tab lockdown — this button had no `!isNarrator`
              check at all (every other backup/export control in this file does), so
              a narrator could click it. It also reads `form.segment_scripts`, which
              the new narrator read-whitelist (getWalksForBackend.ts, via
              narratorWalkFields.ts) no longer sends to a narrator's browser at all —
              left ungated, it would now just produce a broken/incomplete zip instead
              of the admin-only backup it's meant to be. */}
          {form.id && !isNarrator && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleDownloadBackup}
              disabled={downloadingBackup}
              title="Download every waypoint's and segment's current script (.docx) and audio clip as one zip, as a safety copy."
              className="bg-slate-800 border-slate-500 text-slate-200 hover:bg-slate-700 hover:text-white gap-2"
            >
              {downloadingBackup
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : <FileDown className="w-4 h-4" />}
              {downloadingBackup
                ? (backupProgress ? `Zipping ${backupProgress.done}/${backupProgress.total}…` : 'Zipping…')
                : 'Download all backups'}
            </Button>
          )}
        </div>
      </div>

      {/* Above the tabs, so it is on screen whichever tab is open. Narrators have it on their
          own translations, to listen only (Enda, 2026-12-29). */}
      {form.id && form.route_type === 'driving_audio_tour' && (
        <WholeTourAudio form={form} canDownload={canDownloadAudio} masterWaypoints={form.clone_of ? masterWalk?.waypoints || null : null} />
      )}

      {/* Tabs */}
      <div className="flex gap-1 bg-slate-800 rounded-xl p-1 mb-6">
        {tabs.map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`flex-1 text-sm font-medium px-3 py-2 rounded-lg transition-all ${
              activeTab === tab.id
                ? 'bg-amber-500 text-white'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tour-level actions that belong with the tour, under its tabs rather than floating
          above the editor (Enda, 2026-12-14). */}
      {underTabsActions && (
        <div className="flex flex-wrap items-center gap-2 mb-4">{underTabsActions}</div>
      )}

      {/* The English original's one remove/restore control — under the tabs, so it is on
          screen in every tab of a walk, walkabout or driveabout clone. */}
      {form.clone_of && isRtlLanguage(form.target_language) && <EnglishReferenceBar walkId={form.id} />}

      {/* Tab content */}
      <div className="bg-slate-800 rounded-xl p-6 border border-slate-700">
        {activeTab === 'details' && (
          <div className="space-y-5">

            {/* Cover Image — one image per tour, shown as the cover at the top of the
                customer's tour page (phone/tablet/PC), the same way VoiceMap presents
                its tours. Not translatable, so this stays on the admin General tab only;
                a narrator's clone inherits whatever the original tour has. Uploaded as
                a public file like waypoint photos — customers (and offline copies) fetch
                it by URL without signing in. */}
            <div>
              <Label className="text-slate-300 mb-1.5 block">Cover Image</Label>
              <div className="flex items-start gap-4">
                {form.image_url ? (
                  <div className="relative shrink-0">
                    <img src={form.image_url} alt="Tour cover" className="w-56 h-36 object-cover rounded-lg border border-slate-600" />
                    <button
                      type="button"
                      onClick={() => set('image_url', '')}
                      title="Remove cover image"
                      className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-slate-900/70 hover:bg-red-600 text-white flex items-center justify-center transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <div className="w-56 h-36 rounded-lg border border-dashed border-slate-600 bg-slate-800/50 flex items-center justify-center text-slate-500 text-xs text-center px-3">
                    No cover image yet
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-xs text-slate-500 mb-2">
                    Shown at the top of the tour page customers open, on phone, tablet and PC — the tour's cover photo. One image only; landscape photos work best.
                  </p>
                  <input
                    id="cover-image-input"
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    onChange={(e) => { handleCoverUpload(e.target.files && e.target.files[0]); e.target.value = ''; }}
                  />
                  <label
                    htmlFor="cover-image-input"
                    className="inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium bg-slate-700 hover:bg-slate-600 text-white cursor-pointer"
                  >
                    {coverUploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                    {coverUploading ? 'Uploading…' : (form.image_url ? 'Replace image' : 'Choose image')}
                  </label>
                </div>
              </div>
            </div>

            {/* Route Type, Code, and GPX import are all structural/admin-only — a narrator
                works inside a clone whose category and code are already set at cloning
                time, and re-importing a GPX would replace the route itself. Enforced here
                for the UI; the real boundary is saveWalkForBackend's field whitelist. */}
            {!isNarrator && (
            <>
            {/* Route Type — chosen first, since it decides Code/Name labels and the waypoint shape used on import */}
            <div>
              <Label className="text-slate-300 mb-1.5 block">Route Type *</Label>
              <Select
                value={form.tour_category || undefined}
                onValueChange={(v) => {
                  set('tour_category', v);
                  set('route_type', getRouteTypeForCategory(v));
                  // Default price follows the tour type: €12.50 for Walk/Hike, €24.99 for
                  // Walkabout and Driving Tour (both VAT included). Selecting/changing the
                  // type sets this default; the admin can still override the field below.
                  set('price_eur', defaultPriceForCategory(v));
                  // Safety Notes follows the type too, same idea as the price default: a
                  // Walk/Hike starts with the walk-specific list (Enda, 2026-12-11), the
                  // other types with the general shared one. Only ever replaces an
                  // UNTOUCHED default — text the admin has written is never overwritten.
                  const currentSafety = (form.safety_notes || '').trim();
                  if (!currentSafety || currentSafety === DEFAULT_SAFETY_NOTES.trim() || currentSafety === WALK_SAFETY_NOTES.trim()) {
                    set('safety_notes', v === 'WHT' ? WALK_SAFETY_NOTES : DEFAULT_SAFETY_NOTES);
                  }
                }}
              >
                <SelectTrigger className={`bg-slate-700 text-white ${!form.tour_category ? 'border-amber-500/70 focus-visible:ring-amber-500' : 'border-slate-600'}`}>
                  <SelectValue placeholder="Select route type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="WHT">Walk/Hike</SelectItem>
                  <SelectItem value="WBT">WalkAbout</SelectItem>
                  <SelectItem value="DDV">DriveAbout</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-slate-500 mt-1">
                Walk/Hike uses the existing walking-app workflow. WalkAbout and DriveAbout prepare GPX data for the Speech/Speed Route Checker.
              </p>
            </div>

            {/* Tour/Route Code — required next, since waypoint IDs and segment IDs are built from the code */}
            {!canImportGpx && (
              <div className="flex items-center gap-2 bg-amber-900/20 border border-amber-700/40 rounded-lg px-3 py-2">
                <span className="flex items-center justify-center w-5 h-5 rounded-full bg-amber-500 text-slate-900 text-xs font-bold shrink-0">1</span>
                <p className="text-amber-200 text-sm">Select a Route Type and enter a Code and Name below to unlock GPX/FIT import.</p>
              </div>
            )}
            <div>
              <Label className="text-slate-300 mb-1.5 block">{isDrivingAudioTour ? "Tour Code *" : "Route Code *"}</Label>
              <Input
                value={form.code}
                onChange={e => set('code', e.target.value)}
                placeholder={isDrivingAudioTour ? "e.g. BOR" : "e.g. CRE-007"}
                className={`bg-slate-700 text-white font-mono ${!form.code?.trim() ? 'border-amber-500/70 focus-visible:ring-amber-500' : 'border-slate-600'}`}
              />
              <p className="text-xs text-slate-500 mt-1">{isDrivingAudioTour ? "Three-letter tour code, e.g. BOR" : "Unique identifier shown to users"}</p>
            </div>

            {/* GPX Import */}
            <div className="flex items-center gap-3 bg-blue-900/20 border border-blue-700/40 rounded-xl px-4 py-3">
              <FileUp className="w-5 h-5 text-blue-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-blue-200 text-sm font-medium">Import from GPX or FIT</p>
                <p className="text-blue-400 text-xs">
                  {canImportGpx
                    ? 'Pre-fills start point, trail path, waypoints, distance & elevation. Select one file, or select both your Activity GPX and Waypoints GPX together (Ctrl/Cmd-click both) and they\'ll be combined automatically — no need to merge them yourself first.'
                    : `Select Route Type and fill in the ${isDrivingAudioTour ? 'Tour' : 'Route'} Code and Name above first — waypoint IDs and shape are built from these`}
                </p>
              </div>
              {gpxImportDone ? (
                <span className="flex items-center gap-1.5 text-green-400 text-sm font-medium shrink-0">
                  <CheckCircle2 className="w-4 h-4" /> Imported!
                </span>
              ) : (
                <>
                  <input ref={gpxInputRef} id="gpx-input" type="file" accept=".gpx,.fit,application/gpx+xml" multiple className="sr-only" disabled={!canImportGpx} onChange={(e) => { handleFileImport(e); }} />
                  <label
                    htmlFor={canImportGpx ? "gpx-input" : undefined}
                    className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors shrink-0 ${
                      canImportGpx
                        ? 'bg-blue-600 hover:bg-blue-700 text-white cursor-pointer'
                        : 'bg-slate-700 text-slate-500 cursor-not-allowed'
                    }`}
                  >
                     {(gpxImporting || elevFetching || routeFetching) ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                     {gpxImporting ? 'Reading…' : routeFetching ? 'Routing path…' : elevFetching ? 'Fetching elevation…' : 'Choose GPX / FIT'}
                   </label>

                  {form.waypoints?.length >= 2 && (
                    <button
                      type="button"
                      onClick={handleRetryRouting}
                      disabled={gpxImporting || elevFetching || routeFetching}
                      title="Regenerate the road-following path from the current waypoints — use this if road routing failed on import"
                      className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium bg-slate-700 hover:bg-slate-600 text-slate-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors shrink-0"
                    >
                      <RefreshCw className="w-4 h-4" /> Retry routing
                    </button>
                  )}

                  {/* Only offered once the tour exists, because it exists to protect work
                      already done on it (Enda's Meronas report). */}
                  {walk?.id && (
                    <>
                      <input id="gpx-line-input" type="file" accept=".gpx,application/gpx+xml" multiple className="sr-only" disabled={!canImportGpx} onChange={handleLineOnlyImport} />
                      <label
                        htmlFor={canImportGpx ? "gpx-line-input" : undefined}
                        title="Replace only the drawn route with a freshly recorded track — waypoints, narration, audio and photos all stay exactly as they are"
                        className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors shrink-0 ${
                          canImportGpx
                            ? 'bg-slate-700 hover:bg-slate-600 text-white cursor-pointer'
                            : 'bg-slate-700 text-slate-500 cursor-not-allowed'
                        }`}
                      >
                        <RefreshCw className="w-4 h-4" /> Replace line only
                      </label>
                    </>
                  )}
                </>
              )}
            </div>
            </>
            )}

            {/* Tour/Route Name — the translated title itself, so this one stays editable
                for a narrator too, unlike Code above it. A clone gets a one-click
                "Translate" starting point (follow-up 124) — see handleTranslateTitle above
                for why this box matters beyond just this field. */}
            <div>
              <Label className="text-slate-300 mb-1.5 block">{isDrivingAudioTour ? "Tour Name *" : "Route Name *"}</Label>
              <div className="flex items-center gap-2">
                <Input
                  value={form.name}
                  onChange={e => set('name', e.target.value)}
                  placeholder={isDrivingAudioTour ? "e.g. Battle of the Rivers" : "e.g. Balos Lagoon Trail"}
                  className={`bg-slate-700 text-white flex-1 ${!form.name?.trim() ? 'border-amber-500/70 focus-visible:ring-amber-500' : 'border-slate-600'}`}
                />
                {form.clone_of && form.target_language && (
                  <Button
                    type="button" size="sm" variant="outline"
                    onClick={handleTranslateTitle}
                    disabled={translatingTitle}
                    title={`Translate the original tour's title into ${form.target_language} and fill this box with it.`}
                    className="bg-blue-700/30 hover:bg-blue-700/50 border-blue-600/50 text-amber-400 hover:text-amber-300 shrink-0 gap-1.5"
                  >
                    {translatingTitle ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Languages className="w-3.5 h-3.5" />}
                    Translate
                  </Button>
                )}
              </div>
              {titleTranslateError && <p className="text-xs text-red-400 mt-1.5">{titleTranslateError}</p>}
            </div>

            {isDrivingAudioTour && (
              <div className="bg-purple-900/20 border border-purple-700/40 rounded-xl px-4 py-3">
                <p className="text-purple-200 text-sm font-medium">{form.tour_category === 'WBT' ? 'WalkAbout Tour mode' : 'Driving Audio Tour mode'}</p>
                <p className="text-purple-300 text-xs mt-1">
                  Use the Waypoints tab to define Primary-Start, Primary-Stop, Secondary points, segment IDs, titles, colours and average segment speeds once the waypoint editor has been updated for driving-tour fields.
                </p>
              </div>
            )}

            <div>
              <Label className="text-slate-300 mb-1.5 block">Description *</Label>
              <AutoGrowTextarea
                value={form.description}
                onChange={e => set('description', e.target.value)}
                placeholder="Describe the route, experience, highlights, and what to expect..."
                rows={5}
                className={`bg-slate-700 text-white ${!form.description?.trim() ? 'border-amber-500/70 focus-visible:ring-amber-500' : 'border-slate-600'}`}
              />
            </div>

            {/* Per Enda (follow-up 244): admin-only curation, like Region/Difficulty — not
                shown to narrators. A tour can point at other tours (e.g. WAR pointing at a
                future Fortezza tour). The customer only ever sees a related tour once THAT
                tour is itself published — an unpublished or unknown code is silently skipped,
                never shown as "coming soon", since a tour can take 6-7 months to go from idea
                to published. This box just tells the admin, as they type, whether each code
                resolves to a real tour yet and what its publish status is. */}
            {!isNarrator && (
              <div>
                <Label className="text-slate-300 mb-1.5 block">
                  Related tours
                  <span className="ml-2 text-xs text-slate-500 font-normal">Comma-separated tour codes, e.g. "FTZ, RAR"</span>
                </Label>
                <Input
                  value={form.related_tour_codes || ''}
                  onChange={e => set('related_tour_codes', e.target.value)}
                  placeholder="e.g. FTZ, RAR"
                  className="bg-slate-700 border-slate-600 text-white"
                />
                {(() => {
                  const codes = (form.related_tour_codes || '').split(',').map(c => c.trim()).filter(Boolean);
                  if (codes.length === 0) return null;
                  return (
                    <ul className="mt-2 space-y-1">
                      {codes.map(code => {
                        const match = allWalks.find(w => w.code === code);
                        return (
                          <li key={code} className="text-xs flex items-center gap-1.5">
                            <span className="font-mono text-slate-400">{code}</span>
                            {!match ? (
                              <span className="text-red-400">— no tour with this code yet</span>
                            ) : match.approved === false ? (
                              <span className="text-amber-400">— "{match.name}" (not published yet — won't show to customers until it is)</span>
                            ) : (
                              <span className="text-emerald-400">— "{match.name}" (published — will show to customers)</span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  );
                })()}
              </div>
            )}

            {/* Per Enda: this used to only show for a Walk/Hike (isDrivingAudioTour false) —
                a WalkAbout or a real Driving Tour had no Safety Notes field at all anywhere in
                this editor, so a customer opening one of those always saw the generic default
                safety text (WalkDetail.jsx's `walk.safety_notes || t('detail.defaultSafetyNotes')`)
                with no way for an admin/narrator to write a tour-specific one. Now shown — and
                required — for every tour category, since every tour type sends someone out with
                the same "Before You Set Off" box on the customer side. */}
            <div>
              <Label className="text-slate-300 mb-1.5 block">
                ⚠️ Safety Notes *
                <span className="ml-2 text-xs text-slate-500 font-normal">Shown to customers as "Before You Set Off"</span>
              </Label>
              <AutoGrowTextarea
                value={form.safety_notes || ''}
                onChange={e => set('safety_notes', e.target.value)}
                placeholder={`e.g. This route passes through unmarked terrain and maquis. You must download the GPX file and load it into a navigation app before departure.\n\nEssential equipment: sun hat, sturdy walking shoes or boots, walking poles, and a minimum of 2 litres of water per person. Mobile signal is unreliable on this route.\n\nNote: Under Greek law, the cost of any search and rescue operation is charged to the individual. Do not attempt this walk unprepared.`}
                rows={6}
                className={`bg-slate-700 text-white text-sm ${!form.safety_notes?.trim() ? 'border-amber-500/70 focus-visible:ring-amber-500' : 'border-slate-600'}`}
              />
            </div>

            {/* Region/Province and Difficulty are structural/factual — shouldn't change
                between language versions of the same tour, so admin-only. */}
            {!isNarrator && (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-slate-300 mb-1.5 block">{isDrivingAudioTour ? 'Province' : 'Region'}</Label>
                <Select value={form.region} onValueChange={v => set('region', v)}>
                  <SelectTrigger className="bg-slate-700 border-slate-600 text-white">
                    <SelectValue placeholder="Select region" />
                  </SelectTrigger>
                  <SelectContent>
                    {['Chania', 'Rethymno', 'Heraklion', 'Lasithi'].map(r => (
                      <SelectItem key={r} value={r}>{r}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {!isDrivingAudioTour && (
              <div>
                <Label className="text-slate-300 mb-1.5 block">Difficulty</Label>
                <Select value={form.difficulty} onValueChange={v => set('difficulty', v)}>
                  <SelectTrigger className="bg-slate-700 border-slate-600 text-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {['easy', 'moderate', 'challenging', 'difficult'].map(d => (
                      <SelectItem key={d} value={d} className="capitalize">{d}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              )}
            </div>
            )}

            {/* Per Enda/Anoushka (follow-up 145): Main Interests opened up for WalkAbouts
                (WBT) — Driving Tours (DDV) stayed excluded at that time.
                Follow-up (2026-09-14): Buggy-Friendly widened to WalkAbouts too, same
                reasoning — Driving Tours still excluded (you're not pushing a buggy from
                a car). Free sample stays Walks/Hikes only (see its own `!isDrivingAudioTour`
                check further below) — not asked to widen.
                Per Enda (2026-09-18, "interest icons"): now that every interest has an
                icon, Main Interests opens up to Driving Tours too (e.g. Battle of the
                Rivers) — no tour type is excluded from it any more. Free sample and
                Buggy-Friendly's old field stay exactly as they were above (unaffected —
                Free sample keeps its own separate check; Buggy-Friendly has no UI of its
                own left to gate, see the comment further below). */}
            {!isNarrator && (
            <>
            {true && (
            <>
            {/* Walk access — pricing/publishing configuration, admin-only */}
            <div className="grid grid-cols-2 gap-4">
              {!isDrivingAudioTour && (
              <div>
                <Label className="text-slate-300 mb-1.5 block">Free sample</Label>
                <div className="flex items-center gap-3 h-9 bg-slate-700 border border-slate-600 rounded-md px-3">
                  <button
                    type="button"
                    onClick={() => set('is_sample_walk', !form.is_sample_walk)}
                    className={`w-10 h-5 rounded-full transition-colors relative ${form.is_sample_walk ? 'bg-amber-500' : 'bg-slate-500'}`}
                  >
                    <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${form.is_sample_walk ? 'translate-x-5' : 'translate-x-0.5'}`} />
                  </button>
                  <span className="text-slate-300 text-sm">{form.is_sample_walk ? 'Yes' : 'No'}</span>
                </div>
              </div>
              )}
              {/* Per Enda/Anoushka (follow-up 144): a young parent needs to know a route
                  works with an ordinary buggy — no off-road/4x4-style buggy required —
                  before they set off, not find out halfway up a rocky path. Widened to
                  WalkAbouts 2026-09-14 — see the comment above this block.
                  Per Enda's later "interest icons" request: this dedicated toggle is gone
                  — Buggy-Friendly is now just another tag in the Main Interests picker
                  below, same as Route of Faith already was. The underlying
                  `buggy_friendly` field on Walk is left alone (still read for backward
                  compatibility, see isBuggyFriendly() in interestIcons.js) — this admin
                  screen simply no longer writes to it directly; toggleInterest below
                  does, via main_interest, whenever "Buggy Friendly" is picked. */}
            </div>
            </>
            )}

            {/* Whole-tour display switches — "Manual only" (WalkAbouts whose GPS is
                unreliable) and "Show route line to customers". Both moved into
                TourDisplayToggles.jsx, unchanged, to keep this file within the
                platform's line limit. */}
            <TourDisplayToggles form={form} set={set} />

            {/* Main Interests — tour categorisation/discovery metadata, admin-only. Walks
                and Hikes gets the full picker; WalkAbouts gets the same picker (per
                Enda's follow-up 145 "Route of Faith" request) so a theme like Routes of
                Faith can be tagged and then found by customers.
                Per Enda's "interest icons" request: this is now a proper dropdown
                (Popover, not a plain button grid) so several tags can be ticked in one
                pass without the list closing between clicks — and Buggy Friendly lives
                here too now, no longer its own separate toggle elsewhere on this tab.
                The 3-tag cap is gone (see toggleInterest above) since the list has grown
                past the point where only 3 tags could describe a tour fairly. */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <Label className="text-slate-300">Main Interests</Label>
                <button
                  type="button"
                  onClick={() => setEditingInterests(v => !v)}
                  className="flex items-center gap-1 text-xs text-slate-400 hover:text-amber-400 transition-colors"
                >
                  <Pencil className="w-3 h-3" />
                  {editingInterests ? 'Done editing list' : 'Edit list'}
                </button>
              </div>

              {/* Selected tags */}
              {selectedInterests.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {selectedInterests.map(i => (
                    <span key={i} className="flex items-center gap-1 bg-amber-500/20 text-amber-300 border border-amber-500/40 rounded-full px-2.5 py-0.5 text-xs font-medium">
                      {INTEREST_ICON_MAP[i] && <InterestIcon src={INTEREST_ICON_MAP[i]} alt="" size={16} />}
                      {i}
                      <button type="button" onClick={() => toggleInterest(i)} className="hover:text-white">
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {!editingInterests ? (
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm border bg-slate-700 border-slate-600 text-slate-300 hover:border-amber-500/50 hover:text-white transition-colors"
                    >
                      <span>
                        {selectedInterests.length === 0
                          ? 'Select interests…'
                          : `${selectedInterests.length} interest${selectedInterests.length === 1 ? '' : 's'} selected`}
                      </span>
                      <ChevronDown className="w-4 h-4 opacity-60" />
                    </button>
                  </PopoverTrigger>
                  {/* Per Enda: "pick these from a drop down list, multiple picks in one
                      pass" — this Popover stays open across clicks (unlike a native
                      <select>, which closes after every choice), so ticking several
                      interests in a row is one continuous action, not one open/close per
                      tag. */}
                  <PopoverContent className="w-64 max-h-80 overflow-y-auto bg-slate-800 border-slate-600 p-2">
                    <div className="space-y-1">
                      {interests.map(i => {
                        const selected = selectedInterests.includes(i);
                        return (
                          // A plain clickable row, not a <label> — Checkbox here is a
                          // Radix button, not a real <input>, so a <label>'s native
                          // click-forwarding wouldn't do anything useful. The click
                          // handler lives on this outer div only (not on Checkbox too)
                          // so clicking the little box itself doesn't fire the toggle
                          // twice (once from Checkbox, once from the row it bubbles up
                          // to) and silently cancel itself back out.
                          <div
                            key={i}
                            role="button"
                            tabIndex={0}
                            onClick={() => toggleInterest(i)}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleInterest(i); } }}
                            className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-slate-700 cursor-pointer text-sm text-slate-200"
                          >
                            <Checkbox checked={selected} className="pointer-events-none" />
                            {INTEREST_ICON_MAP[i] && <InterestIcon src={INTEREST_ICON_MAP[i]} alt="" size={20} />}
                            <span>{i}</span>
                          </div>
                        );
                      })}
                    </div>
                  </PopoverContent>
                </Popover>
              ) : (
                <div className="bg-slate-700 border border-slate-600 rounded-lg p-3 space-y-2">
                  {interests.map((interest, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-2">
                      <span className="text-white text-sm">{interest}</span>
                      <button
                        type="button"
                        onClick={() => {
                          const updated = interests.filter((_, i) => i !== idx);
                          setInterests(updated);
                          if (selectedInterests.includes(interest)) toggleInterest(interest);
                        }}
                        className="text-slate-500 hover:text-red-400 transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  <div className="flex gap-2 pt-1 border-t border-slate-600">
                    <Input
                      value={newInterest}
                      onChange={e => setNewInterest(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && newInterest.trim()) {
                          setInterests(prev => [...prev, newInterest.trim()]);
                          setNewInterest('');
                        }
                      }}
                      placeholder="Add new interest..."
                      className="bg-slate-600 border-slate-500 text-white h-8 text-sm"
                    />
                    <Button
                      type="button" size="sm"
                      onClick={() => {
                        if (newInterest.trim()) {
                          setInterests(prev => [...prev, newInterest.trim()]);
                          setNewInterest('');
                        }
                      }}
                      className="bg-amber-500 hover:bg-amber-600 h-8 px-3"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </div>

            </>
            )}

            {!isDrivingAudioTour && !isNarrator && (
            <div className="grid grid-cols-3 gap-4">
              <div>
                <Label className="text-slate-300 mb-1.5 block">Approx. Distance (km)</Label>
                <Input type="number" value={form.distance_km} onChange={e => set('distance_km', e.target.value)}
                  placeholder="e.g. 12.5" className="bg-slate-700 border-slate-600 text-white" />
              </div>
              <div>
                <Label className="text-slate-300 mb-1.5 block">Duration (hours)</Label>
                <Input type="number" value={form.duration_hours} onChange={e => set('duration_hours', e.target.value)}
                  placeholder="e.g. 5" className="bg-slate-700 border-slate-600 text-white" />
              </div>
              <div>
                <Label className="text-slate-300 mb-1.5 block">Elevation Gain (m)</Label>
                <Input type="number" value={form.elevation_gain_m} onChange={e => set('elevation_gain_m', e.target.value)}
                  placeholder="e.g. 450" className="bg-slate-700 border-slate-600 text-white" />
              </div>
            </div>

            )}

            {/* Driving speed — Admin-set only, everywhere. Never editable by a Narrator,
                here or anywhere else (see TourSimulator.jsx, which now only ever displays
                whatever speed was set here, read-only). */}
            {isDrivingAudioTour && !isNarrator && (
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-slate-300 mb-1.5 block">Default Average Driving Speed (km/h)</Label>
                  <Input
                    type="number"
                    value={form.default_driving_speed_kmh || ''}
                    onChange={e => set('default_driving_speed_kmh', e.target.value)}
                    placeholder="e.g. 45"
                    className="bg-slate-700 border-slate-600 text-white"
                  />
                  <p className="text-xs text-slate-500 mt-1">Used as the segment speed until a Primary-Start waypoint sets its own in the Waypoints tab — see Average Segment Speed there.</p>
                </div>
              </div>
            )}

            {!isNarrator && (
            <div className="border-t border-slate-700 pt-5">
              <Label className="text-slate-300 mb-3 block font-semibold">Starting Point (GPS)</Label>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-slate-400 text-xs mb-1.5 block">Latitude *</Label>
                  <Input type="number" step="0.000001" value={form.start_lat}
                    onChange={e => set('start_lat', e.target.value)}
                    placeholder="e.g. 35.2019"
                    className="bg-slate-700 border-slate-600 text-white font-mono" />
                </div>
                <div>
                  <Label className="text-slate-400 text-xs mb-1.5 block">Longitude *</Label>
                  <Input type="number" step="0.000001" value={form.start_lng}
                    onChange={e => set('start_lng', e.target.value)}
                    placeholder="e.g. 23.7619"
                    className="bg-slate-700 border-slate-600 text-white font-mono" />
                </div>
              </div>
              <p className="text-xs text-slate-500 mt-2">
                💡 Tip: Right-click any location on Google Maps and click the coordinates to copy them.
              </p>
            </div>
            )}

            {/* Pricing & Purchase moved into its own component (TourPricingPanel.jsx) to keep
                this file within the platform's line limit — same fields, same behaviour. */}
            {!isNarrator && <TourPricingPanel form={form} set={set} walk={walk} />}

            <SaveButton onSave={triggerSave} saving={saving} canSave={canSave} />
          </div>
        )}

        {activeTab === 'general' && (
          <div className="space-y-5">
            {/* The narrator's condensed General tab (see the `tabs` array above for the
                why): only customer-facing text a narrator translates — Tour Title,
                About this walk, Before You Set Off, and (a driving tour only) the four
                Spoken System Messages, once per tour rather than appearing under every
                location in Narration & Simulate, where they read as if they needed
                filling in per stop. The real save boundary stays the narrator write
                whitelist in narratorWalkFields.ts — everything else on the admin
                General tab (Route Type, Code, pricing, Region, interests…) never
                reaches a narrator's browser at all. */}
            {tourTitleEditor}
            {tourDescriptionEditor}
            {tourSafetyNotesEditor}
            {isDrivingAudioTour && (tourAudioLock
              ? <AudioLockedNotice message={tourAudioLock} title="Polish the tour texts first" />
              : <SystemMessagesPanel form={form} set={set} masterWalk={masterWalk} />)}
            <SaveButton onSave={triggerSave} saving={saving} canSave={canSave} />
          </div>
        )}

        {activeTab === 'trail' && (
          <div className="space-y-4">
            <div className="bg-slate-800/50 rounded-xl p-4 border border-slate-700">
              <h3 className="text-white font-semibold mb-1">Draw the route on the map</h3>
              <p className="text-slate-400 text-sm mb-3">
                Click the trail on the map to trace the real path, drag points to fix them, or use
                <span className="text-slate-300 font-medium"> From waypoints</span> to connect your Garmin Explore points with straight segments as a starting skeleton.
              </p>
              <TrailPathMapEditor
                trailPath={form.trail_path}
                onChange={path => set('trail_path', path)}
                trailBreaks={form.trail_breaks || []}
                onBreaksChange={breaks => set('trail_breaks', breaks)}
                waypoints={form.waypoints || []}
                initialMode={form.tour_category === 'DDV' ? 'cut' : 'add'}
              />
            </div>

            <SaveButton onSave={triggerSave} saving={saving} canSave={canSave} />

            <TrailPathEditor
              trailPath={form.trail_path}
              onChange={path => set('trail_path', path)}
              trailBreaks={form.trail_breaks || []}
              onBreaksChange={breaks => set('trail_breaks', breaks)}
              userRole={userRole}
            />
          </div>
        )}

        {activeTab === 'waypoints' && (
          <div className="space-y-4">
            {claudePolishBox}
            {/* In a clone the list of stops scrolls on its own (Enda, 2026-12-16), so the
                Claude polish box above stays in view, open or closed, while scrolling
                through a segment's stops. The master editor is left as it was (its stops
                are dragged into order, which a separate scroll box would get in the way of). */}
            <div className={form.clone_of ? 'max-h-[75vh] overflow-y-auto pr-1 rounded-lg' : ''}>
            {form.clone_of && !isDrivingAudioTour ? (
              <WalkingCloneWaypointEditor walk={form} onChange={wps => set('waypoints', wps)} onAutoSave={requestAutoSave} masterWaypoints={masterWalk?.waypoints || null} polishStops={polishRow?.stops || []} onStopReviewed={setStopReviewed} onPolishStop={polishStop} guideTour={!!form.guide_tour} canEditVideo={!isNarrator} />
            ) : (
              // Per Enda (2026-11-23): a Walk/Hike now uses the SAME Waypoints editor as a
              // WalkAbout and a DriveAbout — waypoint role, segment number, location code,
              // location title, speed, photos. The only differences are that a walk has no
              // audio (audioEnabled={false} hides the narration/TTS and audio-trigger
              // fields) and no simulator (onOpenSimulator left undefined below).
              <DrivingTourWaypointEditor
                canDownloadAudio={canDownloadAudio}
                waypoints={form.waypoints}
                // A new list, or a function that changes the latest one.
                onChange={wps => (typeof wps === 'function'
                  ? setWaypoints(wps)
                  : set('waypoints', wps))}
                onTrailPathChange={path => set('trail_path', path)}
                trailPath={form.trail_path}
                tourCode={form.code}
                tourCategory={form.tour_category}
                defaultDrivingSpeedKmh={form.default_driving_speed_kmh}
                onSave={triggerSave}
                saving={saving}
                onAutoSave={requestAutoSave}
                userRole={userRole}
                focusWaypointIndex={focusWaypointIndex}
                targetLanguage={form.target_language || ''}
                walkId={form.id}
                importFiles={form.import_files || []}
                onImportFilesChange={files => set('import_files', files)}
                audioEnabled={isDrivingAudioTour}
                audioLocked={audioLocked}
                onFinalAudioImport={(uid, index, url) => changeFinalAudio(uid, index, wp => importFinalAudio(wp, url))}
                onFinalAudioUndo={(uid, index) => changeFinalAudio(uid, index, undoFinalAudio)}
                isLive={form.approved === true}
                // Master's own waypoints: an RTL clone shows each stop's English original
                // beside the translation box — see WaypointEnglishReference.
                masterWaypoints={masterWalk?.waypoints || null}
                polishStops={polishRow?.stops || []}
                onStopReviewed={setStopReviewed}
                onPolishStop={polishStop}
                // Clone (WalkAbout/DriveAbout): photos locked, captions editable.
                isClone={!!form.clone_of} guideTour={!!form.guide_tour}
                onOpenSimulator={isDrivingAudioTour ? (rawIndex) => {
                  setSimulatorJumpIndex(rawIndex);
                  setActiveTab('narrate');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                } : undefined}
              />
            )}
            </div>
            {/* Walk/Hike only: the GPX backup export that used to sit inside the old
                walk-only waypoint editor — kept here so it isn't lost with that editor. */}
            {!isDrivingAudioTour && !isNarrator && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleSaveAndDownloadGpx}
                disabled={downloadingGpx || saving}
                title="Save the route, then download it as a GPX backup file"
                className="bg-slate-800 border-slate-500 text-slate-200 hover:bg-slate-700 hover:text-white gap-2"
              >
                {downloadingGpx ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
                Save &amp; Download GPX
              </Button>
            )}
            <SaveButton onSave={triggerSave} saving={saving} canSave={canSave} />
          </div>
        )}

        {stopPolishDialog}
        {activeTab === 'polish' && form.clone_of && (
          <PolishReviewPanel
            walk={form}
            set={set}
            masterWalk={masterWalk}
            polishRow={polishRow}
            polishProgress={polishProgress}
            onRefresh={refreshPolish}
            onTextsChanged={onTextsChanged}
            onApplyTextChanges={applyServerTextChanges}
            isAdmin={!isNarrator}
            disabled={!!form.finished}
            hasUnsavedChanges={dirty}
          />
        )}

        {activeTab === 'preview' && (
          <div className="space-y-4">
            {/* The Description/Safety Notes translate boxes used to live here — moved
                to the narrator's General tab (see activeTab === 'general' above), so all
                of a tour's translatable non-location text sits in one place. */}
            {/* The Preview tab shows the REAL customer tour page (WalkDetail) — header
                band, cover image, stats, map, description, safety notes, waypoints —
                rendered from the CURRENT draft (unsaved edits included), not just the
                map as before. An admin/narrator can only judge the presentation by
                seeing the whole page exactly as a customer does. accessible is forced
                true (paywall never shows to staff) and Close is a no-op: this page has
                nowhere to "go back" to — the editor tab itself is the way out. */}
            <div className="h-[80vh] min-h-[560px] rounded-xl overflow-hidden border border-slate-600 bg-white">
              <WalkDetail
                walk={{
                  ...form,
                  // Same coordinate fallback the old map-only preview used: fall back to
                  // the first waypoint when the tour has no explicit start point yet.
                  start_lat: Number(form.start_lat || (form.waypoints || [])[0]?.lat),
                  start_lng: Number(form.start_lng || (form.waypoints || [])[0]?.lng),
                }}
                accessible={true}
                previewMode={true}
                onClose={() => {}}
              />
            </div>
            {/* Backup export is an Admin-only action — narrators can view/test the
                preview and simulator, but never generate a GPX/KML backup file. This
                tab itself has no narrator restriction (unlike the Route Path tab,
                which is hidden from the tab bar entirely), so the gate has to live
                right here at the panel itself. */}
            {isDrivingAudioTour && !isNarrator && <DrivingTourExportPanel form={form} />}
          </div>
        )}

        {activeTab === 'narrate' && isDrivingAudioTour && (
          // Per Enda: this is the actual working screen for translating/narrating a
          // driving tour — full width, nothing else competing for space. The map and
          // the script/break-tag editor sit side by side inside TourSimulator itself.
          // onSave/saving are passed through here (follow-up 39) because this screen
          // used to have no save mechanism at all — every edit made here only ever
          // lived in this browser tab until you happened to switch to a different tab
          // that had its own Save Route button.
          <div className="space-y-4">
          {claudePolishBox}
          <TourSimulator canDownloadAudio={canDownloadAudio} onPolishStop={polishStop} polishProgress={polishProgress} audioLocked={audioLocked} jumpRequestIndex={simulatorJumpIndex} onJumpRequestHandled={() => setSimulatorJumpIndex(null)} form={form} onWaypointUpdate={(index, fieldOrFields, value) => {
            // Per Enda's follow-up 53 report: this now also accepts an object of
            // several field:value pairs applied together in one rebuild, so
            // TourSimulator's onAudioChange (which used to make three separate calls
            // in a row) can set them all atomically instead. The old (index, field,
            // value) form still works unchanged for every other caller (the map's
            // bearing/trigger-radius drag handlers, WaypointPaceEditor's Save).
            //
            // Per Enda's follow-up 64 report (dragging the map's bearing arrow, then
            // the radius handle, made "Jump to location…" disappear entirely — i.e.
            // waypoint_done silently reverted on an already-finished waypoint): this
            // used to read `form.waypoints` directly here, from this closure — a
            // snapshot of whatever `form` was on the render that created this exact
            // function. Two calls to this handler close enough together that React
            // hadn't yet re-rendered (and so refreshed this closure) in between —
            // one map drag right after another, or a drag landing while
            // WaypointPaceEditor's own async Save (a real network upload, not
            // instant) was still in flight — each rebuilt the FULL waypoints array
            // from that same stale snapshot, so whichever call's setForm landed last
            // simply overwrote the array with a version that never saw the other
            // call's change at all, silently reverting it. Same underlying cause as
            // follow-up 53 (a rebuild working from a stale snapshot instead of the
            // real latest state) — that fix combined multiple fields into one call,
            // which doesn't help here since the two racing calls are genuinely
            // separate, independent actions, not fields from the same action. Fixed
            // properly this time: the whole rebuild now happens inside setForm's own
            // updater function, off `prev` — React guarantees updater functions
            // always run against the true latest state, in the order they were
            // queued, even when several are queued before a render happens, so no
            // call can ever silently overwrite another's change again, no matter how
            // close together they fire.
            const fields = (fieldOrFields && typeof fieldOrFields === 'object')
              ? fieldOrFields
              : { [fieldOrFields]: value };
            setForm(prev => ({
              ...prev,
              waypoints: prev.waypoints.map((wp, i) => (i === index ? applyWaypointFields(wp, fields) : wp)),
            }));
            editVersionRef.current += 1;
            setDirty(true);
          }} targetLanguage={form.target_language || ''} onSave={triggerSave} saving={saving} onAutoSave={requestAutoSave} isNarrator={isNarrator} onDepositoryEntry={(entry) => setForm(prev => ({ ...prev, import_files: [...(prev.import_files || []).filter(f => f.segment_id !== entry.segment_id), entry] }))} allWalks={allWalks} />
          </div>
        )}

      </div>
    </div>
  );
}