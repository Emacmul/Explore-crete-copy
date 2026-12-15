import { createClientFromRequest } from 'npm:@base44/sdk@0.8.38';
import { internalError } from '../../shared/internalError.ts';
import { resolveActor, resolveActorEmail } from '../../shared/backendActor.ts';
import { loadTranslationTarget } from '../../shared/tourTranslationAccess.ts';
import { callGroqWithKeyRotation } from '../../shared/groqKeyRotation.ts';
import { translateWithGoogle } from '../../shared/googleTranslate.ts';
import { protectPhrases, substituteTitleMentions } from '../../shared/protectedPhrases.ts';
import { protectDictionaryWords, findLeftoverMarkers } from '../../shared/pronunciationProtect.ts';
import { fetchTranslationProtectedWords } from '../../shared/termProtection.ts';
// Per Enda / Base44 support: retries a real 429 from Base44's OWN entity/database calls
// (separate from the Groq rate-limit handling above, which is a different, third-party
// 429) with a short backoff — see withEntityRetry.ts's own header comment.
import { wrapClientWithRetry } from '../../shared/withEntityRetry.ts';
import { splitTitleCode, codePrefixFor, titleWithCode } from '../../shared/titleCodes.ts';

// Per Enda: some words/names in the English source script are deliberately written in
// their OWN original script (Greek, Cyrillic, Arabic) rather than English, specifically
// so the pronunciation dictionary (see pronunciationDictionary/entry.ts) can recognise
// them later — that only works if the exact spelling survives translation untouched.
// The prompt below tells the model this explicitly, but an LLM instruction is not a
// guarantee, and a silently "translated" or transliterated name would quietly break
// pronunciation for that word with no visible sign anything went wrong. This is a cheap,
// mechanical double-check on top of the prompt: pull out every run of Greek, Cyrillic, or
// Arabic letters from the ORIGINAL text, and after translation confirm each one still
// appears verbatim somewhere in the result. Turkish and Italian names use ordinary Latin
// letters, so there's no equivalent script-based way to detect those mechanically — the
// prompt instruction is the only defence for them, same as it always was for every other
// wording choice the model makes.
const GREEK_RANGE = '\\u0370-\\u03FF\\u1F00-\\u1FFF';
const CYRILLIC_RANGE = '\\u0400-\\u04FF';
const ARABIC_RANGE = '\\u0600-\\u06FF';
const FOREIGN_SCRIPT_WORD_RE = new RegExp(`[${GREEK_RANGE}${CYRILLIC_RANGE}${ARABIC_RANGE}]{2,}`, 'gu');

function findUnpreservedForeignWords(original: string, translated: string): string[] {
  const originalWords = new Set(original.match(FOREIGN_SCRIPT_WORD_RE) || []);
  if (originalWords.size === 0) return [];
  const missing: string[] = [];
  for (const word of originalWords) {
    if (!translated.includes(word)) missing.push(word);
  }
  return missing;
}

export default async function(req) {
  try {
    const base44 = wrapClientWithRetry(createClientFromRequest(req));

    const body = await req.json();
    // `googleApiKey` is deliberately NOT read from the request body any more (Enda,
    // 2026-12-14): the Google backup must always spend the key of the person actually
    // working, so it is resolved server-side from their own account — see ownGoogleKey()
    // below. A key a browser sends is ignored.
    const { text, target_language, apiKey, apiKey2, target_lang_code, walkId, titleOnly, field, waypointIndex } = body;

    // Per Enda: "About this walk" (Walk.description) and "Before You Set Off"
    // (Walk.safety_notes) needed the same one-click "Translate" convenience the Tour
    // Name box already has (see the titleOnly branch below, follow-up 124) — a narrator
    // opening a clone shouldn't have to hand-translate customer-facing app copy any more
    // than they should the title. `field` generalizes that same idea to these two Walk
    // fields: fetch the TRUE master's current text for that field server-side (never
    // trust the client's own copy — by the time someone clicks Translate, their clone's
    // box may already hold a half-finished translation, exactly the same risk titleOnly
    // was built to avoid for the title).
    //
    // Per Enda (follow-up 245): a tour's individual stops have their own customer-facing
    // name and short description too (shown in the app's "Tour Stops"/"Key Points" list,
    // and while driving) — same gap, same fix. `waypointIndex`, alongside `field: 'segment_title'`
    // or `field: 'description'`, points this at ONE waypoint on the master tour instead of
    // the tour-level field — everything else (brand-phrase protection, prompt, error
    // shape) is shared with the tour-level path below.
    // Per Enda's follow-up request: the 4 system voice messages (off-route/GPS/speed
    // alerts) are translated the same way description/safety_notes already are — the
    // MASTER tour's own current text, translated fresh every time, never the clone's
    // possibly-half-finished box. Unlike description/safety_notes, though, a pre-existing
    // master tour was never REQUIRED to have these fields filled in before this feature
    // existed — SYSTEM_MESSAGE_DEFAULTS (below) is the same English wording the app itself
    // used to speak with the phone's built-in voice, used as a fallback source text so
    // translation works immediately even for an older master that hasn't explicitly saved
    // these fields yet.
    const SYSTEM_MESSAGE_FIELDS = ['off_route_text', 'gps_no_signal_text', 'gps_low_accuracy_text', 'speed_hint_text'];
    const SYSTEM_MESSAGE_DEFAULTS: Record<string, string> = {
      off_route_text: "It looks like you've gone off the planned route. Please check your map to get back on track. I'll carry on with the tour once you're back on the route.",
      gps_no_signal_text: "We're experiencing a GPS signal problem due to your surroundings. This is not an app failure. If your narration doesn't resume, press the Play button on your screen to continue listening to your tour.",
      gps_low_accuracy_text: "Your GPS signal is too weak to pinpoint your location right now, due to your surroundings. This is not an app failure. If your narration doesn't resume, press the Play button on your screen to continue listening to your tour.",
      speed_hint_text: "A friendly note: you're driving a little faster than this tour is timed for. If you ease off a bit, the story will stay in step with the road. You can switch these reminders off on the screen, and I won't mention it again for a good while.",
    };
    const WALK_LEVEL_FIELDS = ['description', 'safety_notes', ...SYSTEM_MESSAGE_FIELDS];
    const WAYPOINT_LEVEL_FIELDS = ['segment_title', 'name', 'description'];
    const isWaypointField = field && Number.isInteger(waypointIndex) && waypointIndex >= 0;
    const SYSTEM_MESSAGE_LABELS: Record<string, string> = {
      off_route_text: 'off-route voice message',
      gps_no_signal_text: 'no-GPS-signal voice message',
      gps_low_accuracy_text: 'weak-GPS voice message',
      speed_hint_text: 'driving-too-fast voice message',
    };
    function fieldLabel(f: string, waypointScoped: boolean): string {
      if (waypointScoped) return (f === 'segment_title' || f === 'name') ? "stop's name" : "stop's short description";
      if (f in SYSTEM_MESSAGE_LABELS) return SYSTEM_MESSAGE_LABELS[f];
      return f === 'safety_notes' ? 'safety notes ("Before You Set Off")' : 'description ("About this walk")';
    }
    // 'image_captions' is its own mode (handled below, right after the master tour is
    // loaded): it translates every photo caption of the whole master tour in one call,
    // so it is neither a walk-level nor a waypoint-level field.
    const isCaptionTranslation = field === 'image_captions';
    // 'waypoint_texts' is its own mode too: every stop's title and short description of
    // the whole master tour, translated in small batches in one call (Enda, 2026-12-12).
    const isWaypointTextsTranslation = field === 'waypoint_texts';
    // 'waypoint_narrations' is the third batch mode (Enda, 2026-12-12): every stop's
    // narration script — the text the audio is generated from — translated as part of
    // "Clone and translate", in the same bounded slices the stop titles use.
    const isNarrationBatchTranslation = field === 'waypoint_narrations';
    if (field && !isCaptionTranslation && !isWaypointTextsTranslation && !isNarrationBatchTranslation) {
      const allowed = isWaypointField ? WAYPOINT_LEVEL_FIELDS : WALK_LEVEL_FIELDS;
      if (!allowed.includes(field)) {
        return Response.json({ error: 'Unknown field to translate' }, { status: 400 });
      }
    }

    // Admin, or narrator via email+narrToken — without this, this function was reachable
    // by anyone at all, with no restriction on who could trigger a Groq call.
    const actor = await resolveActor(base44, body);
    if (!actor) {
      return Response.json({ error: 'Not authorized' }, { status: 403 });
    }

    // OWNERSHIP GATE (2026-12-13 security review). The tour this request is allowed to read
    // is decided here, before any restricted content is fetched and before either
    // translation engine is called — so a refused request costs nothing and returns
    // nothing. A narrator reaches only their own editable, unsubmitted clone, and the
    // original English master only through that clone; an Admin or Super Admin keeps the
    // access they always had. See shared/tourTranslationAccess.ts, which any future
    // translation facility reuses.
    const translationTarget = await loadTranslationTarget(base44, actor, walkId);
    if (!translationTarget.ok) {
      return Response.json({ error: translationTarget.error }, { status: translationTarget.status });
    }
    const cloneWalk = translationTarget.cloneWalk;
    const masterWalk = translationTarget.masterWalk;

    if (!titleOnly && !field && (!text || !text.trim())) {
      return Response.json({ error: 'Missing text to translate' }, { status: 400 });
    }
    if (!target_language) {
      return Response.json({ error: 'Missing target language' }, { status: 400 });
    }

    // Each narrator uses their own Groq key (set on their own account) rather than one shared
    // across everyone.
    if (!apiKey || !apiKey.trim()) {
      return Response.json({ error: 'No Groq API key found for your account. Add your own key under "API Keys" in the Admin Panel header.' }, { status: 400 });
    }
    // apiKey2 is an optional second key from a SEPARATE Groq account (see
    // groqKeyRotation.ts) — a rate limit on the primary key is tried against this one
    // immediately, no wait, before the whole translation is reported back as failed.
    const apiKeys = [apiKey, apiKey2].map(k => (k || '').trim()).filter(Boolean);

    // Per Enda: "whenever possible use the Groq key, but if that jams, switch to the Google
    // key" — the single-text path below has always done that, but the three batch modes
    // (all stops, photo captions, narration scripts) were Groq-only, so a Groq rate limit
    // left a fresh clone's stops and captions in English with nothing to fall back on.
    // This is the same last-resort tier, applied to a whole array of strings in one call.
    // Returns null when Google isn't configured for this person or its own call failed.
    // WHOSE Google key the backup uses (Enda, 2026-12-14): always the key saved on the
    // account of the person actually working — the narrator's own when a narrator is
    // translating, the admin's own when an admin is — and never anybody else's. It is read
    // here from the caller's own AppUser record, so no request can make this function spend
    // someone else's Google quota. A narrator who has never saved a Google key gets no
    // backup and a plain message saying exactly that, instead of silently borrowing the
    // admin's key. Resolved lazily, only once a Groq call has actually failed, so an
    // ordinary translation makes no extra read.
    let ownGoogleKeyCache: string | null = null;
    let googleKeyNote = '';
    const ownGoogleKey = async (): Promise<string> => {
      if (ownGoogleKeyCache !== null) return ownGoogleKeyCache;
      const email = await resolveActorEmail(base44, body, actor);
      const rows = email ? await base44.asServiceRole.entities.AppUser.filter({ email }) : [];
      const record = Array.isArray(rows) ? rows[0] : (rows?.items || [])[0];
      ownGoogleKeyCache = String(record?.google_tts_api_key || '').trim();
      if (!ownGoogleKeyCache) {
        googleKeyNote = 'No Google API key is saved on your own account, so the Google backup could not be used. Add your own key under "API Keys" in the Admin Panel header — the backup never uses anyone else\'s key.';
      }
      return ownGoogleKeyCache;
    };
    const withGoogleNote = (message: string) => (googleKeyNote ? `${message} ${googleKeyNote}` : message);

    const googleBatchFallback = async (texts: string[], format: 'text' | 'html' = 'text'): Promise<string[] | null> => {
      if (!target_lang_code) return null;
      const googleKey = await ownGoogleKey();
      if (!googleKey) return null;
      const googleResult = await translateWithGoogle(texts, target_lang_code, googleKey, format);
      if (!googleResult.ok || !Array.isArray(googleResult.translations)) return null;
      if (googleResult.translations.length !== texts.length) return null;
      return googleResult.translations;
    };

    // Per Enda's follow-up 124 report: a tour's title (e.g. "The Battle of the Rivers")
    // often appears again inside the narration itself, and there was nothing making sure
    // it actually got translated, or translated the SAME way twice. Fixed with two pieces
    // that share this one lookup: (a) `titleOnly` mode, used by WalkEditor.jsx's "Translate"
    // button on the Tour Name box, translates the MASTER tour's title on its own; (b) an
    // ordinary script translation (titleOnly false) uses the SAME lookup to find this
    // clone's already-translated title (if the Tour Name box has one yet) and swap it in
    // wherever the master's English title is mentioned inside the script — see
    // substituteTitleMentions below. The clone and its master were resolved and
    // ownership-checked above (loadTranslationTarget) — cloneWalk/masterWalk come from there.

    // ---- Photo captions (Enda, 2026-12-12) -----------------------------------------
    // The reference photos are Admin content shared by every language of a tour, but a
    // caption is text, so a translation must translate it too. ONE call for the whole
    // tour: the master's non-empty captions, in waypoint order, go out as a JSON array
    // and come back as a JSON array of the same length and order, which the caller maps
    // back onto its own captions position by position. One call instead of one per
    // caption is deliberate — a tour can carry dozens of photos, and a call each would
    // walk straight into Groq's per-minute limit.
    if (isCaptionTranslation) {
      const captions: string[] = [];
      for (const wp of (masterWalk?.waypoints || [])) {
        for (const caption of (wp?.image_captions || [])) {
          const trimmed = String(caption || '').trim();
          if (trimmed) captions.push(trimmed);
        }
      }
      if (captions.length === 0) {
        return Response.json({ error: 'The original tour has no photo captions to translate.' }, { status: 400 });
      }
      const captionResult = await callGroqWithKeyRotation(apiKeys, {
        model: 'openai/gpt-oss-120b',
        messages: [
          {
            role: 'system',
            content: `You translate the short captions that sit under reference photos in a self-guided tour app. You always return natural, idiomatic captions in the target language, and you always address the reader with the informal "you" — German "du", Dutch "je", French "tu", Spanish "tú", Italian "tu", and so on — never the formal form ("Sie", "u", "vous", "usted", "Lei").`,
          },
          {
            role: 'user',
            content: `Translate each caption in this JSON array into ${target_language}. Keep every one short, as a caption under a photo: no added sentences, no explanations, no quotes. Keep the array exactly the same length and in the same order.

Return ONLY a JSON array of strings.

${JSON.stringify(captions)}`,
          },
        ],
        temperature: 0.3,
        reasoning_effort: 'low',
        max_tokens: 3000,
      });
      let translatedCaptions: string[] | null = null;
      if (captionResult.ok) {
        const rawCaptionText = (captionResult.data?.choices?.[0]?.message?.content || '').trim();
        try {
          const start = rawCaptionText.indexOf('[');
          const end = rawCaptionText.lastIndexOf(']');
          const parsedCaptions = JSON.parse(rawCaptionText.slice(start, end + 1));
          if (Array.isArray(parsedCaptions) && parsedCaptions.length === captions.length) {
            translatedCaptions = parsedCaptions.map((c: any) => String(c ?? '').trim());
          }
        } catch {
          translatedCaptions = null;
        }
      }
      // Groq refused (rate-limited or a real error) or answered in the wrong shape: Google
      // steps in for the whole set in one call. A caption is short plain text, so its plain
      // 'text' mode is the right one here.
      if (!translatedCaptions) {
        const googleCaptions = await googleBatchFallback(captions, 'text');
        if (!googleCaptions) {
          return Response.json({ error: withGoogleNote(captionResult.error || 'Could not translate the captions right now.') }, { status: 502 });
        }
        translatedCaptions = googleCaptions.map((c) => String(c ?? '').trim());
      }
      return Response.json({
        translated_captions: translatedCaptions,
        count: captions.length,
      });
    }

    // ---- Every stop's title and short description (Enda, 2026-12-12) ------------------
    // "Clone and translate" must leave nothing in English. Translating each stop's title
    // and description as its own call walked straight into Groq's per-minute limit — a
    // walking tour has 25+ stops and a DriveAbout 100+, so a clone could silently come back
    // half in English (and driving-tour stops were skipped entirely). Here the MASTER's
    // stops go out in small chunks as a JSON array of { t, d } and come back the same
    // length and order, which the caller maps back onto its own stops by index.
    if (isWaypointTextsTranslation) {
      if (!masterWalk) {
        return Response.json({ error: 'Could not find the original tour to translate its stops from — is this actually a clone?' }, { status: 400 });
      }
      const isDrivingMaster = masterWalk.route_type === 'driving_audio_tour';
      // The stop code never goes to Groq or Google (see shared/titleCodes.ts): it is taken
      // off here and put back exactly, character for character, on the way out. Enda's
      // report (2026-12-14) — two AKZ stops lost their code in the Dutch test clone.
      const stops = (masterWalk.waypoints || []).map((wp: any, index: number) => {
        const title = String((isDrivingMaster ? (wp.segment_title || wp.name) : (wp.name || wp.segment_title)) || '').trim();
        return {
          index,
          title: splitTitleCode(title).rest,
          description: String(wp.description || '').trim(),
          codePrefix: codePrefixFor(title, wp, isDrivingMaster),
        };
      }).filter((s: any) => s.title || s.description);
      if (stops.length === 0) {
        return Response.json({ translated_waypoints: [], next_index: 0, total: 0 });
      }

      // ONE call never translates a whole tour's worth of stops: a free Groq account allows
      // only 8,000 tokens a minute, and a DriveAbout can carry 100+ stops. So each call
      // translates a bounded slice starting at `fromIndex` and reports where to continue —
      // the caller loops until next_index reaches total. Small sequential slices stay inside
      // the token budget, and no single call runs long enough to time out.
      const requestedFrom = Number.isInteger(body?.fromIndex) && body.fromIndex > 0 ? body.fromIndex : 0;
      const fromIndex = Math.min(requestedFrom, stops.length);
      const outWaypoints: any[] = [];
      let cursor = fromIndex;
      let charsThisCall = 0;

      // Google's stand-in for one slice of stops: the titles and the descriptions go out as
      // two arrays in the same order and come back the same way, which is then zipped back
      // into the { t, d } shape the rest of this branch already works with. Returns null if
      // Google isn't configured or its own call failed, so the caller can report the real
      // Groq error instead of pretending nothing happened.
      const googleStopsFor = async (slice: any[]) => {
        const titles = await googleBatchFallback(slice.map((s) => s.title), 'text');
        if (!titles) return null;
        const descriptions = await googleBatchFallback(slice.map((s) => s.description), 'text');
        if (!descriptions) return null;
        return slice.map((s, i) => ({ t: titles[i], d: descriptions[i] }));
      };

      while (cursor < stops.length && charsThisCall < 9000) {
        const group: any[] = [];
        let groupChars = 0;
        while (cursor + group.length < stops.length) {
          const nextStop = stops[cursor + group.length];
          const size = nextStop.title.length + nextStop.description.length + 40;
          if (group.length > 0 && groupChars + size > 3000) break;
          group.push(nextStop);
          groupChars += size;
        }

        const payload = group.map((s: any) => ({ t: s.title, d: s.description }));
        let attempt = 0;
        let parsedStops: any = null;
        while (!parsedStops) {
        const groqResult = await callGroqWithKeyRotation(apiKeys, {
          model: 'openai/gpt-oss-120b',
          messages: [
            {
              role: 'system',
              content: `You translate the stops of a self-guided tour app. In each object, "t" is the stop's short title and "d" is the description the visitor reads while standing there. You write natural, idiomatic ${target_language}, and you always address the reader with the informal "you" — German "du", Dutch "je", French "tu", Spanish "tú", Italian "tu", and so on — never the formal form ("Sie", "u", "vous", "usted", "Lei"). Keep place names as they are normally written in ${target_language}.`,
            },
            {
              role: 'user',
              content: `Translate the "t" and "d" of every object in this JSON array into ${target_language}. Keep the array exactly the same length and in the same order, keep each object's keys "t" and "d", and change nothing else. Return ONLY a JSON array.

${JSON.stringify(payload)}`,
            },
          ],
          temperature: 0.3,
          reasoning_effort: 'low',
          max_tokens: 4000,
        });
        if (groqResult.ok) {
          const raw = String(groqResult.data?.choices?.[0]?.message?.content || '').trim();
          try {
            const start = raw.indexOf('[');
            const end = raw.lastIndexOf(']');
            const parsed = JSON.parse(raw.slice(start, end + 1));
            if (Array.isArray(parsed) && parsed.length === group.length) parsedStops = parsed;
          } catch {
            parsedStops = null;
          }
          if (!parsedStops) {
            parsedStops = await googleStopsFor(group);
            if (!parsedStops) {
              return Response.json({ error: withGoogleNote('The stop translation came back in an unexpected shape — those stops were left as they were.') }, { status: 502 });
            }
          }
          break;
        }
        // Rate-limited: honour the wait Groq itself reported, then retry the SAME slice —
        // never drop it, or those stops come back still in English.
        if (groqResult.rateLimited && attempt < 3) {
          const waitMs = Math.min(groqResult.retryAfterMs ?? 5000, 12000);
          await new Promise((resolve) => setTimeout(resolve, waitMs + 500));
          attempt++;
          continue;
        }
        // Groq refused: Google steps in for this whole slice before anything is given up on.
        parsedStops = await googleStopsFor(group);
        if (!parsedStops) {
          return Response.json({ error: withGoogleNote(groqResult.error || 'Could not translate the stops right now.') }, { status: 502 });
        }
        break;
        }

        group.forEach((s: any, i: number) => {
          outWaypoints.push({
            index: s.index,
            // The code goes back on exactly as it came off — the engines never saw it.
            title: titleWithCode(parsedStops[i]?.t, s.codePrefix),
            description: String(parsedStops[i]?.d ?? '').trim(),
          });
        });
        cursor += group.length;
        charsThisCall += groupChars;
      }

      return Response.json({ translated_waypoints: outWaypoints, next_index: cursor, total: stops.length });
    }

    // ---- Every stop's narration script (Enda, 2026-12-12) -----------------------------
    // The narration is the text the audio is actually made from (waypoint.narration_script).
    // "Clone and translate" now translates it too, so a fresh clone arrives with a script
    // in its own language that an Admin can correct in the Word text export BEFORE any
    // audio exists. Same slicing rule as the stops above — a script is far longer than a
    // title and description together, so each call translates only a small number of stops
    // and reports where to continue. The narration rules (break tags, inline foreign-script
    // names, marker tokens, informal address) are the same ones the single-script
    // translation above applies: whatever comes back must be usable for audio as-is.
    if (isNarrationBatchTranslation) {
      if (!masterWalk) {
        return Response.json({ error: 'Could not find the original tour to translate its narration from — is this actually a clone?' }, { status: 400 });
      }
      const scripts = (masterWalk.waypoints || [])
        .map((wp: any, index: number) => ({ index, text: String(wp?.narration_script || '').trim() }))
        .filter((s: any) => s.text);
      if (scripts.length === 0) {
        return Response.json({ translated_narrations: [], next_index: 0, total: 0 });
      }

      const requestedNarrationFrom = Number.isInteger(body?.fromIndex) && body.fromIndex > 0 ? body.fromIndex : 0;
      const narrationFrom = Math.min(requestedNarrationFrom, scripts.length);
      const outNarrations: any[] = [];
      let narrationCursor = narrationFrom;
      let narrationCharsThisCall = 0;
      // A script the model kept failing on, even on its own — reported back so the caller can
      // say which stops still need a manual look, instead of the whole run dying.
      const skippedNarrations: number[] = [];

      // Brand-phrase protection, exactly as the single-script translation applies it: a
      // brand name like "Magical Crete" is swapped for a marker before the model sees it
      // and put back verbatim afterwards, so it can never be mistranslated inside a script
      // that will be recorded. The pronunciation dictionary is deliberately NOT applied
      // here — in a batch it also protects ordinary English words, which left stray
      // English words inside otherwise-German sentences in testing (2026-12-12). Inline
      // foreign-script names are covered by the prompt rules instead.

      // Twice the text per call as before (Enda, 2026-12-12): a 120-stop DriveAbout was
      // paying for twice as many round trips as it needed to. Still comfortably inside the
      // model's output budget — an over-long answer simply comes back in the wrong shape,
      // which the existing retry-then-Google-fallback handles.
      while (narrationCursor < scripts.length && narrationCharsThisCall < 6000) {
        let group: any[] = [];
        let groupChars = 0;
        while (narrationCursor + group.length < scripts.length) {
          const nextScript = scripts[narrationCursor + group.length];
          if (group.length > 0 && groupChars + nextScript.text.length > 6000) break;
          group.push(nextScript);
          groupChars += nextScript.text.length;
        }

        let prepared: any[] = [];
        let payload: string[] = [];
        const buildPayload = () => {
          prepared = group.map((s: any) => {
            const brand = protectPhrases(s.text);
            return { text: brand.protectedText, restore: brand.restore };
          });
          payload = prepared.map((p: any) => p.text);
        };
        buildPayload();
        let attempt = 0;
        let shapeAttempts = 0;
        let parsedScripts: any = null;
        while (!parsedScripts) {
          const groqResult = await callGroqWithKeyRotation(apiKeys, {
            model: 'openai/gpt-oss-120b',
            messages: [
              {
                role: 'system',
                content: `You are a professional translator for the audio narration scripts of a self-guided tour app. You always preserve SSML <break> tags exactly as written, you always leave any inline word or name already written in a non-English script (Greek, Cyrillic, Turkish, Italian, Arabic) completely untouched, in its original script and spelling, and you always copy any xxbrandphraseNxx, xxtitlephraseNxx or xxpronwordNxx marker token through completely unchanged. You always address the listener with the informal "you" — German "du", Dutch "je", French "tu", Spanish "tú", Italian "tu", and so on — never the formal form ("Sie", "u", "vous", "usted", "Lei").`,
              },
              {
                role: 'user',
                content: `Translate each narration script in this JSON array into ${target_language}.

CRITICAL RULES:
1. Preserve ALL <break> tags EXACTLY as they are — same tag, same duration. Do not modify, move, translate, or remove them.
2. Copy every individual word or name already written in a script other than English (Greek, Cyrillic, Turkish, Italian, Arabic) through completely unchanged — same characters, same script, same spelling, in the same place in the sentence. Never translate or transliterate them.
3. Translate only the spoken text around those words and between the break tags.
4. Keep it natural and conversational, suitable for spoken audio, and always address the listener with the informal "you".
5. Copy any xxbrandphraseNxx, xxtitlephraseNxx or xxpronwordNxx token through EXACTLY as written.
6. Keep the array exactly the same length and in the same order.

Return ONLY a JSON array of strings.

${JSON.stringify(payload)}`,
              },
            ],
            temperature: 0.3,
            reasoning_effort: 'low',
            max_tokens: 4000,
          });
          if (groqResult.ok) {
            const raw = String(groqResult.data?.choices?.[0]?.message?.content || '').trim();
            try {
              const start = raw.indexOf('[');
              const end = raw.lastIndexOf(']');
              const parsed = JSON.parse(raw.slice(start, end + 1));
              if (Array.isArray(parsed) && parsed.length === group.length) parsedScripts = parsed;
            } catch {
              parsedScripts = null;
            }
            if (!parsedScripts) {
              // The model sometimes returns a different number of scripts than it was given.
              // Retry the SAME slice first — nothing may ever be dropped silently, and a
              // malformed answer is never saved — then
              // shrink to one script at a time, so one bad answer can't hold up the rest of
              // the tour. A single script that still comes back wrong is skipped and
              // reported, never saved as empty.
              shapeAttempts += 1;
              if (shapeAttempts < 3) continue;
              if (group.length > 1) {
                group = [group[0]];
                groupChars = group[0].text.length;
                buildPayload();
                shapeAttempts = 0;
                continue;
              }
              // Google's last word on this one script before it is skipped and reported.
              const googleOne = await googleBatchFallback(payload, 'html');
              if (googleOne && googleOne.length === group.length) {
                parsedScripts = googleOne;
                break;
              }
              skippedNarrations.push(group[0].index);
              break;
            }
            break;
          }
          // Rate-limited: honour the wait Groq itself reported, then retry the SAME slice —
          // never drop it, or those stops keep the master's English script.
          if (groqResult.rateLimited && attempt < 3) {
            const waitMs = Math.min(groqResult.retryAfterMs ?? 5000, 12000);
            await new Promise((resolve) => setTimeout(resolve, waitMs + 500));
            attempt++;
            continue;
          }
          // Groq refused: Google steps in for this slice — 'html' mode keeps <break> tags
          // intact, exactly as the single-script fallback does.
          const googleScripts = await googleBatchFallback(payload, 'html');
          if (googleScripts && googleScripts.length === group.length) {
            parsedScripts = googleScripts;
            break;
          }
          return Response.json({ error: withGoogleNote(groqResult.error || 'Could not translate the narration right now.') }, { status: 502 });
        }

        group.forEach((s: any, i: number) => {
          const text = String(prepared[i].restore(String(parsedScripts?.[i] ?? ''))).trim();
          // An empty answer must never overwrite a real script in the clone.
          if (text) outNarrations.push({ index: s.index, text });
        });
        narrationCursor += group.length;
        narrationCharsThisCall += groupChars;
      }

      return Response.json({
        translated_narrations: outNarrations,
        next_index: narrationCursor,
        total: scripts.length,
        ...(skippedNarrations.length > 0 ? { skipped_narrations: skippedNarrations } : {}),
      });
    }

    // A stop's own title carries its code at the front; no engine ever sees it (see
    // shared/titleCodes.ts). Taken off here, put back just before the text is returned.
    let stopCodePrefix = '';

    let sourceText: string;
    if (titleOnly) {
      const masterTitle = (masterWalk?.name || '').trim();
      if (!masterTitle) {
        return Response.json({ error: 'Could not find the original tour to translate its title from — is this actually a clone?' }, { status: 400 });
      }
      sourceText = masterTitle;
    } else if (field) {
      let masterFieldText: string;
      if (isWaypointField) {
        const masterWp = (masterWalk?.waypoints || [])[waypointIndex];
        masterFieldText = (masterWp?.[field] || '').trim();
      } else {
        masterFieldText = (masterWalk?.[field] || '').trim();
        // See SYSTEM_MESSAGE_DEFAULTS above — an older master tour that never explicitly
        // saved this field still has a real, known English default to translate from.
        if (!masterFieldText && field in SYSTEM_MESSAGE_DEFAULTS) {
          masterFieldText = SYSTEM_MESSAGE_DEFAULTS[field];
        }
      }
      if (!masterFieldText) {
        return Response.json({ error: `Could not find the original tour's ${fieldLabel(field, isWaypointField)} to translate from — is this actually a clone, and does the original have it filled in?` }, { status: 400 });
      }
      sourceText = masterFieldText;
      if (isWaypointField && (field === 'name' || field === 'segment_title')) {
        const masterWp = (masterWalk?.waypoints || [])[waypointIndex];
        const isDrivingMaster = masterWalk?.route_type === 'driving_audio_tour';
        stopCodePrefix = codePrefixFor(sourceText, masterWp, isDrivingMaster);
        sourceText = splitTitleCode(sourceText).rest;
      }
    } else {
      sourceText = text;
    }

    // See protectedPhrases.ts for the full story — this swaps "Magical Crete" (and any
    // other listed brand phrase) for a plain marker before either translation engine ever
    // sees the real text, so it can't be mistranslated, while leaving a standalone "Crete"
    // completely free to translate normally.
    const { protectedText: brandProtectedText, restore: restoreBrand } = protectPhrases(sourceText);

    // Only for an ordinary script translation, and only once the clone's own Tour Name box
    // already holds a REAL translated title — if it still contains the master's English
    // title anywhere (the untouched placeholder, or a partial edit), there's nothing usable
    // to substitute yet, so this quietly does nothing until WalkEditor.jsx's "Translate"
    // button (or a manual edit) has given it a real title to work with.
    let promptText = brandProtectedText;
    let restoreTitle = (s: string) => s;
    let titleSubstituted = false;
    if (!titleOnly && !field && masterWalk?.name && cloneWalk?.name) {
      const masterTitle = String(masterWalk.name).trim();
      const cloneTitle = String(cloneWalk.name).trim();
      if (masterTitle && cloneTitle && !cloneTitle.includes(masterTitle)) {
        const sub = substituteTitleMentions(brandProtectedText, masterTitle, cloneTitle);
        if (sub.protectedText !== brandProtectedText) {
          promptText = sub.protectedText;
          restoreTitle = sub.restore;
          titleSubstituted = true;
        }
      }
    }

    // Pronunciation dictionary protection (Enda, 2026-11-04) — see pronunciationProtect.ts
    // for the full reasoning. Every word in the LinguaGloss dictionary is swapped for a
    // marker before it can reach Groq or Google, so it survives translation exactly as
    // written, whatever alphabet it's in. This is what closes the Italian/Spanish/Turkish
    // name that used to be translated as if it were ordinary English.
    //
    // Best-effort by design: if LinguaGloss can't be reached, the translation still runs,
    // just without this extra protection — a dictionary outage must never block a narrator.
    let restoreDict = (s: string) => s;
    let protectedDictionaryWords: string[] = [];
    // True only when the dictionary couldn't be read at all — the caller shows this to the
    // narrator, because "protection didn't run" is something they must know before trusting
    // the translated script for audio.
    let dictionaryUnavailable = false;
    try {
      // Only entries ticked "Protected in translations" (2026-12-15) — an entry that is in
      // the dictionary purely for pronunciation is translated like any other word.
      const dictionaryWords = await fetchTranslationProtectedWords(base44);
      if (dictionaryWords === null) {
        dictionaryUnavailable = true;
      } else {
        const dictProtected = protectDictionaryWords(promptText, dictionaryWords);
        promptText = dictProtected.protectedText;
        restoreDict = dictProtected.restore;
        protectedDictionaryWords = dictProtected.found;
      }
    } catch {
      // see above — never fail a translation over the dictionary
      dictionaryUnavailable = true;
    }

    const markersPresent = promptText !== sourceText;

    const prompt = titleOnly
      ? `Translate this tour title into ${target_language}. It's a short title for an audio tour, not a sentence to translate literally word-for-word — a natural, fitting title in ${target_language} matters more than a mechanical translation.${markersPresent ? ' The text may contain tokens like xxbrandphrase0xx or xxpronword0xx — copy each one through EXACTLY as written, never translate or explain it.' : ''}

Return ONLY the translated title. No quotes, no explanations, no markdown.

Title:
${promptText}`
      : field
      ? `Translate the following customer-facing text into ${target_language}. This is ${
          isWaypointField
            ? ((field === 'segment_title' || field === 'name') ? 'the short name of one stop along the tour, shown to a customer' : 'a short description of one stop along the tour, shown to a customer')
            : (field === 'safety_notes' ? 'a safety notice a customer reads before setting off on the tour' : 'a short description of the tour, shown to a customer browsing the app')
        }. Keep it natural and clear in ${target_language}, in the same tone as the original, rather than a stiff word-for-word translation. Always address the reader with the informal "you" — German "du", Dutch "je", French "tu", Spanish "tú", Italian "tu", and so on — never the formal form ("Sie", "u", "vous", "usted", "Lei"). Keep the same paragraph breaks as the original.${markersPresent ? ' The text may contain tokens like xxbrandphrase0xx or xxpronword0xx — copy each one through EXACTLY as written, never translate or explain it.' : ''}

Return ONLY the translated text. No quotes, no explanations, no markdown.

Text:
${promptText}`
      : `Translate the following narration script into ${target_language}.

CRITICAL RULES:
1. Preserve ALL <break> tags EXACTLY as they are — same tag, same duration. Do not modify, move, translate, or remove them.
2. The script may contain a handful of individual words or names written in a script OTHER than English — Greek letters, Cyrillic, Turkish, Italian, or Arabic — sitting inline among the otherwise-English sentence, for example a place or person's name. These are deliberately written in their original language and script so a pronunciation dictionary can recognise them later; that only works if the EXACT original spelling survives. Copy every one of these words through completely unchanged — same characters, same script, same spelling, in the same place in the sentence. NEVER translate them, NEVER transliterate them into ${target_language}'s script or into English, and NEVER replace them with a translated or "corrected" version, even where you recognise what the word means or the target language could plausibly use its own name for it. This rule applies even when ${target_language} itself uses that same script — still copy the word exactly as given rather than retyping it.
3. Only translate the spoken narration text around those preserved words and between the break tags.
4. Keep the translation natural and conversational, suitable for spoken audio narration, and always address the listener with the informal "you" — German "du", Dutch "je", French "tu", Spanish "tú", Italian "tu", and so on — never the formal form ("Sie", "u", "vous", "usted", "Lei").
5. If the script starts with a title line, translate the title too (still preserving any inline foreign-script words per rule 2).
6. The text may contain tokens that look like xxbrandphrase0xx, xxtitlephrase0xx or xxpronword0xx (a number in place of 0). These are placeholder markers — one for a protected brand phrase, one standing in for a tour title that's already been translated elsewhere, and one standing in for a word from the pronunciation dictionary that must stay exactly as it is. Copy each one through EXACTLY as written, unchanged, with no translation, explanation, or removal. They'll be swapped back for real text afterward.
7. Return ONLY the translated text with break tags, any preserved foreign-script words, and any marker tokens intact. No explanations, no markdown, no commentary — just the translated script.

Script:
${promptText}`;

    const result = await callGroqWithKeyRotation(apiKeys, {
      // llama-3.3-70b-versatile was decommissioned by Groq on 2026-08-16 — every call
      // using that model id now fails, which is exactly what surfaced as this endpoint's
      // generic "Request failed with status code 500". Groq's own migration guidance for
      // this exact model points to either openai/gpt-oss-120b or qwen/qwen3.6-27b; picked
      // the larger of the two (120b vs 27b) since this call has to handle many different
      // target languages (see LANGUAGES) and translation quality matters more than speed.
      model: 'openai/gpt-oss-120b',
      messages: [
        {
          role: 'system',
          content: titleOnly
            ? `You are a professional translator producing short, natural tour titles for an audio tour app. You always return a fitting, idiomatic title in the target language rather than a stiff literal translation${markersPresent ? ', and you always copy any xxbrandphraseNxx marker token through completely unchanged' : ''}.`
            : field
            ? `You are a professional translator producing clear, natural customer-facing app copy for a tour company. You always return natural, idiomatic text in the target language rather than a stiff literal translation, and you always preserve paragraph breaks${markersPresent ? ', and you always copy any xxbrandphraseNxx marker token through completely unchanged' : ''}.`
            : 'You are a professional translator for audio narration scripts. You always preserve SSML <break> tags exactly as written, you always leave any inline word or name already written in a non-English script (Greek, Cyrillic, Turkish, Italian, Arabic) completely untouched, in its original script and spelling, rather than translating or transliterating it — those words drive a pronunciation dictionary that only matches an exact original spelling — and you always copy any xxbrandphraseNxx or xxtitlephraseNxx marker token through completely unchanged.',
        },
        { role: 'user', content: prompt },
      ],
      temperature: 0.3,
      // Per Enda's Hebrew report (2026-11-05): gpt-oss-120b is a REASONING model — its
      // internal reasoning trace is charged against the SAME max_tokens allowance as the
      // answer itself (Groq's own docs: "the trace shares the completion budget with the
      // answer", and reasoning_effort low/medium/high is supported by GPT-OSS 120B). With
      // the field budget below at 1200, a long "About this walk" text translated into
      // Hebrew — which expands noticeably and is tokenised less compactly than English —
      // could spend the entire allowance on reasoning and come back with an EMPTY answer
      // and finish_reason "length". That was this bug: not a rate limit, not a bad key,
      // just a budget too tight for reasoning + text. 'low' is ample for translating a
      // short piece of prose, and leaves the rest of the allowance for the translation.
      reasoning_effort: 'low',
      // Groq's "tokens per minute" rate limit is charged against the FULL max_tokens
      // reservation the moment a request is sent, not just the tokens actually used —
      // so 8000 here alone was already almost the entire org's 8000 TPM allowance,
      // before a single token of the real prompt (script + instructions) was even
      // counted, guaranteeing "Request too large" on every single call regardless of
      // how short the script was. Scripts are capped at 5500 characters in the editor
      // (see MAX_CHARS in NarrationTtsEditor.jsx) — roughly 1,100-1,300 tokens once
      // translated even into a more verbose target language — so 4000 leaves several
      // times that much headroom while comfortably fitting under an 8000 TPM ceiling
      // alongside the prompt/instruction overhead. A title is at most a handful of
      // words, so 200 is ample and keeps a title request cheap against the same budget.
      max_tokens: titleOnly ? 400 : field ? 2500 : 4000,
    });

    let finalText: string;
    let usedGoogleFallback = false;

    // Every Google fallback attempt goes through here, so it can be reached from BOTH
    // failure shapes: Groq rate-limited, and Groq answering 200 with no text at all (see
    // the empty-answer branch below). Returns null when it isn't configured or itself fails,
    // with the reason kept in googleFailure for the message the narrator ends up seeing.
    let googleFailure = '';
    const tryGoogleFallback = async (): Promise<string | null> => {
      if (!target_lang_code) return null;
      // The caller's own key only — see ownGoogleKey() above.
      const googleKey = await ownGoogleKey();
      if (!googleKey) {
        googleFailure = googleKeyNote;
        return null;
      }
      const googleResult = await translateWithGoogle([promptText], target_lang_code, googleKey, (titleOnly || field) ? 'text' : 'html');
      if (!googleResult.ok || !googleResult.translations?.[0]) {
        googleFailure = googleResult.error || 'unknown error';
        return null;
      }
      usedGoogleFallback = true;
      return googleResult.translations[0].trim();
    };

    if (result.ok) {
      const choice = result.data?.choices?.[0];
      const translatedText = (choice?.message?.content || '').trim();
      if (translatedText) {
        finalText = translatedText;
      } else {
        // Groq answered successfully but with NO text — this is what a reasoning model
        // looks like when it ran out of budget before writing anything (finish_reason
        // "length"), and it's the failure Enda hit on the Hebrew KIS translation. The
        // Google fallback still produces a usable translation, so try it before failing.
        const googleText = await tryGoogleFallback();
        if (googleText) {
          finalText = googleText;
        } else {
          return Response.json({
            error: `The translation came back empty — the model used up its whole output allowance before writing any ${target_language} text${choice?.finish_reason === 'length' ? ' (it hit the length limit)' : ''}.${googleFailure ? ` The Google fallback also failed: ${googleFailure}.` : ''} Please try again.`,
          }, { status: 500 });
        }
      }
    } else if (result.rateLimited) {
      // Per Enda: "use the Groq key whenever possible, but if that jams, switch to the
      // Google key" — reached only after every configured Groq key came back rate-limited
      // (see groqKeyRotation.ts). format='html' tells Google to treat <break> tags as
      // markup and leave them untouched, translating only the surrounding text — the same
      // protection the Groq prompt's rule 1 asks for, just enforced structurally instead of
      // by instruction. Foreign-script name preservation (rule 2) has no equivalent
      // structural guarantee here, so the same best-effort check below still applies. A
      // title has no <break> tags to worry about, so plain 'text' format is used for it.
      const googleText = await tryGoogleFallback();
      if (!googleText) {
        const groqWaitHint = result.retryAfterMs
          ? ` Groq says to wait about ${Math.ceil(result.retryAfterMs / 1000)}s before trying again${apiKeys.length > 1 ? ' (both configured keys are currently rate-limited)' : ''}.`
          : '';
        return Response.json({
          error: `Groq is rate-limited,${groqWaitHint}${googleFailure ? ` and the Google fallback also failed: ${googleFailure}.` : ' and no Google fallback is configured for your account.'}`,
        }, { status: 500 });
      }
      finalText = googleText;
    } else {
      // A rate limit with no Google fallback configured, or a real (non-rate-limit) Groq
      // error — a different key/provider wouldn't fix the latter, so this is reported
      // directly, same as before this fallback existed.
      const waitHint = result.rateLimited && result.retryAfterMs
        ? ` Groq says to wait about ${Math.ceil(result.retryAfterMs / 1000)}s before trying again${apiKeys.length > 1 ? ' — both configured keys are currently rate-limited.' : '.'}`
        : '';
      return Response.json({
        error: (result.error || `Groq API returned ${result.status}`) + waitHint,
      }, { status: 500 });
    }

    // Swap the real brand phrase(s) and/or the pre-translated title back in now that both
    // engines are done with the text — see protectedPhrases.ts. Applied to whichever path
    // actually ran, Groq or Google. Order doesn't matter — the two marker kinds never overlap.
    finalText = restoreDict(restoreTitle(restoreBrand(finalText)));

    // The stop code goes back on exactly as it was taken off — no engine has ever seen it.
    if (stopCodePrefix) finalText = titleWithCode(finalText, stopCodePrefix);

    // Any placeholder marker still present after the swap-back means the engine altered it
    // beyond recognition (see findLeftoverMarkers). Reported, never silently left in place:
    // read aloud, "xxpronword0xx" is gibberish in a finished narration, and RTL scripts are
    // where a Latin token is most likely to come back reshuffled.
    const leftoverMarkers = findLeftoverMarkers(finalText);

    // Best-effort check only (see findUnpreservedForeignWords above for what it can and
    // can't catch) — never fails the translation over it, since the translation itself
    // is very likely still fine and usable; this only flags that ONE named word may need
    // a manual look before it's relied on for pronunciation.
    const unpreserved = findUnpreservedForeignWords(sourceText, finalText);

    return Response.json({
      translated_text: finalText,
      // Purely informational — TranslationPanel.jsx can mention it, never changes behavior.
      ...(usedGoogleFallback ? { translated_via: 'google' } : {}),
      ...(titleSubstituted ? { title_substituted: true } : {}),
      // The dictionary words that actually appeared in this text and were held back from
      // translation — TranslationPanel.jsx shows these to the narrator as a visual check.
      ...(protectedDictionaryWords.length > 0 ? { protected_dictionary_words: protectedDictionaryWords } : {}),
      ...(dictionaryUnavailable ? { pronunciation_dictionary_unavailable: true } : {}),
      ...(unpreserved.length > 0 ? {
        preservation_warning: `Double-check the spelling of ${unpreserved.map((w) => `"${w}"`).join(', ')} in the translated text below — it should appear exactly as written in the original script, but couldn't be confirmed automatically. This matters for the pronunciation dictionary to work.`,
      } : {}),
      // One of the protection placeholders survived translation — the text below is not
      // complete and would be spoken as gibberish if used for audio. TranslationPanel.jsx
      // shows this prominently so it can't be missed.
      ...(leftoverMarkers.length > 0 ? {
        leftover_markers: leftoverMarkers,
        marker_leftover_warning: `Part of this text didn't come through cleanly — ${leftoverMarkers.map((m) => `"${m}"`).join(', ')} ${leftoverMarkers.length > 1 ? 'are' : 'is'} still in the script where a name should be. Please fill that part in from the original before generating audio, or run the translation again.`,
      } : {}),
    });
  } catch (error) {
    return internalError('translateScript', error);
  }
}