import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseTranscript } from '../lib/parse.mjs';
import { resolveModel } from '../lib/models.mjs';
import { learnFromSessions, resolveLearnedLimitForModel } from '../lib/learn.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(__dirname, '..', 'brimgauge.config.json'), 'utf8'));

test('Acceptance Phase 3: sample transcript yields learned limit between 255,363 and 255,716', () => {
  const fixturePath = join(__dirname, 'fixtures', 'sample-session.jsonl');
  const content = readFileSync(fixturePath, 'utf8');
  const parsed = parseTranscript(content);

  const learnedMap = learnFromSessions([{ parsed, model: parsed.model }], config);
  const modelInfo = resolveModel(parsed.model, config);
  const result = resolveLearnedLimitForModel(learnedMap, modelInfo, config);

  assert.equal(result.source, 'measured');
  assert.equal(result.compactionsCount, 6);
  assert.ok(result.limit >= 255363 && result.limit <= 255716, `Learned limit ${result.limit} not in [255363, 255716]`);
  assert.equal(result.limit, 255540);
});

test('Manual compaction at low context size is excluded from learning', () => {
  // Session with a manual compaction at 50,000 tokens (< 90% of 255,500)
  const manualJsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 3.8 Flash.\n</USER_SETTINGS_CHANGE>' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 50000, cache_read_tokens: 0, output_tokens: 500 }),
    JSON.stringify({ step_index: 2, type: 'CHECKPOINT', content: '# Resuming from a compaction' }),
    JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', input_tokens: 18000, cache_read_tokens: 0, output_tokens: 200 })
  ].join('\n');

  const parsed = parseTranscript(manualJsonl);
  const learnedMap = learnFromSessions([{ parsed, model: parsed.model }], config);
  const modelInfo = resolveModel(parsed.model, config);
  const result = resolveLearnedLimitForModel(learnedMap, modelInfo, config);

  // Because it was manual, autoCount is 0 -> fallback to default
  assert.equal(result.source, 'default');
  assert.equal(result.compactionsCount, 0);
  assert.equal(result.limit, 255500);
});

test('Manual compaction triggered by /compact user message is excluded even at high context size', () => {
  // Session where user types /compact at 248,000 tokens (> 90% of 255,500)
  const manualJsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 3.8 Flash.\n</USER_SETTINGS_CHANGE>' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 240000, cache_read_tokens: 0, output_tokens: 0 }),
    JSON.stringify({ step_index: 2, type: 'USER_INPUT', content: '<USER_REQUEST>\n/compact\n</USER_REQUEST>' }),
    JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', input_tokens: 248000, cache_read_tokens: 0, output_tokens: 0 }),
    JSON.stringify({ step_index: 4, type: 'CHECKPOINT', content: '# Resuming from a compaction' }),
    JSON.stringify({ step_index: 5, type: 'PLANNER_RESPONSE', input_tokens: 20000, cache_read_tokens: 0, output_tokens: 0 })
  ].join('\n');

  const parsed = parseTranscript(manualJsonl);
  const learnedMap = learnFromSessions([{ parsed, model: parsed.model }], config);
  const modelInfo = resolveModel(parsed.model, config);
  const result = resolveLearnedLimitForModel(learnedMap, modelInfo, config);

  assert.equal(result.source, 'default');
  assert.equal(result.compactionsCount, 0);
  assert.equal(result.limit, 255500);
});

test('Learned limit is never below highest observed safe context size', () => {
  // Session where safe response reached 254,000
  const trigger1 = 256000;
  const trigger2 = 256500;
  const jsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 3.8 Flash.\n</USER_SETTINGS_CHANGE>' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 254000, cache_read_tokens: 0, output_tokens: 0 }),
    JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', input_tokens: trigger1, cache_read_tokens: 0, output_tokens: 0 }),
    JSON.stringify({ step_index: 3, type: 'CHECKPOINT', content: '# Resuming from a compaction' }),
    JSON.stringify({ step_index: 4, type: 'PLANNER_RESPONSE', input_tokens: trigger2, cache_read_tokens: 0, output_tokens: 0 }),
    JSON.stringify({ step_index: 5, type: 'CHECKPOINT', content: '# Resuming from a compaction' })
  ].join('\n');

  const parsed = parseTranscript(jsonl);
  const learnedMap = learnFromSessions([{ parsed, model: parsed.model }], config);
  const modelInfo = resolveModel(parsed.model, config);
  const result = resolveLearnedLimitForModel(learnedMap, modelInfo, config);

  assert.ok(result.limit >= 254000, `Learned limit ${result.limit} should be >= 254000`);
});

test('Sanity clamp: out-of-range learned value (> ±10%) is rejected with warning', () => {
  // Session where compaction fired at 400,000 tokens (way above 255,500 + 10%)
  const highTriggerJsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 3.8 Flash.\n</USER_SETTINGS_CHANGE>' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 390000, cache_read_tokens: 0, output_tokens: 0 }),
    JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', input_tokens: 400000, cache_read_tokens: 0, output_tokens: 0 }),
    JSON.stringify({ step_index: 3, type: 'CHECKPOINT', content: '# Resuming from a compaction' }),
    JSON.stringify({ step_index: 4, type: 'PLANNER_RESPONSE', input_tokens: 20000, cache_read_tokens: 0, output_tokens: 0 })
  ].join('\n');

  const parsed = parseTranscript(highTriggerJsonl);
  const learnedMap = learnFromSessions([{ parsed, model: parsed.model }], config);
  const modelInfo = resolveModel(parsed.model, config);
  const result = resolveLearnedLimitForModel(learnedMap, modelInfo, config);

  assert.equal(result.source, 'default');
  assert.equal(result.limit, 255500);
  assert.ok(result.warning);
  assert.match(result.warning, /sanity clamp/i);
});

test('No observations yields default limit', () => {
  const modelInfo = resolveModel('Gemini 3.8 Flash', config);
  const result = resolveLearnedLimitForModel(new Map(), modelInfo, config);

  assert.equal(result.source, 'default');
  assert.equal(result.limit, 255500);
  assert.equal(result.compactionsCount, 0);
});
