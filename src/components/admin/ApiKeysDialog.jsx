import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { KeyRound, Eye, EyeOff, Save, CheckCircle2, Loader2 } from 'lucide-react';
import { useNarratorApiKeys } from '@/lib/useNarratorApiKeys';

// required=true is a hard lock, not a dismissable reminder: every admin/narrator works
// across all three tour types (walk/hike, WalkAbout, driving), so there's no "doesn't
// need a key" case — both a Google TTS key AND a Groq key are mandatory before anyone
// can do anything else in the backend. When required, this dialog cannot be closed by
// the X button, clicking outside, or Escape (see handleOpenChange below), and Save stays
// disabled until BOTH fields actually have something in them.
export default function ApiKeysDialog({ open, onOpenChange, required = false, onSaved }) {
  const { keys, loading, error: loadError, loadedOk, saveKeys, reload } = useNarratorApiKeys();
  const [googleKey, setGoogleKey] = useState('');
  const [groqKey, setGroqKey] = useState('');
  const [groqKey2, setGroqKey2] = useState('');
  const [elevenlabsKey, setElevenlabsKey] = useState('');
  const [elevenlabsVoiceId, setElevenlabsVoiceId] = useState('');
  const [showGoogle, setShowGoogle] = useState(false);
  const [showGroq, setShowGroq] = useState(false);
  const [showGroq2, setShowGroq2] = useState(false);
  const [showElevenlabs, setShowElevenlabs] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  const handleOpenChange = (next) => {
    if (required && !next) return; // no dismissing this one until both keys are saved
    onOpenChange(next);
  };

  // The keys load asynchronously from the server now, rather than being available
  // instantly from localStorage — sync the editable fields once the real, current values
  // actually arrive, rather than only ever capturing whatever was there on first render.
  useEffect(() => {
    if (!loading) {
      setGoogleKey(keys.google_tts_api_key || '');
      setGroqKey(keys.groq_api_key || '');
      setGroqKey2(keys.groq_api_key_2 || '');
      setElevenlabsKey(keys.elevenlabs_api_key || '');
      setElevenlabsVoiceId(keys.elevenlabs_voice_id || '');
    }
  }, [loading, keys.google_tts_api_key, keys.groq_api_key, keys.groq_api_key_2, keys.elevenlabs_api_key, keys.elevenlabs_voice_id]);

  const handleSave = async () => {
    setError('');
    setSaved(false);
    setSaving(true);
    try {
      await saveKeys({
        google_tts_api_key: googleKey.trim(),
        groq_api_key: groqKey.trim(),
        groq_api_key_2: groqKey2.trim(),
        elevenlabs_api_key: elevenlabsKey.trim(),
        elevenlabs_voice_id: elevenlabsVoiceId.trim(),
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      onSaved?.();
      // When opened manually (not the required lock), a successful save closes the dialog —
      // per Enda's report (2026-09-28) it used to stay open with no way to tell it worked.
      // The required case is closed by the parent instead, the moment its reload confirms
      // both keys are present (needsApiKeySetup flips false), so it's left alone here.
      if (!required) onOpenChange?.(false);
    } catch (err) {
      const invalid = Array.isArray(err?.invalidFields) ? err.invalidFields : [];
      if (invalid.length) {
        // The backend checked the keys against their real provider and refused them —
        // name the exact fields so the narrator knows which to fix (Enda, 2026-09-28).
        const names = [];
        if (invalid.includes('google_tts_api_key')) names.push('Google API key');
        if (invalid.includes('groq_api_key')) names.push('Groq API key');
        if (invalid.includes('groq_api_key_2')) names.push('Groq API Key 2');
        setError(
          `The ${names.join(' and the ')} ${names.length > 1 ? 'were' : 'was'} rejected by ${
            names.length > 1 ? 'their' : 'its'
          } provider (wrong or mistyped key) — nothing was saved. Please check ${names.length > 1 ? 'them' : 'it'} and try again.`
        );
      } else if (/409/.test(String(err?.message || ''))) {
        // Transient platform conflict (a redeploy/publish swap in flight) that outlived
        // the automatic retries — it always clears on its own within moments.
        setError('The server was busy at that moment. Please wait a few seconds and click Save again.');
      } else {
        setError(err?.message || 'Could not save your keys. Please try again.');
      }
    }
    setSaving(false);
  };

  const bothKeysFilled = !!googleKey.trim() && !!groqKey.trim();

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className={`max-w-md bg-slate-900 border-slate-700${required ? ' [&>button]:hidden' : ''}`}
        onEscapeKeyDown={required ? (e) => e.preventDefault() : undefined}
        onPointerDownOutside={required ? (e) => e.preventDefault() : undefined}
      >
        <DialogHeader>
          <DialogTitle className="text-white flex items-center gap-2">
            <KeyRound className="w-4 h-4" /> {required ? 'Add Your API Keys to Continue' : 'My API Keys'}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <p className="text-sm text-slate-400">
            {required
              ? 'Every admin and narrator needs their own Google TTS and Groq keys before using any tour tools — every tour type needs them sooner or later. Enter both below to continue.'
              : 'Required for narration and translation. Saved to your own account — works from any browser or device, survives clearing this site\'s data, and is never visible to other narrators.'}
          </p>

          {loading ? (
            <div className="flex items-center gap-2 text-slate-400 text-sm py-4">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading your saved keys…
            </div>
          ) : (
            <>
              {loadError && (
                <div className="text-red-400 text-sm bg-red-900/30 border border-red-700/50 rounded-lg px-3 py-2 space-y-2">
                  <p>{loadError}</p>
                  <p className="text-red-300/80">
                    Saving is disabled until this loads correctly — retrying first makes
                    sure a real saved key can't get overwritten by a blank field.
                  </p>
                  <Button type="button" size="sm" variant="outline" className="bg-slate-800 border-red-700/50 text-red-200 hover:bg-red-900/40" onClick={() => reload()}>
                    Retry loading
                  </Button>
                </div>
              )}

              <div>
                <Label className="text-slate-300 text-sm mb-1.5 block">Google API Key <span className="text-slate-500 font-normal">(text-to-speech)</span></Label>
                <div className="flex gap-2">
                  <Input
                    type={showGoogle ? 'text' : 'password'}
                    value={googleKey}
                    onChange={e => setGoogleKey(e.target.value)}
                    placeholder="Paste your Google API key"
                    className="bg-slate-700 border-slate-500 text-white font-mono text-sm"
                    autoComplete="off"
                    disabled={!loadedOk}
                  />
                  <Button type="button" variant="outline" size="icon" className="border-slate-500 shrink-0" onClick={() => setShowGoogle(s => !s)}>
                    {showGoogle ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </Button>
                </div>
                {loadedOk && !keys.google_tts_api_key && <p className="text-xs text-slate-500 mt-1">No key saved yet.</p>}
              </div>

              <div>
                <Label className="text-slate-300 text-sm mb-1.5 block">Groq API Key <span className="text-slate-500 font-normal">(translation)</span></Label>
                <div className="flex gap-2">
                  <Input
                    type={showGroq ? 'text' : 'password'}
                    value={groqKey}
                    onChange={e => setGroqKey(e.target.value)}
                    placeholder="Paste your Groq API key"
                    className="bg-slate-700 border-slate-500 text-white font-mono text-sm"
                    autoComplete="off"
                    disabled={!loadedOk}
                  />
                  <Button type="button" variant="outline" size="icon" className="border-slate-500 shrink-0" onClick={() => setShowGroq(s => !s)}>
                    {showGroq ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </Button>
                </div>
                {loadedOk && !keys.groq_api_key && <p className="text-xs text-slate-500 mt-1">No key saved yet.</p>}
              </div>

              <div>
                <Label className="text-slate-300 text-sm mb-1.5 block">
                  Groq API Key 2 <span className="text-slate-500 font-normal">(optional — backup account)</span>
                </Label>
                <div className="flex gap-2">
                  <Input
                    type={showGroq2 ? 'text' : 'password'}
                    value={groqKey2}
                    onChange={e => setGroqKey2(e.target.value)}
                    placeholder="Paste a second Groq key from a separate account"
                    className="bg-slate-700 border-slate-500 text-white font-mono text-sm"
                    autoComplete="off"
                    disabled={!loadedOk}
                  />
                  <Button type="button" variant="outline" size="icon" className="border-slate-500 shrink-0" onClick={() => setShowGroq2(s => !s)}>
                    {showGroq2 ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </Button>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Groq's rate limits are per-account — a key from a second, separate Groq
                  account is automatically tried whenever the first one is rate-limited.
                  Entirely optional.
                </p>
              </div>

              <div className="pt-2 border-t border-slate-700">
                <Label className="text-slate-300 text-sm mb-1.5 block">
                  ElevenLabs API Key <span className="text-slate-500 font-normal">(optional — real voice for system alerts)</span>
                </Label>
                <div className="flex gap-2">
                  <Input
                    type={showElevenlabs ? 'text' : 'password'}
                    value={elevenlabsKey}
                    onChange={e => setElevenlabsKey(e.target.value)}
                    placeholder="Paste your ElevenLabs API key"
                    className="bg-slate-700 border-slate-500 text-white font-mono text-sm"
                    autoComplete="off"
                    disabled={!loadedOk}
                  />
                  <Button type="button" variant="outline" size="icon" className="border-slate-500 shrink-0" onClick={() => setShowElevenlabs(s => !s)}>
                    {showElevenlabs ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </Button>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Your own ElevenLabs account and cloned voice (PCV), used only to generate
                  the spoken off-route/GPS/speed alerts in your own voice instead of the
                  phone's built-in robotic one. Entirely optional — a tour still works
                  without it.
                </p>
              </div>

              <div>
                <Label className="text-slate-300 text-sm mb-1.5 block">ElevenLabs Voice ID <span className="text-slate-500 font-normal">(optional)</span></Label>
                <Input
                  type="text"
                  value={elevenlabsVoiceId}
                  onChange={e => setElevenlabsVoiceId(e.target.value)}
                  placeholder="Your cloned voice's ID from ElevenLabs"
                  className="bg-slate-700 border-slate-500 text-white font-mono text-sm"
                  autoComplete="off"
                  disabled={!loadedOk}
                />
              </div>

              {error && (
                <div className="text-red-400 text-sm bg-red-900/30 border border-red-700/50 rounded-lg px-3 py-2">
                  {error}
                </div>
              )}

              <Button
                onClick={handleSave}
                disabled={saving || !loadedOk || (required && !bothKeysFilled)}
                className="w-full bg-blue-600 hover:bg-blue-500 text-white gap-2"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : saved ? <CheckCircle2 className="w-4 h-4" /> : <Save className="w-4 h-4" />}
                {saving
                  ? 'Saving…'
                  : saved
                    ? 'Saved'
                    : !loadedOk
                      ? 'Load your keys first'
                      : required && !bothKeysFilled
                        ? 'Enter both keys to continue'
                        : 'Save API Key'}
              </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}