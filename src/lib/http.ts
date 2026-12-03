import type { Context } from 'hono';
import { ZodError, type ZodType } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string, public code = 'error', public details?: unknown) { super(message); }
}
export const badRequest = (m: string, d?: unknown) => new HttpError(400, m, 'bad_request', d);
export const unauthorized = (m = 'Authentication required') => new HttpError(401, m, 'unauthorized');
export const forbidden = (m = 'Forbidden') => new HttpError(403, m, 'forbidden');
export const notFound = (m = 'Not found') => new HttpError(404, m, 'not_found');
export const conflict = (m: string) => new HttpError(409, m, 'conflict');

/** Parse & validate JSON body with zod. */
export async function body<T>(c: Context, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try { raw = await c.req.json(); } catch { throw badRequest('Invalid JSON body'); }
  const r = schema.safeParse(raw);
  if (!r.success) throw badRequest('Validation failed', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return r.data;
}
export function parse<T>(schema: ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw badRequest('Validation failed', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return r.data;
}
export function clientIp(c: Context): string | null {
  const xf = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  const ip = xf || c.req.header('x-real-ip') || (c.env as any)?.incoming?.socket?.remoteAddress || null;
  if (!ip) return null;
  const v = ip.replace(/^::ffff:/, '');
  return /^[0-9a-f:.]+$/i.test(v) ? v : null;
}
export { ZodError };
