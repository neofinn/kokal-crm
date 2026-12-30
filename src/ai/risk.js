// Which server commands the AI technician may run on its own, the same rules as RelayDock's technician:
// read-only commands run straight away, changes wait for an admin's approval (mode "ask") or run (mode "auto"),
// destructive ones always wait for a second tap. On top, Kokal's own rules are never broken, whatever the mode:
// the company's data, backups, the firewall, the ports, APP_SECRET and sending speed are off limits (blocked).
// deploy/exec.sh checks the blocked list again on the server.

const DESTRUCTIVE = [
  [/\brm\s+(-[a-zA-Z]*[rRf][a-zA-Z]*|--recursive|--force)\b/, 'recursive or forced delete'],
  [/\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-[a-zA-Z]*[fdx]/, 'discards files'],
  [/\b(mkfs|shred|wipefs)\b|\bdd\s+[^\n]*\bof=/, 'disk-level write'],
  [/\b(chmod|chown)\s+-R\b/, 'recursive permission change'],
  [/\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/, 'pipes a downloaded script to a shell'],
  [/\b(drop\s+(database|table|schema)|truncate\s+table)\b/i, 'destroys database data'],
  [/\bkill(all)?\s+-9\b|\bpkill\b/, 'kills processes'],
  [/:\(\)\s*\{/, 'fork bomb'],
  [/\bfind\b[^\n]*\s-delete\b/, 'bulk delete'],
  [/\b(reboot|shutdown|poweroff|halt)\b|\binit\s+[06]\b/, 'restarts or powers off the server'],
  [/\bsystemctl\s+(stop|disable|mask|kill|isolate|poweroff|reboot|halt)\b/, 'stops or disables a system service'],
  [/\bdocker\s+(rm|rmi|kill)\b|\bdocker\s+(container|image|network|builder)\s+(rm|prune|remove)\b|\bdocker\s+compose\b[^\n]*\b(down|rm)\b/, 'deletes or stops containers'],
  [/\b(apt|apt-get|dpkg|snap)\s+(remove|purge|autoremove)\b|\bdpkg\s+(-r|-P)\b/, 'uninstalls packages'],
  [/\b(userdel|deluser|passwd|chpasswd|usermod|useradd|adduser)\b/, 'changes user accounts or passwords'],
  [/\brm\b[^\n]*\s\/(etc|var\/lib|boot|usr|opt|root|home)\b/, 'deletes system files'],
  [/\bcrontab\s+-r\b/, 'removes scheduled jobs'],
];

// Never, in any mode (also refused by deploy/exec.sh on the server).
export const BLOCKED = [
  [/kokal-data|\/var\/lib\/kokal-crm|\/var\/backups\/kokal/, /\b(rm|rmdir|mv|shred|truncate|dd|tar\s+[^\n]*--remove|docker\s+volume\s+rm|find\b[^\n]*-delete)\b|>/, 'the company\'s data and backups are never deleted or moved'],
  [/\bdocker\s+(volume|system)\s+prune\b|\bdocker\s+compose\b[^\n]*\bdown\b[^\n]*(-v|--volumes)\b|\bdocker\s+volume\s+rm\b/, null, 'Docker volumes hold the company\'s data: they are never deleted from here'],
  [/\bufw\s+(disable|reset|default\s+allow\s+(incoming|in)\b)|\biptables\s+(-F|--flush|-X|-P\s+INPUT\s+ACCEPT)|\bnft\s+flush\b|\bsystemctl\s+(stop|disable|mask)\s+ufw\b/, null, 'the firewall stays on'],
  [/\bufw\s+(allow|insert\s+\d+\s+allow)\s+(?!(from\s+\S+\s+to\s+any\s+port\s+)?(22|80|443|25|53)(\/(tcp|udp))?\b)/, null, 'only ports 22, 80, 443, 25 and 53 are opened'],
  [/(^|[\s/'"])\.env\b|deploy\/\.env/, /\b(cat|less|more|head|tail|sed|awk|tee|cp|mv|rm|vi|vim|nano|source|xargs|strings|base64|od)\b|>|<(?!\()/, 'deploy/.env holds APP_SECRET: only `grep SETUP_CODE deploy/.env` may read it, and nothing writes it'],
  [/\bsqlite3\b/, /^(?![\s\S]*-readonly)/, 'the CRM\'s databases are opened read-only (sqlite3 -readonly) while it runs'],
  [/\bsend_gap_sec|warmup_enabled|daily_limit|per_minute|min_delay_sec\b/, /\b(update|insert|set)\b/i, 'sending speed and warm-up are never raised from here'],
];

const READ_ONLY = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'pwd', 'echo', 'grep', 'rg', 'egrep', 'fgrep', 'tree', 'stat', 'file', 'du', 'df',
  'which', 'whoami', 'id', 'uname', 'date', 'sort', 'uniq', 'cut', 'tr', 'diff', 'jq', 'basename', 'dirname', 'realpath', 'readlink', 'true', 'nl', 'column',
  'md5sum', 'sha256sum', 'free', 'uptime', 'ps', 'pgrep', 'ss', 'netstat', 'lsblk', 'lsof', 'hostname', 'hostnamectl', 'who', 'w', 'last', 'getent', 'dig',
  'host', 'nslookup', 'ping', 'traceroute', 'lscpu', 'nproc', 'vmstat', 'iostat', 'timedatectl', 'test', '[', 'zcat', 'zgrep', 'dmesg', 'timeout']);

function segmentIsReadOnly(seg) {
  const s = seg.trim();
  const w = s.split(/\s+/);
  const cmd = w[0] || '';
  if (!cmd) return true;
  if (cmd === 'sudo') return segmentIsReadOnly(w.slice(1).join(' '));
  if (cmd === 'timeout') return segmentIsReadOnly(w.slice(2).join(' '));
  if (cmd === 'find') return !/\s-(exec|execdir|ok|delete|fprint)/.test(s);
  if (cmd === 'systemctl') return ['status', 'is-active', 'is-enabled', 'is-failed', 'list-units', 'list-timers', 'show', 'cat'].includes(w[1] || '');
  if (cmd === 'ufw') return w[1] === 'status';
  if (cmd === 'openssl') return ['s_client', 'x509', 'version'].includes(w[1] || '');
  if (cmd === 'ip') return !/\b(add|del|delete|set|flush|change|replace)\b/.test(s);
  if (cmd === 'journalctl') return !/\s(--vacuum|--rotate|--flush|-f|--follow)\b/.test(s);
  if (cmd === 'curl') return !/\s(-X|--request|-d|--data\S*|-F|--form|-T|--upload-file|-o|--output|-O|--remote-name)\b/.test(` ${s}`);
  if (cmd === 'sqlite3') return /-readonly/.test(s);
  if (cmd === 'docker') {
    const sub = w.slice(1).filter((x) => !x.startsWith('-'));
    const [a, b] = sub;
    if (['ps', 'logs', 'inspect', 'stats', 'images', 'info', 'version', 'top', 'port', 'diff'].includes(a)) return !/\s(-f|--follow)\b/.test(s) || a !== 'logs';
    if (['container', 'image', 'volume', 'network', 'system'].includes(a)) return ['ls', 'list', 'inspect', 'df', 'info'].includes(b);
    if (a === 'compose') return ['ps', 'logs', 'config', 'images', 'ls', 'top', 'version'].includes(b) && !/\s(-f|--follow)\b/.test(s);
    return false;
  }
  if (cmd === 'git') return ['status', 'log', 'diff', 'show', 'rev-parse', 'describe'].includes(w[1] || '');
  return READ_ONLY.has(cmd);
}

/** { risk: 'read' | 'write' | 'destructive' | 'blocked', reason } for a command run as root on the server. */
export function classifyHostCommand(command) {
  const c = String(command || '');
  for (const [where, how, why] of BLOCKED) if (where.test(c) && (!how || how.test(c))) return { risk: 'blocked', reason: why };
  if (/^\s*grep\s+SETUP_CODE\s+(\S*\/)?deploy\/\.env\s*$/.test(c)) return { risk: 'read', reason: null };
  for (const [re, why] of DESTRUCTIVE) if (re.test(c)) return { risk: 'destructive', reason: why };
  if (/[>`]|\$\(|<\(|&\s*$|(^|[^&])&([^&]|$)/.test(c.replace(/2>&1/g, '').replace(/>\s*\/dev\/null/g, ''))) return { risk: 'write', reason: null };
  return c.split(/\|\||&&|;|\||\n/).every(segmentIsReadOnly) ? { risk: 'read', reason: null } : { risk: 'write', reason: null };
}

/** Does this command run without asking in this mode? Blocked ones never run; destructive ones always ask. */
export function runsWithoutAsking(risk, mode) {
  if (risk === 'read') return true;
  if (risk === 'write') return mode === 'auto';
  return false;
}

/** Hides secrets in command output before it goes to the AI model or the page. */
export function redact(text) {
  return String(text || '')
    .replace(/\b([A-Z0-9_]*(SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|SETUP_CODE)[A-Z0-9_]*)\s*[=:]\s*\S+/g, '$1=***')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[private key hidden]')
    .replace(/\b(sk-(ant-|or-|proj-)?[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9]{16,}|gsk_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g, '[key hidden]');
}
