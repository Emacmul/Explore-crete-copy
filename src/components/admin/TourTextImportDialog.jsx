import React, { useRef, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Loader2, FileUp, AlertTriangle, CheckCircle2, ArrowLeft } from 'lucide-react';
import { extractDocxParagraphLines } from '@/lib/fileTextExtractor';
import { parseTourTextLines, validateTourText, buildTourTextChanges, buildTourFieldChanges } from '@/lib/tourTextFile';
import { callImportTourTexts } from '@/lib/tourTextApi';

// Import corrected texts — the review step Enda asked for (2026-12-12): the file is
// checked in full BEFORE anything is written, every change is shown old → new, and only
// "Confirm import" saves (all of it or none of it, in one write on the server).
//
// The checks themselves live in src/lib/tourTextFile.js (browser, for this preview) and
// again in base44/functions/importTourTexts (server, against what is really stored) — so
// a file built against a stale copy of the tour is still refused, with the same wording.
export default function TourTextImportDialog({ open, walk, onClose, onImported }) {
  const fileInputRef = useRef(null);
  const [stage, setStage] = useState('pick'); // pick | preview | done
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState([]);
  const [problems, setProblems] = useState([]);
  const [changes, setChanges] = useState([]);
  const [tourChanges, setTourChanges] = useState([]);
  const [parsed, setParsed] = useState(null);
  const [fileName, setFileName] = useState('');
  const [result, setResult] = useState(null);

  const reset = () => {
    setStage('pick');
    setErrors([]);
    setProblems([]);
    setChanges([]);
    setTourChanges([]);
    setParsed(null);
    setFileName('');
    setResult(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const close = () => {
    if (busy) return;
    reset();
    onClose();
  };

  const handleFile = async (file) => {
    if (!file) return;
    setBusy(true);
    setErrors([]);
    setProblems([]);
    setFileName(file.name);
    try {
      const lines = await extractDocxParagraphLines(file);
      const parsedFile = parseTourTextLines(lines);
      const { errors: found, waypoints, tour } = validateTourText(walk, parsedFile);
      if (found.length > 0) {
        setErrors(found);
        setStage('pick');
      } else {
        setParsed({ tourId: parsedFile.tourId, language: parsedFile.language, waypoints, tour });
        setChanges(buildTourTextChanges(walk, waypoints));
        setTourChanges(buildTourFieldChanges(walk, tour));
        setStage('preview');
      }
    } catch (err) {
      setErrors([err.message || 'This file could not be read.']);
      setStage('pick');
    }
    setBusy(false);
  };

  const confirm = async () => {
    if (!parsed) return;
    setBusy(true);
    setProblems([]);
    try {
      const data = await callImportTourTexts({
        action: 'import',
        walk_id: walk.id,
        tour_id: parsed.tourId,
        language: parsed.language,
        waypoints: parsed.waypoints,
        tour_texts: parsed.tour,
        source_filename: fileName,
      });
      setResult(data);
      setStage('done');
      if (onImported) onImported();
    } catch (err) {
      setErrors([err.message || 'The import was refused.']);
      setProblems(err.problems || []);
    }
    setBusy(false);
  };

  const titleCount = changes.filter((c) => c.title).length;
  const descriptionCount = changes.filter((c) => c.description).length;
  const narrationCount = changes.filter((c) => c.narration).length;
  const captionCount = changes.reduce((sum, c) => sum + c.captions.length, 0);
  const tourFieldCount = tourChanges.length;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="bg-slate-800 border-slate-700 text-white max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileUp className="w-5 h-5 text-purple-400" /> Import corrected texts
          </DialogTitle>
        </DialogHeader>

        {stage === 'pick' && (
          <div className="space-y-4 py-2">
            <p className="text-sm text-slate-300">
              Upload the .docx you exported from this tour and edited in Word. Nothing is
              changed until you have seen the list of changes and pressed
              <strong className="text-white"> Confirm import</strong>.
            </p>
            <ul className="text-xs text-slate-400 space-y-1 list-disc pl-5">
              <li>The tour ID and the language in the file must both match this tour.</li>
              <li>The tour's own name, description and safety notes sit at the top of the file, above the first stop.</li>
              <li>Every stop is matched by its own waypoint ID — never by its position or its code.</li>
              <li>Every stop must be in the file, with exactly one caption line per photo.</li>
              <li>No title and no description may be empty.</li>
              <li>The Narration section is the spoken text for that stop — the exact text its audio is made from.</li>
            </ul>

            <label className="flex items-center justify-center gap-2 cursor-pointer rounded-lg border border-dashed border-slate-600 bg-slate-900/40 px-4 py-6 text-sm text-slate-300 hover:border-slate-400 hover:text-white transition-colors">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileUp className="w-4 h-4" />}
              {busy ? 'Reading the file…' : 'Choose the corrected .docx file'}
              <input
                ref={fileInputRef}
                type="file"
                accept=".docx"
                className="hidden"
                disabled={busy}
                onChange={(e) => handleFile(e.target.files?.[0])}
              />
            </label>

            {errors.length > 0 && (
              <div className="rounded-lg border border-red-700/50 bg-red-900/20 p-3">
                <p className="flex items-center gap-2 text-sm font-medium text-red-300">
                  <AlertTriangle className="w-4 h-4" /> Nothing was changed
                </p>
                <ul className="mt-2 space-y-1 text-xs text-red-200 list-disc pl-5 max-h-56 overflow-y-auto">
                  {errors.map((e, i) => <li key={i}>{e}</li>)}
                  {problems.map((p, i) => <li key={`p${i}`}>{p}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}

        {stage === 'preview' && (
          <div className="space-y-4 py-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="rounded-full bg-purple-900/40 border border-purple-700/40 px-3 py-1 text-purple-200">
                {titleCount} title{titleCount === 1 ? '' : 's'}
              </span>
              <span className="rounded-full bg-purple-900/40 border border-purple-700/40 px-3 py-1 text-purple-200">
                {descriptionCount} description{descriptionCount === 1 ? '' : 's'}
              </span>
              <span className="rounded-full bg-purple-900/40 border border-purple-700/40 px-3 py-1 text-purple-200">
                {narrationCount} narration{narrationCount === 1 ? '' : 's'}
              </span>
              <span className="rounded-full bg-purple-900/40 border border-purple-700/40 px-3 py-1 text-purple-200">
                {captionCount} caption{captionCount === 1 ? '' : 's'}
              </span>
              {tourFieldCount > 0 && (
                <span className="rounded-full bg-purple-900/40 border border-purple-700/40 px-3 py-1 text-purple-200">
                  {tourFieldCount} tour detail{tourFieldCount === 1 ? '' : 's'}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              {fileName} — only the items below will be replaced. Codes, GPS positions, the
              order of the stops, images, audio, prices and every other setting stay exactly as they are.
            </p>

            {changes.length === 0 && tourChanges.length === 0 ? (
              <p className="rounded-lg border border-slate-700 bg-slate-900/40 p-3 text-sm text-slate-300">
                This file is identical to the tour — there is nothing to import.
              </p>
            ) : (
              <div className="space-y-3 max-h-[45vh] overflow-y-auto pr-1">
                {tourChanges.length > 0 && (
                  <div className="rounded-lg border border-purple-700/50 bg-purple-900/20 p-3">
                    <p className="text-sm font-semibold text-white">Tour details</p>
                    {tourChanges.map((change) => (
                      <div key={change.field} className="mt-2">
                        <p className="text-[11px] uppercase tracking-wide text-slate-500">{change.label}</p>
                        <p className="text-xs text-red-300 line-through whitespace-pre-wrap max-h-24 overflow-y-auto">{change.before || '(empty)'}</p>
                        <p className="text-xs text-emerald-300 whitespace-pre-wrap max-h-40 overflow-y-auto">{change.after}</p>
                      </div>
                    ))}
                  </div>
                )}
                {changes.map((change) => (
                  <div key={change.uid} className="rounded-lg border border-slate-700 bg-slate-900/40 p-3">
                    <p className="text-sm font-semibold text-white">{change.code || change.uid}</p>
                    {change.title && (
                      <div className="mt-2">
                        <p className="text-[11px] uppercase tracking-wide text-slate-500">Title</p>
                        <p className="text-xs text-red-300 line-through whitespace-pre-wrap">{change.title.before || '(empty)'}</p>
                        <p className="text-xs text-emerald-300 whitespace-pre-wrap">{change.title.after}</p>
                      </div>
                    )}
                    {change.description && (
                      <div className="mt-2">
                        <p className="text-[11px] uppercase tracking-wide text-slate-500">Description</p>
                        <p className="text-xs text-red-300 line-through whitespace-pre-wrap max-h-24 overflow-y-auto">{change.description.before || '(empty)'}</p>
                        <p className="text-xs text-emerald-300 whitespace-pre-wrap max-h-40 overflow-y-auto">{change.description.after}</p>
                      </div>
                    )}
                    {change.narration && (
                      <div className="mt-2">
                        <p className="text-[11px] uppercase tracking-wide text-slate-500">Narration</p>
                        <p className="text-xs text-red-300 line-through whitespace-pre-wrap max-h-24 overflow-y-auto">{change.narration.before || '(empty)'}</p>
                        <p className="text-xs text-emerald-300 whitespace-pre-wrap max-h-40 overflow-y-auto">{change.narration.after || '(empty)'}</p>
                      </div>
                    )}
                    {change.captions.length > 0 && (
                      <div className="mt-2">
                        <p className="text-[11px] uppercase tracking-wide text-slate-500">Captions</p>
                        {change.captions.map((caption) => (
                          <p key={caption.index} className="text-xs">
                            <span className="text-slate-500">#{caption.index + 1} </span>
                            <span className="text-red-300 line-through">{caption.before || '(empty)'}</span>
                            <span className="text-slate-500"> → </span>
                            <span className="text-emerald-300">{caption.after || '(empty)'}</span>
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {errors.length > 0 && (
              <div className="rounded-lg border border-red-700/50 bg-red-900/20 p-3">
                <p className="flex items-center gap-2 text-sm font-medium text-red-300">
                  <AlertTriangle className="w-4 h-4" /> Nothing was changed
                </p>
                <ul className="mt-2 space-y-1 text-xs text-red-200 list-disc pl-5">
                  {errors.map((e, i) => <li key={i}>{e}</li>)}
                  {problems.map((p, i) => <li key={`p${i}`}>{p}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}

        {stage === 'done' && (
          <div className="space-y-3 py-4">
            <p className="flex items-center gap-2 text-sm font-medium text-emerald-300">
              <CheckCircle2 className="w-5 h-5" /> Import complete
            </p>
            <p className="text-sm text-slate-200">
              Import complete – {result?.titles || 0} titles, {result?.descriptions || 0} descriptions
              {result?.narrations || 0} narrations and {result?.captions || 0} captions updated
              {result?.tour_fields ? `, plus ${result.tour_fields} tour detail${result.tour_fields === 1 ? '' : 's'}` : ''}.
            </p>
            <p className="text-xs text-slate-400">
              If anything looks wrong, "Undo last import" on the tour puts the previous texts back in one click.
            </p>
          </div>
        )}

        <DialogFooter className="gap-2">
          {stage === 'pick' && (
            <Button variant="ghost" onClick={close} className="text-slate-400">Close</Button>
          )}
          {stage === 'preview' && (
            <>
              <Button variant="ghost" onClick={() => { reset(); }} className="text-slate-400 gap-2">
                <ArrowLeft className="w-4 h-4" /> Choose another file
              </Button>
              <Button
                onClick={confirm}
                disabled={busy || (changes.length === 0 && tourChanges.length === 0)}
                className="bg-emerald-600 hover:bg-emerald-700 gap-2"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                {busy ? 'Saving…' : 'Confirm import'}
              </Button>
            </>
          )}
          {stage === 'done' && (
            <Button onClick={close} className="bg-slate-700 hover:bg-slate-600">Done</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}