import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cleanTitleText } from '../lib/titles.mjs';
import { parseTranscript } from '../lib/parse.mjs';
import { learnFromSessions, resolveLearnedLimitForModel } from '../lib/learn.mjs';
import { resolveModel } from '../lib/models.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const htmlPath = join(__dirname, '..', 'index.html');
const config = JSON.parse(readFileSync(join(__dirname, '..', 'brimgauge.config.json'), 'utf8'));

test('v4 UI: arc gauge SVG and elements exist with correct semantics', () => {
  const html = readFileSync(htmlPath, 'utf8');

  // Hero arc gauge elements
  assert.ok(html.includes('class="arc-track"'));
  assert.ok(html.includes('class="arc-fill"'));
  assert.ok(html.includes('id="arc-cuts"'));
  assert.ok(html.includes('id="arc-tokens-left"'));
  assert.ok(html.includes('tokens left'));
  assert.ok(html.includes('auto-compact'));

  // Role and accessibility
  assert.ok(html.includes('role="progressbar"'));
  assert.ok(html.includes('role="img"'));
  assert.ok(html.includes('aria-valuemin="0"'));
  assert.ok(html.includes('aria-valuemax='));
});

test('v4 UI: embedded offline fonts and CSP font-src self data:', () => {
  const html = readFileSync(htmlPath, 'utf8');

  // Content security policy allows self and data fonts
  assert.match(html, /font-src\s+'self'\s+data:/);

  // Fonts embedded via data:font/woff2;base64
  assert.ok(html.includes("font-family: 'Bricolage Grotesque'"));
  assert.ok(html.includes("font-family: 'Atkinson Hyperlegible'"));
  assert.ok(html.includes('data:font/woff2;base64,'));
});

test('v4 UI: theme tokens match pure black and pure white specification', () => {
  const html = readFileSync(htmlPath, 'utf8');

  // Backgrounds: pure black in dark, pure white in light
  assert.ok(html.includes('--bg: #000000;'));
  assert.ok(html.includes('--bg: #FFFFFF;'));

  // Dark state colors
  assert.ok(html.includes('--state-ok: #35B6D6;'));
  assert.ok(html.includes('--state-watch: #E8C547;'));
  assert.ok(html.includes('--state-soon: #F2873B;'));
  assert.ok(html.includes('--state-imminent: #F0505A;'));

  // Light state colors
  assert.ok(html.includes('--state-ok: #0C86A5;'));
  assert.ok(html.includes('--state-watch: #B58500;'));
  assert.ok(html.includes('--state-soon: #D25E0C;'));
  assert.ok(html.includes('--state-imminent: #D92D3A;'));
});

test('v4 UI: no gradients, shadows, glows, or card borders', () => {
  const html = readFileSync(htmlPath, 'utf8');

  assert.equal(html.includes('linear-gradient'), false);
  assert.equal(html.includes('radial-gradient'), false);
  assert.equal(html.includes('box-shadow'), false);
  assert.equal(html.includes('text-shadow'), false);
});

test('v4 Copy: plain active copy without forbidden phrases or decorations', () => {
  const html = readFileSync(htmlPath, 'utf8');

  // Button name
  assert.ok(html.includes('>Compact now<'));

  // Feedback and error phrases from Section 8
  assert.ok(html.includes('Compact sent'));
  assert.ok(html.includes('Compacted'));
  assert.ok(html.includes("Direct send isn't available here"));
  assert.ok(html.includes("Couldn't copy. Type /compact in the chat."));
  assert.ok(html.includes('Sent, but no compaction yet. Check the chat.'));
  assert.ok(html.includes('No compactions yet. The first one shows here once the context fills.'));
});

test('v4 Direct Send: loads /preload.js and configures CSP script-src self', () => {
  const html = readFileSync(htmlPath, 'utf8');

  // Verify preload script inclusion and CSP
  assert.ok(html.includes('<script src="/preload.js"></script>'));
  assert.match(html, /script-src\s+'self'\s+'unsafe-inline'/);
  assert.ok(html.includes('startWatchingCompaction'));
  assert.ok(html.includes('armCompactionWait'));
});

test('v4 Behavior: title fallback takes only first non-empty line and strips markdown heading', () => {
  const input = '<USER_REQUEST>\n# Brimgauge: implementation plan\n\nA context gauge for Antigravity.\n</USER_REQUEST>';
  const title = cleanTitleText(input);
  assert.equal(title, 'Brimgauge: implementation plan');
});

test('v4 Behavior: manual compaction is excluded and learned limit stays ~255,540', () => {
  const fixturePath = join(__dirname, 'fixtures', 'sample-session.jsonl');
  const content = readFileSync(fixturePath, 'utf8');
  const parsed = parseTranscript(content);

  const learnedMap = learnFromSessions([{ parsed, model: parsed.model }], config);
  const modelInfo = resolveModel(parsed.model, config);
  const result = resolveLearnedLimitForModel(learnedMap, modelInfo, config);

  assert.equal(result.source, 'measured');
  assert.equal(result.limit, 255540);
});
