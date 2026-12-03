import { getRequestListener } from '@hono/node-server';
import { app } from '../src/app.js';

/** Vercel Node.js Function: all /api/* requests are rewritten here (see vercel.json). */
export const config = { maxDuration: 300 };
export default getRequestListener(app.fetch);
