import React, { useState, useEffect, useRef } from 'react';
import { getCachedAudio } from '@/lib/offlineStorageService';
import LoopButton, { useLoop } from '@/components/ui/LoopButton';

/**
 * AudioPlayer — the single component that renders an HTML <audio> element.
 *
 * If the narration clip has been pre-downloaded for offline use, it plays from the
 * cached blob so the spoken audio works with no connection. Otherwise it streams
 * the remote URL as before.
 *
 * When migrating to native, replace this component with a native media view
 * (e.g. Capacitor Audio plugin's audio element). All audio rendering in the app
 * should go through this component rather than using <audio> directly.
 *
 * `withLoop` adds the "Play on a loop" button; see LoopButton.jsx for `stopLoopWhen`.
 */
export default function AudioPlayer({ src, className, withLoop = false, stopLoopWhen = false }) {
  const audioRef = useRef(null);
  const [playableSrc, setPlayableSrc] = useState(null);

  useEffect(() => {
    if (!src) { setPlayableSrc(null); return; }
    let objectUrl = null;
    let cancelled = false;

    getCachedAudio(src).then(blob => {
      if (cancelled) return;
      if (blob) {
        objectUrl = URL.createObjectURL(blob);
        setPlayableSrc(objectUrl);
      } else {
        setPlayableSrc(src);
      }
    }).catch(() => {
      if (!cancelled) setPlayableSrc(src);
    });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src]);

  const [looping, toggleLoop] = useLoop(audioRef, playableSrc, stopLoopWhen);

  if (!playableSrc) return null;
  const player = <audio ref={audioRef} controls src={playableSrc} className={className} />;
  if (!withLoop) return player;
  return (
    <div className="space-y-2">
      {player}
      <LoopButton looping={looping} onClick={toggleLoop} />
    </div>
  );
}