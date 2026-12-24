import { polishStopKey } from '@/lib/polishApi';
import React from 'react';
import { Input } from '@/components/ui/input';
import AutoGrowTextarea from '@/components/admin/AutoGrowTextarea';
import { Button } from '@/components/ui/button';
import { setWaypointCaption } from '@/lib/waypointImages';
import WaypointCaptionEditor from '@/components/admin/WaypointCaptionEditor';
import WaypointVideoField from '@/components/admin/WaypointVideoField';
import OriginalWaypointReference from '@/components/admin/OriginalWaypointReference';
import StopPolishReview from '@/components/admin/StopPolishReview';
import { useEnglishReferenceHidden } from '@/lib/englishReference';

// Per Enda (2026-10-22): the editor no longer translates on mount — ALL translation
// (tour-level fields + every waypoint name/description) is done in ONE parallel batch
// during clone creation (runCloneAutoTranslation in BackendShell), so the clone is
// already fully translated by the time this editor opens. This component is now a pure
// review/edit surface: it shows whatever the clone already holds, and the narrator's
// own "Translate" buttons (WalkEditor's General tab) cover any field the batch didn't
// finish. No "Preparing…" indicator, no per-field saves, no flicker between
// "saved" / "unsaved" as fields trickle in.
// Per Enda (2026-11-05): each stop now also shows the MASTER tour's English name and
// description, read-only, directly above the editable translated ones — a Walk/Hike clone
// arrives fully translated, so without this the narrator had only the translation on screen
// and nothing to check it against. `masterWaypoints` comes from WalkEditor's own masterWalk
// (getWalksForBackend already returns exactly name/description for a narrator's own walking
// master); matched by index, which is how clone creation and its translation batch preserve
// the waypoint list.
export default function WalkingCloneWaypointEditor({ walk, onChange, onAutoSave, masterWaypoints = null, polishStops = [], onStopReviewed = null, guideTour = false, canEditVideo = false , onPolishStop = null }) {
  const locked = !!walk.finished;
  const polishStopFor = (wp, index) => polishStops.find((s) => s.uid === polishStopKey(wp, index)) || null;
  // Per the Hebrew narrator's request (2026-11-12): the English stays beside every stop
  // until she removes it from the whole clone (EnglishReferenceBar in WalkEditor) — one
  // switch, every stop, no clearing it stop by stop.
  const [referenceHidden] = useEnglishReferenceHidden(walk.id);
  const update = (index, field, value) => onChange(walk.waypoints.map((wp, i) => i === index ? { ...wp, [field]: value } : wp));
  return <div className="space-y-4">
    <p className="text-sm text-slate-300">Review and edit the translated waypoint names and descriptions. Locations, codes and photos remain unchanged.</p>
    {walk.finished && <p className="text-sm text-amber-400">Submitted for review — an Admin must reopen this clone before editing.</p>}
    {!walk.waypoints.length && <p className="text-sm text-slate-400">This walk has no waypoints.</p>}
    {walk.waypoints.map((wp, index) => <section key={index} className="rounded-lg border border-slate-600 bg-slate-800 p-4 space-y-3">
      <h3 className="font-medium text-white">{wp.segment_id || `Waypoint ${index + 1}`}</h3>
      {/* Claude polish (2026-12-13): the Reviewed tick and the raw machine translation,
          folded away, with a button that puts one text back. */}
      <StopPolishReview
        waypoint={wp}
        stopRow={polishStopFor(wp, index)}
        titleField="name"
        disabled={locked}
        onReviewed={(checked) => onStopReviewed && onStopReviewed(polishStopKey(wp, index), checked)}
        onPolish={onPolishStop ? () => onPolishStop(polishStopKey(wp, index)) : null}
        onUseRaw={(field, rawValue) => {
          if (field.startsWith('caption:')) {
            update(index, 'image_captions', setWaypointCaption(wp, Number(field.slice(8)), rawValue));
            return;
          }
          update(index, field, rawValue);
        }}
      />
      {!referenceHidden && <OriginalWaypointReference original={masterWaypoints ? masterWaypoints[index] || null : null} />}
      <label className="block text-sm text-slate-300">Name<Input aria-label={`Waypoint ${index + 1} name`} value={wp.name || ''} disabled={locked} onChange={event => update(index, 'name', event.target.value)} className="bg-slate-700 border-slate-600 text-white" /></label>
      <label className="block text-sm text-slate-300">Description<AutoGrowTextarea aria-label={`Waypoint ${index + 1} description`} value={wp.description || ''} disabled={locked} onChange={event => update(index, 'description', event.target.value)} rows={3} className="bg-slate-700 border-slate-600 text-white" /></label>
      <WaypointCaptionEditor
        waypoint={wp}
        disabled={locked}
        onCaptionChange={(i, val) => update(index, 'image_captions', setWaypointCaption(wp, i, val))}
      />
      {/* Guide tour only (Enda, 2026-12-20): each language version has its own video per
          stop, uploaded by an Admin. Never shown to a narrator, and never accepted from one
          by the server either (video_url is not on the narrator write list). */}
      {guideTour && canEditVideo && <WaypointVideoField value={wp.video_url || ''} disabled={locked} onChange={url => update(index, 'video_url', url)} />}
      {/* One save control per location block, per Enda's request — saves the WHOLE
          walk through the editor's shared save mechanism (onAutoSave), so a save
          requested here never races another one and always reads the latest edits. */}
      <div className="flex justify-end pt-1 border-t border-slate-700">
        <Button
          type="button"
          size="sm"
          onClick={() => onAutoSave && onAutoSave()}
          disabled={locked || !onAutoSave}
          className="bg-amber-500 hover:bg-amber-600 gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Save Route
        </Button>
      </div>
    </section>)}
  </div>;
}