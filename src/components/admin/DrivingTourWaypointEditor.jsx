import { polishStopKey } from '@/lib/polishApi';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { getNarratorAuthPayload } from '@/lib/useNarratorApiKeys';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Plus, Trash2, ChevronDown, ChevronUp, Info, Loader2,
  Upload, FileCheck, Save, Flag, Square, Circle, GripVertical, Compass,
  ImagePlus, X, Lock, CheckCircle2, AudioLines,
} from 'lucide-react';
import { DragDropContext, Droppable, Draggable } from '@hello-pangea/dnd';
import { getRoleColour, getRoleLabel, buildSegmentId, uniqueWaypointSegmentId, generateWaypointUid, waypointDepositoryKey } from '@/lib/routeExport';
import { compressImage, MAX_WAYPOINT_IMAGES, getWaypointImages, addWaypointImage, removeWaypointImage, setWaypointCaption, moveWaypointImage } from '@/lib/waypointImages';
import WaypointPhotoGrid from './WaypointPhotoGrid';
import WaypointVideoField from './WaypointVideoField';
import AutoGrowTextarea from './AutoGrowTextarea';
import WaypointEnglishReference from './WaypointEnglishReference';
import StopPolishReview from '@/components/admin/StopPolishReview';
import WaypointCaptionEditor from './WaypointCaptionEditor';
import { base44 } from '@/api/base44Client';
import AudioTriggerFields from './AudioTriggerFields';
import NarrationTtsEditor from './NarrationTtsEditor';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import FinalAudioPanel from './FinalAudioPanel';
import WaypointPlayButton, { useWaypointPlayer } from './WaypointPlayButton';
import { applyWaypointFields, finalAudioProgress } from '@/lib/finalAudio';
import { downloadScriptAsOdt, buildScriptOdtBlob } from '@/lib/odtExporter';
import { blobToBase64 } from '@/lib/audioCombiner';
import { toast } from '@/components/ui/use-toast';

// Per Enda: once he marks a waypoint's narration text/breaks as finished, its script
// should auto-export as a .odt file — this becomes the master file he hands to
// Narrators via Narrator Scripts & TTS -> Translate Script, instead of him separately
// maintaining a matching .odt file by hand. Naming mirrors how Enda already names his
// own master .odt files: location code + this waypoint's letter position within that
// location (BOR1, BOR1a, BOR1b, ...), its role, and its title, so the file is
// identifiable without opening it.
function sanitizeFilenamePart(str) {
  return (str || '').replace(/[\\/:*?"<>|]/g, '-').trim();
}

function letterForIndexInGroup(index, segGroup) {
  if (!segGroup) return '';
  const pos = index - segGroup.startIndex;
  if (pos < 0) return '';
  if (pos < 26) return String.fromCharCode(97 + pos); // a, b, c, ...
  return `-${pos + 1}`; // extremely long location group — fall back to a number
}

function buildNarrationExportFilename(wp, segGroup, index) {
  const locationLabel = wp.segment_id || (wp.segment_number ? `Segment ${wp.segment_number}` : `Waypoint ${index + 1}`);
  const letter = letterForIndexInGroup(index, segGroup);
  const roleLabel = getRoleLabel(wp.waypoint_role);
  const parts = [`${locationLabel}${letter}`, roleLabel, wp.segment_title]
    .filter(Boolean)
    .map(sanitizeFilenamePart);
  return `${parts.join(' - ')}.odt`;
}

// Per Enda: sending narrators their master .odt files was 12-13 manual emails per tour,
// with real risk of someone working from a stale local copy. This pushes the SAME .odt
// this component already auto-exports on "Mark Waypoint as Done" (see the Button below)
// into the shared depository too — a narrator's clone then pulls it automatically (see
// TranslationPanel.jsx's depository fetch) with no manual file-hunting on either side.
// Deliberately best-effort and silent on success: it rides along on an action the admin
// is already taking, so it should never make that action feel slower or riskier. Only a
// genuine failure surfaces (a toast, not a blocking error) — Mark Waypoint as Done itself
// must never be held up or rolled back by this.
// Returns the saved { segment_id, file_url, filename, uploaded_at } entry on success, or
// null (after showing a toast) on failure — the caller merges it into its own local
// `importFiles` copy so the "already in the depository" status updates immediately,
// without waiting for a full tour reload.
export async function uploadToImportDepository(walkId, segmentId, script, filename, { fromSimulator = false, label = segmentId } = {}) {
  if (!walkId || !segmentId || !script || !script.trim()) return null;
  try {
    const blob = buildScriptOdtBlob(script);
    const fileBase64 = await blobToBase64(blob);
    const res = await base44.functions.invoke('manageTourImportFiles', {
      action: 'upload',
      walkId,
      segment_id: segmentId,
      fileBase64,
      filename,
      mimeType: 'application/vnd.oasis.opendocument.text',
      ...getNarratorAuthPayload(),
    });
    if (res?.data?.error) throw new Error(res.data.error);
    return res.data.file;
  } catch (err) {
    toast({
      variant: 'destructive',
      title: 'Could not add to the shared depository',
      description: fromSimulator
        ? `The edited script for ${label} was NOT sent to the depository, so narrators would still get the old one — ${err?.message || 'please try again from the Waypoints tab (Replace button).'}`
        : `${label}'s file downloaded to your computer as usual, but narrators won't see it automatically yet — ${err?.message || 'please try again from this waypoint.'}`,
    });
    return null;
  }
}

// Per Enda's report (2026-09-06): a waypoint's depository file is correctly REPLACED
// (never duplicated) when the SAME waypoint is marked Done a second time — the backend
// upserts by that waypoint's own key (see manageTourImportFiles's own comment). But two
// other things could leave an old file behind with nothing ever cleaning it up:
//   1. Deleting a waypoint that was already marked Done — removeWaypoint below never
//      told the depository, so the file just sat there forever.
//   2. Reordering waypoints, or inserting a new one earlier at the same location,
//      between two "mark Done" cycles on the same waypoint — its key is partly its
//      position among others at that location (see uniqueWaypointSegmentId), so a
//      shifted position makes the next save look like a brand-new file rather than a
//      replacement, orphaning the old one under its old key.
// Rather than trying to catch every individual cause, this runs after every successful
// Save Route and simply compares the depository's entries against the CURRENT
// waypoints' own keys — anything in the depository that no longer matches a real
// waypoint gets removed, whatever caused the mismatch. Best-effort and silent on
// success, same spirit as uploadToImportDepository above: a cleanup step should never
// make Save Route feel slower or riskier. If a removal call itself fails, that one
// entry is just left in place to be retried on the next save, rather than lost from
// the local list and never tried again.
async function pruneImportDepository(walkId, waypoints, importFiles, onImportFilesChange) {
  if (!walkId || !Array.isArray(importFiles) || importFiles.length === 0) return;
  const validKeys = new Set(
    (waypoints || []).map((_, i) => waypointDepositoryKey(waypoints, i)).filter(Boolean)
  );
  const stale = importFiles.filter((f) => !validKeys.has(f?.segment_id));
  if (stale.length === 0) return;
  const survivors = importFiles.filter((f) => validKeys.has(f?.segment_id));
  for (const entry of stale) {
    try {
      const res = await base44.functions.invoke('manageTourImportFiles', {
        action: 'remove',
        walkId,
        segment_id: entry.segment_id,
        ...getNarratorAuthPayload(),
      });
      if (res?.data?.error) throw new Error(res.data.error);
    } catch {
      // Leave it in the list so it's retried on the next Save Route instead of
      // silently forgotten.
      survivors.push(entry);
    }
  }
  onImportFilesChange?.(survivors);
}

const ROLES = [
  { value: 'primary_start', label: 'Primary-Start', icon: Flag },
  { value: 'primary_stop', label: 'Primary-Stop', icon: Square },
  { value: 'secondary', label: 'Secondary', icon: Circle },
];

// Module-level, so avg_segment_speed_kmh/trigger_radius_m below are just generic
// placeholders — every actual use of EMPTY_WP overrides both with the tour-aware
// defaultSpeed/defaultTriggerRadiusM computed inside the component (WBT vs DDV), since
// tourCategory isn't available out here.
const EMPTY_WP = {
  lat: '',
  lng: '',
  waypoint_done: false,
  waypoint_role: 'secondary',
  segment_number: '',
  segment_title: '',
  avg_segment_speed_kmh: 50,
  description: '',
  narration_script: '',
  trigger_audio: false,
  audio_clip_url: '',
  trigger_radius_m: 30,
  trigger_once: true,
  use_bearing: false,
  bearing_direction: 0,
  bearing_tolerance: 30,
  image_urls: [],
};

function autoColour(role) {
  return getRoleColour(role);
}

const VALID_ROLES = ['primary_start', 'primary_stop', 'secondary'];

function parseGpxCoords(xmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const wpts = Array.from(doc.querySelectorAll('wpt'));
  return wpts.map(wpt => {
    const roleTxt = wpt.getElementsByTagName('mc:role')[0]?.textContent?.trim();
    return {
      lat: parseFloat(wpt.getAttribute('lat')),
      lng: parseFloat(wpt.getAttribute('lon')),
      elevation: wpt.querySelector('ele') ? parseFloat(wpt.querySelector('ele').textContent) : null,
      name: wpt.querySelector('name')?.textContent?.trim() || '',
      // Optional extras — present when the file was pre-annotated with the Waypoint GPX Builder
      // tool. A plain Garmin Explore export has neither, so both fall back to their old
      // behaviour: description stays blank, role is inferred from the naming convention.
      description: wpt.querySelector('desc')?.textContent?.trim() || '',
      role: VALID_ROLES.includes(roleTxt) ? roleTxt : null,
    };
  }).filter(wp => !isNaN(wp.lat) && !isNaN(wp.lng));
}

/**
 * Extract the actual route LINE from a GPX file — the dense trkpt/rtept sequence that follows
 * real roads/streets — completely separate from the sparse named <wpt> points parsed above.
 * Garmin Explore writes a proper road-following <trk> or <rte> when a route is drawn along
 * streets, but that was previously being discarded entirely: only the named waypoint pins were
 * ever read, so the map line just cut straight between them regardless of what roads existed
 * between two points. Falls back to the waypoints themselves only if the file truly has no
 * track/route data at all (matches the same trkpt → rtept → wpt fallback order used for
 * Walk/Hike GPX import in WalkEditor.jsx).
 */
function parseGpxTrail(xmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const toPoints = (els) => Array.from(els).map(el => ({
    lat: parseFloat(el.getAttribute('lat')),
    lng: parseFloat(el.getAttribute('lon')),
  })).filter(pt => !isNaN(pt.lat) && !isNaN(pt.lng));

  const trkpts = toPoints(doc.querySelectorAll('trkpt'));
  if (trkpts.length > 1) return trkpts;
  const rtepts = toPoints(doc.querySelectorAll('rtept'));
  if (rtepts.length > 1) return rtepts;
  return toPoints(doc.querySelectorAll('wpt'));
}

/**
 * Parse a waypoint name following the convention XXX<segment><letter>[-PS]
 * e.g. "BRZ1a-PS Bikakis Bakery" → { segment: 1, letter: 'a', isPrimaryStart: true }
 * e.g. "BRZ12h Old Fountain"     → { segment: 12, letter: 'h', isPrimaryStart: false }
 * The code is extracted from the START of the name; trailing description text is ignored.
 * A point with letter 'a' is always treated as a Primary-Start (segment start).
 * Returns null if the name doesn't match the convention.
 */
function parseWpNameSortKey(name) {
  if (!name) return null;
  const m = name.match(/^([A-Z]{3})(\d+)([a-z])(?:-PS)?(?:\s|$)/);
  if (!m) return null;
  return {
    segment: parseInt(m[2], 10),
    letterOrder: m[3].charCodeAt(0) - 96, // a=1, b=2, …
    isPrimaryStart: m[3] === 'a' || name.includes('-PS'),
  };
}

/**
 * Sort waypoints by their naming convention: segment number first, then letter.
 * Waypoints that don't match the convention are kept at the end in original order.
 */
function sortWaypointsByName(points) {
  return [...points].sort((a, b) => {
    const ka = parseWpNameSortKey(a.name);
    const kb = parseWpNameSortKey(b.name);
    if (ka && kb) {
      if (ka.segment !== kb.segment) return ka.segment - kb.segment;
      return ka.letterOrder - kb.letterOrder;
    }
    if (ka) return -1;
    if (kb) return 1;
    return 0;
  });
}

// Build a road-following polyline between ordered waypoints (OSRM) for a driving tour
// whose GPX import had no recorded track/route line.
const routeWaypoints = async (points) => {
  const res = await base44.functions.invoke('routeWaypoints', { points, ...getNarratorAuthPayload() });
  return res.data.trail;
};

export default function DrivingTourWaypointEditor({ waypoints, onChange, tourCode, tourCategory, onSave, saving, onAutoSave, userRole = 'admin', focusWaypointIndex, onTrailPathChange, defaultDrivingSpeedKmh, targetLanguage, walkId, importFiles = [], onImportFilesChange, onOpenSimulator, audioEnabled = true, masterWaypoints = null, audioLocked = false, polishStops = [], onStopReviewed = null, isClone = false, guideTour = false, onPolishStop = null, canDownloadAudio = false, onFinalAudioImport = null, onFinalAudioUndo = null, isLive = false }) {
  // Per Enda (2026-11-23): a Walk/Hike is the same thing as a WalkAbout/DriveAbout
  // without audio and without a simulator — it uses this exact editor, so the only
  // difference inside it is whether the narration/TTS and audio-trigger blocks render.
  const isWalk = tourCategory === 'WHT';
  const isNarrator = userRole === 'narrator';
  // The shared depository hands the ENGLISH scripts to narrators, so only an English
  // original ever sends anything there. In a translation, Done used to try it as well; the
  // server refused, and a red error appeared although everything was saved (Enda, 2026-12-26).
  const usesDepository = !isNarrator && !isClone;
  // WBT is always fixed at 3.5 km/h. DDV falls back to the Admin-set default
  // driving speed from the Details tab (form.default_driving_speed_kmh) until a
  // Primary-Start waypoint sets its own avg_segment_speed_kmh; 50 is the last-resort
  // fallback only if an Admin hasn't set anything yet.
  const defaultSpeed = (tourCategory === 'WBT' || isWalk) ? 3.5 : (defaultDrivingSpeedKmh || 50);
  // Per Enda's report: a WalkAbout ('WBT') needs a tight trigger radius (5m) since a
  // pedestrian can be positioned far more precisely than a car — the same reasoning
  // that already gives WBT its own fixed walking-pace speed just above. DDV keeps this
  // file's existing 30m default unchanged (no report of that being wrong).
  const defaultTriggerRadiusM = tourCategory === 'WBT' ? 5 : 30;
  const [expanded, setExpanded] = useState(focusWaypointIndex != null ? focusWaypointIndex : null);
  const [newWp, setNewWp] = useState({ ...EMPTY_WP, avg_segment_speed_kmh: defaultSpeed, trigger_radius_m: defaultTriggerRadiusM });
  const [showAddForm, setShowAddForm] = useState(false);
  const [addError, setAddError] = useState('');
  const [gpxImportResult, setGpxImportResult] = useState(null);

  // Group consecutive waypoints by their DISPLAYED location label (segment_id,
  // e.g. "BOR1" — see the bold text on each row), not the raw segment_number.
  // segment_id is always derived via buildSegmentId(), which normalises
  // segment_number through parseInt() — so "01" and "1" both display as
  // "BOR1". Grouping on the raw segment_number string instead would treat
  // those as two different groups even though they show the same label,
  // which is exactly what caused every single waypoint to get its own
  // divider line (see follow-up 67). Falls back to segment_number only for
  // the rare waypoint that has no segment_id yet.
  const segmentGroups = useMemo(() => {
    const groups = {};
    waypoints.forEach((wp, index) => {
      const seg = wp.segment_id || wp.segment_number;
      if (!groups[seg]) groups[seg] = { segmentNumber: seg, startIndex: index, endIndex: index, waypoints: [] };
      groups[seg].endIndex = index;
      groups[seg].waypoints.push(wp);
    });
    return groups;
  }, [waypoints]);

  // REVERTED per Enda's follow-up 91 report — see CLAUDE_CHANGELOG.md. Follow-up 87
  // added a sequential lock here (couldn't open waypoint N+1 until N was marked Done),
  // mirroring TourSimulator.jsx's own "Jump to location…" rule. That's the right rule
  // for the Narrate & Simulate tab's own final-review flow, but it made this tab
  // actively unworkable for how Enda actually builds a tour early on: laying down
  // basic text/audio structure across MANY waypoints, in whatever order suits him,
  // none of them "finished" yet — every single one of those waypoints would have
  // required marking the previous one Done first, just to move on to the next. Per
  // Enda: this restriction is OUT, in the Waypoints tab specifically — TourSimulator's
  // own lockedWpIndexes (Narrate & Simulate tab) and the "re-open an already-Done row"
  // protection right below (wp.waypoint_done && expanded !== index, unchanged, always
  // been there) are untouched; only the sequential "can't even open it yet" rule is
  // gone from here.

  useEffect(() => {
    if (focusWaypointIndex != null) {
      setExpanded(focusWaypointIndex);
      const timer = setTimeout(() => {
        const el = document.getElementById(`wp-row-${focusWaypointIndex}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [focusWaypointIndex]);

  // Per Enda's follow-up 97 report: clicking a waypoint's down-chevron right after
  // "Save Route" (which leaves the just-saved waypoint open on purpose — see the
  // comment on that button below) appeared to open some other, seemingly random
  // waypoint 2-3 rows further down instead of the one actually clicked. It wasn't
  // actually opening the wrong row — `setExpanded(expanded === index ? null : index)`
  // in the row header's own onClick (below) always did, and still does, set exactly
  // the clicked index. What was wrong was the SCROLL position: a waypoint's expanded
  // panel (script, TTS/audio controls, the dictionary popover, the depository status
  // row, Mark Waypoint as Done, Save Route) can be many times taller than one
  // collapsed row, so the same click that collapses the previous waypoint and expands
  // the clicked one can shift the whole list up by a large amount in that one reflow.
  // With no scroll compensation, whatever collapsed row happened to end up under the
  // browser's existing scroll position after that shift is what was actually visible
  // — often a few rows past the one just clicked — while the real newly-opened
  // waypoint had already scrolled off the top. This effect keeps the CURRENTLY open
  // row in view every time `expanded` changes for any reason (not just the deep-link
  // case above), so what's on screen always matches what's actually open. `nearest`
  // (vs. the deep-link effect's `center`) avoids yanking the view somewhere new for
  // an ordinary click when the row is already visible enough.
  //
  // Per Enda (follow-up 161): that fix only covered the "a row ends up OPEN" case
  // (this effect used to just `return` when `expanded` was null) — it never covered
  // "a row gets CLOSED", which is exactly what "Mark Waypoint as Done" does every
  // single time (it always ends in `setExpanded(null)`, below). The same tall-panel
  // collapse that caused follow-up 97's bug still happens on close, just with nothing
  // to compensate for it — so clicking Mark Waypoint as Done on BOR1c could leave the
  // page sitting wherever the raw scroll pixel offset happened to land after BOR1c's
  // panel collapsed (e.g. somewhere around BOR4), instead of staying near BOR1c so
  // BOR1d (right below it) is immediately visible. prevExpandedRef remembers which
  // row was open just before it closed, so this can scroll back to THAT row's now-
  // collapsed position — putting the admin back exactly where they were working,
  // with the next waypoint right there to open.
  const prevExpandedRef = useRef(null);
  useEffect(() => {
    if (expanded != null) {
      prevExpandedRef.current = expanded;
      const timer = setTimeout(() => {
        const el = document.getElementById(`wp-row-${expanded}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 50);
      return () => clearTimeout(timer);
    }

    const closedIndex = prevExpandedRef.current;
    prevExpandedRef.current = null;
    if (closedIndex == null) return; // nothing was open before (e.g. initial mount) — nothing to compensate

    const timer = setTimeout(() => {
      const el = document.getElementById(`wp-row-${closedIndex}`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 50);
    return () => clearTimeout(timer);
  }, [expanded]);

  // Auto-fill missing segment_number and segment_id on mount
  useEffect(() => {
    if (!waypoints || waypoints.length === 0) return;
    // A walk's older waypoints (imported before walks used this editor) already carry
    // their own codes ("MXR4", or a typed description) but no segment number — those are
    // left exactly as they are rather than being renumbered on mount. Only a point with
    // neither gets one.
    const needsUpdate = waypoints.some(wp => isWalk
      ? (!wp.segment_number && !wp.segment_id)
      : (!wp.segment_number || (!wp.segment_id && wp.segment_number)));
    if (!needsUpdate) return;
    let nextSeg = 1;
    const updated = waypoints.map(wp => {
      let segNum = wp.segment_number;
      if (!segNum) {
        segNum = String(nextSeg).padStart(2, '0');
        nextSeg++;
      } else {
        nextSeg = Math.max(nextSeg, parseInt(segNum, 10) + 1);
      }
      const segId = wp.segment_id || buildSegmentId(tourCode, segNum) || '';
      return { ...wp, segment_number: segNum, segment_id: segId };
    });
    onChange(updated);
  }, []);

  const nextSegmentNumber = () => {
    const used = waypoints
      .map(wp => parseInt(wp.segment_number, 10))
      .filter(n => !isNaN(n));
    const max = used.length > 0 ? Math.max(...used) : 0;
    return String(max + 1).padStart(2, '0');
  };

  const addWaypoint = () => {
    setAddError('');
    const lat = parseFloat(String(newWp.lat).replace(',', '.'));
    const lng = parseFloat(String(newWp.lng).replace(',', '.'));

    if (isNaN(lat) || String(newWp.lat).trim() === '') {
      setAddError('Please enter a valid latitude.');
      return;
    }
    if (isNaN(lng) || String(newWp.lng).trim() === '') {
      setAddError('Please enter a valid longitude.');
      return;
    }
    if (!newWp.segment_title.trim()) {
      setAddError('Location Title is required.');
      return;
    }
    if (newWp.waypoint_role === 'primary_start') {
      const speed = parseFloat(newWp.avg_segment_speed_kmh);
      if (isNaN(speed) || speed <= 0) {
        setAddError('Average Segment Speed is required for Primary-Start waypoints.');
        return;
      }
    }

    const segNum = newWp.segment_number || nextSegmentNumber();
    const segId = buildSegmentId(tourCode, segNum) || '';
    const role = newWp.waypoint_role;

    const wp = {
      lat,
      lng,
      waypoint_uid: generateWaypointUid(),
      waypoint_role: role,
      segment_number: segNum,
      segment_id: segId,
      segment_title: newWp.segment_title.trim(),
      avg_segment_speed_kmh: newWp.avg_segment_speed_kmh ? parseFloat(newWp.avg_segment_speed_kmh) : null,
      description: newWp.description.trim(),
      narration_script: newWp.narration_script || '',
      trigger_audio: newWp.trigger_audio || false,
      audio_clip_url: newWp.audio_clip_url || '',
      trigger_radius_m: newWp.trigger_radius_m != null ? Number(newWp.trigger_radius_m) : defaultTriggerRadiusM,
      trigger_once: newWp.trigger_once !== false,
      use_bearing: newWp.use_bearing || false,
      bearing_direction: Number(newWp.bearing_direction) || 0,
      bearing_tolerance: Number(newWp.bearing_tolerance) || 30,
      waypoint_colour: autoColour(role),
      name: newWp.segment_title.trim(),
      // Same rule as the GPX import: a walk's marker type is a real point type, the
      // role above is only its segment role.
      type: isWalk ? 'landmark' : role,
    };

    onChange([...waypoints, wp]);
    setNewWp({ ...EMPTY_WP, avg_segment_speed_kmh: defaultSpeed, trigger_radius_m: defaultTriggerRadiusM, segment_number: nextSegmentNumber() });
    setShowAddForm(false);
    setExpanded(null);
  };

  const removeWaypoint = (index) => {
    onChange(waypoints.filter((_, i) => i !== index));
    if (expanded === index) setExpanded(null);
  };

  // Per Enda's follow-up 53 report: this is the actual cause of BOR1a-PS's audio
  // going missing after a clean re-record — traced from a DevTools Network tab
  // screenshot showing uploadNarrationAudio and saveWalkForBackend BOTH succeeding
  // (200s, a real URL came back), which ruled out a network/save failure and
  // pointed upstream, into how the three fields below get applied to `form` before
  // any save ever fires.
  //
  // `updateWaypoint(index, field, value)` used to always rebuild the FULL waypoints
  // array from this component's own `waypoints` PROP — fine for a single call, but
  // "Finalize Narration Audio" makes THREE calls back-to-back in one synchronous
  // handler (audio_clip_url, then trigger_audio, then waypoint_done — see
  // onAudioChange below), and `waypoints` doesn't change between them: this
  // component hasn't re-rendered yet, so all three calls read the exact same
  // snapshot. Each one computed a brand-new full array from that SAME stale
  // snapshot and handed it to `onChange` — so the SECOND call's array has
  // trigger_audio set but was built from a version of the waypoint that never had
  // audio_clip_url on it yet, and the THIRD call's array (waypoint_done) was built
  // from that same original snapshot too. Whichever call's array reaches WalkEditor
  // LAST wins outright for this waypoint (nothing merges them) — so the actual
  // audio_clip_url and trigger_audio changes from calls one and two were silently
  // overwritten back to nothing by call three's own snapshot, the moment the
  // waypoint_done call went out. waypoint_done itself DID stick (it was the last
  // call), which is exactly why the waypoint could look "done" while its audio
  // stayed missing — the save that followed faithfully persisted this already-wrong
  // form, which is why the network trace showed nothing failing.
  //
  // Fix: `updateWaypoint` now also accepts an object of several field:value pairs,
  // applied together in ONE array rebuild — so a caller that needs to change more
  // than one field on the same waypoint (like onAudioChange below) does it in a
  // single call instead of several racing ones. The old (index, field, value) form
  // still works unchanged for every other caller in this file.
  const updateWaypoint = (index, fieldOrFields, value) => {
    const fields = (fieldOrFields && typeof fieldOrFields === 'object')
      ? fieldOrFields
      : { [fieldOrFields]: value };
    // Built from the latest waypoints, not from this render's copy (2026-12-26): a draft that
    // finishes generating on one waypoint must not wipe final audio imported on another
    // while it was busy.
    onChange((current) => current.map((wp, i) => {
      if (i !== index) return wp;
      // Also looks after the final-audio flag and its Undo whenever the clip itself
      // changes — see src/lib/finalAudio.js.
      const next = applyWaypointFields(wp, fields);
      if ('waypoint_role' in fields) {
        next.waypoint_colour = autoColour(fields.waypoint_role);
        // A walk keeps its real point type (landmark, water, viewpoint…) — the role here
        // is the segment/narration role, not the customer-facing marker type.
        if (!isWalk) next.type = fields.waypoint_role;
        // Per Enda's front-end audit (2026-09-05): a Secondary waypoint is allowed to
        // have no driving speed set (only a Primary-Start one actually uses it), but
        // promoting an EXISTING waypoint to Primary-Start via this dropdown used to
        // leave that blank speed untouched — the speed box then displayed the
        // tour-wide default (defaultSpeed) as its shown value, indistinguishable from
        // a real saved one, so nothing looked wrong and the blank value slipped
        // through to Save unnoticed. The "Add Waypoint" form already refuses to let a
        // brand-new Primary-Start waypoint through without a real speed (see the
        // check above, around line 354) — this brings an existing waypoint's role
        // CHANGE up to the same standard, by filling in the real default rather than
        // leaving it blank, instead of only blocking at creation time.
        const speed = parseFloat(next.avg_segment_speed_kmh);
        if (fields.waypoint_role === 'primary_start' && (isNaN(speed) || speed <= 0)) {
          next.avg_segment_speed_kmh = defaultSpeed;
        }
      }
      if ('segment_number' in fields || 'waypoint_role' in fields) {
        next.segment_id = buildSegmentId(tourCode, next.segment_number) || '';
        next.name = next.segment_title || next.name;
      }
      if ('segment_title' in fields) {
        next.name = fields.segment_title;
      }
      return next;
    }));
  };

  // Which waypoint has its "Final audio" panel open (by its permanent id, so dragging the
  // list into another order can never move a chosen file to a different waypoint). Separate
  // from `expanded`: a waypoint marked Done stays locked for editing, but its final audio
  // arrives precisely after that, so this must open on a Done waypoint too.
  const [finalAudioOpenKey, setFinalAudioOpenKey] = useState(null);
  const showFinalAudio = !isNarrator && audioEnabled && !!onFinalAudioImport;
  const finalAudio = showFinalAudio ? finalAudioProgress(waypoints, masterWaypoints) : null;

  // The play button on each row. Same key as the Final audio panel, for the same reason.
  const player = useWaypointPlayer(Object.fromEntries(
    waypoints.map((w, i) => [w.waypoint_uid || `idx${i}`, w.audio_clip_url || ''])
  ));

  const [uploadingImageIndex, setUploadingImageIndex] = useState(null);

  // Per Enda: waypoints marked Done BEFORE the shared depository existed (see
  // uploadToImportDepository above) never got auto-uploaded — this lets an admin push
  // one into the depository manually too, without having to unlock-and-relock the whole
  // waypoint just to re-trigger Mark Waypoint as Done. Tracks which segment_id (if any)
  // is uploading right now, so only that one waypoint's button shows a spinner.
  const [uploadingDepositoryFor, setUploadingDepositoryFor] = useState(null);

  // Merges one saved depository entry into the local `importFiles` copy (via the parent's
  // onImportFilesChange, same pass-through shape as onChange/onTrailPathChange above) so
  // the "already in the depository" status updates the instant an upload succeeds,
  // without waiting for a full tour reload from the server.
  const mergeImportFileEntry = (entry) => {
    if (!entry || !onImportFilesChange) return;
    onImportFilesChange([...(importFiles || []).filter((f) => f.segment_id !== entry.segment_id), entry]);
  };

  const handleManualDepositoryUpload = async (wp, segGroup, index) => {
    if (!wp.segment_id || !walkId || !(wp.narration_script || '').trim()) return;
    // Per follow-up 100: the depository key has to be per-waypoint, not shared across
    // a whole location. Per follow-up 142: the ACTUAL key used to talk to the
    // depository is now this waypoint's permanent waypoint_uid (falling back to the
    // old position-based label for waypoints created before that change) — see
    // waypointDepositoryKey in routeExport.js. uniqueSegId is kept separately here
    // purely for the human-readable toast text below.
    const uniqueSegId = uniqueWaypointSegmentId(waypoints, index);
    const depositoryKey = waypointDepositoryKey(waypoints, index);
    setUploadingDepositoryFor(depositoryKey);
    const entry = await uploadToImportDepository(walkId, depositoryKey, wp.narration_script, buildNarrationExportFilename(wp, segGroup, index), { label: uniqueSegId });
    if (entry) {
      mergeImportFileEntry(entry);
      toast({ title: 'Added to the shared depository', description: `Narrators cloning this tour will now auto-download ${uniqueSegId}'s script.` });
    }
    setUploadingDepositoryFor(null);
  };

  const handleImageUpload = async (file, index) => {
    setUploadingImageIndex(index);
    const compressed = await compressImage(file);
    const { file_url } = await base44.integrations.Core.UploadFile({ file: compressed });
    const current = getWaypointImages(waypoints[index]);
    if (current.length < MAX_WAYPOINT_IMAGES) {
      updateWaypoint(index, addWaypointImage(waypoints[index], file_url));
    }
    setUploadingImageIndex(null);
  };

  const removeImage = (index, imgIndex) => {
    updateWaypoint(index, removeWaypointImage(waypoints[index], imgIndex));
  };

  // Reorder a stop's photos (Enda, 2026-12-15) — the photo and its caption move together.
  const moveImage = (index, from, to) => {
    updateWaypoint(index, moveWaypointImage(waypoints[index], from, to));
  };

  const onDragEnd = (result) => {
    if (!result.destination || result.destination.index === result.source.index) return;
    const updated = [...waypoints];
    const [moved] = updated.splice(result.source.index, 1);
    updated.splice(result.destination.index, 0, moved);
    onChange(updated);
  };

  const handlePaste = (e) => {
    const text = e.clipboardData.getData('text');
    const match = text.match(/(-?\d+\.\d+)[,\s]+(-?\d+\.\d+)/);
    if (match) {
      e.preventDefault();
      setNewWp(prev => ({ ...prev, lat: match[1], lng: match[2] }));
    }
  };

  const handleGpxImport = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (waypoints.length > 0) {
      if (!window.confirm(`This will replace all ${waypoints.length} existing waypoints with the ones from the GPX file. Continue?`)) {
        e.target.value = '';
        return;
      }
    }
    const reader = new FileReader();
    reader.onload = async (ev) => {
      const parsed = parseGpxCoords(ev.target.result);
      if (parsed.length === 0) {
        setGpxImportResult({ error: 'No waypoints found in this GPX file.' });
        return;
      }

      // Sort by naming convention: XXX<segment><letter>[-PS]
      const sorted = sortWaypointsByName(parsed);

      const imported = sorted.map((pt) => {
        const key = parseWpNameSortKey(pt.name);
        const isPS = key ? key.isPrimaryStart : false;
        const segNum = key
          ? String(key.segment).padStart(2, '0').slice(-2)
          : '01';
        const segId = buildSegmentId(tourCode, segNum) || '';
        // An explicit role from the file (set via the Waypoint GPX Builder tool) always wins —
        // it's unambiguous. Otherwise fall back to the naming-convention guess, same as before.
        const role = pt.role || (isPS ? 'primary_start' : 'secondary');
        return {
          lat: pt.lat,
          lng: pt.lng,
          elevation: pt.elevation,
          waypoint_uid: generateWaypointUid(),
          waypoint_role: role,
          segment_number: segNum,
          segment_id: segId,
          segment_title: pt.name || `Segment ${segNum}`,
          avg_segment_speed_kmh: defaultSpeed,
          description: pt.description || '',
          narration_script: '',
          trigger_audio: false,
          audio_clip_url: '',
          trigger_radius_m: defaultTriggerRadiusM,
          trigger_once: true,
          use_bearing: false,
          bearing_direction: 0,
          bearing_tolerance: 30,
          waypoint_colour: autoColour(role),
          name: pt.name || (segId ? `${segId} — Segment ${segNum}` : `Segment ${segNum}`),
          // A walk keeps a real customer-facing point type; the role above is its
          // segment role, not its marker type.
          type: isWalk ? 'landmark' : role,
          image_urls: [],
        };
      });
      onChange(imported);

      // Import the actual road-following route line too, separately from the sparse named
      // waypoints above — this is what was missing, causing the map to draw straight lines
      // between waypoints instead of following real streets.
      let trailPointCount = 0;
      let trailIsRealTrack = false;
      if (onTrailPathChange) {
        const trail = parseGpxTrail(ev.target.result);
        if (trail.length > 1) {
          onTrailPathChange(trail);
          trailPointCount = trail.length;
          // A real track/route has far more points than there are named waypoints — a sparse
          // fallback (waypoints-as-trail) will have roughly the same count as `imported`.
          trailIsRealTrack = trail.length > imported.length * 1.5;
        }
      }

      setGpxImportResult({ count: imported.length, trailPointCount, trailIsRealTrack, routing: false });

      // No real track in the file — route along roads between the ordered waypoints so a
      // driving tour doesn't render as straight lines between sparse pins.
      if (onTrailPathChange && !trailIsRealTrack && imported.length >= 2) {
        setGpxImportResult({ count: imported.length, trailPointCount, trailIsRealTrack, routing: true });
        try {
          const ordered = imported.map(wp => ({ lat: wp.lat, lng: wp.lng }));
          const routed = await routeWaypoints(ordered);
          if (routed && routed.length > 1) {
            onTrailPathChange(routed);
            trailPointCount = routed.length;
            trailIsRealTrack = true;
            setGpxImportResult({ count: imported.length, trailPointCount, trailIsRealTrack, routing: false, routed: true });
          } else {
            setGpxImportResult({ count: imported.length, trailPointCount, trailIsRealTrack, routing: false, routeError: true });
          }
        } catch (err) {
          console.warn('Road routing failed:', err);
          setGpxImportResult({ count: imported.length, trailPointCount, trailIsRealTrack, routing: false, routeError: true });
        }
      }
      setTimeout(() => setGpxImportResult(null), 5000);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Per Enda's report (2026-09-06) the field below (and its twin in the per-waypoint
  // edit form further down) was briefly relabelled "Location Number" — but per Enda's
  // follow-up (2026-09-08), once the real bug (segment_number missing from the Walk
  // entity schema, silently dropping every save — see Walk.jsonc) was found and fixed,
  // he asked for the label to go back to "Segment Number". `segment_number` is the
  // LOCATION-level index shared by every waypoint at one stop (see routeExport.js's
  // buildSegmentId comment) and feeds the Segment Script Manager's grouping — it is not
  // cosmetic. The real, per-waypoint segment identifier (e.g. "BRZ1a-PS") is a naming
  // convention built from this location code + a letter + role, not a separate field.
  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-white font-semibold mb-1">{isWalk ? 'Route Waypoints' : 'Tour Waypoints'}</h3>
        <div className="flex items-start gap-2 bg-purple-900/30 border border-purple-700/50 rounded-lg p-3 text-sm text-purple-300">
          <Info className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            {isNarrator
              ? 'Edit narration scripts and audio triggers for each waypoint below. All other fields are managed by the admin.'
              : isWalk
                ? `Every point in the route's GPX is listed here, in order. Its location code is built from the Route Code (${tourCode || '—'}) + the location number (e.g. ${tourCode || 'API'}1), and the original GPX point name (e.g. ${tourCode || 'API'}1a-PS) is kept as the Location Title.`
                : `Define Primary-Start, Primary-Stop and Secondary points. Location IDs are built from the Tour Code (${tourCode || '—'}) + the location number (e.g. BRZ1, BRZ2).`}
          </span>
        </div>
      </div>

      {/* GPX Import - admin only */}
      {!isNarrator && (
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 cursor-pointer bg-blue-700/30 hover:bg-blue-700/50 border border-blue-600/50 rounded-lg px-4 py-2 text-blue-300 hover:text-blue-100 transition-colors text-sm font-medium">
            <Upload className="w-4 h-4" />
            Import GPX Waypoints
            <input type="file" accept=".gpx,application/gpx+xml" className="hidden" onChange={handleGpxImport} />
          </label>
          {gpxImportResult && (
            gpxImportResult.error
              ? <span className="text-red-400 text-sm">{gpxImportResult.error}</span>
              : (
                <span className="flex items-center gap-1 text-green-400 text-sm">
                  {gpxImportResult.routing
                    ? <Loader2 className="w-4 h-4 animate-spin" />
                    : <FileCheck className="w-4 h-4" />} {gpxImportResult.count} waypoint{gpxImportResult.count !== 1 ? 's' : ''} imported
                  {gpxImportResult.routing ? (
                    <span className="text-slate-400 ml-1">— building road-following route…</span>
                  ) : gpxImportResult.routed ? (
                    <span className="text-slate-400 ml-1">— route follows roads ({gpxImportResult.trailPointCount} points)</span>
                  ) : gpxImportResult.routeError ? (
                    <span className="text-amber-400 ml-1">— ⚠ road routing failed, route connects waypoints in a straight line. Use the Trail tab to trace it.</span>
                  ) : gpxImportResult.trailIsRealTrack ? (
                    <span className="text-slate-400 ml-1">— route line follows the recorded track ({gpxImportResult.trailPointCount} points)</span>
                  ) : gpxImportResult.trailPointCount > 0 ? (
                    <span className="text-amber-400 ml-1">— ⚠ no track/route found in this file, route line just connects the waypoints in a straight line. Use the Trail tab to trace the real streets if needed.</span>
                  ) : null}
                </span>
              )
          )}
        </div>
      )}

      {/* Add new waypoint form - admin only */}
      {!isNarrator && (
        <div className="bg-slate-700/50 rounded-lg border border-slate-600 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowAddForm(v => !v)}
            className="w-full flex items-center justify-between px-4 py-3 text-sm font-medium text-slate-300 hover:text-white hover:bg-slate-700/60 transition-colors"
          >
            <span className="flex items-center gap-2">
              <Plus className="w-4 h-4 text-purple-400" />
              Add New Waypoint
            </span>
            {showAddForm ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
          </button>

          {showAddForm && (
            <div className="px-4 pb-4 pt-1 border-t border-slate-600 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-slate-400 text-xs mb-1 block">Latitude *</Label>
                  <Input
                    type="number" step="0.000001"
                    value={newWp.lat}
                    onChange={e => setNewWp(p => ({ ...p, lat: e.target.value }))}
                    onPaste={handlePaste}
                    placeholder="35.301900"
                    className="bg-slate-700 border-slate-500 text-white font-mono"
                  />
                </div>
                <div>
                  <Label className="text-slate-400 text-xs mb-1 block">Longitude *</Label>
                  <Input
                    type="number" step="0.000001"
                    value={newWp.lng}
                    onChange={e => setNewWp(p => ({ ...p, lng: e.target.value }))}
                    placeholder="23.963300"
                    className="bg-slate-700 border-slate-500 text-white font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-slate-400 text-xs mb-1 block">Waypoint Role *</Label>
                  <Select value={newWp.waypoint_role} onValueChange={v => setNewWp(p => ({ ...p, waypoint_role: v }))}>
                    <SelectTrigger className="bg-slate-700 border-slate-500 text-white">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ROLES.map(r => (
                        <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-slate-400 text-xs mb-1 block">Segment Number</Label>
                  <Input
                    type="text" inputMode="numeric" pattern="[0-9]*"
                    value={newWp.segment_number}
                    onChange={e => setNewWp(p => ({ ...p, segment_number: e.target.value.replace(/\D/g, '') }))}
                    placeholder={nextSegmentNumber()}
                    className="bg-slate-700 border-slate-500 text-white font-mono"
                  />
                </div>
              </div>

              <div>
                <Label className="text-slate-400 text-xs mb-1 block">Location Title *</Label>
                <Input
                  value={newWp.segment_title}
                  onChange={e => setNewWp(p => ({ ...p, segment_title: e.target.value }))}
                  placeholder="e.g. Leaving Chania Old Town"
                  className="bg-slate-700 border-slate-500 text-white"
                />
              </div>

              <div>
                <Label className="text-slate-400 text-xs mb-1 block">Description</Label>
                <AutoGrowTextarea
                  rows={2}
                  value={newWp.description}
                  onChange={e => setNewWp(p => ({ ...p, description: e.target.value }))}
                  placeholder="What to look for here, or a simple instruction (e.g. turn left at the crossroads)"
                  className="bg-slate-700 border-slate-500 text-white"
                />
              </div>

              <div>
                <Label className="text-slate-400 text-xs mb-1 block">
                  Average Segment Speed (km/h)
                  <span className="ml-1 text-purple-400">defaults to {defaultSpeed}</span>
                </Label>
                <Input
                  type="number" step="0.1"
                  value={newWp.avg_segment_speed_kmh}
                  onChange={e => setNewWp(p => ({ ...p, avg_segment_speed_kmh: e.target.value }))}
                  placeholder={String(defaultSpeed)}
                  className="bg-slate-700 border-slate-500 text-white"
                />
              </div>

              <div className="flex items-center gap-2 text-xs text-slate-400">
                <span>Segment ID:</span>
                <code className="bg-slate-800 px-2 py-0.5 rounded text-purple-300 font-mono">
                  {buildSegmentId(tourCode, newWp.segment_number || nextSegmentNumber()) || '—'}
                </code>
                <span className="ml-2">Colour:</span>
                <span
                  className="inline-block w-4 h-4 rounded-full border border-slate-500"
                  style={{ backgroundColor: autoColour(newWp.waypoint_role) }}
                />
                <span className="text-slate-500">auto-assigned</span>
              </div>

              {addError && (
                <div className="text-red-400 text-sm bg-red-900/30 border border-red-700/50 rounded-lg px-3 py-2">
                  {addError}
                </div>
              )}
              <Button onClick={addWaypoint} className="bg-purple-600 hover:bg-purple-700 gap-2 w-full text-white font-semibold">
                <Plus className="w-4 h-4" /> Save Waypoint
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Existing waypoints */}
      {waypoints.length === 0 ? (
        <div className="text-center py-8 text-slate-500 border border-dashed border-slate-600 rounded-lg">
          {isNarrator ? 'No waypoints assigned to this tour yet.' : 'No waypoints yet. Add tour points above.'}
        </div>
      ) : (
        <>
        {finalAudio && finalAudio.needed > 0 && (
          <p className={`text-sm mb-2 ${finalAudio.done === finalAudio.needed ? 'text-emerald-300' : 'text-amber-300'}`}>
            Final audio: {finalAudio.done} of {finalAudio.needed} waypoints
          </p>
        )}
        {audioEnabled && player.element}
        <DragDropContext onDragEnd={onDragEnd}>
          <Droppable droppableId="waypoints">
            {(provided) => (
              <div ref={provided.innerRef} {...provided.droppableProps} className="space-y-2">
           {waypoints.map((wp, index) => {
             const colour = wp.waypoint_colour || autoColour(wp.waypoint_role);
             const segGroup = segmentGroups[wp.segment_id || wp.segment_number];
             // Per Enda: a colour dot alone doesn't read as "new location" at a
             // glance — draw a visible divider line above the first waypoint of
             // every location group after the first, labelled with that
             // location's code, so the list doesn't look like one continuous
             // run of waypoints.
             const isNewLocation = segGroup && index === segGroup.startIndex && index > 0;
             // Per Enda's follow-up 100 report: wp.segment_id is the LOCATION-level
             // code shared by EVERY waypoint at that location (e.g. every point along
             // "Location 1" of tour BOR is segment_id "BOR1") — that's exactly what
             // groups them under one divider above, by design. buildNarrationExportFilename
             // already combined it with this row's own letter-within-the-group
             // (letterForIndexInGroup) to build a per-waypoint FILENAME like "BOR1a - …
             // .odt" — but the shared depository (follow-up 93) was keying its uploads
             // on bare wp.segment_id alone, so EVERY waypoint at one location silently
             // uploaded to the exact same depository slot, and whichever was saved last
             // won, overwriting the others with no warning. This is the actual
             // per-waypoint key everything depository-related below now uses instead —
             // matching the filename's own prefix exactly, so the two can never diverge.
             // Computed by the ONE shared helper (routeExport.js) that TourSimulator.jsx
             // also calls for the exact same waypoint, rather than each recomputing its
             // own letter — that duplication is exactly how the original bug could have
             // silently drifted apart even after a partial fix.
             // Per Enda's correction: the divider's "Narrate & Simulate" button jumps to
             // the location ABOVE it — the one just finished — not the location this
             // divider introduces. The waypoint directly above a divider always belongs
             // to that previous location, so its group's startIndex is the jump target.
             const prevGroup = index > 0
               ? segmentGroups[waypoints[index - 1].segment_id || waypoints[index - 1].segment_number]
               : null;
             // Per Enda's follow-up: the button only goes live once EVERY waypoint in the
             // location above it is ticked Done — it stays greyed out while even one is
             // still unfinished, so the simulator is never jumped to a half-done location.
             const prevGroupAllDone = prevGroup
               && prevGroup.waypoints.length > 0
               && prevGroup.waypoints.every((w) => w.waypoint_done);
             // Per follow-up 142: every actual depository operation below (upload /
             // status-check / fetch) now uses this waypoint's own permanent waypoint_uid
             // instead of that position-based label, so reordering waypoints can never
             // make one waypoint's saved narration look like another's. (The label-based
             // filename/toast text elsewhere still uses uniqueWaypointSegmentId directly
             // where needed — nothing about filenames or display text changes here.)
             const depositoryKey = waypointDepositoryKey(waypoints, index);
             const finalAudioKey = wp.waypoint_uid || `idx${index}`;
             const finalAudioReady = !!wp.final_audio_applied && !!wp.audio_clip_url;
             return (
              <React.Fragment key={index}>
              {isNewLocation && (
                <div className="flex items-center gap-3 pt-4 pb-1 px-1">
                  <div className="h-px flex-1 bg-amber-500/70" />
                  <span className="text-xs font-semibold text-amber-400 tracking-wider uppercase shrink-0">
                    {wp.segment_id || `Segment ${wp.segment_number}`}
                  </span>
                  {/* Per Enda's request: working deep down a long locations list, getting back
                      to the simulator meant scrolling all the way up to the tab bar after
                      every finished location. This opens Narration & Simulate directly from
                      wherever in the list you are — jumping to the location just ABOVE this
                      divider, the one just finished. */}
                  {onOpenSimulator && prevGroup && (
                    <Button
                      type="button" size="sm" variant="ghost"
                      onClick={() => onOpenSimulator(prevGroup.startIndex)}
                      disabled={!prevGroupAllDone}
                      className="h-7 px-2.5 text-xs text-amber-300 hover:text-amber-100 hover:bg-amber-500/20 gap-1.5 shrink-0"
                      title={prevGroupAllDone
                        ? `Open Narration & Simulate on ${prevGroup.segmentNumber} — the location directly above this button`
                        : `Unlocks once every waypoint at ${prevGroup.segmentNumber} (directly above) is marked Done`}
                    >
                      <AudioLines className="w-3.5 h-3.5" />
                      Narrate &amp; Simulate
                    </Button>
                  )}
                  <div className="h-px flex-1 bg-amber-500/70" />
                </div>
              )}
              <Draggable draggableId={`wp-${index}`} index={index} isDragDisabled={isNarrator}>
                {(dragProvided, snapshot) => (
              <div
                id={`wp-row-${index}`}
                ref={dragProvided.innerRef}
                {...dragProvided.draggableProps}
                className={`bg-slate-700/50 rounded-lg border border-slate-600 overflow-hidden ${snapshot.isDragging ? 'shadow-2xl shadow-purple-900/50 ring-2 ring-purple-500' : ''} ${focusWaypointIndex === index ? 'ring-2 ring-amber-500' : ''}`}
              >
                <div
                  className={`flex items-center gap-3 px-3 py-3 hover:bg-slate-700/80 ${wp.waypoint_done && expanded !== index ? 'cursor-not-allowed' : 'cursor-pointer'}`}
                  onClick={() => {
                    if (wp.waypoint_done && expanded !== index) return;
                    setExpanded(expanded === index ? null : index);
                  }}
                >
                  {!isNarrator && (
                    <div
                      {...dragProvided.dragHandleProps}
                      onClick={e => e.stopPropagation()}
                      className="cursor-grab active:cursor-grabbing text-slate-500 hover:text-slate-300 touch-none"
                      title="Drag to reorder"
                    >
                      <GripVertical className="w-5 h-5" />
                    </div>
                  )}
                  <span
                    className="w-3.5 h-3.5 rounded-full shrink-0 border border-slate-400"
                    style={{ backgroundColor: colour }}
                    title={getRoleLabel(wp.waypoint_role)}
                  />
                  {audioEnabled && (
                    <WaypointPlayButton
                      label={uniqueWaypointSegmentId(waypoints, index) || `Waypoint ${index + 1}`}
                      hasAudio={!!wp.audio_clip_url}
                      playing={player.playingKey === finalAudioKey}
                      onClick={() => player.toggle(finalAudioKey)}
                    />
                  )}
                  <div className="flex-1 min-w-0">
                    <span className="text-white font-medium">{wp.segment_id || '—'}</span>
                    <span className="ml-2 text-xs text-slate-400">{wp.segment_title}</span>
                    {wp.elevation != null && (
                      <span className="ml-2 text-xs text-amber-400 font-medium">{Math.round(wp.elevation)} m</span>
                    )}
                    {wp.avg_segment_speed_kmh != null && (
                      <span className="ml-2 text-xs text-slate-500">{wp.avg_segment_speed_kmh} km/h</span>
                    )}
                  </div>
                  <span className="hidden sm:inline text-xs text-slate-500">{getRoleLabel(wp.waypoint_role)}</span>
                  {showFinalAudio && (
                    <Button
                      type="button" size="sm"
                      onClick={e => { e.stopPropagation(); setFinalAudioOpenKey(finalAudioOpenKey === finalAudioKey ? null : finalAudioKey); }}
                      aria-expanded={finalAudioOpenKey === finalAudioKey}
                      title={finalAudioReady ? 'This waypoint has its final audio' : 'This waypoint does not have its final audio yet'}
                      className={`h-7 px-2 text-xs gap-1 shrink-0 border ${finalAudioReady
                        ? 'bg-emerald-900/40 hover:bg-emerald-900/70 border-emerald-700 text-emerald-300'
                        : 'bg-blue-700/30 hover:bg-blue-700/50 border-blue-600/50 text-amber-400'}`}
                    >
                      {finalAudioReady ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AudioLines className="w-3.5 h-3.5" />}
                      Final audio
                    </Button>
                  )}
                  <span
                    className="flex items-center gap-1 shrink-0"
                    onClick={e => e.stopPropagation()}
                    title={wp.waypoint_done ? 'Done — untick to edit again' : 'Mark as done from inside the waypoint editor'}
                  >
                    <Checkbox
                      checked={!!wp.waypoint_done}
                      disabled={!wp.waypoint_done}
                      onCheckedChange={(checked) => {
                        if (!checked) {
                          updateWaypoint(index, 'waypoint_done', false);
                          // Per Enda's follow-up 47 report: a narrator can no longer
                          // reach this checkbox at all (no Waypoints tab access) if
                          // they lock a segment by mistake — the admin unlocking it
                          // for them here is now the only way. Same rule as every
                          // other "sounds final" action fixed today: request a real
                          // save immediately, so unlocking a waypoint doesn't quietly
                          // sit unsaved until someone remembers to click Save Route.
                          onAutoSave?.();
                        }
                      }}
                      className="border-amber-400 data-[state=checked]:bg-amber-400 data-[state=checked]:border-amber-400 data-[state=checked]:text-slate-900 disabled:opacity-100"
                    />
                  </span>
                  {wp.waypoint_done && expanded !== index
                    ? <Lock className="w-4 h-4 text-amber-400" />
                    : (expanded === index ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />)}
                  {!isNarrator && (
                    <Button
                      variant="ghost" size="icon"
                      onClick={e => { e.stopPropagation(); removeWaypoint(index); }}
                      className="text-slate-500 hover:text-red-400 w-7 h-7"
                      title="Remove"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  )}
                </div>

                {showFinalAudio && finalAudioOpenKey === finalAudioKey && (
                  <FinalAudioPanel
                    key={finalAudioKey}
                    wp={wp}
                    label={uniqueWaypointSegmentId(waypoints, index) || `Waypoint ${index + 1}`}
                    lockedMessage={(typeof audioLocked === 'function' ? audioLocked(index) : '') || ''}
                    isLive={isLive}
                    onImport={(url) => onFinalAudioImport(wp.waypoint_uid, index, url)}
                    onUndo={() => onFinalAudioUndo(wp.waypoint_uid, index)}
                  />
                )}

                {expanded === index && (
                  <div className="px-4 pb-4 border-t border-slate-600 pt-4 space-y-3">
                    {/* Claude polish (2026-12-13): Reviewed tick, the raw machine
                        translation folded away, and a way to put one text back. Only
                        appears once this stop actually has a polish record. */}
                    {(polishStops.some((s) => s.uid === polishStopKey(wp, index)) || onPolishStop) && (
                      <StopPolishReview
                        waypoint={wp}
                        stopRow={polishStops.find((s) => s.uid === polishStopKey(wp, index)) || null}
                        titleField={wp.segment_title ? 'segment_title' : 'name'}
                        onReviewed={(checked) => onStopReviewed && onStopReviewed(polishStopKey(wp, index), checked)}
                        onPolish={onPolishStop ? () => onPolishStop(polishStopKey(wp, index)) : null}
                        onUseRaw={(field, rawValue) => {
                          if (field.startsWith('caption:')) {
                            const captions = Array.isArray(wp.image_captions) ? [...wp.image_captions] : [];
                            captions[Number(field.slice(8))] = rawValue;
                            updateWaypoint(index, 'image_captions', captions);
                            return;
                          }
                          updateWaypoint(index, field, rawValue);
                        }}
                      />
                    )}
                    {isNarrator ? (
                      <>
                        {/* Read-only context for narrators */}
                        <div className="grid grid-cols-2 gap-3">

                          <div>
                            <Label className="text-slate-400 text-xs mb-1 block">Role</Label>
                            <Input value={getRoleLabel(wp.waypoint_role)} readOnly className="bg-slate-800 border-slate-600 text-slate-400 h-8 text-sm" />
                          </div>
                          <div>
                            <Label className="text-slate-400 text-xs mb-1 block">Elevation (m)</Label>
                            <Input
                              value={wp.elevation != null ? Math.round(wp.elevation) : '—'}
                              readOnly
                              className="bg-slate-800 border-slate-600 text-amber-400 font-medium h-8 text-sm"
                            />
                          </div>
                        </div>
                        <div>
                          <Label className="text-slate-400 text-xs mb-1 block">Location Title</Label>
                          <Input value={wp.segment_title || ''} readOnly className="bg-slate-800 border-slate-600 text-slate-300 h-8 text-sm" />
                        </div>
                        {wp.description && (
                          <div>
                            <Label className="text-slate-400 text-xs mb-1 block">Description</Label>
                            <Input value={wp.description} readOnly className="bg-slate-800 border-slate-600 text-slate-300 h-8 text-sm" />
                          </div>
                        )}
                        {/* Per Enda (2026-12-15): in every clone the photos are locked (they
                            come from the master, in the master's order), but the caption under
                            each photo stays editable — it is the narrator's translation work,
                            and narrators may save image_captions (narratorWalkFields.ts). */}
                        <WaypointCaptionEditor
                          waypoint={wp}
                          onCaptionChange={(i, val) => updateWaypoint(index, { image_captions: setWaypointCaption(wp, i, val) })}
                        />

                        {/* Editable: Narration Script & TTS */}
                        <NarrationTtsEditor
                          canDownload={canDownloadAudio}
                          // Per the Hebrew narrator's request (2026-11-12): without the
                          // clone's own id, NarrationTtsEditor can neither fetch this stop's
                          // English master script nor clear the English reference for the
                          // whole tour — a walkabout/driveabout clone had no reference at all.
                          currentWalkId={walkId}
                          audioLocked={typeof audioLocked === 'function' ? audioLocked(index) : audioLocked}
                          script={wp.narration_script || ''}
                          audioUrl={wp.audio_clip_url || ''}
                          onScriptChange={(val) => updateWaypoint(index, 'narration_script', val)}
                          onAudioChange={(val) => {
                            // Per Enda's follow-up 53 report: these three fields are set
                            // atomically in ONE updateWaypoint call now — see the long
                            // comment on updateWaypoint above for why three SEPARATE calls
                            // here used to silently discard audio_clip_url and
                            // trigger_audio, keeping only waypoint_done (the last call).
                            updateWaypoint(index, val
                              // Per Enda's follow-up 44 report: "finished narrating this
                              // waypoint" and "waypoint marked as done" are the same
                              // moment in practice, not two separate steps — this fires
                              // only once, right when Finalize Narration Audio actually
                              // succeeds (a real url comes back), same as TourSimulator.jsx.
                              ? { audio_clip_url: val, trigger_audio: true, waypoint_done: true }
                              : { audio_clip_url: val });
                          }}
                          onAutoSave={onAutoSave}
                          fixedLanguage={targetLanguage}
                          waypointSegmentId={depositoryKey}
                          waypointSegmentTitle={wp.segment_title}
                          // Per Enda's follow-up 202 request: a Narrator must not be
                          // able to change actual wording through the per-subsection
                          // "Edit this part's script" box — see NarrationTtsEditor.jsx's
                          // own hasWordingChange comment for the full reasoning. This
                          // instance only ever renders inside the isNarrator branch
                          // above, so it's always true here — passed explicitly rather
                          // than relying on that, in case this ever gets restructured.
                          isNarrator={isNarrator}
                        />

                        {/* Editable: Audio Trigger Fields */}
                        <AudioTriggerFields
                          canDownload={canDownloadAudio}
                          wp={wp}
                          onChange={(field, value) => updateWaypoint(index, field, value)}
                        />
                      </>
                    ) : (
                      <>
                        {/* Admin: all fields except narration_script; simple audio upload */}
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <Label className="text-slate-400 text-xs mb-1 block">Latitude</Label>
                            <Input
                              type="number" step="0.000001"
                              value={wp.lat}
                              onChange={e => updateWaypoint(index, 'lat', parseFloat(e.target.value))}
                              className="bg-slate-700 border-slate-500 text-white font-mono h-8 text-sm"
                            />
                          </div>
                          <div>
                            <Label className="text-slate-400 text-xs mb-1 block">Longitude</Label>
                            <Input
                              type="number" step="0.000001"
                              value={wp.lng}
                              onChange={e => updateWaypoint(index, 'lng', parseFloat(e.target.value))}
                              className="bg-slate-700 border-slate-500 text-white font-mono h-8 text-sm"
                            />
                          </div>
                          <div>
                            <Label className="text-slate-400 text-xs mb-1 block">Elevation (m)</Label>
                            <Input
                              value={wp.elevation != null ? Math.round(wp.elevation) : '—'}
                              readOnly
                              className="bg-slate-800 border-slate-600 text-amber-400 font-medium h-8 text-sm"
                            />
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <Label className="text-slate-400 text-xs mb-1 block">Waypoint Role</Label>
                            <Select value={wp.waypoint_role} onValueChange={v => updateWaypoint(index, 'waypoint_role', v)}>
                              <SelectTrigger className="bg-slate-700 border-slate-500 text-white h-8 text-sm">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {ROLES.map(r => (
                                  <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <div>
                            <Label className="text-slate-400 text-xs mb-1 block">Segment Number</Label>
                            <Input
                              type="text" inputMode="numeric" pattern="[0-9]*"
                              value={wp.segment_number || ''}
                              onChange={e => updateWaypoint(index, 'segment_number', e.target.value.replace(/\D/g, ''))}
                              className="bg-slate-700 border-slate-500 text-white font-mono h-8 text-sm"
                            />
                          </div>
                        </div>
                        <div>
                          {/* Per Enda (2026-11-24): in an RTL clone the English original sits
                              above the box, which holds the translation — see
                              WaypointEnglishReference. */}
                          <WaypointEnglishReference
                            walkId={walkId}
                            targetLanguage={targetLanguage}
                            masterWp={masterWaypoints ? masterWaypoints[index] || null : null}
                            unavailable={!masterWaypoints}
                            field="segment_title"
                          />
                          <Label className="text-slate-400 text-xs mb-1 block">Location Title</Label>
                          <Input
                            value={wp.segment_title || ''}
                            onChange={e => updateWaypoint(index, 'segment_title', e.target.value)}
                            className="bg-slate-700 border-slate-500 text-white h-8 text-sm"
                          />
                        </div>
                        {/* Short note shown to the customer at this point (walk key-point list
                            and map popup, and as segment context in the driving player):
                            what to look out for here — a particular flower, the vulture
                            nests — or a plain instruction like "turn left at this
                            crossroads". Same field for every tour type; the GPX <desc> tag
                            fills it on import. */}
                        <div>
                          <WaypointEnglishReference
                            walkId={walkId}
                            targetLanguage={targetLanguage}
                            masterWp={masterWaypoints ? masterWaypoints[index] || null : null}
                            unavailable={!masterWaypoints}
                            field="description"
                          />
                          <Label className="text-slate-400 text-xs mb-1 block">Description</Label>
                          <AutoGrowTextarea
                            rows={2}
                            value={wp.description || ''}
                            onChange={e => updateWaypoint(index, 'description', e.target.value)}
                            placeholder="What to look for here, or a simple instruction (e.g. turn left at the crossroads)"
                            className="bg-slate-700 border-slate-500 text-white text-sm"
                          />
                        </div>
                        <div>
                          <Label className="text-slate-400 text-xs mb-1 block">Average Segment Speed (km/h)</Label>
                          <Input
                            type="number" step="0.1"
                            value={wp.avg_segment_speed_kmh ?? defaultSpeed}
                            onChange={e => updateWaypoint(index, 'avg_segment_speed_kmh', e.target.value === '' ? null : parseFloat(e.target.value))}
                            className="bg-slate-700 border-slate-500 text-white h-8 text-sm"
                          />
                        </div>
                        <div>
                          {isClone ? (
                            // Per Enda (2026-12-15): photos are locked in every clone, for an
                            // Admin too — they are managed in the master and pushed to the
                            // clones in the master's order. Captions stay editable and stay
                            // with their own photo.
                            getWaypointImages(wp).length > 0
                              ? <WaypointCaptionEditor
                                  waypoint={wp}
                                  onCaptionChange={(i, val) => updateWaypoint(index, { image_captions: setWaypointCaption(wp, i, val) })}
                                />
                              : <p className="text-xs text-slate-500">No photos at this stop in the master tour.</p>
                          ) : (<>
                          <Label className="text-slate-400 text-xs mb-1 block">Photos ({getWaypointImages(wp).length}/{MAX_WAYPOINT_IMAGES})</Label>
                          <WaypointPhotoGrid
                            waypoint={wp}
                            uploading={uploadingImageIndex === index}
                            onAdd={(file) => handleImageUpload(file, index)}
                            onRemove={(i) => removeImage(index, i)}
                            onCaptionChange={(i, val) => updateWaypoint(index, { image_captions: setWaypointCaption(wp, i, val) })}
                            onMove={(from, to) => moveImage(index, from, to)}
                          />
                          </>)}
                        </div>

                        {/* Guide tour only (Enda, 2026-12-20): this stop's how-to video. */}
                        {guideTour && (
                          <WaypointVideoField
                            value={wp.video_url || ''}
                            onChange={(url) => updateWaypoint(index, { video_url: url })}
                          />
                        )}

                        {/* Audio-only blocks — never rendered for a Walk/Hike. */}
                        {audioEnabled && (<>
                        {/* Narration Script & TTS generation */}
                        <NarrationTtsEditor
                          canDownload={canDownloadAudio}
                          // Same as the narrator branch above — the clone's own id, so the
                          // English reference and its one-time removal behave identically.
                          currentWalkId={walkId}
                          audioLocked={typeof audioLocked === 'function' ? audioLocked(index) : audioLocked}
                          script={wp.narration_script || ''}
                          audioUrl={wp.audio_clip_url || ''}
                          onScriptChange={(val) => updateWaypoint(index, 'narration_script', val)}
                          onAudioChange={(val) => {
                            // Per Enda's follow-up 53 report: these three fields are set
                            // atomically in ONE updateWaypoint call now — see the long
                            // comment on updateWaypoint above for why three SEPARATE calls
                            // here used to silently discard audio_clip_url and
                            // trigger_audio, keeping only waypoint_done (the last call).
                            updateWaypoint(index, val
                              // Per Enda's follow-up 44 report: "finished narrating this
                              // waypoint" and "waypoint marked as done" are the same
                              // moment in practice, not two separate steps — this fires
                              // only once, right when Finalize Narration Audio actually
                              // succeeds (a real url comes back), same as TourSimulator.jsx.
                              ? { audio_clip_url: val, trigger_audio: true, waypoint_done: true }
                              : { audio_clip_url: val });
                          }}
                          onAutoSave={onAutoSave}
                          fixedLanguage={targetLanguage}
                          waypointSegmentId={depositoryKey}
                          waypointSegmentTitle={wp.segment_title}
                        />

                        {/* Audio activation radius and bearing */}
                        <div className="bg-slate-800/50 rounded-lg border border-red-600/30 p-3 space-y-3">
                          <div className="flex items-center gap-2">
                            <Compass className="w-4 h-4 text-red-400" />
                            <Label className="text-slate-300 text-sm font-medium">Audio Activation Radius & Bearing</Label>
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <Label className="text-slate-400 text-xs mb-1 block">Trigger Radius (m)</Label>
                              <Input
                                type="number" min="10" max="2000" step="5"
                                value={wp.trigger_radius_m ?? 30}
                                onChange={e => updateWaypoint(index, 'trigger_radius_m', e.target.value === '' ? 30 : Number(e.target.value))}
                                className="bg-slate-700 border-slate-500 text-white h-8 text-sm"
                              />
                            </div>
                            <div>
                              <Label className="text-slate-400 text-xs mb-1 block">Bearing Direction (0–359°)</Label>
                              <Input
                                type="number" min="0" max="359"
                                value={wp.bearing_direction ?? 0}
                                onChange={e => updateWaypoint(index, 'bearing_direction', e.target.value === '' ? 0 : Math.max(0, Math.min(359, Number(e.target.value))))}
                                className="bg-slate-700 border-slate-500 text-white h-8 text-sm font-mono"
                              />
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <Label className="text-slate-400 text-xs mb-1 block">Bearing Tolerance (°)</Label>
                              <Input
                                type="number" min="0" max="180"
                                value={wp.bearing_tolerance ?? 30}
                                onChange={e => updateWaypoint(index, 'bearing_tolerance', e.target.value === '' ? 30 : Math.max(0, Math.min(180, Number(e.target.value))))}
                                className="bg-slate-700 border-slate-500 text-white h-8 text-sm font-mono"
                              />
                            </div>
                            <div className="flex items-center justify-between pt-4">
                              <Label className="text-slate-400 text-xs">Use Bearing</Label>
                              <Switch
                                checked={wp.use_bearing ?? false}
                                onCheckedChange={v => updateWaypoint(index, 'use_bearing', v)}
                              />
                            </div>
                          </div>
                          <p className="text-xs text-slate-500">
                            Radius and bearing are also editable in the simulator — drag the white arrow to rotate bearing, drag the circle edge to resize radius.
                          </p>
                        </div>
                        </>)}
                      </>
                    )}

                    {usesDepository && wp.segment_id && (wp.narration_script || '').trim() && (
                      <div className="pt-2 border-t border-slate-600 flex items-center justify-between gap-2 text-xs">
                        {importFiles.some((f) => f.segment_id === depositoryKey) ? (
                          <span className="flex items-center gap-1.5 text-emerald-400">
                            <FileCheck className="w-3.5 h-3.5" /> In the shared depository — narrators auto-download this on clone.
                          </span>
                        ) : (
                          <span className="text-slate-500">Not yet in the shared depository.</span>
                        )}
                        <Button
                          type="button" size="sm" variant="outline"
                          onClick={() => handleManualDepositoryUpload(wp, segGroup, index)}
                          disabled={!walkId || uploadingDepositoryFor === depositoryKey}
                          title={!walkId ? 'Save this tour first' : 'Push the current script into the shared depository, replacing any earlier file for this waypoint'}
                          className="bg-blue-700/30 hover:bg-blue-700/50 border-blue-600/50 text-slate-200 gap-1.5 shrink-0"
                        >
                          {uploadingDepositoryFor === depositoryKey ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                          {importFiles.some((f) => f.segment_id === depositoryKey) ? 'Replace' : 'Add'}
                        </Button>
                      </div>
                    )}

                    <div className="pt-2 border-t border-slate-600">
                      <Button
                        onClick={() => {
                          updateWaypoint(index, 'waypoint_done', true);
                          // Per follow-up 40: this used to only flip the flag in this
                          // component's own in-memory form — request a real server save
                          // right now instead of relying on the narrator to separately
                          // remember to click Save Route afterwards.
                          onAutoSave?.();
                          // Per Enda (follow-up 72): auto-export the finished script as
                          // a .odt the moment a waypoint is marked done — see
                          // buildNarrationExportFilename/downloadScriptAsOdt above.
                          // English originals only, admins only (usesDepository, above):
                          // the file is what narrators translate from. Skipped entirely when there's no script text
                          // yet, so marking a GPS-only waypoint (no narration) done
                          // never downloads an empty file.
                          if (usesDepository && (wp.narration_script || '').trim()) {
                            const exportFilename = buildNarrationExportFilename(wp, segGroup, index);
                            downloadScriptAsOdt(wp.narration_script, exportFilename);
                            // Per Enda: the same file, pushed straight into the shared
                            // depository so narrators auto-download it on their clone
                            // instead of being emailed it — see uploadToImportDepository
                            // above. Only fires when this waypoint actually has a real
                            // segment_id (every waypoint should by the time it's done,
                            // via the auto-fill effect above) and a real saved walkId —
                            // skipped quietly otherwise, same as a brand-new unsaved tour
                            // already skips other walkId-dependent actions.
                            if (wp.segment_id && walkId) {
                              uploadToImportDepository(walkId, depositoryKey, wp.narration_script, exportFilename, { label: uniqueWaypointSegmentId(waypoints, index) })
                                .then((entry) => mergeImportFileEntry(entry));
                            }
                          }
                          setExpanded(null);
                        }}
                        variant="outline"
                        className="w-full bg-blue-700/30 hover:bg-blue-700/50 border-blue-600/50 text-amber-400 hover:text-amber-300 gap-2"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        Mark Waypoint as Done
                      </Button>
                    </div>

                    {onSave && (
                      <div className="pt-2 border-t border-slate-600">
                        <Button
                          onClick={async () => {
                            const ok = await onSave();
                            // Per Enda's report (2026-09-06): sweep any now-orphaned
                            // depository files once the route's own save has genuinely
                            // gone through — see pruneImportDepository's own comment.
                            // Admin-only (same boundary as manageTourImportFiles'
                            // 'remove' action), and deliberately not awaited — cleanup
                            // should never make Save Route itself feel slower.
                            if (ok && usesDepository) {
                              pruneImportDepository(walkId, waypoints, importFiles, onImportFilesChange);
                            }
                          }}
                          disabled={saving}
                          className="w-full bg-amber-500 hover:bg-amber-600 gap-2"
                        >
                          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                          Save Route
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>
                )}
              </Draggable>
              </React.Fragment>
              );
              })}
                {provided.placeholder}
              </div>
              )}
              </Droppable>
              </DragDropContext>
              </>
              )}

              {/* Per Enda: the old Segment Script Manager/Editor combined several waypoints'
                  scripts into one script that was never actually wired back onto any
                  waypoint's own audio — editing break tags there didn't change what the
                  simulator or the real tour played. It's been removed from here. Break
                  tags and audio are now edited directly per waypoint above. Testing
                  against real narration pacing is done in the "Narrate & Simulate" tab,
                  which every Admin and Narrator uses for that purpose — see follow-up 65
                  in the changelog for why the separate "Test Location in Simulator"
                  popup that used to live here was removed. */}
              </div>
              );
              }