import React, { useEffect, useState } from 'react';
import { Repeat } from 'lucide-react';

// Play one clip over and over until paused (Enda, 2026-12-30). The browser's own player menu
// (Download, Playback speed) cannot be extended, so this is a button next to the player.

/**
 * @param audioRef   ref to the audio element
 * @param src        the clip; another clip always starts with the loop off
 * @param stopWhen   becomes true when something else needs the sound: a running loop then stops
 */
export function useLoop(audioRef, src, stopWhen = false) {
  const [looping, setLooping] = useState(false);

  useEffect(() => { setLooping(false); }, [src]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return undefined;
    audio.loop = looping;
    if (!looping) return undefined;
    // Dragging the position in the browser's player also pauses it, until the mouse is let go.
    // That is not someone pressing pause, so it must not end the loop. The player announces a
    // drag with one of these events just before that pause; a real pause has none.
    let movedAt = -Infinity;
    const onMove = () => { movedAt = performance.now(); };
    const onPause = () => {
      if (audio.paused && performance.now() - movedAt > 150) setLooping(false);
    };
    const onError = () => setLooping(false);
    // A loop never ends by itself, so it makes way for any other sound on the page.
    const onOtherPlay = (e) => { if (e.target !== audio) audio.pause(); };
    audio.addEventListener('gotpointercapture', onMove);
    audio.addEventListener('input', onMove);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('error', onError);
    document.addEventListener('play', onOtherPlay, true);
    return () => {
      audio.removeEventListener('gotpointercapture', onMove);
      audio.removeEventListener('input', onMove);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('error', onError);
      document.removeEventListener('play', onOtherPlay, true);
    };
  }, [looping, src, audioRef]);

  useEffect(() => {
    if (stopWhen && audioRef.current?.loop) audioRef.current.pause();
  }, [stopWhen, audioRef]);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (looping) { setLooping(false); return; } // the clip plays to its end, then stops
    audio.loop = true;
    setLooping(true);
    audio.play().catch(() => setLooping(false));
  };

  return [looping, toggle];
}

export default function LoopButton({ looping, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={looping}
      className={`flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md border transition-colors ${looping
        ? 'bg-amber-500 hover:bg-amber-600 border-amber-400 text-white'
        : 'bg-blue-700/30 hover:bg-blue-700/50 border-blue-600/50 text-slate-200'}`}
    >
      <Repeat className="w-3.5 h-3.5" />
      {looping ? 'Playing on a loop. Click pause to stop.' : 'Play on a loop'}
    </button>
  );
}
