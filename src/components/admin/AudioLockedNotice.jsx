import React from 'react';
import { Lock } from 'lucide-react';
import { AUDIO_LOCK_MESSAGE, AUDIO_LOCK_TITLE } from '@/lib/tourAudioGate';

// Shown wherever an audio tool would otherwise be, for a WalkAbout/DriveAbout whose
// edited text file has not been imported yet — see src/lib/tourAudioGate.js for why.
// `compact` is for sitting at the top of a panel that keeps its text editor; the full
// version replaces a panel that is nothing but audio.
// (2026-12-24) The reason is now per waypoint, so callers pass the message to show.
export default function AudioLockedNotice({ compact = false, className = '', message = AUDIO_LOCK_MESSAGE, title = AUDIO_LOCK_TITLE }) {
  if (compact) {
    return (
      <div className={`flex items-start gap-2 rounded-lg border border-amber-600/40 bg-amber-950/30 px-3 py-2 ${className}`}>
        <Lock className="w-3.5 h-3.5 text-amber-400 mt-0.5 shrink-0" />
        <p className="text-xs text-amber-200 leading-snug">{message}</p>
      </div>
    );
  }
  return (
    <div className={`rounded-xl border border-amber-600/40 bg-amber-950/20 p-4 ${className}`}>
      <h3 className="flex items-center gap-2 text-amber-300 font-semibold text-sm">
        <Lock className="w-4 h-4" /> {title}
      </h3>
      <p className="mt-1 text-sm text-amber-100/80 leading-relaxed">{message}</p>
    </div>
  );
}