import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { toast } from '@/components/ui/use-toast';

// A play button on every row of the waypoint list (Enda, 2026-12-30): hear the last saved
// audio without unticking Done and opening the waypoint. It only listens, changes nothing.

// Sent by players whose sound is not an element on the page, so this one can make way.
export const OTHER_SOUND_EVENT = 'explore-crete:other-sound';

/**
 * One player for the whole list, so two waypoints can never speak at the same time.
 * @param clips  { [waypoint key]: url of its saved audio }
 */
export function useWaypointPlayer(clips) {
  const audioRef = useRef(null);
  const [current, setCurrent] = useState(null); // { key, url }: the one playing or paused
  const [playing, setPlaying] = useState(false);

  // The waypoint was removed, or got other audio: never go on with the old sound.
  const outdated = !!current && clips[current.key] !== current.url;
  useEffect(() => {
    if (!outdated) return;
    audioRef.current?.pause();
    setCurrent(null);
  }, [outdated]);

  useEffect(() => {
    const stop = (e) => { if (e.target !== audioRef.current) audioRef.current?.pause(); };
    document.addEventListener('play', stop, true);
    window.addEventListener(OTHER_SOUND_EVENT, stop);
    return () => {
      document.removeEventListener('play', stop, true);
      window.removeEventListener(OTHER_SOUND_EVENT, stop);
    };
  }, []);

  const toggle = (key) => {
    const audio = audioRef.current;
    const url = clips[key];
    if (!audio || !url) return;
    const same = current?.key === key && current.url === url;
    if (same && playing) { audio.pause(); return; }
    document.querySelectorAll('audio').forEach((other) => { if (other !== audio) other.pause(); });
    if (!same) { audio.src = url; setCurrent({ key, url }); }
    audio.play().catch((err) => {
      if (err?.name === 'AbortError') return; // another button was clicked meanwhile
      setCurrent(null);
      toast({ title: 'This audio cannot be played', description: 'Please check your internet and try again.', variant: 'destructive' });
    });
  };

  const element = (
    <audio
      ref={audioRef}
      preload="none"
      onPlay={() => setPlaying(true)}
      onPause={() => setPlaying(false)}
      onEnded={() => { setPlaying(false); setCurrent(null); }}
      onError={() => { setPlaying(false); setCurrent(null); }}
    />
  );
  return { element, toggle, playingKey: playing && current ? current.key : null };
}

export default function WaypointPlayButton({ label, hasAudio, playing, onClick }) {
  const text = !hasAudio ? 'No audio yet' : playing ? `Pause ${label}` : `Play ${label}`;
  return (
    <button
      type="button"
      disabled={!hasAudio}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      aria-label={hasAudio ? text : `${label}: no audio yet`}
      title={text}
      className={`w-7 h-7 shrink-0 rounded-full border flex items-center justify-center transition-colors ${!hasAudio
        ? 'border-slate-600 text-slate-600 cursor-not-allowed'
        : playing
          ? 'bg-amber-500 hover:bg-amber-600 border-amber-400 text-white'
          : 'bg-blue-700/30 hover:bg-blue-700/50 border-blue-600/50 text-amber-400'}`}
    >
      {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
    </button>
  );
}
