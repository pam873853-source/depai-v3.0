import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encrypt, decrypt } from '../src/lib/crypto.js';
import { safePath } from '../src/services/workspace.js';
import { checkCommand } from '../src/sandbox/policy.js';
import { isPrivateHost, assertPublicEndpoint } from '../src/lib/security.js';
import { isExcludedFromExport } from '../src/services/zip.js';

test('AES-256-GCM encryption round-trips and is non-deterministic', () => {
  const a = encrypt('sk-secret-123'), b = encrypt('sk-secret-123');
  assert.notEqual(a, b);
  assert.ok(!a.includes('sk-secret'));
  assert.equal(decrypt(a), 'sk-secret-123');
  const tampered = a.slice(0, -4) + (a.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA');
  assert.throws(() => decrypt(tampered));
});

test('safePath normalises and rejects traversal / absolute paths', () => {
  assert.equal(safePath('src//app/./index.ts'), 'src/app/index.ts');
  for (const bad of ['../etc/passwd', '/etc/passwd', 'a/../../b', 'C:\\windows\\x', 'a\0b', '']) assert.throws(() => safePath(bad), `should reject ${JSON.stringify(bad)}`);
});

test('sandbox command policy blocks destructive host commands', () => {
  assert.equal(checkCommand('npm test').ok, true);
  assert.equal(checkCommand('rm -rf /').ok, false);
  assert.equal(checkCommand(':(){ :|:& };:').ok, false);
  assert.equal(checkCommand('x'.repeat(5000)).ok, false);
});

test('SSRF guard detects private hosts', () => {
  for (const h of ['localhost', '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', 'db.internal']) assert.ok(isPrivateHost(h), h);
  for (const h of ['api.openai.com', '8.8.8.8', '172.32.0.1']) assert.ok(!isPrivateHost(h), h);
  assert.throws(() => assertPublicEndpoint('http://169.254.169.254/latest', false));
  assert.throws(() => assertPublicEndpoint('file:///etc/passwd', true));
  assert.doesNotThrow(() => assertPublicEndpoint('https://openrouter.ai/api/v1', false));
});

test('export exclusion list removes secrets and dependencies', () => {
  for (const p of ['.env', '.env.local', 'config/.env.production', 'node_modules/x/index.js', '.git/config', 'keys/server.pem', 'id_rsa']) assert.ok(isExcludedFromExport(p), p);
  for (const p of ['.env.example', 'src/index.ts', 'README.md']) assert.equal(isExcludedFromExport(p), null, p);
});
