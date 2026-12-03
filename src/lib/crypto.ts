import crypto from 'node:crypto';
import { env } from '../config/env.js';

/** Derive a 32-byte key from ENCRYPTION_KEY (accepts base64/hex 32 bytes or any passphrase). */
function key(): Buffer {
  const raw = env.ENCRYPTION_KEY;
  if (!raw) throw new Error('ENCRYPTION_KEY is not configured');
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  const b = Buffer.from(raw, 'base64');
  if (b.length === 32 && /^[A-Za-z0-9+/=_-]+$/.test(raw)) return b;
  return crypto.createHash('sha256').update(raw).digest();
}

/** AES-256-GCM. Output format: v1.<iv>.<tag>.<ciphertext> (base64url) */
export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.');
}
export function decrypt(payload: string): string {
  const [v, iv, tag, data] = payload.split('.');
  if (v !== 'v1' || !iv || !tag || data === undefined) throw new Error('Invalid encrypted payload');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (v: string | Buffer) => crypto.createHash('sha256').update(v).digest('hex');
export function hmac(v: string): string {
  if (!env.SESSION_SECRET) throw new Error('SESSION_SECRET is not configured');
  return crypto.createHmac('sha256', env.SESSION_SECRET).update(v).digest('base64url');
}
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}
export const last4 = (k: string) => (k.length > 8 ? k.slice(-4) : '');
