import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Loader2, Save, RotateCcw, History } from 'lucide-react';
import { LANGUAGES } from '@/lib/languages';
import { polishCall } from '@/lib/polishApi';
import LearnedRulesPanel from '@/components/admin/LearnedRulesPanel';
import { POLISH_MODELS, DEFAULT_POLISH_MODEL, polishModelLabel } from '@/lib/polishModels';
import { toast } from '@/components/ui/use-toast';

// Admin-only wording and limits for the Claude polish (2026-12-13).
//
// Three editable pieces, exactly as the brief asks: the general editorial instruction, the
// rules for each language, and the admin's own extra notes per language. Whatever is saved
// here applies to FUTURE polishes only — an existing translation is never rewritten by an
// edit here. Every save writes a new version and keeps the old ones, and the wording the
// feature shipped with is always one button away.
const SECTIONS = [
  { id: 'general', label: 'General instruction' },
  { id: 'rules', label: 'Language rules' },
  { id: 'notes', label: 'Language notes' },
  { id: 'learned', label: 'Learned rules' },
  { id: 'model', label: 'Model' },
  { id: 'limits', label: 'Credit limits' },
];

// The sections that belong to ONE narration language.
const LANGUAGE_SCOPED = ['rules', 'notes', 'learned', 'model'];

export default function PolishSettingsPanel() {
  const [section, setSection] = useState('general');
  const [language, setLanguage] = useState('German');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [data, setData] = useState(null);
  const [text, setText] = useState('');
  const [limits, setLimits] = useState({ polish_enabled: false, max_credits: 100, credits_per_call: 1, retry_limit: 2, break_format: '<break time="1s"/>' });
  const [model, setModel] = useState(DEFAULT_POLISH_MODEL);
  const [history, setHistory] = useState([]);

  const load = async (lang = language) => {
    setLoading(true);
    try {
      const res = await polishCall('settings_get', { language: lang });
      setData(res);
      setLimits({
        polish_enabled: false,
        max_credits: 100,
        credits_per_call: 1,
        retry_limit: 2,
        break_format: res.defaults?.break_format || '<break time="1s"/>',
        ...(res.settings || {}),
      });
      if (section === 'general') setText(res.general || res.defaults.general);
      else if (section === 'rules') setText(res.rules || res.defaults.rules);
      else if (section === 'notes') setText(res.notes || '');
      else if (section === 'model') setModel(res.model || DEFAULT_POLISH_MODEL);
      if (['general', 'rules', 'notes', 'model'].includes(section)) {
        const hist = await polishCall('settings_history', { scope: section, language: LANGUAGE_SCOPED.includes(section) ? lang : '' });
        setHistory(hist.rows || []);
      } else {
        setHistory([]);
      }
    } catch (err) {
      toast({ variant: 'destructive', title: 'Could not load the polish settings', description: err.message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(language); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [section, language]);

  // "Every language must have its own Language notes, including the ones that have none
  // yet" (Enda, 2026-12-15): an empty notes row is created for every narration language the
  // first time an admin opens these settings, so a learned rule always has somewhere to go.
  useEffect(() => {
    polishCall('notes_ensure').catch(() => {});
  }, []);

  // The master switch (2026-12-13). Saved through the same settings row as the limits, so
  // it keeps its own version history, and enforced on the server before any Claude call.
  const togglePolish = async (next) => {
    setSaving(true);
    try {
      await polishCall('settings_save', { scope: 'settings', ...limits, polish_enabled: next });
      setLimits({ ...limits, polish_enabled: next });
      toast({
        title: next ? 'Claude polish switched on' : 'Claude polish switched off',
        description: next
          ? 'The automatic polish after cloning and the “Polish again” buttons are back.'
          : 'No Claude call is made anywhere — cloning and translating now costs nothing extra.',
      });
    } catch (err) {
      toast({ variant: 'destructive', title: 'Could not save the switch', description: err.message });
    } finally {
      setSaving(false);
    }
  };

  const save = async (restoreDefault = false) => {
    setSaving(true);
    try {
      if (section === 'limits') {
        await polishCall('settings_save', { scope: 'settings', ...limits });
        toast({ title: 'Limits saved', description: 'They apply to the next polish.' });
      } else if (section === 'model') {
        await polishCall('settings_save', { scope: 'model', language, model });
        toast({
          title: `Model saved for ${language}`,
          description: `${language} tours are now polished with Claude ${polishModelLabel(model)}. Existing translations are untouched.`,
        });
      } else {
        const scope = section;
        const value = restoreDefault
          ? (scope === 'general' ? data.defaults.general : scope === 'rules' ? data.defaults.rules : '')
          : text;
        await polishCall('settings_save', {
          scope,
          language: scope === 'general' ? '' : language,
          text: value,
          restore_default: restoreDefault,
        });
        setText(value);
        toast({
          title: restoreDefault ? 'Original wording restored' : 'Saved',
          description: 'This applies to future polishes. Existing translations are untouched.',
        });
      }
      await load(language);
    } catch (err) {
      toast({ variant: 'destructive', title: 'Could not save', description: err.message });
    } finally {
      setSaving(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="flex items-center gap-2 text-slate-400 p-6">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading the polish settings…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-4">
        <h2 className="text-white font-semibold">Claude polish — wording and limits</h2>
        <p className="text-sm text-slate-400 mt-1">
          What Claude is told when it polishes a translation, per language, plus the credit
          allowance for one polishing operation. Changes apply to future polishes only.
        </p>
      </div>

      <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-4 flex items-start justify-between gap-4">
        <div>
          <h3 className="text-white font-semibold">
            Claude polish is {limits.polish_enabled === true ? 'on' : 'off'}
          </h3>
          <p className="text-sm text-slate-400 mt-1 max-w-2xl">
            While it is off, no Claude call is made anywhere: a new clone is only translated, and
            “Polish again” is refused by the server before anything is spent. Everything built for the
            polish is kept, so switching it back on restores the automatic step after cloning and the
            buttons exactly as they were. Word export and import are not affected either way.
          </p>
        </div>
        <Switch
          checked={limits.polish_enabled === true}
          onCheckedChange={togglePolish}
          disabled={saving}
        />
      </div>

      <div className="flex flex-wrap gap-2">
        {SECTIONS.map((s) => (
          <Button
            key={s.id}
            size="sm"
            variant={section === s.id ? 'default' : 'outline'}
            onClick={() => setSection(s.id)}
            className={section === s.id ? 'bg-purple-600 hover:bg-purple-700 text-white' : 'bg-slate-800 border-slate-600 text-slate-100 hover:bg-slate-700'}
          >
            {s.label}
          </Button>
        ))}
      </div>

      {LANGUAGE_SCOPED.includes(section) && (
        <div className="max-w-xs">
          <Label className="text-slate-300 mb-1.5 block text-sm">Language</Label>
          <Select value={language} onValueChange={setLanguage}>
            <SelectTrigger className="bg-slate-700 border-slate-600 text-white"><SelectValue /></SelectTrigger>
            <SelectContent>
              {LANGUAGES.filter((l) => l !== 'English').map((l) => (
                <SelectItem key={l} value={l}>{l}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {section === 'model' ? (
        <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-4 space-y-4 max-w-lg">
          <div>
            <Label className="text-slate-300 mb-1.5 block text-sm">Claude model for {language}</Label>
            <Select value={model} onValueChange={setModel}>
              <SelectTrigger className="bg-slate-700 border-slate-600 text-white"><SelectValue /></SelectTrigger>
              <SelectContent>
                {POLISH_MODELS.map((m) => (
                  <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-slate-500 mt-1">
              Sonnet is the default and the cheaper of the two. Opus is stronger on nuance and costs more per call at
              Anthropic. The choice applies to future polishes of {language} tours; every polish records the model it
              used, and that is shown on the tour's “Polish &amp; review” tab.
            </p>
          </div>
          <Button onClick={() => save()} disabled={saving} className="bg-purple-600 hover:bg-purple-700 gap-2">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save model
          </Button>
          <p className="text-xs text-slate-500">Version {data?.model_version || 0} for {language}</p>
        </div>
      ) : section === 'limits' ? (
        <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-4 space-y-4 max-w-lg">
          <div>
            <Label className="text-slate-300 mb-1.5 block text-sm">Credit allowance per tour polish</Label>
            <Input
              type="number"
              min={1}
              value={limits.max_credits}
              onChange={(e) => setLimits({ ...limits, max_credits: Number(e.target.value) })}
              className="bg-slate-700 border-slate-600 text-white"
            />
            <p className="text-xs text-slate-500 mt-1">
              When the estimate reaches this, the polish stops and keeps everything already done. An admin can
              allow more and the narrator carries on from where it stopped.
            </p>
          </div>
          <div>
            <Label className="text-slate-300 mb-1.5 block text-sm">Estimated credits per Claude call</Label>
            <Input
              type="number"
              min={0.01}
              step="0.01"
              value={limits.credits_per_call}
              onChange={(e) => setLimits({ ...limits, credits_per_call: Number(e.target.value) })}
              className="bg-slate-700 border-slate-600 text-white"
            />
            <p className="text-xs text-slate-500 mt-1">
              Since the polish runs on your own Anthropic key, a call costs no Base44 credits — Anthropic bills it
              directly. This number is now only the arithmetic behind the self-stop, so it sits at 0.01: a tour
              would have to make 10,000 calls to reach the allowance above.
            </p>
          </div>
          <div>
            <Label className="text-slate-300 mb-1.5 block text-sm">Retries per text</Label>
            <Input
              type="number"
              min={0}
              max={5}
              value={limits.retry_limit}
              onChange={(e) => setLimits({ ...limits, retry_limit: Number(e.target.value) })}
              className="bg-slate-700 border-slate-600 text-white"
            />
            <p className="text-xs text-slate-500 mt-1">
              A failed batch is split into smaller batches, then single texts, up to this many attempts. A text that
              still fails keeps its raw translation and is listed as “not polished”.
            </p>
          </div>
          <div>
            <Label className="text-slate-300 mb-1.5 block text-sm">Narration break format</Label>
            <Input
              value={limits.break_format || ''}
              onChange={(e) => setLimits({ ...limits, break_format: e.target.value })}
              className="bg-slate-700 border-slate-600 text-white font-mono text-sm"
              placeholder={'<break time="1s"/>'}
            />
            <p className="text-xs text-slate-500 mt-1">
              Used only by “Download narration” on an approved translated WalkAbout or DriveAbout. Breaks stay
              stored in the tour as they are; the download writes each pause in this format. If ElevenLabs changes
              its syntax, change this one value — no tour text is touched. Empty means {'<break time="1s"/>'}.
            </p>
          </div>
          <Button onClick={() => save()} disabled={saving} className="bg-purple-600 hover:bg-purple-700 gap-2">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save limits
          </Button>
        </div>
      ) : section === 'learned' ? (
        <LearnedRulesPanel language={language} />
      ) : (
        <div className="space-y-3">
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={section === 'general' ? 22 : 8}
            className="bg-slate-700 border-slate-600 text-white text-sm font-mono"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => save(false)} disabled={saving} className="bg-purple-600 hover:bg-purple-700 gap-2">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save
            </Button>
            {section !== 'notes' && (
              <Button
                variant="outline"
                onClick={() => save(true)}
                disabled={saving}
                className="border-slate-600 text-slate-200 hover:bg-slate-700 gap-2"
              >
                <RotateCcw className="w-4 h-4" /> Restore the original wording
              </Button>
            )}
            <span className="text-xs text-slate-500">
              {section === 'general' && `Version ${data?.general_version || 0}`}
              {section === 'rules' && `Version ${data?.rules_version || 0} for ${language}`}
              {section === 'notes' && `Version ${data?.notes_version || 0} for ${language}`}
            </span>
          </div>
          {section === 'general' && (
            <p className="text-xs text-slate-500">
              [LANGUAGE] is replaced with the tour’s own language. The rules and notes for that language are added
              after this instruction automatically.
            </p>
          )}
        </div>
      )}

      {history.length > 0 && (
        <div className="rounded-xl border border-slate-700 bg-slate-800/40 p-3">
          <p className="text-xs text-slate-400 flex items-center gap-2 mb-2">
            <History className="w-3.5 h-3.5" /> Earlier versions
          </p>
          <ul className="space-y-1">
            {history.slice(0, 8).map((h) => (
              <li key={h.id} className="text-xs text-slate-400">
                Version {h.version} · {h.updated_by_email || 'admin'} · {h.created_date ? new Date(h.created_date).toLocaleString() : ''}
                {h.is_current ? ' · in force' : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}