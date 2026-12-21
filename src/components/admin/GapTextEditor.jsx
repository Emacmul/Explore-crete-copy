import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { splitGaps, moveGap, snapOffset } from '@/lib/textGaps';

// Edit box for a text with parts the app fills in ("3 of 12 Walks"). Those parts are
// coloured blocks: they can be dragged to another place, but not typed in or deleted. The
// words around them are ordinary text. `value` / `onChange` still use the app's own
// "{n} of {total} {label}" form — the narrator just never sees it.
//
// Ordinary typing is left to the browser, so accents, dead keys and spell check work as
// usual. Anything that would touch a block is done here instead, on the text only.

const ZWSP = '\u200B'; // invisible; gives the text cursor a place to stand next to a block
const BLOCK = 'inline-block align-baseline rounded px-1.5 mx-px font-semibold whitespace-nowrap select-none';
const BLOCK_OK = 'bg-sky-800 text-sky-100';
const BLOCK_BAD = 'bg-red-800 text-red-100';

const clean = (s) => s.replace(/\u200B/g, '').replace(/\u00A0/g, ' ').replace(/[{}]/g, '');

// The same text, just to read (the English line above the box).
export function GapText({ value, examples }) {
  return splitGaps(value).map((p, i) => p.gap
    ? <span key={i} className={`${BLOCK} ${BLOCK_OK}`}>{examples[p.gap] ?? '…'}</span>
    : <React.Fragment key={i}>{p.text}</React.Fragment>);
}

export default function GapTextEditor({ value, onChange, examples, rtl = false, label }) {
  const boxRef = useRef(null);
  const shownRef = useRef(null);   // the text the box currently holds
  const undoRef = useRef([]);
  const caretRef = useRef(null);   // where to put the cursor after the box is redrawn
  const dragRef = useRef(null);
  const composingRef = useRef(false);
  const [marker, setMarker] = useState(null);

  const nodeLength = (n) => (n.nodeType === 3 ? clean(n.data).length : n.dataset?.gap ? n.dataset.gap.length : clean(n.textContent).length);
  const read = () => [...boxRef.current.childNodes]
    .map((n) => (n.dataset?.gap ? n.dataset.gap : clean(n.textContent || ''))).join('');

  // Place on the screen -> place in the text.
  const toOffset = (node, off) => {
    const box = boxRef.current;
    if (node === box) return [...box.childNodes].slice(0, off).reduce((s, n) => s + nodeLength(n), 0);
    let child = node;
    while (child && child.parentNode !== box) child = child.parentNode;
    if (!child) return null;
    let sum = 0;
    for (const n of box.childNodes) { if (n === child) break; sum += nodeLength(n); }
    if (child.dataset?.gap) return sum + (off > 0 ? child.dataset.gap.length : 0);
    return sum + (node.nodeType === 3 ? clean(node.data.slice(0, off)).length : 0);
  };
  // …and back. Always lands in a text node (there is one on each side of every block).
  const toPlace = (offset) => {
    let left = offset;
    for (const n of boxRef.current.childNodes) {
      const len = nodeLength(n);
      if (n.nodeType === 3 && left <= len) {
        let i = 0;
        let seen = 0;
        while (i < n.data.length && (seen < left || n.data[i] === ZWSP)) { if (n.data[i] !== ZWSP) seen++; i++; }
        return [n, i];
      }
      left -= len;
    }
    const last = boxRef.current.lastChild;
    return [last, last?.data?.length || 0];
  };
  const selection = () => {
    const s = window.getSelection();
    if (!s.rangeCount || !boxRef.current.contains(s.anchorNode)) return null;
    const r = s.getRangeAt(0);
    return [toOffset(r.startContainer, r.startOffset), toOffset(r.endContainer, r.endOffset)];
  };

  const draw = (text) => {
    const nodes = [];
    const parts = splitGaps(text);
    parts.forEach((p, i) => {
      if (!p.gap) { nodes.push(document.createTextNode(p.text)); return; }
      if (i === 0 || parts[i - 1].gap) nodes.push(document.createTextNode(ZWSP));
      const el = document.createElement('span');
      const known = examples[p.gap] !== undefined;
      el.contentEditable = 'false';
      el.dataset.gap = p.gap;
      el.className = `${BLOCK} ${known ? BLOCK_OK : BLOCK_BAD} cursor-grab`;
      el.style.touchAction = 'none';
      el.style.unicodeBidi = 'isolate';
      el.title = known ? 'The app fills this in. Drag it to move it.' : 'This block is damaged.';
      el.textContent = known ? examples[p.gap] : '?';
      nodes.push(el);
      if (i === parts.length - 1) nodes.push(document.createTextNode(ZWSP));
    });
    if (nodes.length === 0) nodes.push(document.createTextNode(ZWSP));
    boxRef.current.replaceChildren(...nodes);
    shownRef.current = text;
    if (caretRef.current !== null) {
      const [n, o] = toPlace(caretRef.current);
      caretRef.current = null;
      window.getSelection().collapse(n, o);
    }
  };

  const exampleKey = JSON.stringify(examples);
  const drawnExamples = useRef(null);
  useLayoutEffect(() => {
    if (value === shownRef.current && drawnExamples.current === exampleKey) return;
    if (value !== shownRef.current) undoRef.current = [];
    drawnExamples.current = exampleKey;
    draw(value);
  });

  // Change made by this component rather than by the browser.
  const change = (text, caret) => {
    if (text !== shownRef.current) undoRef.current.push(shownRef.current);
    caretRef.current = caret ?? null;
    draw(text);
    onChange(text);
  };

  // Replace a stretch of text but leave every block in it standing.
  const replaceRange = (from, to, insert) => {
    const text = shownRef.current;
    const blocks = splitGaps(text).filter((p) => p.gap && p.start < to && p.end > from);
    const kept = blocks.map((p) => p.gap).join(' ');
    const add = insert && kept ? `${insert} ` : insert;
    change(text.slice(0, from) + add + kept + text.slice(to), from + insert.length);
  };

  useEffect(() => {
    const box = boxRef.current;
    const beforeInput = (e) => {
      const type = e.inputType;
      if (type.startsWith('history') || type.startsWith('format') || type === 'insertParagraph'
        || type === 'insertLineBreak' || type === 'insertFromDrop' || type === 'deleteByDrag') {
        e.preventDefault();
        return;
      }
      if (type === 'insertFromPaste') { e.preventDefault(); return; } // done in onPaste
      if (e.isComposing || type === 'insertCompositionText') return;
      const r = e.getTargetRanges?.()[0];
      const range = r ? [toOffset(r.startContainer, r.startOffset), toOffset(r.endContainer, r.endOffset)] : selection();
      if (!range || range[0] === null || range[1] === null || range[0] === range[1]) {
        // Nothing but an invisible spacer would go: there is nothing to delete.
        if (type.startsWith('delete')) e.preventDefault();
        return;
      }
      if (!splitGaps(shownRef.current).some((p) => p.gap && p.start < range[1] && p.end > range[0])) return;
      e.preventDefault();
      const sel = selection();
      if (type.startsWith('delete') && sel && sel[0] === sel[1]) return; // Backspace against a block
      replaceRange(range[0], range[1], clean(e.data ?? e.dataTransfer?.getData('text/plain') ?? ''));
    };
    box.addEventListener('beforeinput', beforeInput);
    return () => box.removeEventListener('beforeinput', beforeInput);
  });

  const afterInput = () => {
    if (composingRef.current) return;
    const before = shownRef.current;
    const now = read();
    const blocks = (t) => splitGaps(t).filter((p) => p.gap).map((p) => p.gap).sort().join();
    // Safety net: whatever a browser or keyboard app did, a block never gets lost.
    if (blocks(now) !== blocks(before)) { draw(before); return; }
    const sel = selection();
    if (now !== before) { undoRef.current.push(before); shownRef.current = now; onChange(now); }
    // Keep a cursor place on both sides of every block.
    const kids = [...boxRef.current.childNodes];
    const tidy = kids.every((n, i) => n.nodeType === 3 || (n.dataset?.gap && kids[i - 1]?.nodeType === 3 && kids[i + 1]?.nodeType === 3))
      && kids.length > 0;
    if (!tidy) { caretRef.current = sel ? sel[0] : null; draw(now); }
  };

  const onPaste = (e) => {
    e.preventDefault();
    const sel = selection();
    if (!sel) return;
    const text = clean(e.clipboardData.getData('text/plain').replace(/\{[^{}]*\}/g, '')).replace(/\s+/g, ' ');
    if (text) replaceRange(sel[0], sel[1], text);
  };

  const onKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (!undoRef.current.length) return;
      const prev = undoRef.current.pop();
      caretRef.current = prev.length;
      draw(prev);
      onChange(prev);
    }
  };

  // --- dragging a block (mouse, pen and finger alike) ---
  const dropPoint = (x, y) => {
    const box = boxRef.current;
    const over = document.elementFromPoint(x, y)?.closest?.('[data-gap]');
    if (over && box.contains(over)) {
      const r = over.getBoundingClientRect();
      const i = [...box.childNodes].indexOf(over);
      const start = toOffset(box, i);
      const secondHalf = (x > r.left + r.width / 2) !== rtl;
      return secondHalf ? start + over.dataset.gap.length : start;
    }
    const b = box.getBoundingClientRect();
    if (x < b.left - 40 || x > b.right + 40 || y < b.top - 40 || y > b.bottom + 40) return null;
    const px = Math.min(Math.max(x, b.left + 2), b.right - 2);
    const py = Math.min(Math.max(y, b.top + 10), b.bottom - 10);
    const p = document.caretPositionFromPoint?.(px, py);
    const r = p ? null : document.caretRangeFromPoint?.(px, py);
    const node = p ? p.offsetNode : r?.startContainer;
    if (!node || !box.contains(node)) return null;
    const off = toOffset(node, p ? p.offset : r.startOffset);
    return off === null ? null : snapOffset(shownRef.current, off);
  };
  const markerAt = (offset) => {
    const box = boxRef.current.getBoundingClientRect();
    const [n, o] = toPlace(offset);
    const range = document.createRange();
    range.setStart(n, o);
    let r = range.getClientRects()[0];
    if (!r) { range.selectNodeContents(n); r = range.getBoundingClientRect(); }
    return { left: r.left - box.left, top: r.top - box.top, height: r.height || 20 };
  };
  const onPointerDown = (e) => {
    const el = e.target.closest?.('[data-gap]');
    if (!el || e.button > 0) return;
    e.preventDefault();
    dragRef.current = { from: toOffset(boxRef.current, [...boxRef.current.childNodes].indexOf(el)), el, x: e.clientX, y: e.clientY, to: null, moved: false };
    boxRef.current.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e) => {
    const d = dragRef.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
    d.moved = true;
    d.el.style.opacity = '0.4';
    d.to = dropPoint(e.clientX, e.clientY);
    setMarker(d.to === null ? null : markerAt(d.to));
  };
  const endDrag = (drop) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    setMarker(null);
    d.el.style.opacity = '';
    if (!drop || !d.moved || d.to === null) return;
    const next = moveGap(shownRef.current, d.from, d.to);
    if (next !== shownRef.current) change(next);
  };

  return (
    <div className="relative flex-1 min-w-0">
      <div
        ref={boxRef}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-label={label}
        dir={rtl ? 'rtl' : 'ltr'}
        onInput={afterInput}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={() => { composingRef.current = false; afterInput(); }}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        onDragStart={(e) => e.preventDefault()}
        onDrop={(e) => e.preventDefault()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => endDrag(true)}
        onPointerCancel={() => endDrag(false)}
        className="bg-slate-700 border border-slate-600 text-white text-sm leading-6 rounded-md px-2.5 py-1.5 min-h-[38px] whitespace-pre-wrap break-words focus:outline-none focus:ring-1 focus:ring-purple-500"
      />
      {marker && (
        <span className="absolute w-0.5 bg-amber-400 pointer-events-none" style={{ left: marker.left - 1, top: marker.top, height: marker.height }} />
      )}
    </div>
  );
}
