import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { internalError } from '../../shared/internalError.ts';
// Per Enda / Base44 support: complements the chunking/pacing below — if a single write in
// a chunk still hits a real 429 despite the pacing, it now gets retried automatically
// instead of being recorded straight away as a permanent per-key failure. See
// withEntityRetry.ts's own header comment for the full reasoning.
import { wrapClientWithRetry } from '../../shared/withEntityRetry.ts';
// Staff gate (narrators and admins, 2026-12-17) for the app's shared interface wording — see
// shared/interfaceAdminGate.ts (2026-12-13).
import { resolveInterfaceEditor } from '../../shared/interfaceAdminGate.ts';

// Bulk-upserts many UI-string Translation overrides for ONE language in a single call.
// Exists for seedUiTranslations' "Auto-translate missing" pass in TranslationsManager.jsx,
// which can produce a hundred-plus translated strings at once — saving those one at a time
// through saveTranslation would mean a hundred-plus separate round trips for a single button
// click. Writes exactly the same Translation records, through the same asServiceRole path,
// that a narrator's own manual per-key correction (saveTranslation) would, except that each
// one is marked needs_review: true (2026-12-21), so the UI Translations page can show it in
// its own "New texts to check" box until a person saves it (saveTranslation clears the mark).
//
// Only fills gaps: a text that already has a translation is left alone. The page only ever
// asks for missing ones, so finding one here means somebody typed it in by hand while the
// auto-translate was still running — their wording wins.
//
// Auth mirrors saveTranslation exactly (narrator, admin or super_admin via email+narrToken,
// or a genuine Base44 admin session for platform-level tooling) since this is the same
// write, just batched — and, like saveTranslation, it accepts NO raw password: this
// endpoint has no attempt counter of its own, so a password path would be an unthrottled
// guessing oracle (security scan, 2026-12-12). narrLogin is the only place a password is
// verified, and it locks the account after five wrong tries.
//
// Chunk size/pacing (per Enda, thinking ahead to several narrators auto-translating at
// once): Base44's own published limits are per-app, not per-narrator-clone — narrators
// share one app and one database here, they don't each get an isolated backend. Those
// limits (documented as roughly 140 creates/min, 100 updates/min, shared app-wide) are
// generous for normal narrator activity, but a burst tool like this — which used to fire
// 10 writes at once — is exactly the kind of spike that could stack up if two or three
// narrators happened to run "Auto-translate" in the same moment. Smaller chunks with a
// short pause between them spread the same total writes out over a bit more time instead
// of firing them all in one instant, at basically no cost to a seeding pass that already
// isn't time-critical.
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export default async function(req) {
  try {
    const base44 = wrapClientWithRetry(createClientFromRequest(req));
    const body = await req.json();
    const { lang, entries, email, narrToken } = body || {};

    if (!lang || !entries || typeof entries !== 'object' || Array.isArray(entries) || Object.keys(entries).length === 0) {
      return Response.json({ error: 'lang and a non-empty entries object are required' }, { status: 400 });
    }


    // --- authorize: narrators and admins, identical to saveTranslation (2026-12-17) ---
    const editor = await resolveInterfaceEditor(base44, body);
    if (!editor) {
      return Response.json({ error: 'Only a narrator or an Administrator can change the app\'s interface wording.' }, { status: 403 });
    }
    const authorizedEmail = editor.email;

    // --- upsert every (key, lang) pair ---
    const existing = await base44.asServiceRole.entities.Translation.filter({ lang }, '-updated_date', 5000);
    const byKey: Record<string, any> = {};
    for (const r of (Array.isArray(existing) ? existing : [])) {
      if (r && r.key) byKey[r.key] = r;
    }
    const keys = Object.keys(entries).filter(k =>
      typeof entries[k] === 'string' && entries[k].trim() && !String(byKey[k]?.value || '').trim());

    let saved = 0;
    const errors: { key: string; error: string }[] = [];
    // Chunked AND paced — writing dozens of records all at once is more likely to trip
    // Base44's own app-wide write limits (shared across every narrator, not per-clone —
    // see the comment above) than a few at a time with a short gap between batches, and
    // one failed write shouldn't take the rest of the batch down with it either way.
    const CHUNK = 5;
    for (let i = 0; i < keys.length; i += CHUNK) {
      const chunk = keys.slice(i, i + CHUNK);
      const results = await Promise.allSettled(chunk.map(async (key) => {
        const value = entries[key];
        const record = byKey[key];
        if (record) {
          await base44.asServiceRole.entities.Translation.update(record.id, { value, edited_by_email: authorizedEmail, needs_review: true });
        } else {
          await base44.asServiceRole.entities.Translation.create({ key, lang, value, edited_by_email: authorizedEmail, needs_review: true });
        }
      }));
      for (let j = 0; j < results.length; j++) {
        if (results[j].status === 'fulfilled') {
          saved++;
        } else {
          const reason: any = (results[j] as PromiseRejectedResult).reason;
          errors.push({ key: chunk[j], error: String(reason?.message || reason) });
        }
      }
      if (i + CHUNK < keys.length) await sleep(300);
    }

    return Response.json({ ok: true, saved, total: keys.length, errors });
  } catch (error) {
    return internalError('saveTranslationsBulk', error);
  }
}