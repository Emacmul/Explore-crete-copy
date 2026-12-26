import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { AlertTriangle, CheckCircle2, Loader2, Undo2, Upload, X } from 'lucide-react';
import { base44 } from '@/api/base44Client';
import { toast } from '@/components/ui/use-toast';
import { otherWaypointInFileName } from '@/lib/finalAudio';
import AudioLockedNotice from './AudioLockedNotice';

// Import the final (PCV) audio of ONE waypoint, with a one-step Undo (Enda, 2026-12-26).
// Replaces the separate "Update Audio" screen. Admin only: the parent never renders it for a
// narrator, and the server ignores final_audio_applied in anything a narrator saves.
// Nothing changes until "Use this audio" is clicked.

// Same script and same pauses, so the lengths should nearly match. Only ever a warning.
const LENGTH_WARNING_S = 1;

function readDuration(src) {
  return new Promise((resolve, reject) => {
    const audio = new Audio();
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => resolve(Number.isFinite(audio.duration) ? audio.duration : null);
    audio.onerror = () => reject(new Error('This file cannot be played. Please choose an MP3 or WAV file.'));
    audio.src = src;
  });
}

const seconds = (s) => (s == null ? 'length unknown' : `${s.toFixed(1)} seconds`);

export default function FinalAudioPanel({ wp, label, onImport, onUndo, lockedMessage = '', isLive = false }) {
  const [chosen, setChosen] = useState(null); // { file, url, newLength, oldLength }
  const [busy, setBusy] = useState(''); // '' | 'reading' | 'uploading'
  const chosenUrlRef = useRef('');
  const inputRef = useRef(null);
  const mountedRef = useRef(true);

  const clearChosen = () => {
    if (chosenUrlRef.current) URL.revokeObjectURL(chosenUrlRef.current);
    chosenUrlRef.current = '';
    setChosen(null);
  };
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (chosenUrlRef.current) URL.revokeObjectURL(chosenUrlRef.current);
    };
  }, []);

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    clearChosen();
    setBusy('reading');
    const url = URL.createObjectURL(file);
    try {
      const [newLength, oldLength] = await Promise.all([
        readDuration(url),
        wp.audio_clip_url ? readDuration(wp.audio_clip_url).catch(() => null) : null,
      ]);
      if (!mountedRef.current) { URL.revokeObjectURL(url); return; }
      chosenUrlRef.current = url;
      setChosen({ file, url, newLength, oldLength });
    } catch (err) {
      URL.revokeObjectURL(url);
      toast({ variant: 'destructive', title: 'Could not open that file', description: err.message });
    }
    setBusy('');
  };

  const handleUse = async () => {
    setBusy('uploading');
    try {
      const { file_url } = await base44.integrations.Core.UploadFile({ file: chosen.file });
      if (!/^https:\/\//i.test(file_url || '')) throw new Error('The upload did not finish. Please try again.');
      onImport(file_url);
      clearChosen();
    } catch (err) {
      toast({
        variant: 'destructive',
        title: `${label}: the audio was not imported`,
        description: `Nothing has changed. ${err?.message || 'Please try again.'}`,
      });
    }
    setBusy('');
  };

  if (lockedMessage) {
    return <div className="border-t border-slate-600 p-4"><AudioLockedNotice compact message={lockedMessage} /></div>;
  }

  const isFinal = !!wp.final_audio_applied && !!wp.audio_clip_url;
  const previous = wp.previous_audio;
  // The server refuses a save that puts a live tour back on draft audio. Say so up front.
  const undoBlocked = !!previous && isLive && !previous.final_audio_applied;
  const otherCode = chosen ? otherWaypointInFileName(chosen.file.name, label) : '';
  const difference = chosen?.newLength != null && chosen?.oldLength != null ? chosen.newLength - chosen.oldLength : null;

  return (
    <div className="border-t border-slate-600 bg-slate-800/60 p-4 space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <span className={`text-sm font-medium ${isFinal ? 'text-emerald-300' : 'text-amber-300'}`}>
          {isFinal ? 'Final audio' : (wp.audio_clip_url ? 'Draft audio' : 'No audio yet')}
        </span>
        {wp.audio_clip_url && <audio controls preload="none" src={wp.audio_clip_url} className="h-9 max-w-full" aria-label={`Current audio of ${label}`} />}
      </div>

      {chosen ? (
        <div className="rounded-lg border border-blue-600/50 bg-slate-900/60 p-3 space-y-3">
          <p className="text-sm text-slate-200 break-all">New audio for <strong>{label}</strong>: {chosen.file.name}</p>
          <audio controls src={chosen.url} className="h-9 max-w-full" aria-label={`New audio for ${label}`} />
          <p className="text-xs text-slate-400">
            New: {seconds(chosen.newLength)}{wp.audio_clip_url ? ` · Current: ${seconds(chosen.oldLength)}` : ''}
          </p>
          {otherCode && (
            <p role="alert" className="flex items-start gap-2 text-sm text-red-300">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              Is this the right file? Its name says {otherCode}, but this is {label}.
            </p>
          )}
          {difference != null && Math.abs(difference) > LENGTH_WARNING_S && (
            <p className="flex items-start gap-2 text-sm text-amber-300">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              It is {Math.abs(difference).toFixed(1)} seconds {difference > 0 ? 'longer' : 'shorter'} than the current audio.
            </p>
          )}
          <div className="flex gap-2 flex-wrap">
            <Button type="button" size="sm" onClick={handleUse} disabled={!!busy} className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              {busy ? 'Importing…' : 'Use this audio'}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={clearChosen} disabled={!!busy} className="text-slate-300 hover:text-white hover:bg-slate-700 gap-1.5">
              <X className="w-4 h-4" /> Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2 flex-wrap">
          <Button type="button" size="sm" onClick={() => inputRef.current?.click()} disabled={!!busy} className="bg-blue-700/30 hover:bg-blue-700/50 border border-blue-600/50 text-amber-400 hover:text-amber-300 gap-1.5">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            {busy ? 'Opening…' : 'Import final audio'}
          </Button>
          <input ref={inputRef} type="file" accept="audio/*,.mp3,.wav,.m4a,.ogg" className="hidden" onChange={handleFile} aria-label={`Final audio file for ${label}`} />
          {previous && (
            <Button type="button" size="sm" onClick={onUndo} disabled={!!busy || undoBlocked} className="bg-slate-700 hover:bg-slate-600 text-slate-200 gap-1.5">
              <Undo2 className="w-4 h-4" /> Undo: put the previous audio back
            </Button>
          )}
        </div>
      )}
      {!chosen && undoBlocked && (
        <p className="text-xs text-slate-400">Undo is not possible while this tour is published, because the previous audio was not final. Unpublish the tour first.</p>
      )}
    </div>
  );
}
