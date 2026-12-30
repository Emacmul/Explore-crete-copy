import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import LoopButton, { useLoop } from '@/components/ui/LoopButton';

// A player to listen with, nothing else (Enda, 2026-12-29): narrators must not download
// audio. The browser's own <audio controls> has a Download item in its menu and "Save audio
// as" on a right click. Here the sound is not an element on the page, so neither exists.
// This stops easy copying only; sound that plays can always be recorded.

function clock(total) {
  if (!Number.isFinite(total)) return '0:00';
  const s = Math.floor(total);
  const two = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

const ListenOnlyPlayer = forwardRef(function ListenOnlyPlayer({ src, label = 'Audio', onTime, className = '', withLoop = false, stopLoopWhen = false }, ref) {
  const audioRef = useRef(null);
  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const audio = new Audio();
    audioRef.current = audio;
    setPlaying(false); setTime(0); setLength(0); setFailed(false);
    const on = {
      play: () => setPlaying(true),
      pause: () => setPlaying(false),
      ended: () => setPlaying(false),
      timeupdate: () => { setTime(audio.currentTime); onTimeRef.current?.(audio.currentTime); },
      durationchange: () => setLength(Number.isFinite(audio.duration) ? audio.duration : 0),
      error: () => { setFailed(true); setPlaying(false); },
    };
    Object.entries(on).forEach(([name, fn]) => audio.addEventListener(name, fn));
    audio.preload = 'metadata';
    audio.src = src;
    return () => {
      Object.entries(on).forEach(([name, fn]) => audio.removeEventListener(name, fn));
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    };
  }, [src]);

  const [looping, toggleLoop] = useLoop(audioRef, src, stopLoopWhen);

  const play = () => { audioRef.current?.play().catch(() => {}); };
  const seek = (seconds) => {
    if (!audioRef.current) return;
    audioRef.current.currentTime = seconds;
    setTime(seconds);
  };
  useImperativeHandle(ref, () => ({ playFrom: (seconds) => { seek(seconds); play(); } }));

  if (failed) return <p className="text-sm text-red-300">This audio cannot be played. Please check your internet and open the tour again.</p>;

  const player = (
    <div dir="ltr" role="group" aria-label={label} className={`flex items-center gap-3 bg-slate-900/70 border border-slate-600 rounded-lg px-3 py-2 ${className}`}>
      <button
        type="button"
        onClick={() => (playing ? audioRef.current?.pause() : play())}
        aria-label={playing ? 'Pause' : 'Play'}
        className="w-9 h-9 shrink-0 rounded-full bg-amber-500 hover:bg-amber-600 text-white flex items-center justify-center"
      >
        {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
      </button>
      <input
        type="range" min="0" max={length || 0} step="0.1" value={Math.min(time, length || 0)}
        onChange={(e) => seek(Number(e.target.value))}
        disabled={!length}
        aria-label="Position"
        className="flex-1 min-w-0 accent-amber-500"
      />
      <span className="text-xs text-slate-300 tabular-nums shrink-0">{clock(time)} / {clock(length)}</span>
    </div>
  );
  if (!withLoop) return player;
  return (
    <div className="space-y-2">
      {player}
      <LoopButton looping={looping} onClick={toggleLoop} />
    </div>
  );
});

export default ListenOnlyPlayer;
