import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Search, Replace, Undo2, Loader2 } from 'lucide-react';
import { polishCall } from '@/lib/polishApi';
import { useToast } from '@/components/ui/use-toast';

// "Replace in whole tour" (Enda, 2026-12-16).
//
// Enda: "when a narrator makes the change ... the system should find that same term and
// change it everywhere rather than expecting manual change one by one, with the serious
// risk of overlooking it somewhere." The narrator types the old words and the new words,
// sees every text that has them (stop titles, narration, descriptions, captions, tour
// texts) with a before/after line, unticks any that should stay, and clicks Replace.
// The change is made on the server (polishTranslation 'replace_apply'), so stop titles,
// which a narrator's own save cannot write, are changed too. Matching ignores upper and
// lower case. The last replace can be undone.
//
// The server sends back exactly which texts it changed, and the editor puts them straight
// into its open copy of the tour (onApplied) — no reload, so the narrator stays on the
// same tab and the same stop (2026-12-16). Because that open copy must match what is
// saved, the box only works when there are no unsaved edits.

// The same word matching as the server (polishTranslation termRegex): whole words, any
// spaces or punctuation between them, upper/lower case ignored — so "Maagd." finds the
// captions without a full stop too (Enda, 2026-12-16).
function findWords(find) {
  return String(find || '').match(/[\p{L}\p{N}]+/gu) || [];
}

// The forms to look for (Enda, 2026-12-16, "all languages"): the words as typed (base)
// plus the other forms Claude listed for the tour's language (plural, cases, joined
// articles …), each with its own new form. Built exactly like the server's formsRegex in
// polishTranslation: whole words, longest form first, and only the base form may carry
// on for up to 4 more letters (an ending, kept: "olijfboomgaarden" -> "olijfgaarden") when
// its last word has at least 4 letters.
function wordsPattern(find) {
  const words = findWords(find).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return words.length ? words.join('[^\\p{L}\\p{N}]+') : '';
}

function formsRegex(forms) {
  const parts = forms
    .map((f, i) => ({ i, f, p: wordsPattern(f.find) }))
    .filter((x) => x.p)
    .sort((a, b) => b.f.find.length - a.f.find.length)
    .map(({ i, f, p }) => {
      const words = findWords(f.find);
      const ending = f.base && words[words.length - 1].length >= 4 ? `(?<e${i}>[\\p{L}\\p{N}]{0,4})` : '';
      return `(?<f${i}>${p})${ending}`;
    });
  if (parts.length === 0) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
}

// A capital at the start of the match is kept, as on the server.
function withCapitalOf(matched, replaceWith) {
  const first = matched.charAt(0);
  if (first && first !== first.toLowerCase() && replaceWith.charAt(0) === replaceWith.charAt(0).toLowerCase()) {
    return replaceWith.charAt(0).toUpperCase() + replaceWith.slice(1);
  }
  return replaceWith;
}

function previewAfter(snippet, forms) {
  const rx = formsRegex(forms);
  if (!rx) return snippet;
  return snippet.replace(rx, (...args) => {
    const m = String(args[0]);
    const groups = args[args.length - 1] || {};
    for (let i = 0; i < forms.length; i++) {
      if (groups[`f${i}`] !== undefined) return withCapitalOf(m, forms[i].replace) + (groups[`e${i}`] || '');
    }
    return m;
  });
}

export default function TourReplaceBox({ walk, polishRow, disabled = false, hasUnsavedChanges = false, onChanged, onApplied }) {
  const { toast } = useToast();
  const [find, setFind] = useState('');
  const [replaceWith, setReplaceWith] = useState('');
  const [matches, setMatches] = useState(null); // null = not searched yet
  // The forms the server searched for (words as typed + Claude's other forms), sent back
  // with Replace so exactly what was shown is what gets changed.
  const [forms, setForms] = useState([]);
  const [formsNote, setFormsNote] = useState('');
  const [ticked, setTicked] = useState(new Set());
  const [saveRule, setSaveRule] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const lastReplace = polishRow?.last_replace || null;
  const blocked = disabled || hasUnsavedChanges;

  const search = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await polishCall('replace_find', { walkId: walk.id, find, replace: replaceWith });
      const list = res.matches || [];
      setForms(Array.isArray(res.forms) ? res.forms : []);
      setFormsNote(res.formsNote || '');
      setMatches(list);
      setTicked(new Set(list.map((m) => m.key)));
    } catch (err) {
      setError(err.message || 'Could not search the tour.');
    } finally { setBusy(false); }
  };

  const apply = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await polishCall('replace_apply', {
        walkId: walk.id, find, replace: replaceWith, keys: Array.from(ticked), saveRule, forms,
      });
      toast({
        title: 'Replaced in the whole tour',
        description: `Changed ${res.changed} text${res.changed === 1 ? '' : 's'}${res.ruleSaved ? ', and saved as a rule for future polishes' : ''}.`,
      });
      setMatches(null);
      if (onApplied) onApplied(res.changes || []);
      if (onChanged) await onChanged();
    } catch (err) {
      setError(err.message || 'Nothing was changed.');
    } finally { setBusy(false); }
  };

  const undo = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await polishCall('replace_undo', { walkId: walk.id });
      if (onApplied) onApplied(res.changes || []);
      toast({
        title: 'Replace undone',
        description: `Put back ${res.restored} text${res.restored === 1 ? '' : 's'}${res.skipped ? ` (${res.skipped} left alone because they were changed again since)` : ''}.`,
      });
      if (onChanged) await onChanged();
    } catch (err) {
      setError(err.message || 'Could not undo.');
    } finally { setBusy(false); }
  };

  const toggle = (key) => setTicked((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  return (
    <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-4 space-y-3">
      <div>
        <h3 className="text-white font-semibold flex items-center gap-2">
          <Replace className="w-4 h-4 text-sky-400" /> Replace in whole tour
        </h3>
        <p className="text-xs text-slate-400 mt-1">
          Change a word or name everywhere in this tour at once: stop titles, narration, descriptions and captions.
          Only the words count: capitals, spaces and punctuation like full stops are ignored.
          Other forms are found too, in this tour's language: plurals, cases, words with a joined
          article (olijfboomgaard → olijfboomgaarden → olijfgaarden). Fill in both boxes, then Find.
        </p>
      </div>

      {hasUnsavedChanges && (
        <p className="text-xs text-amber-300">Save your changes first, then use this box.</p>
      )}

      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <label className="text-xs text-slate-400 block mb-1">Old words</label>
          <Input
            value={find}
            onChange={(e) => { setFind(e.target.value); setMatches(null); }}
            placeholder="e.g. Ontslapenis van de Maagd"
            disabled={blocked || busy}
            className="bg-slate-700 border-slate-500 text-white h-9 text-sm"
          />
        </div>
        <div>
          <label className="text-xs text-slate-400 block mb-1">New words</label>
          <Input
            value={replaceWith}
            onChange={(e) => { setReplaceWith(e.target.value); setMatches(null); }}
            placeholder="e.g. Maria-Hemelvaart"
            disabled={blocked || busy}
            className="bg-slate-700 border-slate-500 text-white h-9 text-sm"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          onClick={search}
          disabled={blocked || busy || findWords(find).join('').length < 2 || !replaceWith.trim()}
          className="bg-sky-600 hover:bg-sky-700 text-white gap-2"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />} Find everywhere
        </Button>
        {lastReplace && (
          <Button
            size="sm"
            variant="ghost"
            onClick={undo}
            disabled={blocked || busy}
            className="text-slate-300 hover:text-white hover:bg-slate-700/60 gap-2"
          >
            <Undo2 className="w-3.5 h-3.5" /> Undo last replace (“{lastReplace.find}” → “{lastReplace.replace}”)
          </Button>
        )}
      </div>

      {/* Which forms were searched for, so nothing is a mystery (2026-12-16). */}
      {matches && forms.length > 1 && (
        <p className="text-xs text-slate-400">
          Also searched for: {forms.filter((f) => !f.base).map((f) => `${f.find} → ${f.replace}`).join(' · ')}
        </p>
      )}
      {matches && formsNote && <p className="text-xs text-amber-300">{formsNote}</p>}

      {matches && matches.length === 0 && (
        <p className="text-xs text-slate-400">“{find}” does not appear anywhere in this tour, in any form.</p>
      )}

      {matches && matches.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-slate-300">
            Found in {matches.length} text{matches.length === 1 ? '' : 's'}. Untick any that should stay as they are.
          </p>
          <div className="max-h-80 overflow-y-auto space-y-2 pr-1">
            {matches.map((m) => (
              <label key={m.key} className="flex gap-2 items-start rounded-lg border border-slate-700 bg-slate-900/50 p-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={ticked.has(m.key)}
                  onChange={() => toggle(m.key)}
                  className="mt-1 accent-sky-500"
                />
                <span className="text-xs space-y-1 min-w-0">
                  <span className="block text-slate-200 font-medium">
                    {m.label}{m.count > 1 ? ` — ${m.count} times` : ''}
                  </span>
                  {Array.isArray(m.longer) && m.longer.length > 0 && (
                    <span className="block text-amber-300">
                      Longer word: {m.longer.join(', ')} — check this one
                    </span>
                  )}
                  {Array.isArray(m.other) && m.other.length > 0 && (
                    <span className="block text-amber-300">
                      Other form: {m.other.map((o) => `${o.found} → ${o.to}`).join(', ')} — check this one
                    </span>
                  )}
                  <span className="block text-slate-400 break-words">Now: {m.snippet}</span>
                  {replaceWith.trim() && (
                    <span className="block text-emerald-300 break-words">After: {previewAfter(m.snippet, forms)}</span>
                  )}
                </span>
              </label>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input type="checkbox" checked={saveRule} onChange={(e) => setSaveRule(e.target.checked)} className="accent-sky-500" />
            Also save this as a rule, so future polishes use the new words
          </label>
          <Button
            size="sm"
            onClick={apply}
            disabled={blocked || busy || ticked.size === 0 || !replaceWith.trim()}
            className="bg-emerald-600 hover:bg-emerald-700 text-white gap-2"
          >
            <Replace className="w-3.5 h-3.5" /> Replace in {ticked.size} text{ticked.size === 1 ? '' : 's'}
          </Button>
        </div>
      )}

      {message && <p className="text-xs text-emerald-300">{message}</p>}
      {error && <p className="text-xs text-red-300">{error}</p>}
    </div>
  );
}
