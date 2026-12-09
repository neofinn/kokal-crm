import crypto from 'node:crypto';
import { config } from './config.js';

const key = crypto.createHash('sha256').update(`kokal:${config.secret}`).digest();

/** Encrypt a secret (e.g. SMTP password) for storage. */
export function encrypt(plain) {
  if (plain == null || plain === '') return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}

export function decrypt(stored) {
  if (!stored) return '';
  const [v, iv, tag, data] = String(stored).split(':');
  if (v !== 'v1') return '';
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  try {
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
  } catch {
    // The value was stored with another APP_SECRET: deploy/.env was replaced. The installer puts the
    // old one back from a backup (src/check-secret.js).
    throw Object.assign(new Error(KEY_ERROR), { code: 'KOKAL_KEY' });
  }
}
export const KEY_ERROR = 'Can\'t open the stored DKIM keys and passwords: this server\'s APP_SECRET changed. Update the CRM (Settings, Updates, Update now): it puts the old key back from a backup. Emails wait in the queue until then.';

export function sign(value) {
  const mac = crypto.createHmac('sha256', key).update(value).digest('base64url');
  return `${value}.${mac}`;
}

export function unsign(signed) {
  if (!signed) return null;
  const i = signed.lastIndexOf('.');
  if (i < 0) return null;
  const value = signed.slice(0, i);
  const expected = sign(value);
  const a = Buffer.from(expected);
  const b = Buffer.from(signed);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? value : null;
}

export function token(bytes = 12) {
  return crypto.randomBytes(bytes).toString('hex');
}

// Sign-in passwords: scrypt with a random salt.
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(String(pw), salt, 64).toString('hex')}`;
}
export function checkPassword(pw, stored) {
  const [kind, salt, hash] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 64);
  const want = Buffer.from(hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
