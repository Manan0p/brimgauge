import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { resolveModel, stripEffortSuffix } from '../lib/models.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(__dirname, '..', 'brimgauge.config.json'), 'utf8'));

test('stripEffortSuffix removes trailing parentheses', () => {
  assert.equal(stripEffortSuffix('Gemini 3.8 Flash (Medium)'), 'Gemini 3.8 Flash');
  assert.equal(stripEffortSuffix('Claude Sonnet 3.5 (High)'), 'Claude Sonnet 3.5');
  assert.equal(stripEffortSuffix('Model Without Effort'), 'Model Without Effort');
});

test('resolveModel: longest match wins', () => {
  const res38 = resolveModel('Gemini 3.8 Flash (Medium)', config);
  assert.equal(res38.matched, true);
  assert.equal(res38.compactAt, 255500);
  assert.equal(res38.window, 1048576);

  const res3 = resolveModel('Gemini 3 Pro', config);
  assert.equal(res3.matched, true);
  assert.equal(res3.window, 1048576);
});

test('resolveModel: tolerant punctuation and case-insensitive', () => {
  const res = resolveModel('claude-sonnet-5.5 (low)', config);
  assert.equal(res.matched, true);
  assert.equal(res.window, 1000000);
  assert.equal(res.compactAt, 255500);
});

test('resolveModel: GPT OSS returns null compactAt', () => {
  const res = resolveModel('gpt-oss', config);
  assert.equal(res.matched, true);
  assert.equal(res.compactAt, null);
  assert.equal(res.window, 128000);
});

test('resolveModel: unknown name falls back with warning', () => {
  const res = resolveModel('Some Futuristic Model 9000', config);
  assert.equal(res.matched, false);
  assert.equal(res.window, config.defaultWindow);
  assert.equal(res.compactAt, config.defaultCompactAt);
  assert.ok(res.warning);
  assert.match(res.warning, /Some Futuristic Model 9000/);
});
