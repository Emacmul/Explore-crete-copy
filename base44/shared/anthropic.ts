// One Anthropic call, JSON in and JSON out (2026-12-15).
//
// Extracted from polishTranslation/entry.ts so the rule-learning pass can use the exact same
// call — same key, same model, same tolerant JSON extraction — without the function file
// growing a second copy of it. Anthropic has no response-schema parameter, so the shape is
// asked for in the prompt and anything unparseable throws, which is what lets the caller
// retry smaller.
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const MAX_OUTPUT_TOKENS = 16000;
const JSON_ONLY_SYSTEM =
  'You reply with a single valid JSON object and nothing else: no prose, no markdown, no code fences.';

export async function callClaudeJson(prompt: string, apiKey: string, model: string) {
  const res = await fetch(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: JSON_ONLY_SYSTEM,
      messages: [{ role: 'user', content: prompt }],
    }),
    // A call that hangs is given up on before Base44's 5-minute limit cuts the whole step
    // off, so the step can still save what it finished (2026-12-24).
    signal: AbortSignal.timeout(170_000),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`The Editra service refused the step (${res.status}): ${String(detail).slice(0, 300)}`);
  }

  const data = await res.json();
  const text = (Array.isArray(data?.content) ? data.content : [])
    .filter((part: any) => part?.type === 'text')
    .map((part: any) => String(part.text || ''))
    .join('');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('Editra sent back an unreadable answer');
  const parsed = JSON.parse(text.slice(start, end + 1));
  const reported = data?.usage || {};
  return {
    parsed,
    usage: { input: Number(reported.input_tokens || 0), output: Number(reported.output_tokens || 0) },
  };
}