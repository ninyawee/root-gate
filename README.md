# root-gate

A `sudo` confirmation gate for [Claude Code](https://claude.com/claude-code) — every `sudo` command the agent wants to run gets a native desktop dialog, an AI-generated per-segment risk explanation, and a deterministic destructive-pattern scan, before it's allowed to execute.

![root-gate confirmation dialog](docs/screenshot.png)

## Why

Claude Code can run shell commands, including `sudo` ones. The stock behavior is either "always ask" (a plain OS password prompt, no context on *what* it's about to do) or "never ask" (unsafe). root-gate sits in between: it always shows you the command, always lets you block it, and gives you enough context to decide in one glance — without re-prompting for your password on every single call.

## What it does

1. **Detects** `sudo` at command position in the tool call.
2. **Scans** the command with a deterministic, non-AI regex pass (`lib/sudo-risk.js`) for destructive patterns (`rm -rf /`, `dd of=/dev/*`, fork bombs, `chmod -R 777 /`) and the curl/wget-piped-into-a-shell supply-chain pattern. This always runs, even offline.
3. **Explains** the command via `claude -p` (`lib/sudo-explain.js`) — a one-line summary, risk level, blast radius, write paths, and a per-segment explanation for hover tooltips. Best-effort: if it fails or times out, the dialog still works with the raw command and the deterministic scan alone.
4. **Confirms** via a native desktop window (`sudo-dialog/`, Rust + [wry](https://github.com/tauri-apps/wry) + [tao](https://github.com/tauri-apps/tao) — no browser tab, no Electron). Falls back to a `zenity` dialog if the native window can't launch or times out.
5. **Executes** the approved command with `SUDO_ASKPASS` wired to a `zenity` password prompt.

The confirmation dialog is *always* shown — there is no "trust this for N minutes" bypass on the decision itself. What *is* cached is the sudo password: see [Password caching](#password-caching) below.

## Install

Requirements: [`bun`](https://bun.sh), a Rust toolchain (`rustup`), `libwebkit2gtk-4.1-dev` (or your distro's equivalent), and `zenity`.

```bash
git clone https://github.com/ninyawee/root-gate.git
cd root-gate
./build.sh
```

This produces two binaries in the repo root: `sudo-confirm` (the hook entry point) and `sudo-dialog-bin` (the native confirmation window). Both are gitignored build artifacts — rerun `build.sh` after pulling changes.

Wire it into Claude Code's `settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          { "type": "command", "command": "/path/to/root-gate/sudo-confirm", "timeout": 300 }
        ]
      }
    ]
  }
}
```

The 300s timeout covers the AI explanation call (~15s), waiting on the dialog, and a long-running approved command — don't shrink it below what you need for your own workflow.

## Password caching

By default, sudo re-prompts for a password on every `root-gate` invocation, even within sudo's own `timestamp_timeout` — because each hook call is a fresh, detached process, and sudo's default `timestamp_type` (`tty`, falling back to `ppid`) never carries over between unrelated processes. If you want repeat `sudo` calls to skip the password prompt for a few minutes (while still showing the confirmation dialog every time), add a sudoers drop-in:

```
# /etc/sudoers.d/root-gate-timestamp
Defaults timestamp_type=global
```

Validate before installing — a syntax error in `/etc/sudoers.d/` can lock out `sudo` entirely:

```bash
sudo visudo -c -f /etc/sudoers.d/root-gate-timestamp
```

**This is a real tradeoff, not just a root-gate setting**: `timestamp_type=global` widens sudo's passwordless window to *any* terminal on the machine for the duration of `timestamp_timeout` (15 minutes by default) after any successful `sudo` authentication — not just calls made through this tool. Skip this step if you'd rather always re-enter your password.

## License

MIT — see [LICENSE](LICENSE).
