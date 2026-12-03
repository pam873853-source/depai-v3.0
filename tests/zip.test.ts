import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractZip, buildZip } from '../src/services/zip.js';
import { rawZip } from './helpers.js';

const L = { maxEntries: 50, maxTotal: 2 * 1024 * 1024, maxFile: 1024 * 1024 };

test('extracts a normal archive and strips the shared top-level folder', async () => {
  const z = rawZip([{ name: 'proj/package.json', data: '{"name":"x"}' }, { name: 'proj/src/index.js', data: 'console.log(1)' }]);
  const r = await extractZip(z, L);
  assert.equal(r.stripPrefix, 'proj/');
  assert.deepEqual(r.files.map((f) => f.path).sort(), ['package.json', 'src/index.js']);
});

test('rejects ZIP Slip path traversal', async () => {
  await assert.rejects(extractZip(rawZip([{ name: 'ok.txt', data: 'a' }, { name: '../../evil.sh', data: 'rm -rf /' }]), L), /path traversal/);
  await assert.rejects(extractZip(rawZip([{ name: '/etc/cron.d/x', data: 'a' }]), L));
});

test('skips symlinks, ignored folders and blocked binaries', async () => {
  const r = await extractZip(rawZip([
    { name: 'a.txt', data: 'hello' }, { name: 'link', data: '/etc/passwd', symlink: true },
    { name: 'node_modules/x/index.js', data: 'x' }, { name: '__MACOSX/._a', data: 'x' }, { name: 'tool.exe', data: 'MZ' },
  ]), L);
  assert.deepEqual(r.files.map((f) => f.path), ['a.txt']);
  const reasons = Object.fromEntries(r.skipped.map((s) => [s.path, s.reason]));
  assert.match(reasons.link, /symlink/);
  assert.match(reasons['tool.exe'], /blocked/);
  assert.ok(reasons['node_modules/x/index.js']);
});

test('rejects ZIP bombs (high compression ratio)', async () => {
  const z = rawZip([{ name: 'zeros.txt', data: Buffer.alloc(1536 * 1024), deflate: true }]);
  assert.ok(z.length < 20_000);
  await assert.rejects(extractZip(z, { ...L, maxFile: 4 * 1024 * 1024 }), /ZIP bomb/);
});

test('enforces entry-count and total-size limits, rejects non-ZIP data', async () => {
  const many = rawZip(Array.from({ length: 60 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' })));
  await assert.rejects(extractZip(many, L), /entries/);
  const big = rawZip([{ name: 'a.txt', data: Buffer.alloc(900 * 1024, 97) }, { name: 'b.txt', data: Buffer.alloc(900 * 1024, 98) }, { name: 'c.txt', data: Buffer.alloc(900 * 1024, 99) }]);
  await assert.rejects(extractZip(big, L), /exceeds/);
  await assert.rejects(extractZip(Buffer.from('not a zip at all'), L), /not a valid ZIP/);
});

test('buildZip round-trips content and excludes secrets', async () => {
  const z = await buildZip('demo', [
    { path: 'index.js', content: 'console.log("hi")', encoding: 'utf8' },
    { path: '.env', content: 'SECRET=1', encoding: 'utf8' },
    { path: '.env.example', content: 'SECRET=', encoding: 'utf8' },
    { path: 'img.png', content: Buffer.from([0, 1, 2, 255]).toString('base64'), encoding: 'base64' },
  ]);
  const back = await extractZip(z.buffer, L);
  const map = Object.fromEntries(back.files.map((f) => [f.path, f.data]));
  assert.equal(map['index.js'].toString(), 'console.log("hi")');
  assert.equal(map['.env.example'].toString(), 'SECRET=');
  assert.deepEqual([...map['img.png']], [0, 1, 2, 255]);
  assert.equal(map['.env'], undefined);
  assert.ok(z.excluded.some((e: any) => (e.path || e) === '.env' || JSON.stringify(e).includes('.env')));
});
