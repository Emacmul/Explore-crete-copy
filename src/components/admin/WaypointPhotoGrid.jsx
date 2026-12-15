import React, { useState } from 'react';
import { X, Loader2, ImagePlus, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  MAX_WAYPOINT_IMAGES,
  getWaypointImages,
  getWaypointCaptions,
} from '@/lib/waypointImages';

// Shared photo grid for every waypoint editor: a thumbnail with a short caption input
// under each photo, plus the add/remove/reorder controls. Captions are short, optional
// text shown to customers under the photo (WalkDetail list + lightbox) and to narrators as
// read-only context. The caller owns state; this component reports intents back via
// onAdd / onRemove / onCaptionChange / onMove so it works identically inside the
// new-waypoint form (local state) and the expanded-waypoint editor (lifted onChange).
//
// Per Enda (2026-12-12): clicking a thumbnail opens the photo full-size. The editing
// thumbnail is only 80px wide, far too small to tell one photo from another, which is
// how a wrong image got left in a master tour — the Admin needs to check the actual
// picture before trusting it. Clicking never removes anything; the small × still does.
//
// Per Enda (2026-12-15): the photos must be reorderable WITHOUT deleting and re-uploading
// them. Each thumbnail carries two small arrows that move it one place left or right; the
// caller applies the swap to both the photo list and its captions, so a caption always
// travels with its own photo. The first photo is the one customers see first, so the
// arrows are the whole ordering control — no drag handles, which misbehave on phones.
//
// Per Enda (2026-12-15, later): he needs to DRAG the photos into a new order on the
// computer. A photo can now be grabbed with the mouse and dropped on any other photo's
// place; its caption goes with it (same onMove as the arrows). Only the picture square is
// draggable, never the caption box, so selecting caption text with the mouse still works.
// The arrows stay for phones and tablets, where browser drag-and-drop doesn't work.
// Clones never show this grid: their photos are locked (see WaypointCaptionEditor).
export default function WaypointPhotoGrid({ waypoint, onAdd, onRemove, onCaptionChange, onMove, uploading }) {
  const images = getWaypointImages(waypoint);
  const captions = getWaypointCaptions(waypoint);
  const [preview, setPreview] = useState(null);
  const previewUrl = preview !== null ? images[preview] : null;
  const canReorder = typeof onMove === 'function' && images.length > 1;
  // Mouse drag-and-drop: which photo is being dragged, and which place it is over.
  const [dragFrom, setDragFrom] = useState(null);
  const [dragOver, setDragOver] = useState(null);
  const endDrag = () => { setDragFrom(null); setDragOver(null); };
  return (
    <div className="flex flex-wrap gap-2 items-start">
      {images.map((url, i) => (
        <div
          key={i}
          className="flex flex-col gap-1 shrink-0 w-20"
          onDragOver={canReorder ? (e) => {
            if (dragFrom === null) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (dragOver !== i) setDragOver(i);
          } : undefined}
          onDrop={canReorder ? (e) => {
            if (dragFrom === null) return;
            e.preventDefault();
            if (dragFrom !== i) onMove(dragFrom, i);
            endDrag();
          } : undefined}
        >
          <div
            draggable={canReorder}
            onDragStart={canReorder ? (e) => {
              setDragFrom(i);
              e.dataTransfer.effectAllowed = 'move';
              // Some browsers only start a drag when some data is attached.
              e.dataTransfer.setData('text/plain', String(i));
            } : undefined}
            onDragEnd={canReorder ? endDrag : undefined}
            className={`relative w-20 h-20 rounded-lg overflow-hidden border shrink-0 ${
              canReorder ? 'cursor-grab active:cursor-grabbing' : ''
            } ${dragFrom === i ? 'opacity-40' : ''} ${
              dragOver === i && dragFrom !== null && dragFrom !== i
                ? 'border-purple-400 ring-2 ring-purple-400'
                : 'border-slate-600'
            }`}
          >
            <button
              type="button"
              onClick={() => setPreview(i)}
              title={canReorder ? 'Click to see this photo full size, or drag it to a new place' : 'Click to see this photo full size'}
              className="w-full h-full block"
            >
              <img src={url} alt="waypoint" draggable={false} className="w-full h-full object-cover" />
            </button>
            <button
              type="button"
              onClick={() => onRemove(i)}
              title="Remove this photo"
              className="absolute top-0.5 right-0.5 bg-black/60 rounded-full p-0.5 text-white hover:bg-black/80"
            >
              <X className="w-3 h-3" />
            </button>
            {canReorder && (
              <div className="absolute bottom-0.5 left-0.5 right-0.5 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => onMove(i, i - 1)}
                  disabled={i === 0}
                  title="Move this photo earlier"
                  className="bg-black/60 rounded-full p-0.5 text-white hover:bg-black/80 disabled:opacity-25 disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-3 h-3" />
                </button>
                <span className="text-[10px] text-white/80 bg-black/50 rounded px-1">{i + 1}</span>
                <button
                  type="button"
                  onClick={() => onMove(i, i + 1)}
                  disabled={i === images.length - 1}
                  title="Move this photo later"
                  className="bg-black/60 rounded-full p-0.5 text-white hover:bg-black/80 disabled:opacity-25 disabled:cursor-not-allowed"
                >
                  <ChevronRight className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>
          <input
            type="text"
            value={captions[i] || ''}
            onChange={(e) => onCaptionChange(i, e.target.value)}
            placeholder="Caption"
            maxLength={140}
            className="w-20 text-[11px] leading-tight bg-slate-700 border border-slate-500 text-white rounded px-1 h-7"
          />
        </div>
      ))}
      {images.length < MAX_WAYPOINT_IMAGES && (
        <label className="flex flex-col items-center justify-center gap-1 cursor-pointer bg-slate-700 border border-dashed border-slate-500 rounded-lg w-20 h-20 shrink-0 text-slate-400 hover:text-white hover:border-slate-400 transition-colors text-xs text-center">
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImagePlus className="w-4 h-4" />}
          {!uploading && 'Add'}
          <input
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => e.target.files[0] && onAdd(e.target.files[0])}
            disabled={uploading}
          />
        </label>
      )}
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