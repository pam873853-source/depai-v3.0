/** Shared helpers for the integration tests. Tests call the real Hono app in-process against a real PostgreSQL test database. */
import { app } from '../src/app.js';
import crypto from 'node:crypto';

export const ORIGIN = process.env.APP_URL || 'http://localhost:3999';

export class Client {
  cookie = '';
  csrf = '';
  async req(path: string, init: { method?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string>; noCsrf?: boolean; origin?: string | null } = {}) {
    const headers: Record<string, string> = { ...(init.headers || {}) };
    if (this.cookie) headers.cookie = this.cookie;
    if (init.origin !== null) headers.origin = init.origin || ORIGIN;
    if (this.csrf && !init.noCsrf) headers['x-csrf-token'] = this.csrf;
    let body = init.body;
    if (init.json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(init.json); }
    const res = await app.fetch(new Request(`${ORIGIN}/api${path}`, { method: init.method || (body ? 'POST' : 'GET'), headers, body }));
    const set = res.headers.getSetCookie?.() || [];
    for (const c of set) {
      const [kv] = c.split(';');
      if (/=;|Max-Age=0/i.test(c) && kv.endsWith('=')) this.cookie = ''; else this.cookie = kv;
    }
    return res;
  }
  async json<T = any>(path: string, init: Parameters<Client['req']>[1] = {}): Promise<{ status: number; body: T }> {
    const r = await this.req(path, init);
    const text = await r.text();
    let body: any; try { body = JSON.parse(text); } catch { body = text; }
    return { status: r.status, body };
  }
  async register(email = `t_${crypto.randomBytes(5).toString('hex')}@example.com`, password = 'CorrectHorse9Battery') {
    const r = await this.json('/auth/register', { json: { email, password, name: 'Test User' } });
    if (r.status !== 201) throw new Error(`register failed ${r.status} ${JSON.stringify(r.body)}`);
    this.csrf = r.body.csrf_token;
    return { email, password };
  }
}

/** Reads an SSE response fully and returns parsed events. */
export async function readSSE(res: Response) {
  const text = await res.text();
  const events: { event: string; data: any }[] = [];
  for (const block of text.split(/\n\n/)) {
    let event = 'message'; const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (data.length) { let d: any = data.join('\n'); try { d = JSON.parse(d); } catch {} events.push({ event, data: d }); }
  }
  return events;
}

/* ---------- Minimal raw ZIP writer (STORED entries) so tests can craft malicious archives ---------- */
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b: Buffer) { let c = 0xffffffff; for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
export type RawEntry = { name: string; data: Buffer | string; symlink?: boolean; fakeSize?: number; deflate?: boolean };
export function rawZip(entries: RawEntry[]): Buffer {
  const zlib = require_zlib();
  const locals: Buffer[] = []; const centrals: Buffer[] = []; let offset = 0;
  for (const e of entries) {
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const data = e.deflate ? zlib.deflateRawSync(raw) : raw;
    const name = Buffer.from(e.name);
    const crc = crc32(raw); const method = e.deflate ? 8 : 0; const usize = e.fakeSize ?? raw.length;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, data);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE((3 << 8) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(usize, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(((e.symlink ? 0o120777 : 0o100644) << 16) >>> 0, 38); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
import * as zlibMod from 'node:zlib';
function require_zlib() { return zlibMod; }

export function multipart(fields: Record<string, string>, file: { field: string; name: string; data: Buffer; type?: string }) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append(file.field, new Blob([new Uint8Array(file.data)], { type: file.type || 'application/zip' }), file.name);
  return fd;
}
