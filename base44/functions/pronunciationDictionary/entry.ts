import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { resolveActor } from '../../shared/backendActor.ts';
// The LinguaGloss client + secret lookup now live in shared/linguagloss.ts — translateScript
// needs the same dictionary access (2026-11-04), so it can't stay private to this function.
import { linguaglossClient, linguaglossErrorMessage } from '../../shared/linguagloss.ts';
// Per Enda / Base44 support: retries a real 429 (pooled rate limit) with a short backoff —
// see withEntityRetry.ts's own header comment for the full reasoning. Applied to BOTH
// clients below: this app's own (for the resolveActor lookup) and LinguaGloss's (a
// completely separate Base44 app/database, with its own separate pool of the same kind of
// limit) for the actual dictionary reads/writes.
import { wrapClientWithRetry } from '../../shared/withEntityRetry.ts';

// Bridge to LinguaGloss (linguagloss.magicalcrete.com) — Enda's SEPARATE Base44 app that
// holds the pronunciation dictionary used to steer PCV audio (PronunciationEntry:
// original_word, language_origin, ipa_notation — plus a small Language list for the
// dropdown). It is a completely different app from this one, so the only way in is its own API key, exactly
// the same "server-side only, never in the repo, never sent to the browser" pattern every
// other API key in this app already follows (see manageApiKeys/entry.ts).
//
// Set these two as SECRETS on THIS app (Explore Crete) — open THIS app's own editor
// (not LinguaGloss's), go to Dashboard → Secrets → Add Secret, and add:
//   LINGUAGLOSS_APP_ID  — LinguaGloss's own Base44 app id
//   LINGUAGLOSS_API_KEY — an API key generated from LinguaGloss's own Dashboard → Secrets
//                         (or wherever LinguaGloss itself issues an API key) — never commit
//                         either value to the repo.
//
// Anyone already allowed to touch a tour's narration (an admin, or a narrator via their
// usual email+token) is allowed to read and write this dictionary — pronunciation checks
// happen mid-edit, right on the script, so gating this any tighter than the script itself
// would just send people back to asking an admin to look something up for them.
//
// getSecret tries Base44's current documented way to read a Dashboard → Secrets value
// (`secrets.get()` from the `base44:runtime` module) first, and falls back to
// `Deno.env.get()` — the way every OTHER secret already in this codebase (WC_SITE_URL,
// CREEM_WEBHOOK_SECRET, etc.) is read, and which demonstrably already works in this exact
// app. `base44:runtime` may not exist in every app/version, so the dynamic import is
// wrapped in try/catch rather than a static import, which would crash the whole function
// on load if that module isn't there.
// getSecret + linguaglossClient moved to shared/linguagloss.ts (imported above).

Deno.serve(async (req) => {
  try {
    const base44 = wrapClientWithRetry(createClientFromRequest(req));
    const body = await req.json().catch(() => ({}));
    const { action } = body || {};

    const actor = await resolveActor(base44, body);
    if (!actor) {
      return Response.json({ error: 'Not authorized' }, { status: 403 });
    }

    // Only Administrators and Super Administrators may add or change entries (2026-12-13).
    // Narrators keep the full read side of the dictionary — search, inserting an existing
    // spelling into a script, terminology protection during translation, and pronunciation
    // during audio generation all read the same list and are untouched. Checked BEFORE the
    // LinguaGloss client is built, so a refused write never reaches LinguaGloss at all.
    const canEdit = actor.kind === 'admin';
    if ((action === 'create' || action === 'update') && !canEdit) {
      return Response.json({
        error: 'Only administrators can add or change pronunciation dictionary entries.',
      }, { status: 403 });
    }

    const linguagloss = await linguaglossClient();
    if (!linguagloss) {
      return Response.json({
        error: 'The pronunciation dictionary isn’t connected yet — ask an admin to add the LinguaGloss secrets in Explore Crete’s Dashboard → Secrets.',
      }, { status: 500 });
    }

    if (action === 'list') {
      // Both come back small (a working pronunciation dictionary is at most a few
      // hundred names, not thousands) so one full fetch each, no pagination — the
      // pop-up filters/searches client-side.
      const [entries, languages] = await Promise.all([
        linguagloss.entities.PronunciationEntry.list('original_word', 2000),
        linguagloss.entities.Language.list('name', 200),
      ]);
      return Response.json({
        entries: (entries || []).map((e) => ({
          id: e.id,
          original_word: e.original_word || '',
          language_origin: e.language_origin || '',
          ipa_notation: e.ipa_notation || '',
        })),
        languages: (languages || []).map((l) => l.name).filter(Boolean),
        // The interface hides the add/edit controls on exactly this flag, so the screen and
        // the server can never disagree about who may change the dictionary.
        can_edit: canEdit,
      });
    }

    if (action === 'create') {
      const original_word = String(body.original_word || '').trim();
      const language_origin = String(body.language_origin || '').trim();
      const ipa_notation = String(body.ipa_notation || '').trim();
      if (!original_word) {
        return Response.json({ error: 'A word or name is required.' }, { status: 400 });
      }
      if (!language_origin) {
        return Response.json({ error: 'A language is required.' }, { status: 400 });
      }
      const created = await linguagloss.entities.PronunciationEntry.create({
        original_word,
        language_origin,
        ipa_notation,
      });
      return Response.json({
        entry: {
          id: created.id,
          original_word: created.original_word || original_word,
          language_origin: created.language_origin || language_origin,
          ipa_notation: created.ipa_notation || ipa_notation,
        },
      });
    }

    if (action === 'update') {
      const id = body.id ? String(body.id) : '';
      if (!id) return Response.json({ error: 'Missing id' }, { status: 400 });

      const updates: Record<string, string> = {};
      if (body.original_word !== undefined) {
        const v = String(body.original_word).trim();
        if (!v) return Response.json({ error: 'A word or name is required.' }, { status: 400 });
        updates.original_word = v;
      }
      if (body.language_origin !== undefined) {
        const v = String(body.language_origin).trim();
        if (!v) return Response.json({ error: 'A language is required.' }, { status: 400 });
        updates.language_origin = v;
      }
      if (body.ipa_notation !== undefined) {
        updates.ipa_notation = String(body.ipa_notation).trim();
      }
      const updated = await linguagloss.entities.PronunciationEntry.update(id, updates);
      return Response.json({
        entry: {
          id: updated.id || id,
          original_word: updated.original_word,
          language_origin: updated.language_origin,
          ipa_notation: updated.ipa_notation || '',
        },
      });
    }

    return Response.json({ error: 'action must be "list", "create", or "update"' }, { status: 400 });
  } catch (error) {
    return Response.json({ error: linguaglossErrorMessage(error) }, { status: 500 });
  }
});