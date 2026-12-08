// Stand-in for src/crypto.js. The demo stores no real passwords, so "encryption" is only encoding.
const enc = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const dec = (s) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
export function encrypt(plain) { return plain == null || plain === '' ? '' : `demo:${enc(String(plain))}`; }
export function decrypt(stored) { if (!stored || !String(stored).startsWith('demo:')) return ''; try { return dec(String(stored).slice(5)); } catch { return ''; } }
export function sign(v) { return `${v}.demo`; }
export function unsign(s) { return s && s.endsWith('.demo') ? s.slice(0, -5) : null; }
export function token(bytes = 12) { return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join(''); }
// The demo has no sign-in, so unlocking Email setup needs no password.
export function hashPassword(pw) { return `demo:${enc(String(pw))}`; }
export function checkPassword(pw, stored) { return stored === hashPassword(pw); }
