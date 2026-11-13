import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSafeBrainPath, redactHomePath, SAFE_CONV_ID_RE } from '../lib/paths.mjs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

test('SAFE_CONV_ID_RE validates alphanumeric, hyphen, underscore', () => {
  assert.equal(SAFE_CONV_ID_RE.test('c9b949e5-3cb7-48f2-876c-d9cf9b5ab10d'), true);
  assert.equal(SAFE_CONV_ID_RE.test('session_123-abc'), true);
  assert.equal(SAFE_CONV_ID_RE.test('../evil'), false);
  assert.equal(SAFE_CONV_ID_RE.test('a/b'), false);
  assert.equal(SAFE_CONV_ID_RE.test('a\\b'), false);
  assert.equal(SAFE_CONV_ID_RE.test('session.json'), false);
});

test('resolveSafeBrainPath rejects invalid or escaping paths', () => {
  const base = resolve('/fake/brain');
  assert.equal(resolveSafeBrainPath(base, '../escape'), null);
  assert.equal(resolveSafeBrainPath(base, '..\\escape'), null);
  assert.equal(resolveSafeBrainPath(base, 'valid-id_123'), resolve(base, 'valid-id_123'));
  assert.equal(resolveSafeBrainPath(base, ''), null);
  assert.equal(resolveSafeBrainPath(base, null), null);
});

test('redactHomePath redacts user home directory with ~', () => {
  const home = homedir();
  const samplePath = resolve(home, '.gemini', 'antigravity', 'brain');
  const redacted = redactHomePath(samplePath, home);
  assert.ok(redacted.startsWith('~'));
  assert.ok(!redacted.includes(home));
});
