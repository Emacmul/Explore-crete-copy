import React, { useEffect, useMemo, useState } from 'react';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Loader2, UserRoundCheck } from 'lucide-react';
import { getFnErrorMessage } from '@/lib/utils';

// "Hand over to a narrator" (Enda, 2026-12-24). Cloning runs the translation and the
// Claude polish in the browser — slow, and it breaks on a weak connection. An admin clones
// the tour instead and hands it to the narrator here. The rules are checked on the server
// (cloneWalkForBackend, handOver); this only lets the admin pick who.
export default function HandOverCloneDialog({ open, walk, narrAuth = {}, onClose, onDone }) {
  const [people, setPeople] = useState(null);
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setChosen('');
    setError('');
    setPeople(null);
    base44.functions.invoke('listAppUsersAdmin', { ...narrAuth })
      .then((res) => setPeople((res?.data?.users || []).filter((u) => u.role === 'narrator')))
      .catch((err) => { setPeople([]); setError(getFnErrorMessage(err)); });
  }, [open]);

  const current = String(walk?.assigned_narrator_email || '').toLowerCase();
  const choices = useMemo(() => (people || [])
    .filter((u) => String(u.email || '').toLowerCase() !== current)
    .map((u) => ({ email: String(u.email || '').toLowerCase(), name: [u.first_name, u.last_name].filter(Boolean).join(' ') }))
    .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email)), [people, current]);

  const handOver = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await base44.functions.invoke('cloneWalkForBackend', { handOverWalkId: walk.id, toEmail: chosen, ...narrAuth });
      if (res?.data?.error) throw new Error(res.data.error);
      onDone(res.data.walk, choices.find((c) => c.email === chosen));
    } catch (err) {
      setError(err?.response?.data?.error || getFnErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="bg-slate-800 border-slate-600 text-white max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><UserRoundCheck className="w-5 h-5 text-purple-400" /> Hand over to a narrator</DialogTitle>
          <DialogDescription className="text-slate-300">
            The narrator gets this {walk?.target_language || ''} translation in their Narr Studio and carries on from there.
            It leaves your own list of translations.
          </DialogDescription>
        </DialogHeader>

        {people === null ? (
          <p className="text-sm text-slate-300 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading the narrators…</p>
        ) : choices.length === 0 && !error ? (
          <p className="text-sm text-slate-300">There are no narrator accounts to choose from.</p>
        ) : (
          <div className="space-y-1.5 max-h-72 overflow-y-auto" role="radiogroup" aria-label="Narrator">
            {choices.map((c) => (
              <label key={c.email} className={`flex items-center gap-3 rounded-md border px-3 py-2 cursor-pointer ${chosen === c.email ? 'border-purple-400 bg-purple-900/30' : 'border-slate-600 hover:bg-slate-700/60'}`}>
                <input type="radio" name="narrator" value={c.email} checked={chosen === c.email} onChange={() => setChosen(c.email)} className="accent-purple-500" />
                <span className="text-sm">
                  <span className="block font-medium">{c.name || c.email}</span>
                  {c.name && <span className="block text-xs text-slate-400">{c.email}</span>}
                </span>
              </label>
            ))}
          </div>
        )}

        <p className="text-xs text-slate-400">
          Your polish of this tour does not count against the narrator's two whole-tour polishes.
        </p>
        {error && <p className="text-sm text-amber-300">{error}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose} disabled={busy} className="text-slate-300">Cancel</Button>
          <Button onClick={handOver} disabled={!chosen || busy} className="bg-purple-600 hover:bg-purple-700 gap-1.5">
            {busy && <Loader2 className="w-4 h-4 animate-spin" />} Hand over
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
