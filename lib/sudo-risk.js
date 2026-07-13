// Deterministic (non-AI) risk scan for sudo commands — a backstop that always runs,
// regardless of network/AI availability, so a critical pattern is never silently missed.

const DESTRUCTIVE_PATTERNS = [
  { re: /\brm\s+(-\w*r\w*f\w*|-\w*f\w*r\w*)\s+\/(\s|$)/, reason: 'Recursive force-delete of the root filesystem' },
  { re: /\brm\s+.*--no-preserve-root/, reason: 'Explicitly disables rm\'s root-path protection' },
  { re: /\bdd\b[^|;&]*\bof=\/dev\/(sd|nvme|hd|vd|xvd)/, reason: 'Raw disk write — can destroy a whole block device' },
  { re: /\bmkfs(\.\w+)?\b/, reason: 'Formats a filesystem, destroying existing data on the target' },
  { re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'Fork bomb pattern' },
  { re: /\bchmod\s+(-R\s+)?777\s+\/(\s|$)/, reason: 'World-writable permissions on the root filesystem' },
  { re: /\bchown\s+-R\s+\S+\s+\/(\s|$)/, reason: 'Recursive ownership change starting at the root filesystem' },
  { re: /\b(shutdown|reboot|poweroff|halt)\b/, reason: 'Shuts down or reboots the machine' },
  { re: /\buserdel\b|\bdeluser\b/, reason: 'Deletes a user account' },
];

const FETCH_EXEC_RE = /\b(curl|wget|fetch)\b[^|;&\n]*\|\s*(sudo\s+)?(bash|sh|zsh|dash|python3?|perl|ruby|node)\b/;

const WRITE_REDIRECT_RE = />>?\s*(\/[^\s;&|<>]+)/g;

const SYSTEM_WRITE_PREFIXES = ['/etc', '/boot', '/usr', '/lib', '/sbin', '/bin', '/var/lib'];

function scanRisk(cmd) {
  const reasons = [];
  let level = 'low';

  for (const { re, reason } of DESTRUCTIVE_PATTERNS) {
    if (re.test(cmd)) {
      reasons.push(reason);
      level = 'high';
    }
  }

  const fetchExec = FETCH_EXEC_RE.test(cmd);
  if (fetchExec) {
    reasons.push('Downloads a remote script and pipes it directly into a shell interpreter');
    level = 'high';
  }

  const writePaths = [];
  let m;
  WRITE_REDIRECT_RE.lastIndex = 0;
  while ((m = WRITE_REDIRECT_RE.exec(cmd))) {
    writePaths.push(m[1]);
  }
  if (level !== 'high' && writePaths.some((p) => SYSTEM_WRITE_PREFIXES.some((pre) => p.startsWith(pre)))) {
    level = 'medium';
    reasons.push('Writes to a system directory');
  }

  const isPackageOp = /\b(apt|apt-get|dnf|yum|pacman|snap)\b.*\b(install|remove|purge|upgrade|dist-upgrade)\b/.test(cmd)
    || /\bsystemctl\b.*\b(enable|disable|mask|stop|start|restart)\b/.test(cmd);
  if (level === 'low' && isPackageOp) level = 'medium';

  const blastRadius = level === 'high'
    ? 'whole system / irreversible'
    : level === 'medium'
      ? 'system configuration or package state'
      : 'scoped / likely reversible';

  return { level, reasons, writePaths, fetchExec, blastRadius };
}

export { scanRisk };
