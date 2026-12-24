// The Claude models a polish can use (2026-12-14), and their labels.
//
// The ids are Anthropic's own: the polish calls api.anthropic.com directly on the
// workspace's own key (see base44/functions/polishTranslation), not Base44's gateway, so
// Base44's model names do not apply. These must stay identical to POLISH_MODELS in
// base44/shared/polishDefaults.ts, which is what the server actually sends.
export const POLISH_MODELS = [
  { id: 'claude-sonnet-5', label: 'Standard' },
  { id: 'claude-opus-5', label: 'Thorough' },
];

export const DEFAULT_POLISH_MODEL = POLISH_MODELS[0].id;

// "Sonnet", "Opus" — or a plain fallback for a row saved before this existed.
export function polishModelLabel(id) {
  const match = POLISH_MODELS.find((m) => m.id === String(id || '').trim());
  return match ? match.label : 'Standard';
}