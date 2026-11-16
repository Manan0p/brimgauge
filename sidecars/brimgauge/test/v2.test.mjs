import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseTranscript } from '../lib/parse.mjs';
import { buildTurnsAnalysis } from '../lib/turns.mjs';
import { calculateProjection } from '../lib/projection.mjs';
import { buildCycleRhythm } from '../lib/cycles.mjs';
import { buildSessionState } from '../lib/state.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('Turns: in-progress turn flagged and stats require at least 3 completed turns', () => {
  const events = [
    { step_index: 0, type: 'USER_INPUT' },
    { step_index: 1, type: 'PLANNER_RESPONSE', context_size: 1000 },
    { step_index: 2, type: 'USER_INPUT' },
    { step_index: 3, type: 'PLANNER_RESPONSE', context_size: 2500 }, // completed turn 1 (+1500)
    { step_index: 4, type: 'USER_INPUT' },
    { step_index: 5, type: 'PLANNER_RESPONSE', context_size: 3200 }  // current turn (+700)
  ];

  const res = buildTurnsAnalysis(events, 10000);
  assert.equal(res.turns.length, 2);
  const current = res.turns.find(t => t.inProgress);
  assert.ok(current);
  assert.equal(current.inProgress, true);
  assert.equal(current.growth, 700);

  // Only 1 completed turn -> stats must be null
  assert.equal(res.turnStats, null);
});

test('Turns: fits or overflows decision at boundary', () => {
  const events = [
    { step_index: 0, type: 'USER_INPUT' },
    { step_index: 1, type: 'PLANNER_RESPONSE', context_size: 1000 },
    { step_index: 2, type: 'USER_INPUT' },
    { step_index: 3, type: 'PLANNER_RESPONSE', context_size: 3000 }, // +2000
    { step_index: 4, type: 'USER_INPUT' },
    { step_index: 5, type: 'PLANNER_RESPONSE', context_size: 7000 }, // +4000
    { step_index: 6, type: 'USER_INPUT' },
    { step_index: 7, type: 'PLANNER_RESPONSE', context_size: 13000 }, // +6000 (max)
    { step_index: 8, type: 'USER_INPUT' } // current
  ];

  // Headroom exactly 6000 -> fits!
  const resFits = buildTurnsAnalysis(events, 6000);
  assert.ok(resFits.turnStats);
  assert.equal(resFits.turnStats.max, 6000);
  assert.equal(resFits.turnStats.maxFits, true);
  assert.match(resFits.turnStats.overflowLine, /would fit/);

  // Headroom 5999 -> overflows!
  const resOverflow = buildTurnsAnalysis(events, 5999);
  assert.equal(resOverflow.turnStats.maxFits, false);
  assert.match(resOverflow.turnStats.overflowLine, /would overflow/);
});

test('Projection: hidden with fewer than 5 points or under 3 active minutes or non-positive rate', () => {
  // Fewer than 5 points
  const shortResponses = [
    { step_index: 1, created_at: '2026-01-01T00:00:00Z', context_size: 1000 },
    { step_index: 2, created_at: '2026-01-01T00:01:00Z', context_size: 2000 }
  ];
  assert.equal(calculateProjection(shortResponses, 50000), null);

  // 5 points but under 3 active minutes (e.g. 1 minute total)
  const quickResponses = [
    { step_index: 1, created_at: '2026-01-01T00:00:00Z', context_size: 1000 },
    { step_index: 2, created_at: '2026-01-01T00:00:10Z', context_size: 1100 },
    { step_index: 3, created_at: '2026-01-01T00:00:20Z', context_size: 1200 },
    { step_index: 4, created_at: '2026-01-01T00:00:30Z', context_size: 1300 },
    { step_index: 5, created_at: '2026-01-01T00:00:40Z', context_size: 1400 }
  ];
  assert.equal(calculateProjection(quickResponses, 50000), null);
});

test('Projection: excludes gaps over 10 minutes from rate calculation', () => {
  const responsesWith9HrGap = [
    { step_index: 1, created_at: '2026-01-01T00:00:00Z', context_size: 10000 },
    { step_index: 2, created_at: '2026-01-01T00:01:00Z', context_size: 15000 },
    { step_index: 3, created_at: '2026-01-01T00:02:00Z', context_size: 20000 },
    { step_index: 4, created_at: '2026-01-01T00:03:00Z', context_size: 25000 },
    // 9-hour gap
    { step_index: 5, created_at: '2026-01-01T09:00:00Z', context_size: 30000 },
    { step_index: 6, created_at: '2026-01-01T09:01:00Z', context_size: 35000 },
    { step_index: 7, created_at: '2026-01-01T09:02:00Z', context_size: 40000 },
    { step_index: 8, created_at: '2026-01-01T09:03:00Z', context_size: 45000 },
    { step_index: 9, created_at: '2026-01-01T09:04:00Z', context_size: 50000 }
  ];

  const now = new Date('2026-01-01T09:05:00Z').getTime();
  const proj = calculateProjection(responsesWith9HrGap, 50000, { activeGapMinutes: 10 }, now);
  assert.ok(proj);
  // Active window in the 09:00-09:04 run is 4 minutes adding 20,000 tokens => rate ~5,000 tokens/min
  assert.ok(proj.ratePerActiveMinute >= 4000 && proj.ratePerActiveMinute <= 6000);
  assert.ok(proj.minutes >= 8 && proj.minutes <= 12);
});

test('Cycles: floors on sample fixture match the 6 post-compaction values', () => {
  const fixturePath = join(__dirname, 'fixtures', 'sample-session.jsonl');
  const content = readFileSync(fixturePath, 'utf8');
  const parsed = parseTranscript(content);

  const { cycles, cache } = buildCycleRhythm(parsed);
  assert.equal(cycles.number, 7);
  assert.deepEqual(cycles.floors.values, [18905, 19716, 20714, 20350, 18982, 21894]);
  assert.equal(cycles.floors.min, 18905);
  assert.equal(cycles.floors.max, 21894);
  assert.ok(cycles.avgActiveMs > 0);
  assert.ok(cycles.avgTurns > 0);
});

test('Cycles: growing summaries trend note triggers when latest is > 20% above first', () => {
  const parsedNormal = {
    checkpoints: [{ step_index: 10 }, { step_index: 20 }],
    events: [
      { step_index: 10, type: 'CHECKPOINT' },
      { step_index: 11, type: 'PLANNER_RESPONSE', context_size: 20000, input_tokens: 20000, cache_read_tokens: 0 },
      { step_index: 20, type: 'CHECKPOINT' },
      { step_index: 21, type: 'PLANNER_RESPONSE', context_size: 22000, input_tokens: 22000, cache_read_tokens: 0 } // +10%
    ],
    responses: []
  };
  const r1 = buildCycleRhythm(parsedNormal);
  assert.equal(r1.cycles.floorTrend, null);

  const parsedGrowing = {
    checkpoints: [{ step_index: 10 }, { step_index: 20 }],
    events: [
      { step_index: 10, type: 'CHECKPOINT' },
      { step_index: 11, type: 'PLANNER_RESPONSE', context_size: 20000, input_tokens: 20000, cache_read_tokens: 0 },
      { step_index: 20, type: 'CHECKPOINT' },
      { step_index: 21, type: 'PLANNER_RESPONSE', context_size: 25000, input_tokens: 25000, cache_read_tokens: 0 } // +25%
    ],
    responses: []
  };
  const r2 = buildCycleRhythm(parsedGrowing);
  assert.equal(r2.cycles.floorTrend, 'Summaries are growing');
});

test('Cache: first response after compaction is 0% cache hit rate', () => {
  const parsed = {
    checkpoints: [{ step_index: 5 }],
    events: [
      { step_index: 5, type: 'CHECKPOINT' },
      { step_index: 6, type: 'PLANNER_RESPONSE', input_tokens: 19000, cache_read_tokens: 0, output_tokens: 200, context_size: 19200 }
    ],
    responses: []
  };

  const { cache } = buildCycleRhythm(parsed);
  assert.equal(cache.latest, 0);
  assert.equal(cache.isFreshCompaction, true);
});

test('Privacy: state response contains no message bodies, tool arguments, outputs or thinking', () => {
  const fixturePath = join(__dirname, 'fixtures', 'sample-session.jsonl');
  const content = readFileSync(fixturePath, 'utf8');
  const parsed = parseTranscript(content);

  const state = buildSessionState('test-privacy', { parsed });
  const str = JSON.stringify(state);

  assert.equal(str.includes('thinking'), false);
  assert.equal(str.includes('args'), false);
  assert.equal(str.includes('USER_REQUEST'), false);
  assert.equal(str.includes('USER_SETTINGS_CHANGE'), false);
  assert.ok(state.chatTitle);
  assert.ok(Array.isArray(state.toolUsage.session));
});
