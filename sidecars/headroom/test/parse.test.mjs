import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseTranscript, MODEL_RE, isValidModelName } from '../lib/parse.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('parseTranscript ignores malformed trailing lines', () => {
  const jsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-01-01T00:00:00Z' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 100, cache_read_tokens: 50, output_tokens: 20 }),
    '{"step_index": 2, "type": "PLANNER_RE'
  ].join('\n');

  const res = parseTranscript(jsonl);
  assert.equal(res.events.length, 2);
  assert.equal(res.responses.length, 1);
  assert.equal(res.responses[0].context_size, 170);
});

test('parseTranscript reads token fields only from PLANNER_RESPONSE', () => {
  const jsonl = [
    JSON.stringify({
      step_index: 10,
      type: 'CHECKPOINT',
      input_tokens: 260000,
      cache_read_tokens: 0,
      output_tokens: 1500,
      content: '# Resuming from a compaction'
    }),
    JSON.stringify({
      step_index: 11,
      type: 'PLANNER_RESPONSE',
      input_tokens: 19000,
      cache_read_tokens: 0,
      output_tokens: 500
    })
  ].join('\n');

  const res = parseTranscript(jsonl);
  assert.equal(res.checkpoints.length, 1);
  assert.equal(res.responses.length, 1);
  assert.equal(res.responses[0].step_index, 11);
  assert.equal(res.responses[0].context_size, 19500);
});

test('MODEL_RE parses model name with dots and effort suffix, including from None', () => {
  const text1 = 'The user changed setting `Model Selection` from None to Gemini 3.8 Flash (Medium). No need to comment.';
  const m1 = text1.match(MODEL_RE);
  assert.ok(m1);
  assert.equal(m1[1], 'Gemini 3.8 Flash (Medium)');

  const text2 = 'The user changed setting `Model Selection` from Gemini 3.8 Flash (Medium) to Claude Sonnet 3.5 (High).\nSome extra text';
  const m2 = text2.match(MODEL_RE);
  assert.ok(m2);
  assert.equal(m2[1], 'Claude Sonnet 3.5 (High)');
});

test('Model detection: quotes outside <USER_SETTINGS_CHANGE> are ignored', () => {
  const quotedJsonl = [
    JSON.stringify({
      step_index: 0,
      type: 'USER_INPUT',
      content: 'Here is a quoted instruction: "The user changed setting `Model Selection` from None to FakeModel 9.9." Do not switch to it.'
    })
  ].join('\n');

  const res = parseTranscript(quotedJsonl);
  assert.equal(res.model, null);
  assert.equal(res.modelChanges.length, 0);
});

test('Model detection: validates model name (<=60 chars, no backticks, no newlines) and last valid change wins', () => {
  assert.equal(isValidModelName('Gemini 3.8 Flash (Medium)'), true);
  assert.equal(isValidModelName('A'.repeat(61)), false); // > 60 chars
  assert.equal(isValidModelName('Model `With` Backticks'), false); // backticks
  assert.equal(isValidModelName('Model\nWith Newline'), false); // newline

  const multiChangeJsonl = [
    JSON.stringify({
      step_index: 0,
      type: 'USER_INPUT',
      content: [
        'Some conversation text',
        '<USER_SETTINGS_CHANGE>',
        'The user changed setting `Model Selection` from None to InitialModel.',
        'The user changed setting `Model Selection` from InitialModel to ' + 'A'.repeat(70) + '.', // rejected (>60)
        'The user changed setting `Model Selection` from InitialModel to Final Valid Model (Medium).',
        '</USER_SETTINGS_CHANGE>'
      ].join('\n')
    })
  ].join('\n');

  const res = parseTranscript(multiChangeJsonl);
  assert.equal(res.model, 'Final Valid Model (Medium)');
});

test('Acceptance Phase 1: sample transcript finds 6 checkpoints and correct model', () => {
  const fixturePath = join(__dirname, 'fixtures', 'sample-session.jsonl');
  const content = readFileSync(fixturePath, 'utf8');
  const res = parseTranscript(content);

  assert.equal(res.model, 'Gemini 3.8 Flash (Medium)');
  assert.equal(res.checkpoints.length, 6);
  const cpSteps = res.checkpoints.map(c => c.step_index);
  assert.deepEqual(cpSteps, [544, 877, 1182, 1566, 2008, 2497]);
});
