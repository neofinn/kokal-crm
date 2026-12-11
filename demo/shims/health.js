// The demo runs in a browser: no disk, memory or backups to report. Health keys work; the report is empty.
let key = null, made = null, read = null;
export function beat() {}
export function makeHealthKey() { key = `kh_demo${Math.random().toString(36).slice(2, 12)}`; made = new Date().toISOString(); return key; }
export function dropHealthKey() { key = null; made = null; }
export function healthKeyView() { return { on: !!key, made_at: made, last_read_at: read }; }
export function keyMatches(k) { return !!key && k === key; }
export function problems() { return []; }
export function healthReport({ mark = false } = {}) { if (mark) read = new Date().toISOString(); return { ok: true, problems: [], server: {}, company: {} }; }
export async function dnsProbe() { return { ok: true, ms: 0, failed: [] }; }
