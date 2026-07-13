// Confirmation UI: a native webview dialog (sudo-dialog/, built with wry + tao) as the
// primary experience, with a zenity dialog as a fallback if the native window can't
// launch or times out (never leave the user with no way to approve a command).

import { spawnSync } from 'child_process';
import { mkdirSync, rmSync, writeFileSync } from 'fs';

const NATIVE_DIALOG = `${import.meta.dir}/../sudo-dialog-bin`;
const UI_DIR = '/tmp/root-gate';
const DIALOG_TIMEOUT_SEC = 90;

const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => HTML_ESC[c]);

function riskBadge(level) {
  const label = { low: 'LOW RISK', medium: 'MEDIUM RISK', high: 'HIGH RISK', unknown: 'RISK UNKNOWN' }[level] || 'RISK UNKNOWN';
  const cls = ['low', 'medium', 'high'].includes(level) ? level : 'unknown';
  return `<span class="badge ${cls}">${label}</span>`;
}

function buildSegmentsHtml(segments, explanation) {
  const explainByText = new Map((explanation?.segments ?? []).map((s) => [s.text, s.explain]));
  return segments
    .map((seg) => {
      const tip = explainByText.get(seg) || 'no explanation available';
      return `<span class="seg" data-tip="${escapeHtml(tip)}">${escapeHtml(seg)}</span>`;
    })
    .join('<span class="op">&nbsp;&rarr;&nbsp;</span>');
}

function buildHtml({ cmd, segments, risk, explanation, sessionId, projectDir }) {
  const level = explanation?.risk_level || risk.level;
  const blastRadius = explanation?.blast_radius || risk.blastRadius;
  const writePaths = [...new Set([...(risk.writePaths ?? []), ...(explanation?.write_paths ?? [])])];
  const fetchExec = risk.fetchExec || explanation?.fetch_exec_warning;
  const reasons = [...risk.reasons, ...(explanation?.fetch_exec_detail ? [explanation.fetch_exec_detail] : [])];
  const summary = explanation?.summary || 'No explanation available — read the command below before deciding.';
  const shortSession = sessionId ? String(sessionId).slice(0, 8) : 'unknown';
  const riskWord = { low: 'low', medium: 'medium', high: 'high', unknown: 'unknown' }[level] || 'unknown';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>sudo confirmation</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0a0b0a;
    --panel: #111310;
    --line: #23261f;
    --ink: #e4e7e2;
    --ink-dim: #8a9088;
    --accent: #7c8cff;
    --low: #6fcf97;
    --medium: #f2b84b;
    --high: #f2685c;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    font: 15px/1.6 "JetBrains Mono", "IBM Plex Mono", "Cascadia Code", ui-monospace, "SF Mono", Menlo, Consolas, monospace;
    background: var(--bg); color: var(--ink);
    margin: 0; display: flex; flex-direction: column; overflow: hidden;
  }

  .watermark {
    position: fixed; top: -0.35em; right: -0.06em; font-size: 20rem; font-weight: 700;
    color: var(--accent); opacity: .05; line-height: 1; pointer-events: none; user-select: none;
    z-index: 0;
  }

  main { flex: 1; overflow-y: auto; padding: 1.5rem 1.75rem 1rem; position: relative; z-index: 1; }
  footer {
    position: sticky; bottom: 0; z-index: 2;
    background: var(--panel); border-top: 1px solid var(--line);
    padding: .85rem 1.75rem; display: flex; align-items: center; justify-content: space-between;
    gap: 1rem;
  }

  .eyebrow {
    font-size: .72rem; letter-spacing: .12em; text-transform: uppercase; color: var(--accent);
    margin: 0 0 .3rem;
  }
  h1 { font-size: 1.15rem; font-weight: 600; margin: 0 0 1.1rem; color: var(--ink); }
  h1 .who { color: var(--ink-dim); font-weight: 500; }

  .prompt { display: flex; gap: .6rem; align-items: flex-start; }
  .prompt .hash { color: var(--accent); font-weight: 700; user-select: none; }
  .cmd {
    flex: 1; background: var(--panel); border: 1px solid var(--line); border-radius: 4px;
    padding: .85rem .95rem; white-space: pre-wrap; word-break: break-word; font-size: .92rem;
  }
  .seg { border-bottom: 1px dashed var(--ink-dim); cursor: help; position: relative; }
  .op { color: var(--ink-dim); }
  .seg:hover::after {
    content: attr(data-tip); position: absolute; left: 0; top: 1.6em; z-index: 30;
    background: #1a1c18; border: 1px solid var(--line); color: var(--ink);
    padding: .45rem .65rem; border-radius: 4px; border-left: 2px solid var(--accent);
    font-size: .8rem; line-height: 1.4; white-space: normal; max-width: 340px; width: max-content;
    box-shadow: 0 8px 20px rgba(0,0,0,.5);
  }

  .meta { margin: .9rem 0 0; display: flex; flex-wrap: wrap; gap: .4rem; align-items: center; }
  .tag {
    display: inline-flex; align-items: center; gap: .3em; font-size: .72rem; font-weight: 700;
    letter-spacing: .04em; padding: .18rem .5rem; border-radius: 3px; border: 1px solid;
  }
  .tag.low { color: var(--low); border-color: var(--low); background: color-mix(in srgb, var(--low) 12%, transparent); }
  .tag.medium { color: var(--medium); border-color: var(--medium); background: color-mix(in srgb, var(--medium) 12%, transparent); }
  .tag.high { color: var(--high); border-color: var(--high); background: color-mix(in srgb, var(--high) 12%, transparent); }
  .tag.unknown { color: var(--ink-dim); border-color: var(--line); }
  .tag.info { color: var(--ink-dim); border-color: var(--line); font-weight: 500; text-transform: none; letter-spacing: 0; }

  .warn {
    margin: .9rem 0 0; border-left: 2px solid var(--high); background: color-mix(in srgb, var(--high) 8%, transparent);
    padding: .7rem .9rem; border-radius: 0 4px 4px 0;
  }
  .warn .label { color: var(--high); font-weight: 700; font-size: .78rem; letter-spacing: .04em; }
  .warn ul { margin: .35rem 0 0; padding-left: 1.1rem; color: var(--ink); font-size: .88rem; }
  .warn li + li { margin-top: .2rem; }

  .writes { margin: .8rem 0 0; font-size: .82rem; color: var(--ink-dim); }
  .writes code { color: var(--ink); background: var(--panel); padding: .05rem .35rem; border-radius: 3px; }

  .summary { margin: .95rem 0 0; color: var(--ink); font-size: .92rem; max-width: 62ch; }
  .summary.unavailable { color: var(--ink-dim); font-style: italic; }

  .session { color: var(--ink-dim); font-size: .74rem; }
  .session b { color: var(--ink); font-weight: 600; }

  .actions { display: flex; gap: .6rem; }
  button {
    font: inherit; font-size: .85rem; font-weight: 600; padding: .55rem 1.1rem; border-radius: 4px;
    border: 1px solid; cursor: pointer; display: inline-flex; align-items: center; gap: .45em;
    background: transparent; transition: background-color .12s, color .12s;
  }
  button kbd {
    font: inherit; font-size: .78em; border: 1px solid currentColor; border-radius: 3px;
    padding: 0 .35em; opacity: .8;
  }
  #block { color: var(--high); border-color: var(--high); }
  #block:hover { background: var(--high); color: #1a0605; }
  #allow { color: var(--low); border-color: var(--low); }
  #allow:hover { background: var(--low); color: #04150c; }
  button:disabled { opacity: .5; cursor: default; }

  @media (prefers-reduced-motion: reduce) { button { transition: none; } }
</style>
</head>
<body>
  <div class="watermark">#</div>
  <main>
    <p class="eyebrow">root access requested</p>
    <h1>Claude wants to run this command as <span class="who">root</span></h1>

    <div class="prompt">
      <span class="hash">#</span>
      <div class="cmd">${buildSegmentsHtml(segments, explanation)}</div>
    </div>

    <div class="meta">
      <span class="tag ${riskWord}">${riskWord} risk</span>
      <span class="tag info">${escapeHtml(blastRadius)}</span>
    </div>

    ${reasons.length || fetchExec ? `<div class="warn"><div class="label">⚠ FLAGGED</div><ul>${reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul></div>` : ''}
    ${writePaths.length ? `<div class="writes">writes to: ${writePaths.map((p) => `<code>${escapeHtml(p)}</code>`).join(', ')}</div>` : ''}

    <p class="summary${explanation ? '' : ' unavailable'}">${escapeHtml(summary)}</p>
  </main>
  <footer>
    <span class="session">session <b>${escapeHtml(shortSession)}</b> · ${escapeHtml(projectDir || 'unknown project')}</span>
    <div class="actions">
      <button id="block">Block <kbd>N</kbd></button>
      <button id="allow">Allow <kbd>Y</kbd></button>
    </div>
  </footer>
<script>
  function submit(decision) {
    document.getElementById('allow').disabled = true;
    document.getElementById('block').disabled = true;
    window.ipc.postMessage(decision);
  }
  document.getElementById('allow').addEventListener('click', function () { submit('allow'); });
  document.getElementById('block').addEventListener('click', function () { submit('block'); });
  document.addEventListener('keydown', function (e) {
    var k = e.key.toLowerCase();
    if (k === 'y') submit('allow');
    else if (k === 'n' || e.key === 'Escape') submit('block');
  });
</script>
</body>
</html>`;
}

// Returns 'allow' | 'block' | 'timeout' | 'error'
function confirmViaHtml({ cmd, segments, risk, explanation, sessionId, projectDir }, env) {
  const id = `sudo-confirm-${process.pid}-${Date.now()}`;
  const htmlPath = `${UI_DIR}/${id}.html`;

  try {
    mkdirSync(UI_DIR, { recursive: true });
    writeFileSync(htmlPath, buildHtml({ cmd, segments, risk, explanation, sessionId, projectDir }));
  } catch {
    return 'error';
  }

  const r = spawnSync(NATIVE_DIALOG, [htmlPath, String(DIALOG_TIMEOUT_SEC)], {
    encoding: 'utf-8',
    env,
    timeout: (DIALOG_TIMEOUT_SEC + 15) * 1000,
    maxBuffer: 1 << 20,
  });

  try { rmSync(htmlPath, { force: true }); } catch {}

  if (r.status !== 0 || !r.stdout) return 'error';

  const decision = r.stdout.trim();
  if (decision === 'allow') return 'allow';
  if (decision === 'block') return 'block';
  if (decision === 'timeout') return 'timeout';
  return 'error';
}

function zenityConfirm(cmd, risk, explanation, env) {
  const level = explanation?.risk_level || risk.level;
  const summary = explanation?.summary || '(explanation unavailable)';
  const reasons = [...risk.reasons, ...(risk.fetchExec ? ['fetch-and-execute pattern detected'] : [])];
  const displayCmd = cmd.length > 300 ? cmd.slice(0, 300) + '...' : cmd;

  const text = [
    `Claude wants to run a privileged command:\n`,
    `<tt>${escapeHtml(displayCmd)}</tt>\n`,
    `<i>${escapeHtml(summary)}</i>`,
    reasons.length ? `\n<b>⚠ ${escapeHtml(reasons.join('; '))}</b>` : '',
    `\n\n[risk: ${level}] You will be prompted for your password if needed.`,
  ].join('');

  const r = spawnSync('zenity', [
    '--question',
    '--title=Claude Code: sudo confirmation',
    `--text=${text}`,
    '--ok-label=Allow',
    '--cancel-label=Block',
    '--width=560',
    '--icon-name=dialog-warning',
    '--timeout=45',
  ], { stdio: 'pipe', timeout: 50_000, env });

  return r.status === 0;
}

export { confirmViaHtml, zenityConfirm, buildHtml };
