import React from 'react';
import { Label } from '@/components/ui/label';

/**
 * The whole-tour switches on WalkEditor's admin General tab (Guide tour added 2026-12-20).
 *
 * Lifted out of WalkEditor.jsx (2026-12-13) because that file sits at the platform's
 * line limit — the behaviour is exactly the same as when it was inline: each switch is a
 * plain Yes/No button that writes one boolean onto the tour record through the parent's
 * `set`. Nothing here reads or writes anything else.
 */
export default function TourDisplayToggles({ form, set }) {
  return (
    <>
      {/* Per Enda's report: some WalkAbouts happen somewhere GPS simply doesn't work
          (inside Arkadi or Agia Triada monastery, the Fortezza in Rethymno, Aptera) —
          not just weak signal, genuinely unreliable. WalkAbouts already reuse the same
          engine as a Driving Tour (see isDrivingAudioTour in WalkEditor/DrivingTourPlayer.jsx),
          which already has a manual Play fallback for exactly this — but only the
          tour's first two waypoints are ever manual-only by default (the "get ready"
          intro and the first moving step, per follow-up 164). This toggle extends that
          to EVERY waypoint for a specific WalkAbout: no GPS watch is started at all, so
          there's no GPS/off-route warning that would otherwise misfire indoors, and
          every stop plays only from an explicit tap (the "Next stop" card or the Tour
          Stops list). WalkAbout only — a real Driving Tour (DDV) has working roads and
          never needs this; an ordinary Walk/Hike (WHT) doesn't use this engine at all.
          Confirmed with Enda: this is a whole-tour switch, never a per-waypoint one. */}
      {form.tour_category === 'WBT' && (
        <div>
          <Label className="text-slate-300 mb-1.5 block">Manual only (GPS unreliable)</Label>
          <div className="flex items-center gap-3 h-9 bg-slate-700 border border-slate-600 rounded-md px-3">
            <button
              type="button"
              onClick={() => set('manual_only_tour', !form.manual_only_tour)}
              className={`w-10 h-5 rounded-full transition-colors relative ${form.manual_only_tour ? 'bg-amber-500' : 'bg-slate-500'}`}
            >
              <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${form.manual_only_tour ? 'translate-x-5' : 'translate-x-0.5'}`} />
            </button>
            <span className="text-slate-300 text-sm">{form.manual_only_tour ? 'Yes' : 'No'}</span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Turn this on for a WalkAbout inside a building or site where GPS won't get a
            fix (a monastery, the Fortezza, Aptera). Every waypoint then needs a manual
            tap to play — the app never waits on GPS for this tour.
          </p>
        </div>
      )}

      {/* Guide tour (Enda, 2026-12-20) — ONLY for the app's own help guide, "Exploring
          Explore Crete". It is watched at home, stop by stop, as short videos: no route,
          no GPS, nothing to walk. With it on, the customer screen drops Stay Safe Offline,
          the safety notes, the map and the GPS ticking, and each stop shows its video.
          Every REAL tour must keep Stay Safe Offline: insurers require it, and some
          countries by law. So this switch is Admin-only (the whole block sits in the admin
          part of the General tab, and guide_tour is not on the narrator write list, so the
          server never accepts it from a narrator), Walk/Hike-type tours only, and turning
          it on asks for an explicit confirmation. */}
      {form.route_type !== 'driving_audio_tour' && (
        <div>
          <Label className="text-slate-300 mb-1.5 block">Guide tour (app help guide only)</Label>
          <div className="flex items-center gap-3 h-9 bg-slate-700 border border-slate-600 rounded-md px-3">
            <button
              type="button"
              onClick={() => {
                if (!form.guide_tour && !window.confirm('Only for the app help guide (Exploring Explore Crete).\n\nThis switches OFF Stay Safe Offline and the safety notes for this tour. Never use it for a real walk.\n\nTurn it on?')) return;
                set('guide_tour', !form.guide_tour);
              }}
              className={`w-10 h-5 rounded-full transition-colors relative ${form.guide_tour ? 'bg-red-500' : 'bg-slate-500'}`}
            >
              <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${form.guide_tour ? 'translate-x-5' : 'translate-x-0.5'}`} />
            </button>
            <span className="text-slate-300 text-sm">{form.guide_tour ? 'Yes' : 'No'}</span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Only for the app help guide. Each stop then shows a video, and the tour opens
            without Stay Safe Offline or safety notes. Never turn this on for a real walk.
          </p>
        </div>
      )}

      {/* Per Enda (2026-12-13): whether the CUSTOMER's map draws this tour's recorded
          route line. On for every tour by default — a Walk/Hike is followed by its line,
          and a DriveAbout's line is the road. Turned off for a tour whose recorded track
          isn't a route anyone walks: a WalkAbout is done stop by stop, and its track
          (recorded by a GPS watch) cuts across buildings and closes the gaps where the
          signal drifted, so on screen it reads as a badly drawn route. The customer then
          gets the street map and their own position dot only. The admin and narrator
          editors are unaffected — there the line is the surface waypoints are placed on.
          Read live from the tour's master record, so it applies to every narration
          language at once and needs no republish. */}
      <div>
        <Label className="text-slate-300 mb-1.5 block">Show route line to customers</Label>
        <div className="flex items-center gap-3 h-9 bg-slate-700 border border-slate-600 rounded-md px-3">
          <button
            type="button"
            onClick={() => set('show_route_line', form.show_route_line === false)}
            className={`w-10 h-5 rounded-full transition-colors relative ${form.show_route_line !== false ? 'bg-amber-500' : 'bg-slate-500'}`}
          >
            <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${form.show_route_line !== false ? 'translate-x-5' : 'translate-x-0.5'}`} />
          </button>
          <span className="text-slate-300 text-sm">{form.show_route_line !== false ? 'Yes' : 'No'}</span>
        </div>
        <p className="text-xs text-slate-500 mt-1">
          Turn this off for a tour whose recorded track isn't a route to follow (a WalkAbout
          done stop by stop): customers then see the map and their own position, without the
          line. The admin and narrator editors always show it.
        </p>
      </div>
    </>
  );
}