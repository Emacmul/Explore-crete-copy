/**
 * Parses a narration script containing <break> tags into ordered segments.
 * Supports: <break time="2s"/>, <break 2s>, <break time="500ms"/>, <break strength="medium"/>
 */
// The GPS chime (Enda, 2026-12-25): the same soft sound the tour player makes when GPS is
// lost at the end of a stop. Written <chime /> in a script, it becomes the sound itself in
// the waypoint's audio, so the introduction can say "when you hear <chime />, tap Play".
// Changing the sound? Give the file a new name, or phones may keep playing the old one.
export const CHIME_URL = '/sounds/gps-chime-warm.wav';
export const CHIME_TAG = '<chime />';
// Also takes the forms a translation service may hand back: <chime>, <chime/>, <chime></chime>.
export const CHIME_TAG_RE = /<chime\b[^>]*>(?:\s*<\/chime>)?|<\/chime>/gi;

export const parseScript = (text) => {
  if (!text || !text.trim()) return [];
  // A chime marker splits the text exactly like a pause does; each piece between markers is
  // parsed as before (2026-12-25).
  if (CHIME_TAG_RE.test(text)) {
    CHIME_TAG_RE.lastIndex = 0;
    const out = [];
    let nextId = 0;
    text.split(CHIME_TAG_RE).forEach((piece, i) => {
      if (i > 0) out.push({ id: nextId++, type: 'chime' });
      for (const seg of parseScript(piece)) out.push({ ...seg, id: nextId++ });
    });
    return out;
  }
  CHIME_TAG_RE.lastIndex = 0;

  const breakRegex = /<break\s+(?:time="(\d+(?:\.\d+)?)s"|time="(\d+(?:\.\d+)?)ms"|(\d+(?:\.\d+)?)s|strength="(\w+)")\s*\/?>/gi;
  const segments = [];
  let lastIndex = 0;
  let match;
  let id = 0;

  while ((match = breakRegex.exec(text)) !== null) {
    const textBefore = text.slice(lastIndex, match.index).trim();
    if (textBefore) {
      segments.push({ id: id++, type: 'text', content: textBefore });
    }

    let duration = 1;
    if (match[1]) duration = parseFloat(match[1]);
    else if (match[2]) duration = parseFloat(match[2]) / 1000;
    else if (match[3]) duration = parseFloat(match[3]);
    else if (match[4]) {
      const s = match[4].toLowerCase();
      duration = s === 'strong' ? 2 : s === 'weak' ? 0.5 : 1;
    }
    // 0.1s minimum, not 0.5s — a mid-sentence pause often needs to be much shorter than
    // half a second; 0.5 was an arbitrary floor that made short pauses impossible to
    // express at all, even by typing the tag by hand.
    duration = Math.max(0.1, duration);

    segments.push({ id: id++, type: 'pause', duration });
    lastIndex = breakRegex.lastIndex;
  }

  const textAfter = text.slice(lastIndex).trim();
  if (textAfter) {
    segments.push({ id: id++, type: 'text', content: textAfter });
  }

  return segments;
};

export const rebuildScript = (segments) => {
  return segments
    .map((seg) => {
      if (seg.type === 'text') return seg.content;
      if (seg.type === 'chime') return CHIME_TAG;
      // Round to 1 decimal place — the slider's 0.1s step can otherwise produce a
      // floating-point value like 0.30000000000000004 (ordinary JS float math, e.g.
      // 0.1 + 0.2), which would get written into the actual <break> tag verbatim.
      const cleanDuration = Math.round(seg.duration * 10) / 10;
      return `<break time="${cleanDuration}s"/>`;
    })
    .join('\n\n');
};

export const countCharacters = (segments) =>
  segments.filter((s) => s.type === 'text').reduce((sum, s) => sum + s.content.length, 0);

export const countBreaks = (segments) =>
  segments.filter((s) => s.type === 'pause').length;