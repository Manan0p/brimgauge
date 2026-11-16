import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseTranscript } from '../lib/parse.mjs';
import { buildSessionState } from '../lib/state.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(__dirname, '..', 'brimgauge.config.json'), 'utf8'));
const mockBrainDir = join(__dirname, 'fixtures', 'mock_brain');

test('Acceptance Phase 4: state.mjs yields full state object without transcript text', () => {
  const fixturePath = join(__dirname, 'fixtures', 'sample-session.jsonl');
  const content = readFileSync(fixturePath, 'utf8');
  const parsed = parseTranscript(content);

  const state = buildSessionState('sample-session', {
    parsed,
    config,
    brainBase: mockBrainDir
  });

  // Verify all required state fields exist
  assert.equal(state.conversationId, 'sample-session');
  assert.equal(state.model.normalized, 'Gemini 3.8 Flash');
  assert.equal(state.window, 1048576);
  assert.ok(state.compactionLimit >= 255363 && state.compactionLimit <= 255716);
  assert.equal(state.compactionLimit, 255540);
  assert.ok(state.limitSource === 'measured' || state.limitSource === 'default');
  assert.equal(typeof state.contextUsed, 'number');
  assert.equal(typeof state.headroom, 'number');
  assert.equal(typeof state.progress, 'number');
  assert.equal(typeof state.statusKey, 'string');
  assert.equal(typeof state.statusLabel, 'string');
  assert.ok(Array.isArray(state.series));
  assert.ok(Array.isArray(state.history));
  assert.ok(Array.isArray(state.warnings));
  assert.equal(state.error, null);

  // Series is downsampled
  assert.ok(state.series.length <= 300);

  // CRITICAL: Ensure NO transcript or user text leaked into state
  const jsonStr = JSON.stringify(state);
  assert.equal(jsonStr.includes('content'), false);
  assert.equal(jsonStr.includes('thinking'), false);
  assert.equal(jsonStr.includes('tool_calls'), false);
  assert.equal(jsonStr.includes('USER_REQUEST'), false);
});

test('Edge state: No conversation selected', () => {
  const state = buildSessionState('', { config });
  assert.equal(state.error, 'No conversation selected');
  assert.equal(state.statusKey, 'error');
});

test('Edge state: Invalid conversation ID', () => {
  const state = buildSessionState('../malicious/path', { config });
  assert.equal(state.error, 'Invalid conversation ID format');
  assert.equal(state.statusKey, 'error');
});

test('Edge state: Missing transcript', () => {
  const state = buildSessionState('non-existent-session-id-12345', {
    config,
    brainBase: join(__dirname, 'fixtures') // Empty or non-existent session
  });
  assert.equal(state.error, 'No transcript found for this session');
});

test('Edge state: GPT OSS / unknown compaction point', () => {
  const gptJsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to GPT-OSS.\n</USER_SETTINGS_CHANGE>' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 15000, cache_read_tokens: 0, output_tokens: 500 })
  ].join('\n');

  const parsed = parseTranscript(gptJsonl);
  const state = buildSessionState('gpt-session', { parsed, config });

  assert.equal(state.compactionLimit, null);
  assert.equal(state.headroom, null);
  assert.equal(state.statusKey, 'unknown_limit');
  assert.equal(state.statusLabel, 'Compaction point unknown for this model');
  assert.equal(state.progress, 15500 / 128000);
});

test('Edge state: Waiting for first response', () => {
  const emptyJsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT' })
  ].join('\n');

  const parsed = parseTranscript(emptyJsonl);
  const state = buildSessionState('empty-session', { parsed, config });

  assert.equal(state.contextUsed, 0);
  assert.equal(state.statusKey, 'waiting');
  assert.equal(state.statusLabel, 'Waiting for first model response');
});
