import React, { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { getWaypointImages, getWaypointCaptions } from '@/lib/waypointImages';

// Read-only reference photos with an EDITABLE caption input under each — for every CLONE
// editor (Walk, WalkAbout, DriveAbout), where the photos themselves are master-managed (an
// Admin adds/removes/reorders them in the master; a clone never can) but the short caption
// under each photo is per-language narrator work the narrator translates.
//
// Per Enda (2026-12-16): a photo in a clone must still open full size when clicked, the
// same way it does in the master's photo grid. Click the photo, then click anywhere (or
// press Escape) to close it again.
export default function WaypointCaptionEditor({ waypoint, onCaptionChange, disabled }) {
  const images = getWaypointImages(waypoint);
  const captions = getWaypointCaptions(waypoint);
  const [preview, setPreview] = useState(null);
  const previewUrl = preview !== null ? images[preview] : null;

  useEffect(() => {
    if (preview === null) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setPreview(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview]);

  if (images.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-xs text-slate-400">Reference photos (Admin-managed) — click a photo to see it full size, and translate the caption under each.</p>
      <div className="flex flex-wrap gap-2 items-start">
        {images.map((url, i) => (
          <div key={i} className="flex flex-col gap-1 shrink-0 w-20">
            <button
              type="button"
              onClick={() => setPreview(i)}
              title="Click to see this photo full size"
              className="w-20 h-20 rounded-lg overflow-hidden border border-slate-600 shrink-0 block cursor-zoom-in"
            >
              <img src={url} alt="waypoint" draggable={false} className="w-full h-full object-cover" />
            </button>
            <input
              type="text"
              value={captions[i] || ''}
              onChange={(e) => onCaptionChange(i, e.target.value)}
              placeholder="Caption"
              maxLength={140}
              disabled={disabled}
              className="w-20 text-[11px] leading-tight bg-slate-700 border border-slate-500 text-white rounded px-1 h-7 disabled:opacity-50"
            />
          </div>
        ))}
      </div>
      {previewUrl && (
        <div
          className="fixed inset-0 z-[9999] bg-black/90 flex items-center justify-center p-4"
          onClick={() => setPreview(null)}
        >
          <button
            type="button"
            onClick={() => setPreview(null)}
            title="Close"
            className="absolute top-4 right-4 bg-white/10 hover:bg-white/20 rounded-full p-2 text-white"
          >
            <X className="w-5 h-5" />
          </button>
          <figure className="max-w-5xl w-full" onClick={(e) => e.stopPropagation()}>
            <img
              src={previewUrl}
              alt={captions[preview] || 'waypoint photo'}
              className="max-h-[82vh] w-auto mx-auto rounded-lg object-contain"
            />
            <figcaption className="text-white text-center text-sm mt-3">
              {captions[preview] ? `${captions[preview]} · ` : ''}{preview + 1} of {images.length}
            </figcaption>
          </figure>
        </div>
      )}
    </div>
  );
}
