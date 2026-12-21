// Texts with gaps — e.g. "{n} of {total} {label}" — for the UI Translations page.
// The app fills the gaps with a real number or word. Narrators never see the curly
// brackets (Enda, 2026-12-21: "it looks like some mathematical formula"); GapTextEditor
// shows each gap as a coloured block instead. These helpers do the plain text work.

const GAP_RE = /\{[a-zA-Z0-9_]+\}/g;
// Machine translators sometimes translate the word inside the brackets ({label} → {rótulo}),
// so a broken gap can hold any letters.
const ANY_GAP_RE = /\{[^{}]*\}/g;

export const gapsIn = (text) => [...new Set(String(text || '').match(GAP_RE) || [])];

// "{n} of {total}" -> [{gap:'{n}', start, end}, {text:' of ', …}, {gap:'{total}', …}]
export function splitGaps(value) {
  const text = String(value || '');
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(ANY_GAP_RE)) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index), start: last, end: m.index });
    last = m.index + m[0].length;
    parts.push({ gap: m[0], start: m.index, end: last });
  }
  if (last < text.length) parts.push({ text: text.slice(last), start: last, end: text.length });
  return parts;
}

// Compares a translation with its English: which gaps are gone, which don't belong.
export function gapProblems(english, value) {
  const wanted = gapsIn(english);
  const present = [...new Set(String(value || '').match(ANY_GAP_RE) || [])];
  return {
    missing: wanted.filter((g) => !present.includes(g)),
    wrong: wanted.length ? present.filter((g) => !wanted.includes(g)) : [],
  };
}

// A broken gap becomes the missing one, in the same place. Anything still missing goes at
// the end, where the narrator can drag it to the right spot. Leftover broken gaps go.
export function repairGaps(english, value) {
  const { missing, wrong } = gapProblems(english, value);
  const left = [...missing];
  let text = String(value || '');
  for (const w of wrong) text = text.split(w).join(left.shift() || '');
  for (const g of left) text = `${text.trimEnd()} ${g}`;
  return text.replace(/ {2,}/g, ' ').trim();
}

const isWordChar = (c) => !!c && /[\p{L}\p{N}\p{M}]/u.test(c);

// Never drop a block inside a word or inside another block: move to the nearest edge.
export function snapOffset(value, offset) {
  const part = splitGaps(value).find((p) => p.gap && offset > p.start && offset < p.end);
  if (part) return offset - part.start < part.end - offset ? part.start : part.end;
  let a = offset;
  let b = offset;
  while (isWordChar(value[a - 1]) && isWordChar(value[a])) a--;
  while (isWordChar(value[b - 1]) && isWordChar(value[b])) b++;
  return offset - a <= b - offset ? a : b;
}

// Moves the block that starts at `from` to `to` (an offset in the current text), keeping
// exactly one space between it and the words around it.
export function moveGap(value, from, to) {
  const part = splitGaps(value).find((p) => p.gap && p.start === from);
  if (!part) return value;
  const target = snapOffset(value, to);
  if (target >= part.start && target <= part.end) return value;
  let before = value.slice(0, target);
  let after = value.slice(target);
  if (target > part.end) {
    before = joinAfterRemoval(value.slice(0, part.start), value.slice(part.end, target));
  } else {
    after = joinAfterRemoval(value.slice(target, part.start), value.slice(part.end));
  }
  const needsSpace = (c) => isWordChar(c) || c === '{' || c === '}';
  const pre = needsSpace(before.slice(-1)) ? ' ' : '';
  const post = needsSpace(after[0]) ? ' ' : '';
  const next = `${before}${pre}${part.gap}${post}${after}`.trim();
  // Only a space on both sides of the drop point and nothing else to move past: no change.
  return next === value.trim() ? value : next;
}

function joinAfterRemoval(left, right) {
  return left.endsWith(' ') && (right.startsWith(' ') || right === '') ? left.slice(0, -1) + right
    : left === '' ? right.replace(/^ /, '') : left + right;
}
