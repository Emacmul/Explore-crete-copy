import { base44 } from '@/api/base44Client';
import { getNarratorAuthPayload } from '@/lib/useNarratorApiKeys';

// One place that talks to the polishTranslation backend function (2026-12-13).
//
// The work is driven from the browser, one batch per call, because that is what makes it
// resumable and cost-capped: each call polishes a few texts, saves them, and says where it
// got to. Closing the page mid-way loses nothing — the job row keeps the queue, and
// `runPolishLoop` simply carries on from the front of it next time.
//
// A step whose connection is lost before any answer arrives (the browser's "Network Error")
// is tried once more, after a short wait, before anyone sees an error (2026-12-24). That is
// safe: the job lives on the server, so a step that did finish just means the retry takes
// the next texts in the queue.
const isLostConnection = (err) => !err?.response && /network|failed to fetch|load failed|timeout/i.test(String(err?.message || ''));

export async function polishCall(action, payload = {}) {
  const send = () => base44.functions.invoke('polishTranslation', {
    action,
    ...getNarratorAuthPayload(),
    ...payload,
  });
  let response;
  try {
    response = await send();
  } catch (err) {
    // 'start' and 'estimate' are safe to repeat too: a second 'start' for the same thing
    // simply carries on with the job the first one created (2026-12-24, WAR7b).
    if (!['run', 'start', 'estimate'].includes(action) || !isLostConnection(err)) throw err;
    await new Promise((r) => setTimeout(r, 5000));
    try {
      response = await send();
    } catch (again) {
      if (!isLostConnection(again)) throw again;
      throw new Error('The connection to the server was lost. Everything finished so far is saved. Try again in a moment to carry on.');
    }
  }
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

// The key the polish files a waypoint under (2026-12-24): its permanent ID, or its position
// when it has none yet — exactly as the server does (polishTranslation stopUid), so the
// "Polish this waypoint" button works on every waypoint, with or without an ID.
export function polishStopKey(wp, index) {
  return String(wp?.waypoint_uid || `idx${index}`);
}

// Why a waypoint was not polished, in plain words (Enda, 2026-12-24: "so I can see what's
// wrong"). The server stores the reason with the waypoint; it was never shown.
const times = (n) => (Number(n) === 1 ? 'once' : `${n} times`);

// What a refused waypoint's text needs now (from the server's live check), in plain words.
export function protectedProblemText(p, language) {
  const lang = language || 'translation';
  return `${p.where}: the English has “${p.term}” ${times(p.expected)}, the ${lang} text now has it ${p.found === 0 ? 'not at all' : times(p.found)}.`;
}

export function polishFailureText(reason) {
  const r = String(reason || '').trim();
  if (!r) return '';
  if (/protected term/i.test(r)) {
    const term = (r.match(/[“"]([^”"]+)[”"]/) || [])[1];
    const d = r.match(/\(([^:()]+): English (\d+)×, (?:Claude|Editra) (\d+)×\)/);
    if (term && d) {
      return `In the ${d[1]}, the English has the protected word “${term}” ${times(d[2])}, Editra's version ${times(d[3])}. So Editra's version was not used.`;
    }
    return term
      ? `Editra changed or left out the protected word “${term}”, so its version was not used.`
      : 'Editra changed or left out a protected word, so its version was not used.';
  }
  if (/empty or incomplete/i.test(r)) return 'Editra sent back an empty or cut-off text, so it was not used.';
  if (/chime marker/i.test(r)) return 'Editra left out the GPS chime, so its version was not used. Click to try again.';
  // Old saved reasons can still name the service; it is never shown by name (2026-12-24).
  return `The polish step failed: ${r.replace(/Claude|Anthropic/g, 'Editra')}`;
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