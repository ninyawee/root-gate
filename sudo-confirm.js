#!/usr/bin/env bun
/**
 * PreToolUse hook: intercept sudo commands with a confirmation UI.
 *
 * 1. Detect sudo at command position (fast substring + regex)
 * 2. Deterministic risk scan (lib/sudo-risk.js) + best-effort AI explanation
 *    of the command, per-segment (lib/sudo-explain.js, via `claude -p`)
 * 3. Confirm via a hover-annotated browser page (lib/sudo-ui.js), falling back
 *    to a zenity dialog if the browser flow can't launch or times out
 * 4. Execute with SUDO_ASKPASS=zenity (password only if sudo's own credential
 *    cache — global-scoped via /etc/sudoers.d/claude-code-timestamp — expired)
 * 5. Block original (exit 2) and surface output via stderr so Claude sees it
 */

import { spawnSync } from 'child_process';
import { basename } from 'path';
import { scanRisk } from './lib/sudo-risk.js';
import { splitSegments, explainCommand } from './lib/sudo-explain.js';
import { confirmViaHtml, zenityConfirm } from './lib/sudo-ui.js';

const INSTALL_DIR = import.meta.dir;
const ASKPASS = `${INSTALL_DIR}/sudo-askpass.sh`;
const ENV = { ...process.env, DISPLAY: process.env.DISPLAY || ':0' };
const STDIN_LIMIT = 1 << 20;

const SUDO_AT_CMD = /(^|&&|\|\||;|\||\$\()(\s*)sudo\b/g;
const SUDO_NOOP = /^\s*sudo\s+-[kKv]\s*$/;

async function readStdin() {
  process.stdin.setEncoding('utf8');
  let buf = '';
  for await (const chunk of process.stdin) {
    buf += chunk;
    if (buf.length >= STDIN_LIMIT) break;
  }
  return buf.slice(0, STDIN_LIMIT);
}

function passthrough(raw) {
  process.stdout.write(raw);
  process.exit(0);
}

function runEscalated(cmd) {
  const escalated = cmd.replace(SUDO_AT_CMD, (_, p1, p2) => `${p1}${p2}sudo -A`);
  const r = spawnSync(escalated, {
    encoding: 'utf-8',
    shell: '/bin/bash',
    env: { ...ENV, SUDO_ASKPASS: ASKPASS },
    timeout: 120_000,
    maxBuffer: 10 << 20,
  });
  return {
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    exitCode: r.status ?? (r.error ? 1 : 0),
  };
}

async function main() {
  const raw = await readStdin();

  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    passthrough(raw);
  }

  const cmd = input?.tool_input?.command ?? '';

  if (!cmd.includes('sudo') || !SUDO_AT_CMD.test(cmd) || SUDO_NOOP.test(cmd)) {
    passthrough(raw);
  }
  SUDO_AT_CMD.lastIndex = 0;

  const risk = scanRisk(cmd);
  const segments = splitSegments(cmd);
  const explanation = explainCommand(cmd, segments, ENV);

  const sessionId = input?.session_id;
  const projectDir = input?.cwd ? basename(input.cwd) : undefined;
  const context = { cmd, segments, risk, explanation, sessionId, projectDir };

  let outcome = confirmViaHtml(context, ENV);
  if (outcome === 'error' || outcome === 'timeout') {
    console.error(`[sudo-confirm] browser confirmation ${outcome}, falling back to zenity`);
    outcome = zenityConfirm(cmd, risk, explanation, ENV) ? 'allow' : 'block';
  }

  if (outcome !== 'allow') {
    console.error('[sudo-confirm] BLOCKED: rejected by user');
    process.exit(2);
  }

  const { stdout, stderr, exitCode } = runEscalated(cmd);
  const output = [stdout, stderr].filter(Boolean).join('\n').trim();

  console.error(`[sudo-confirm] ${exitCode === 0 ? 'completed' : `failed (exit ${exitCode})`}`);
  if (output) console.error(`[sudo-confirm] Output:\n${output}`);

  process.exit(2);
}

main().catch((err) => {
  console.error(`[sudo-confirm] Hook error: ${err.message}`);
  process.exit(0);
});
