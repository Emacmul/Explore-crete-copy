// The complete audio of a tour as ONE file, in tour order (Enda, 2026-12-29).
//
// Built in the browser from the clips the waypoints hold right now: nothing is uploaded and
// nothing in the tour changes. Clips are decoded one at a time and kept as plain 16-bit
// sound, so a tour of several hours never has to fit in memory decoded all at once.
// It either contains every clip in full or fails and names the waypoint: a tour with a
// piece silently missing would be worse than no file.
import { uniqueWaypointSegmentId } from './routeExport';
import { readWavInfo } from './audioIntegrity';

export const GAP_SECONDS = 1; // silence between two waypoints
const MIXED_RATE = 44100;
const ATTEMPTS = 3;
const PARALLEL = 4;
const FETCH_TIMEOUT_MS = 120000;
const MAX_WAV_BYTES = 0xffffffff - 44;

// What a customer hears (audio switched on, and a clip there), plus the waypoints that should
// speak but have no clip. In a translation, "should speak" also follows the English master.
// A narrator's browser never receives the master's waypoints, so for her (`byScript`) every
// waypoint with a text counts as one that should speak.
export function collectTourClips(waypoints, masterWaypoints, { byScript = false } = {}) {
  const own = waypoints || [];
  const master = masterWaypoints || [];
  const sharesUids = own.some((wp) => wp.waypoint_uid && master.some((m) => m.waypoint_uid === wp.waypoint_uid));
  const clips = [];
  const missing = [];
  own.forEach((wp, i) => {
    const label = uniqueWaypointSegmentId(own, i) || `Waypoint ${i + 1}`;
    if (wp.trigger_audio && wp.audio_clip_url) {
      clips.push({ label, title: wp.segment_title || wp.name || '', url: wp.audio_clip_url, final: !!wp.final_audio_applied });
      return;
    }
    const m = sharesUids && wp.waypoint_uid ? master.find((x) => x.waypoint_uid === wp.waypoint_uid) : master[i];
    if (wp.trigger_audio || m?.trigger_audio || (byScript && (wp.narration_script || '').trim())) missing.push(label);
  });
  return { clips, missing };
}

async function fetchClip(clip, signal) {
  let reason = '';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal?.addEventListener('abort', stop);
    const timer = setTimeout(stop, FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(clip.url, { signal: controller.signal });
      if (!res.ok) throw new Error(`the server answered ${res.status}`);
      const blob = await res.blob();
      if (!blob.size) throw new Error('the clip is empty');
      const wav = await readWavInfo(blob);
      if (wav.isWav && wav.complete === false) throw new Error('the clip arrived incomplete');
      return blob;
    } catch (err) {
      if (signal?.aborted) throw err;
      reason = controller.signal.aborted ? 'it took too long' : err?.message;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }
  throw new Error(`The audio of ${clip.label} could not be loaded (${reason}). Please try again.`);
}

async function wavSampleRate(blob) {
  const view = new DataView(await blob.slice(0, 4096).arrayBuffer());
  const tag = (o) => String.fromCharCode(...[0, 1, 2, 3].map((n) => view.getUint8(o + n)));
  if (view.byteLength < 28 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  for (let o = 12; o + 16 <= view.byteLength; o += 8 + view.getUint32(o + 4, true) + (view.getUint32(o + 4, true) & 1)) {
    if (tag(o) === 'fmt ') return view.getUint32(o + 12, true);
  }
  return null;
}

// Mono: it is one voice, and it halves the file.
function toMono16(buffer) {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const out = new Int16Array(buffer.length);
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (const data of channels) sum += data[i];
    const s = Math.max(-1, Math.min(1, sum / channels.length));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function wavHeader(dataSize, sampleRate) {
  const view = new DataView(new ArrayBuffer(44));
  const text = (o, s) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, dataSize, true);
  return view.buffer;
}

/**
 * @returns {Promise<{ blob: Blob, seconds: number, chapters: {label, title, start}[] }>}
 */
export async function buildWholeTourAudio(clips, { onProgress, signal } = {}) {
  if (!clips.length) throw new Error('This tour has no audio yet.');
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Offline) throw new Error('This browser cannot join audio. Please use Chrome.');

  const blobs = new Array(clips.length);
  let next = 0;
  let loaded = 0;
  let failure = null;
  const worker = async () => {
    while (next < clips.length && !failure) {
      const i = next++;
      try {
        blobs[i] = await fetchClip(clips[i], signal);
        onProgress?.({ step: 'load', done: ++loaded, total: clips.length });
      } catch (err) { failure = failure || err; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, clips.length) }, worker));
  if (failure) throw failure;

  // Keep the clips' own quality when they all share one; otherwise bring them to CD quality.
  const rates = await Promise.all(blobs.map(wavSampleRate));
  const sampleRate = rates[0] && rates.every((r) => r === rates[0]) ? rates[0] : MIXED_RATE;
  const ctx = new Offline(1, 1, sampleRate); // decoding converts every clip to this rate

  const gap = new Uint8Array(Math.round(GAP_SECONDS * sampleRate) * 2);
  const parts = [];
  const chapters = [];
  let bytes = 0;
  for (let i = 0; i < clips.length; i++) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    let decoded;
    try {
      decoded = await ctx.decodeAudioData(await blobs[i].arrayBuffer());
    } catch {
      throw new Error(`The audio of ${clips[i].label} is damaged and cannot be played. Please make or import it again.`);
    }
    blobs[i] = null;
    if (i > 0) { parts.push(gap); bytes += gap.byteLength; }
    chapters.push({ label: clips[i].label, title: clips[i].title, start: bytes / 2 / sampleRate });
    const pcm = new Blob([toMono16(decoded)]);
    parts.push(pcm);
    bytes += pcm.size;
    if (bytes > MAX_WAV_BYTES) throw new Error('This tour is too long for one audio file.');
    onProgress?.({ step: 'join', done: i + 1, total: clips.length });
  }
  return {
    blob: new Blob([wavHeader(bytes, sampleRate), ...parts], { type: 'audio/wav' }),
    seconds: bytes / 2 / sampleRate,
    chapters,
  };
}
