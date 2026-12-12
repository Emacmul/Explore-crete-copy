import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { FileDown, FileUp, Undo2, Loader2 } from 'lucide-react';
import { useToast } from '@/components/ui/use-toast';
import { buildLinesDocxBlob } from '@/lib/docxExporter';
import { buildTourTextLines, tourTextFileName } from '@/lib/tourTextFile';
import { callImportTourTexts } from '@/lib/tourTextApi';
import TourTextImportDialog from './TourTextImportDialog';

// The two halves of the Word round trip, on every tour (English master and translation
// clone alike), plus the one-click undo of the last import.
//
// "Export texts" first makes sure every waypoint of this tour has its permanent
// waypoint_uid (assigned once, saved before the file is built) — without those the
// imported file could never be matched back to the right stops. It then builds the .docx
// straight from what is on screen, so an Admin who has just corrected a title exports
// exactly what they see.
export default function TourTextTools({ walk, onImported, canImport = true }) {
  const { toast } = useToast();
  const [exporting, setExporting] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [canUndo, setCanUndo] = useState(false);

  const refreshStatus = async () => {
    if (!walk?.id) return;
    try {
      const data = await callImportTourTexts({ action: 'status', walk_id: walk.id });
      setCanUndo(!!data.can_undo);
    } catch {
      setCanUndo(false);
    }
  };

  useEffect(() => { refreshStatus(); }, [walk?.id]);

  const handleExport = async () => {
    if (!walk?.id) return;
    setExporting(true);
    try {
      const data = await callImportTourTexts({ action: 'ensure_uids', walk_id: walk.id });
      const withUids = { ...walk, waypoints: data.waypoints || walk.waypoints };
      const fileName = tourTextFileName(withUids);
      const blob = buildLinesDocxBlob(buildTourTextLines(withUids));
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast({ title: 'Texts exported', description: fileName });
      // Hand the freshly assigned waypoint IDs back to the editor, so the next save (and
      // the import preview) already has them.
      if (onImported) onImported(withUids);
    } catch (err) {
      toast({ variant: 'destructive', title: 'Export failed', description: err.message });
    }
    setExporting(false);
  };

  const handleUndo = async () => {
    if (!walk?.id) return;
    setUndoing(true);
    try {
      const data = await callImportTourTexts({ action: 'undo', walk_id: walk.id });
      toast({ title: 'Import undone', description: 'The texts from before the last import are back.' });
      await refreshStatus();
      if (onImported) onImported();
      return data;
    } catch (err) {
      toast({ variant: 'destructive', title: 'Could not undo', description: err.message });
    } finally {
      setUndoing(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        onClick={handleExport}
        disabled={exporting || !walk?.id}
        className="bg-slate-700 border-slate-600 text-white hover:bg-slate-600 gap-2"
      >
        {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
        Export texts
      </Button>
      {canImport && (
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setImportOpen(true)}
            disabled={!walk?.id}
            className="bg-slate-700 border-slate-600 text-white hover:bg-slate-600 gap-2"
          >
            <FileUp className="w-4 h-4" /> Import corrected texts
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={handleUndo}
            disabled={!canUndo || undoing}
            title={canUndo ? 'Put back the texts from before the last import' : 'Nothing to undo yet'}
            className="bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 gap-2 disabled:opacity-40"
          >
            {undoing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Undo2 className="w-4 h-4" />}
            Undo last import
          </Button>
          <TourTextImportDialog
            open={importOpen}
            walk={walk}
            onClose={() => setImportOpen(false)}
            onImported={() => { refreshStatus(); if (onImported) onImported(); }}
          />
        </>
      )}
    </div>
  );
}