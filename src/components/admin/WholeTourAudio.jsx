import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { AlertTriangle, Download, Headphones, Loader2, X } from 'lucide-react';
import ListenOnlyPlayer from '@/components/ui/ListenOnlyPlayer';
import { buildWholeTourAudio, collectTourClips } from '@/lib/wholeTourAudio';

// "Listen to the whole tour": every waypoint's audio joined into one file, to play here or
// download (Enda, 2026-12-29). Narrators can listen to their own translations, but only an
// admin (`canDownload`) can download. Works on an unpublished tour, and changes nothing in it.

function clock(total) {
  const s = Math.round(total);
  const two = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

export default function WholeTourAudio({ form, masterWaypoints = null, canDownload = false }) {
  const { clips, missing } = collectTourClips(form.waypoints, masterWaypoints, { byScript: !canDownload });
  const drafts = clips.filter((c) => !c.final).length;
  // Changes whenever a clip is replaced, added, removed or moved.
  const version = clips.map((c) => `${c.label}|${c.url}`).join('\n');

  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null); // { url, size, seconds, chapters, version }
  const [playingIndex, setPlayingIndex] = useState(0);
  const abortRef = useRef(null);
  const urlRef = useRef('');
  const audioRef = useRef(null);

  const dropResult = () => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = '';
    setResult(null);
  };
  useEffect(() => () => {
    abortRef.current?.abort();
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
  }, []);

  if (clips.length === 0) return null;

  const outdated = !!result && result.version !== version;

  const handleBuild = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    dropResult();
    setError('');
    setPlayingIndex(0);
    setProgress({ step: 'load', done: 0, total: clips.length });
    try {
      const { blob, seconds, chapters } = await buildWholeTourAudio(clips, { onProgress: setProgress, signal: controller.signal });
      if (controller.signal.aborted) return;
      urlRef.current = URL.createObjectURL(blob);
      setResult({ url: urlRef.current, size: blob.size, seconds, chapters, version });
    } catch (err) {
      if (!controller.signal.aborted) setError(err?.message || 'The audio could not be made. Please try again.');
    } finally {
      if (abortRef.current === controller) setProgress(null);
    }
  };

  const followTime = (seconds) => {
    const t = seconds + 0.05;
    let i = result.chapters.length - 1;
    while (i > 0 && result.chapters[i].start > t) i--;
    setPlayingIndex(i);
  };

  const jumpTo = (i) => {
    setPlayingIndex(i);
    if (!audioRef.current) return;
    if (!canDownload) { audioRef.current.playFrom(result.chapters[i].start); return; }
    audioRef.current.currentTime = result.chapters[i].start;
    audioRef.current.play().catch(() => {});
  };

  const tourName = [form.code, form.name, form.clone_of ? form.target_language : ''].filter(Boolean).join(' - ');
  const fileName = `${tourName.replace(/[\\/:*?"<>|]+/g, '-') || 'Tour'} - whole tour - ${new Date().toLocaleDateString('en-CA')}.wav`;

  return (
    <section aria-label="Whole tour audio" className="bg-slate-800 rounded-xl border-2 border-amber-500/60 p-4 mb-6 space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <Headphones className="w-6 h-6 text-amber-400 shrink-0" />
        <div className="flex-1 min-w-[200px]">
          <h3 className="text-white font-semibold">Listen to the whole tour</h3>
          <p className="text-sm text-slate-300">
            {!canDownload ? 'Hear all your audio one after the other, from start to finish.' : (<>
              {clips.length} audio clips, joined into one file.
              {drafts === 0 ? ' All final audio.' : drafts === clips.length ? ' All draft audio.' : ` ${clips.length - drafts} final, ${drafts} draft.`}
            </>)}
          </p>
        </div>
        {progress ? (
          <Button type="button" onClick={() => { abortRef.current?.abort(); setProgress(null); }} className="bg-slate-700 hover:bg-slate-600 text-slate-200 gap-2">
            <X className="w-4 h-4" /> Cancel
          </Button>
        ) : (!result || outdated) && (
          <Button type="button" onClick={handleBuild} className="bg-amber-500 hover:bg-amber-600 text-white gap-2">
            <Headphones className="w-4 h-4" /> {!canDownload ? 'Get the audio ready' : outdated ? 'Make the file again' : 'Make one audio file'}
          </Button>
        )}
      </div>

      {missing.length > 0 && (
        <p className="flex items-start gap-2 text-sm text-amber-300">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          {canDownload ? 'No audio yet, so not in the file' : 'These waypoints have no audio yet'}: {missing.join(', ')}
        </p>
      )}

      {progress && (
        <div role="status" className="space-y-1.5">
          <p className="flex items-center gap-2 text-sm text-slate-200">
            <Loader2 className="w-4 h-4 animate-spin" />
            {progress.step === 'load' ? 'Step 1 of 2: getting the clips' : 'Step 2 of 2: joining the clips'} ({progress.done} of {progress.total})
          </p>
          <div className="h-2 rounded bg-slate-700 overflow-hidden">
            <div className="h-full bg-amber-500 transition-all" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="flex items-start gap-2 text-sm text-red-300">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> {error}
        </p>
      )}

      {result && outdated && (
        <p className="text-sm text-amber-300">{canDownload
          ? "The tour's audio has changed since this file was made. Make it again to hear the changes."
          : 'You have changed some audio. Click “Get the audio ready” again to hear it.'}</p>
      )}

      {result && !outdated && (
        <div className="space-y-3">
          {canDownload
            ? <audio ref={audioRef} controls src={result.url} onTimeUpdate={(e) => followTime(e.currentTarget.currentTime)} className="w-full" aria-label="Whole tour" />
            : <ListenOnlyPlayer ref={audioRef} src={result.url} onTime={followTime} label="Whole tour" />}
          <div className="flex items-center gap-3 flex-wrap">
            <label className="flex items-center gap-2 text-sm text-slate-300 flex-1 min-w-[220px]">
              <span className="shrink-0">Now at:</span>
              <select
                value={playingIndex}
                onChange={(e) => jumpTo(Number(e.target.value))}
                className="flex-1 min-w-0 bg-slate-700 border border-slate-500 text-white rounded-md h-9 px-2 text-sm"
              >
                {result.chapters.map((c, i) => (
                  <option key={i} value={i}>{clock(c.start)} · {c.label}{c.title ? ` · ${c.title}` : ''}</option>
                ))}
              </select>
            </label>
            {canDownload && <Button asChild className="bg-emerald-600 hover:bg-emerald-700 text-white gap-2">
              <a href={result.url} download={fileName}>
                <Download className="w-4 h-4" /> Download ({clock(result.seconds)}, {Math.max(1, Math.round(result.size / 1048576))} MB)
              </a>
            </Button>}
          </div>
        </div>
      )}
    </section>
  );
}
