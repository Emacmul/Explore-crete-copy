import { callClaudeJson } from './anthropic.ts';
import { protectDictionaryWords } from './pronunciationProtect.ts';
import { fetchTranslationProtectedWords } from './termProtection.ts';
import { splitTitleCode } from './titleCodes.ts';

// Language notes that learn automatically (Enda, 2026-12-15).
//
// When a narrator presses "Mark reviewed & send", the texts the Claude polish wrote are
// compared with what the narrator finally left in place. Every real difference is a lesson:
// one Claude call per tour sorts each into a reusable rule for that language, or a one-off
// edit to ignore. Reusable rules are stored as LanguageRule rows and are appended to that
// language's notes, so they are sent with every later polish without the narrator doing
// anything.
//
// Two things are masked on BOTH sides before comparing, so they can never be mistaken for a
// correction: the stop code in a title, and every LinguaGloss protected term. Both are
// things that must never change, so a difference that is only one of those is not a lesson.
//
// A rule that contradicts an existing rule or a protected term is never added: it is stored
// as needs_decision, with what it appears to contradict, for an admin to judge. And past 60
// active rules the notes are merged into fewer, the old rows kept as history.

const TOUR_FIELDS = [
  'name',
  'description',
  'safety_notes',
  'off_route_text',
  'gps_no_signal_text',
  'gps_low_accuracy_text',
  'speed_hint_text',
];

const TOUR_LABELS: Record<string, string> = {
  name: 'Tour name',
  description: 'Tour description',
  safety_notes: 'Safety notes',
  off_route_text: 'Off-route message',
  gps_no_signal_text: 'No-GPS message',
  gps_low_accuracy_text: 'Weak-GPS message',
  speed_hint_text: 'Speed message',
};

const MERGE_THRESHOLD = 60;
const MERGE_TARGET = 40;

function stopUid(wp: any, index: number) {
  return String(wp?.waypoint_uid || `idx${index}`);
}

function titleFieldOf(walk: any) {
  return walk?.route_type === 'driving_audio_tour' ? 'segment_title' : 'name';
}

export async function learnLanguageRules({
  base44,
  row,
  clone,
  master,
  instruction,
  actorEmail,
  apiKey,
}: {
  base44: any;
  row: any;
  clone: any;
  master: any;
  instruction: any;
  actorEmail: string;
  apiKey: string;
}) {
  const language = String(clone?.target_language || 'English');
  if (!row) return { learned: 0, pending: 0, duplicates: 0, merged: 0, changes: 0, language };

  const words = (await fetchTranslationProtectedWords(base44).catch(() => null)) || [];
  const titleField = titleFieldOf(clone);
  const masterByUid = new Map<string, any>();
  (Array.isArray(master?.waypoints) ? master.waypoints : []).forEach((wp: any, i: number) => masterByUid.set(stopUid(wp, i), wp));

  const mask = (text: any) => protectDictionaryWords(String(text || ''), words).protectedText;
  const changes: any[] = [];
  const addChange = (where: string, source: any, polished: any, final: any) => {
    const p = String(polished ?? '');
    const f = String(final ?? '');
    if (!p.trim() || !f.trim() || p === f) return;
    if (mask(p) === mask(f)) return; // only a protected term or a code differs — not a lesson
    changes.push({
      where,
      en: String(source ?? '').slice(0, 1500),
      polished: p.slice(0, 1500),
      final: f.slice(0, 1500),
    });
  };

  for (const field of TOUR_FIELDS) {
    const polished = row?.polished?.[field];
    if (polished == null) continue;
    addChange(TOUR_LABELS[field] || field, master?.[field], polished, clone?.[field]);
  }

  (Array.isArray(clone?.waypoints) ? clone.waypoints : []).forEach((wp: any, index: number) => {
    const uid = stopUid(wp, index);
    const stopData = (row.stops || []).find((s: any) => s.uid === uid);
    if (!stopData?.polished) return;
    const mwp = masterByUid.get(uid) || (Array.isArray(master?.waypoints) ? master.waypoints[index] : null);
    const label = String(wp?.segment_id || wp?.segment_title || wp?.name || `Stop ${index + 1}`);
    const compare = (field: string, where: string) => {
      const polished = stopData.polished?.[field];
      if (polished == null) return;
      const isTitle = field === titleField;
      const source = String((field === titleField ? (mwp?.[field] ?? mwp?.name) : mwp?.[field]) ?? '');
      addChange(
        where,
        isTitle ? splitTitleCode(source).rest : source,
        isTitle ? splitTitleCode(polished).rest : polished,
        isTitle ? splitTitleCode(wp?.[field]).rest : wp?.[field],
      );
    };
    compare(titleField, label);
    compare('description', `${label} description`);
    compare('narration_script', `${label} narration`);
    const captions = Array.isArray(stopData.polished?.captions) ? stopData.polished.captions : [];
    captions.forEach((polishedCap: any, ci: number) => {
      if (polishedCap == null) return;
      addChange(`${label} caption ${ci + 1}`, mwp?.image_captions?.[ci], polishedCap, wp?.image_captions?.[ci]);
    });
  });

  if (changes.length === 0) return { learned: 0, pending: 0, duplicates: 0, merged: 0, changes: 0, language };

  const existingRows = await base44.asServiceRole.entities.LanguageRule.filter({ language });
  const existing = (Array.isArray(existingRows) ? existingRows : (existingRows?.items || []))
    .filter((r: any) => r.status !== 'superseded');
  const existingLines = existing.map((r: any) => `- ${r.rule}`).join('\n') || '- (none yet)';
  const notesText = String(instruction?.notesRow?.text || '').trim();
  const protectedList = words.slice(0, 300).join(', ');

  const prompt = `You are reviewing the corrections a professional narrator made to a polished machine translation of a self-guided Crete tour, from English into ${language}.

For each change you get the English original, the polished text, and the narrator's final version. The narrator is the language expert: every change is deliberate and correct.

Decide for each change whether it reveals a GENERAL rule worth remembering for every future ${language} tour, or a ONE-OFF edit that only concerns that sentence and must be ignored. A general rule is a preferred term, a preposition or collocation, the register or form of address, or a typography habit. A one-off is a personal shortening, a taste, or a fact only that narrator knows.

Each general rule must be ONE line, in English, with the ${language} example in quotes. Good: "Use 'Ontslapenis van de Maagd' for the Dormition of the Virgin". Good: "Crete takes 'op': 'op Kreta', never 'in Kreta'". Bad: a paragraph, or a rule without its example.

Existing rules and notes for ${language} (a new rule that repeats one of these is a duplicate):
${existingLines}
${notesText ? `\nAdmin's own notes:\n${notesText}\n` : ''}
Protected terms that must never change, in any language (a rule that would change one of these is a conflict):
${protectedList || '(none)'}

Return JSON only:
{ "rules": [ { "rule": "...", "status": "new" | "duplicate" | "conflict", "conflict_with": "the existing rule or protected term it contradicts, or empty", "where": "the label of the change it came from" } ], "one_offs": 0 }

A rule that contradicts an existing rule or a protected term must be marked "conflict" — do not resolve it yourself. Mark "duplicate" only when the rule is already covered above.

THE CHANGES:
${JSON.stringify(changes, null, 1)}`;

  const { parsed, usage } = await callClaudeJson(prompt, apiKey, instruction?.model || 'claude-sonnet-5');
  const proposed = Array.isArray(parsed?.rules) ? parsed.rules : [];

  const norm = (s: any) => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
  const known = new Set(existing.map((r: any) => norm(r.rule)));
  const now = new Date().toISOString();
  let learned = 0;
  let pending = 0;
  let duplicates = 0;

  for (const p of proposed) {
    const rule = String(p?.rule || '').replace(/\s+/g, ' ').trim();
    if (!rule || rule.length > 240) continue;
    const status = String(p?.status || 'new');
    if (status === 'duplicate' || known.has(norm(rule))) { duplicates += 1; continue; }
    const data: any = {
      language,
      rule,
      status: status === 'conflict' ? 'needs_decision' : 'active',
      source: 'learned',
      source_tour_id: clone.id,
      source_tour_code: String(clone.code || ''),
      source_stop: String(p?.where || ''),
      narrator_email: String(actorEmail || '').toLowerCase(),
      learned_at: now,
      conflict_with: status === 'conflict' ? String(p?.conflict_with || '') : '',
    };
    await base44.asServiceRole.entities.LanguageRule.create(data);
    known.add(norm(rule));
    if (data.status === 'active') learned += 1;
    else pending += 1;
  }

  // Keep the notes short: past 60 active rules they are merged into fewer, and the old rows
  // are kept as history (superseded, never sent again).
  let merged = 0;
  const activeRows = await base44.asServiceRole.entities.LanguageRule.filter({ language, status: 'active' });
  const activeList = (Array.isArray(activeRows) ? activeRows : (activeRows?.items || []))
    .filter((r: any) => String(r.rule || '').trim());
  if (activeList.length > MERGE_THRESHOLD) {
    const numbered = activeList.map((r: any, i: number) => `${i + 1}. ${r.rule}`).join('\n');
    const mergePrompt = `These are the accumulated language rules for ${language} tours. Merge them into at most ${MERGE_TARGET} rules: combine rules that say the same thing or belong to the same habit, keep every distinct instruction, keep each merged rule to ONE line in English with its ${language} example in quotes, and lose nothing.

Return JSON only: { "rules": [ { "rule": "...", "merges": [1, 2] } ] } — "merges" lists the numbers of the rules each new rule replaces.

RULES:
${numbered}`;
    try {
      const answer = await callClaudeJson(mergePrompt, apiKey, instruction?.model || 'claude-sonnet-5');
      const mergedRules = Array.isArray(answer?.parsed?.rules) ? answer.parsed.rules : [];
      const superseded = new Set<string>();
      for (const m of mergedRules) {
        const rule = String(m?.rule || '').replace(/\s+/g, ' ').trim();
        if (!rule) continue;
        await base44.asServiceRole.entities.LanguageRule.create({
          language,
          rule,
          status: 'active',
          source: 'merged',
          source_tour_code: '',
          source_stop: '',
          narrator_email: '',
          learned_at: now,
          description: `Merged on ${now.slice(0, 10)} from ${Array.isArray(m?.merges) ? m.merges.length : 0} earlier rules.`,
        });
        for (const n of (Array.isArray(m?.merges) ? m.merges : [])) {
          const idx = Number(n) - 1;
          if (idx >= 0 && idx < activeList.length) superseded.add(activeList[idx].id);
        }
        merged += 1;
      }
      for (const id of superseded) {
        await base44.asServiceRole.entities.LanguageRule.update(id, { status: 'superseded' });
      }
    } catch {
      // A failed merge leaves the rules exactly as they are — nothing is lost.
    }
  }

  return { learned, pending, duplicates, merged, changes: changes.length, language, usage };
}