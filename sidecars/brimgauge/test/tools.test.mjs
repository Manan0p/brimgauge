import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseTranscript } from '../lib/parse.mjs';
import { calculateToolUsage } from '../lib/tools.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('Tool attribution on sample fixture: read_file ranks first by a wide margin', () => {
  const fixturePath = join(__dirname, 'fixtures', 'sample-session.jsonl');
  const content = readFileSync(fixturePath, 'utf8');
  const parsed = parseTranscript(content);

  const res = calculateToolUsage(parsed.events, 'session');
  assert.ok(res.list.length > 0);
  assert.equal(res.list[0].tool, 'read_file');
  assert.ok(res.list[0].tokens > 700000, `Expected >700k for read_file, got ${res.list[0].tokens}`);
  assert.equal(res.list[0].calls, 392);
});

test('Tool attribution: parallel calls split by result length and sum matches total delta', () => {
  const events = [
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-01-01T00:00:00Z',
      context_size: 1000,
      tools: [
        { name: 'read_file', resultLength: 100 },
        { name: 'run_command', resultLength: 300 }
      ]
    },
    {
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-01-01T00:01:00Z',
      context_size: 1400, // Delta = 400
      tools: []
    }
  ];

  const res = calculateToolUsage(events, 'session');
  assert.equal(res.totalTokens, 400);

  const readFile = res.list.find(t => t.tool === 'read_file');
  const runCmd = res.list.find(t => t.tool === 'run_command');

  // 100 / 400 * 400 = 100 tokens
  // 300 / 400 * 400 = 300 tokens
  assert.equal(readFile.tokens, 100);
  assert.equal(runCmd.tokens, 300);
});

test('Tool attribution: parallel calls split evenly when lengths are missing', () => {
  const events = [
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-01-01T00:00:00Z',
      context_size: 1000,
      tools: [
        { name: 'tool_a', resultLength: 0 },
        { name: 'tool_b', resultLength: 0 }
      ]
    },
    {
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-01-01T00:01:00Z',
      context_size: 1500, // Delta = 500
      tools: []
    }
  ];

  const res = calculateToolUsage(events, 'session');
  const toolA = res.list.find(t => t.tool === 'tool_a');
  const toolB = res.list.find(t => t.tool === 'tool_b');

  assert.equal(toolA.tokens, 250);
  assert.equal(toolB.tokens, 250);
  assert.equal(res.totalTokens, 500);
});

test('Tool attribution: pairs spanning USER_INPUT go to Your messages; checkpoint pairs excluded', () => {
  const events = [
    { step_index: 1, type: 'PLANNER_RESPONSE', context_size: 1000, tools: [{ name: 'read_file', resultLength: 50 }] },
    { step_index: 2, type: 'USER_INPUT' },
    { step_index: 3, type: 'PLANNER_RESPONSE', context_size: 1600, tools: [] }, // +600 from user message
    { step_index: 4, type: 'CHECKPOINT' },
    { step_index: 5, type: 'PLANNER_RESPONSE', context_size: 200, tools: [] } // Spanned checkpoint -> excluded
  ];

  const res = calculateToolUsage(events, 'session');
  const userMsg = res.list.find(t => t.tool === 'Your messages');
  assert.ok(userMsg);
  assert.equal(userMsg.tokens, 600);
  assert.equal(res.totalTokens, 600);
});
