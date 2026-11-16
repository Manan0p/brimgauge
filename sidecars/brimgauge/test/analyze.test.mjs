import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseTranscript } from '../lib/parse.mjs';
import { analyzeTranscript, downsampleSeries, calculatePercentile } from '../lib/analyze.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('Acceptance Phase 2: sample transcript pre-compaction and post-compaction sizes', () => {
  const fixturePath = join(__dirname, 'fixtures', 'sample-session.jsonl');
  const content = readFileSync(fixturePath, 'utf8');
  const parsed = parseTranscript(content);

  const res = analyzeTranscript(parsed);

  // History is newest first, reverse it to check chronological order
  const chronoHistory = [...res.history].reverse();
  assert.equal(chronoHistory.length, 6);

  const expectedBefore = [259275, 255716, 258701, 256049, 258702, 255870];
  const expectedAfter = [18905, 19716, 20714, 20350, 18982, 21894];

  for (let i = 0; i < 6; i++) {
    assert.equal(chronoHistory[i].before, expectedBefore[i], `Pre-compaction #${i + 1} mismatch`);
    assert.equal(chronoHistory[i].after, expectedAfter[i], `Post-compaction #${i + 1} mismatch`);
    assert.equal(chronoHistory[i].type, 'auto');
  }
});

test('Context size uses input + cache + output', () => {
  const jsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 1000, cache_read_tokens: 2000, output_tokens: 300 })
  ].join('\n');

  const parsed = parseTranscript(jsonl);
  const res = analyzeTranscript(parsed, { compactionLimit: 255500 });
  assert.equal(res.contextUsed, 3300);
  assert.equal(res.headroom, 255500 - 3300);
});

test('Segments: fresh state right after compaction checkpoint', () => {
  const jsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 250000, cache_read_tokens: 0, output_tokens: 1000 }),
    JSON.stringify({ step_index: 2, type: 'CHECKPOINT', content: '# Resuming from a compaction' }),
    JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', input_tokens: 19000, cache_read_tokens: 0, output_tokens: 200 })
  ].join('\n');

  const parsed = parseTranscript(jsonl);
  const res = analyzeTranscript(parsed, { compactionLimit: 255500 });
  assert.equal(res.contextUsed, 19200);
  assert.equal(res.statusKey, 'fresh');
  assert.equal(res.statusLabel, 'Just compacted');
});

test('Status cut-offs at 0.6, 0.8, 0.92', () => {
  const makeSession = (contextSize) => {
    return parseTranscript([
      JSON.stringify({ step_index: 0, type: 'USER_INPUT' }),
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: contextSize, cache_read_tokens: 0, output_tokens: 0 })
    ].join('\n'));
  };

  const limit = 100000;
  // Under 60%
  const s1 = analyzeTranscript(makeSession(59999), { compactionLimit: limit });
  assert.equal(s1.statusKey, 'ok');
  assert.equal(s1.statusLabel, 'Plenty of room');

  // Exactly 60%
  const s2 = analyzeTranscript(makeSession(60000), { compactionLimit: limit });
  assert.equal(s2.statusKey, 'watch');
  assert.equal(s2.statusLabel, 'Filling up');

  // Exactly 80%
  const s3 = analyzeTranscript(makeSession(80000), { compactionLimit: limit });
  assert.equal(s3.statusKey, 'soon');
  assert.equal(s3.statusLabel, 'Compact soon');

  // Exactly 92%
  const s4 = analyzeTranscript(makeSession(92000), { compactionLimit: limit });
  assert.equal(s4.statusKey, 'imminent');
  assert.equal(s4.statusLabel, 'Compaction imminent');
  assert.ok(s4.statusNote);
});

test('Pace: returns null when fewer than 3 valid turns exist', () => {
  const jsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 1000, cache_read_tokens: 0, output_tokens: 0 }),
    JSON.stringify({ step_index: 2, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', input_tokens: 2000, cache_read_tokens: 0, output_tokens: 0 })
  ].join('\n');

  const parsed = parseTranscript(jsonl);
  const res = analyzeTranscript(parsed, { compactionLimit: 255500 });
  assert.equal(res.pace, null);
});

test('Pace: excludes turns spanning checkpoint and calculates median/range correctly', () => {
  // We need at least 3 completed turns after turn 0:
  // Turn 0: step 0 to 1
  // Turn 1: step 2 to 3 (growth 5000)
  // Turn 2: step 4 to 5 (growth 10000)
  // Turn 3: step 6 to 8 (checkpoint inside -> excluded!)
  // Turn 4: step 9 to 10 (growth 15000)
  // Turn 5: step 11 (current turn)
  const jsonl = [
    // Turn 0
    JSON.stringify({ step_index: 0, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 10000, cache_read_tokens: 0, output_tokens: 0 }),
    // Turn 1: 10000 -> 15000 (+5000)
    JSON.stringify({ step_index: 2, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', input_tokens: 15000, cache_read_tokens: 0, output_tokens: 0 }),
    // Turn 2: 15000 -> 25000 (+10000)
    JSON.stringify({ step_index: 4, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 5, type: 'PLANNER_RESPONSE', input_tokens: 25000, cache_read_tokens: 0, output_tokens: 0 }),
    // Turn 3: spans checkpoint -> excluded
    JSON.stringify({ step_index: 6, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 7, type: 'CHECKPOINT', content: '# Resuming from a compaction' }),
    JSON.stringify({ step_index: 8, type: 'PLANNER_RESPONSE', input_tokens: 19000, cache_read_tokens: 0, output_tokens: 0 }),
    // Turn 4: 19000 -> 34000 (+15000)
    JSON.stringify({ step_index: 9, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 10, type: 'PLANNER_RESPONSE', input_tokens: 34000, cache_read_tokens: 0, output_tokens: 0 }),
    // Turn 5 (current turn)
    JSON.stringify({ step_index: 11, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 12, type: 'PLANNER_RESPONSE', input_tokens: 40000, cache_read_tokens: 0, output_tokens: 0 })
  ].join('\n');

  const parsed = parseTranscript(jsonl);
  const res = analyzeTranscript(parsed, { compactionLimit: 100000 });
  assert.ok(res.pace);
  assert.equal(res.pace.sampleCount, 3);
  // Valid growths: [5000, 10000, 15000]. Median is 10000.
  assert.equal(res.pace.medianGrowth, 10000);
  assert.ok(res.pace.turnsLeftText);
  // Current turn growth: from 34000 to 40000 = 6000
  assert.equal(res.currentTurnGrowth, 6000);
});

test('Current-turn growth: first-turn session has no baseline, so currentTurnGrowth is null', () => {
  const firstTurnJsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 10000, cache_read_tokens: 0, output_tokens: 500 }),
    JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', input_tokens: 12000, cache_read_tokens: 0, output_tokens: 600 })
  ].join('\n');

  const parsed = parseTranscript(firstTurnJsonl);
  const res = analyzeTranscript(parsed, { compactionLimit: 255500 });
  assert.equal(res.currentTurnGrowth, null);
});

test('Current-turn growth: second turn has baseline, so currentTurnGrowth is calculated', () => {
  const secondTurnJsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 10000, cache_read_tokens: 0, output_tokens: 0 }),
    JSON.stringify({ step_index: 2, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', input_tokens: 18000, cache_read_tokens: 0, output_tokens: 0 })
  ].join('\n');

  const parsed = parseTranscript(secondTurnJsonl);
  const res = analyzeTranscript(parsed, { compactionLimit: 255500 });
  assert.equal(res.currentTurnGrowth, 8000);
});

test('downsampleSeries reduces long series without losing endpoints', () => {
  const points = Array.from({ length: 500 }, (_, i) => ({ step: i, context: i * 10 }));
  const down = downsampleSeries(points, 50);
  assert.equal(down.length, 50);
  assert.equal(down[0].step, 0);
  assert.equal(down[down.length - 1].step, 499);
});
