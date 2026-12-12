import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Loader2, Languages } from 'lucide-react';
import { LANGUAGES } from '@/lib/languages';

export default function CloneTourDialog({ open, tour, onClose, onConfirm, excludedLanguages = new Set(), progress = '' }) {
  const [language, setLanguage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (open) setLanguage(''); }, [open]);

  // A language already finished and published for this tour is never offered — cloning
  // it again would just duplicate work that's already live.
  const availableLanguages = LANGUAGES.filter(l => !excludedLanguages.has(l.toLowerCase()));

  const handleConfirm = async () => {
    if (!language) return;
    setBusy(true);
    try {
      await onConfirm(language);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="bg-slate-800 border-slate-700 text-white">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Languages className="w-5 h-5 text-purple-400" /> Clone tour for translation</DialogTitle>
          <DialogDescription className="text-slate-400">
            Creates a private copy of <strong className="text-slate-200">{tour?.name}</strong> that only you can see.
            Translate it, then mark it finished to send it to admins for review.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <div>
            <Label className="text-slate-300 mb-1.5 block">Target language</Label>
            <Select value={language || undefined} onValueChange={setLanguage} disabled={busy}>
              <SelectTrigger className="bg-slate-700 border-slate-600 text-white"><SelectValue placeholder="Select language" /></SelectTrigger>
              <SelectContent>
                {availableLanguages.map(l => <SelectItem key={l} value={l}>{l}</SelectItem>)}
              </SelectContent>
            </Select>
            {excludedLanguages.size > 0 && (
              <p className="text-xs text-slate-500 mt-1.5">
                Not shown: languages that already have a finished, published version of this tour.
              </p>
            )}
            <p className="text-xs text-slate-500 mt-1.5">
              The new tour's code will be <span className="font-mono text-purple-300">{tour?.code}-{language || 'LANG'}</span>.
            </p>
          </div>
          {/* Per Enda (2026-10-22): the dialog stays open while ALL fields are translated in
              one parallel batch, so the editor opens with everything already in the target
              language — no fields appearing one-by-one, no flicker. This status line tells the
              narrator exactly what's happening during that wait. */}
          {busy && language && (
            <div className="rounded-lg bg-purple-900/30 border border-purple-700/40 px-3 py-2 space-y-1">
              <div className="flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-purple-400 shrink-0" />
                <p className="text-sm text-purple-200">Translating into {language}…</p>
              </div>
              {/* A whole tour (title, description, every stop, its captions and its
                  narration) can take several minutes. This line moves as each step and each
                  batch finishes, so a long wait never looks like a frozen screen. */}
              <p className="text-xs text-purple-300/80 pl-6">
                {progress || 'Getting ready…'} This can take a few minutes for a long tour, so please keep this window open.
              </p>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} className="text-slate-400">Cancel</Button>
          <Button onClick={handleConfirm} disabled={!language || busy} className="bg-purple-600 hover:bg-purple-700 gap-2">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Languages className="w-4 h-4" />} {busy ? 'Translating…' : 'Create clone'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}