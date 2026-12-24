import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Download, Loader2 } from 'lucide-react';
import { base44 } from '@/api/base44Client';
import { getNarratorAuthPayload } from '@/lib/useNarratorApiKeys';
import { toast } from '@/components/ui/use-toast';

// "Download narration" for ElevenLabs (Enda, 2026-12-15).
//
// One click on an approved translated WalkAbout or DriveAbout gives a plain .txt of the whole
// tour's narration in tour order — each segment, then its pause on its own line — with no
// titles, codes, captions or notes, because ElevenLabs would read them aloud. The break
// format comes from the admin's setting, so a change there applies to the next download
// without touching a single tour text.
//
// Admin-only: the parent only renders it for an admin, and the backend refuses anyone else
// as well.
export default function NarrationDownloadButton({ walk }) {
  const [busy, setBusy] = useState(false);

  const download = async () => {
    setBusy(true);
    try {
      const response = await base44.functions.invoke('exportNarration', {
        walkId: walk.id,
        ...getNarratorAuthPayload(),
      });
      const data = response?.data || {};
      if (data.error) throw new Error(data.error);
      const blob = new Blob([data.text || ''], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = data.filename || `${walk.code || 'TOUR'}.txt`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast({
        title: 'Narration downloaded',
        description: `${data.segments || 0} segments · ${data.filename}`,
      });
    } catch (err) {
      toast({ variant: 'destructive', title: 'Could not download the narration', description: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      size="sm"
      onClick={download}
      disabled={busy}
      className="h-8 text-xs gap-1.5 bg-teal-600 hover:bg-teal-700"
      title="Download this tour's whole narration as one plain text file for ElevenLabs. Breaks are written in the format set in Editra Settings."
    >
      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
      Download narration
    </Button>
  );
}