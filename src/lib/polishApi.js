import { base44 } from '@/api/base44Client';
import { getNarratorAuthPayload } from '@/lib/useNarratorApiKeys';

// One place that talks to the polishTranslation backend function (2026-12-13).
//
// The work is driven from the browser, one batch per call, because that is what makes it
// resumable and cost-capped: each call polishes a few texts, saves them, and says where it
// got to. Closing the page mid-way loses nothing — the job row keeps the queue, and
// `runPolishLoop` simply carries on from the front of it next time.
export async function polishCall(action, payload = {}) {
  const response = await base44.functions.invoke('polishTranslation', {
    action,
    ...getNarratorAuthPayload(),
    ...payload,
  });
  const data = response?.data || {};
  if (data.error) throw new Error(data.error);
  return data;
}

// Whether the Claude polish is switched on in Polish Settings (2026-12-13). Anything other
// than an explicit "on" — including a failed check — counts as off, so a hiccup can never
// let a credit be spent. The server enforces the same switch, so this only decides what the
// narrator sees.
export async function isPolishEnabled() {
  try {
    const res = await polishCall('polish_switch');
    return res?.enabled === true;
  } catch {
    return false;
  }
}

// Runs the job to the end (or until it is paused by the credit allowance), reporting
// progress after every batch. Returns the last response, so the caller can show the
// summary and the credits used.
export async function runPolishLoop(walkId, onProgress) {
  let last = null;
  for (let guard = 0; guard < 200; guard += 1) {
    last = await polishCall('run', { walkId });
    if (onProgress) onProgress(last);
    if (!last || last.finished || last.row?.status !== 'running') break;
  }
  return last;
}

// A readable label for a text key, so a "not polished" list names stops rather than keys.
export function polishKeyLabel(key, row) {
  const parts = String(key || '').split(':');
  if (parts[0] === 'tour') return parts[1] === 'name' ? 'Tour name' : `Tour ${parts[1].replace(/_/g, ' ')}`;
  const stop = (row?.stops || []).find((s) => s.uid === parts[1]);
  const base = stop?.label || parts[1];
  if (parts[2] === 'caption') return `${base} (caption ${Number(parts[3]) + 1})`;
  if (parts[2] === 'narration_script') return `${base} (narration)`;
  return base;
}