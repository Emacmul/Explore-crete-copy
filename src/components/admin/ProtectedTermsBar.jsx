import React, { useEffect, useState } from 'react';
import { Lock, Unlock, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { polishCall } from '@/lib/polishApi';
import { toast } from '@/components/ui/use-toast';

// The protected words of a translated tour (Enda, 2026-12-15).
//
// Every word in the English master that LinguaGloss knows is locked: it must come out in
// every language with the same letters, the same alphabet and the same accents — never
// translated, transliterated, respelled or given an ending. The list is shown here so a
// narrator can see at a glance which words are untouchable, and the save, the Word import
// and the Claude polish all refuse a text that loses or alters one.
//
// Only an admin can unlock a term, and only for this one tour; the unlock is written to
// ProtectedTermUnlock as the log.
export default function ProtectedTermsBar({ walk, isAdmin = false }) {
  const [loading, setLoading] = useState(true);
  const [terms, setTerms] = useState([]);
  const [unlocked, setUnlocked] = useState([]);
  const [busy, setBusy] = useState('');
  const [unavailable, setUnavailable] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await polishCall('protected_terms', { walkId: walk.id });
      setTerms(res.terms || []);
      setUnlocked(res.unlocked || []);
      setUnavailable(res.unavailable === true);
    } catch {
      setUnavailable(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [walk.id]);

  const unlockTerm = async (term) => {
    setBusy(term);
    try {
      const res = await polishCall('unlock_term', { walkId: walk.id, term });
      setUnlocked(res.unlocked || []);
      toast({
        title: `“${term}” unlocked for this tour`,
        description: 'The unlock is logged. Every other tour still protects it.',
      });
    } catch (err) {
      toast({ variant: 'destructive', title: 'Could not unlock it', description: err.message });
    } finally {
      setBusy('');
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-slate-500">
        <Loader2 className="w-3 h-3 animate-spin" /> Checking the protected words…
      </div>
    );
  }

  if (unavailable) {
    return (
      <p className="text-xs text-amber-300">
        The pronunciation dictionary could not be read, so the protected words of this tour could not be checked.
      </p>
    );
  }

  if (terms.length === 0) return null;

  return (
    <div className="rounded-xl border border-slate-700 bg-slate-800/40 p-3 space-y-2">
      <p className="text-xs text-slate-300 flex items-center gap-1.5 font-medium">
        <Lock className="w-3.5 h-3.5 text-amber-400" />
        Protected words — keep them exactly as in the English
      </p>
      <div className="flex flex-wrap gap-1.5">
        {terms.map((term) => {
          const isUnlocked = unlocked.some((u) => String(u).toLowerCase() === term.toLowerCase());
          return (
            <span
              key={term}
              className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs ${
                isUnlocked
                  ? 'border-slate-600 bg-slate-700/50 text-slate-300'
                  : 'border-amber-600/50 bg-amber-950/40 text-amber-200'
              }`}
            >
              {isUnlocked ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
              {term}
              {isAdmin && !isUnlocked && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-4 px-1 text-[10px] text-amber-300 hover:bg-amber-900/40"
                  disabled={busy === term}
                  onClick={() => unlockTerm(term)}
                  title="Allow this word to be changed on this tour only (logged)"
                >
                  {busy === term ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : 'unlock'}
                </Button>
              )}
            </span>
          );
        })}
      </div>
      <p className="text-xs text-slate-500">
        You can edit everything around them. A save, a Word import or a polish that changes, translates or adds an
        ending to one of these is refused, and you are told which word and where.
        {isAdmin ? ' Only you can unlock one, for this tour only — every unlock is logged.' : ''}
      </p>
    </div>
  );
}