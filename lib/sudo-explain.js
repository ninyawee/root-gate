// Quote-aware segmentation for display, plus a best-effort AI explanation of the
// command via `claude -p`. Never trusted alone for safety — lib/sudo-risk.js is the
// deterministic backstop; this just adds human-readable context when it's available.

import { spawnSync } from 'child_process';

const EXPLAIN_TIMEOUT_MS = 15_000;
const EXPLAIN_MODEL = 'claude-haiku-4-5-20251001';

function splitSegments(cmd) {
  const segments = [];
  let cur = '';
  let quote = null;
  let i = 0;

  const push = () => {
    const t = cur.trim();
    if (t) segments.push(t);
    cur = '';
  };

  while (i < cmd.length) {
    const ch = cmd[i];
    if (quote) {
      cur += ch;
      if (ch === quote && cmd[i - 1] !== '\\') quote = null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      i++;
      continue;
    }
    if (ch === '&' && cmd[i + 1] === '&') { push(); i += 2; continue; }
    if (ch === '|' && cmd[i + 1] === '|') { push(); i += 2; continue; }
    if (ch === '|' || ch === ';') { push(); i += 1; continue; }
    cur += ch;
    i++;
  }
  push();

  return segments.length ? segments : [cmd.trim()];
}

function extractJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return null;
  return text.slice(start, end + 1);
}

function explainCommand(cmd, segments, env) {
  const prompt = [
    'You are a terse security reviewer for a coding agent that wants to run a shell command with sudo.',
    'Respond with ONLY minified JSON (no markdown fences, no commentary) matching exactly this shape:',
    '{"summary":"one plain-English sentence","risk_level":"low|medium|high","blast_radius":"short phrase, e.g. \'single config file\' or \'whole system package state\'","write_paths":["/path", ...],"fetch_exec_warning":true|false,"fetch_exec_detail":"empty string if false, else one sentence","segments":[{"text":"<verbatim segment>","explain":"short clause, under 12 words"}]}',
    '',
    `Full command:\n${cmd}`,
    '',
    'Segments to explain, verbatim (echo "text" back exactly as given):',
    ...segments.map((s) => `- ${s}`),
  ].join('\n');

  const r = spawnSync('claude', ['-p', '--model', EXPLAIN_MODEL, '--tools=', prompt], {
    encoding: 'utf-8',
    timeout: EXPLAIN_TIMEOUT_MS,
    env,
    maxBuffer: 2 << 20,
  });

  if (r.status !== 0 || !r.stdout) return null;

  const jsonText = extractJson(r.stdout);
  if (!jsonText) return null;

  try {
    const parsed = JSON.parse(jsonText);
    if (typeof parsed.summary !== 'string' || !Array.isArray(parsed.segments)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export { splitSegments, explainCommand };
