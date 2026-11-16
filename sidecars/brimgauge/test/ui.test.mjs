import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('UI: index.html has no external scripts, fonts or stylesheets', () => {
  const htmlPath = join(__dirname, '..', 'index.html');
  const html = readFileSync(htmlPath, 'utf8');

  // Verify no external script tags
  assert.equal(/<script\s+[^>]*src=["']https?:\/\//i.test(html), false);
  // Verify no external link tags for css/fonts
  assert.equal(/<link\s+[^>]*href=["']https?:\/\//i.test(html), false);
  // Verify progressbar accessibility attributes
  assert.ok(html.includes('role="progressbar"'));
  assert.ok(html.includes('aria-valuemin="0"'));
  assert.ok(html.includes('aria-valuemax='));
  // Verify prefers-reduced-motion
  assert.ok(html.includes('prefers-reduced-motion'));
  // Verify tabular-nums
  assert.ok(html.includes('tabular-nums'));
  // Verify anti-slop: no forbidden words in the UI copy
  assert.equal(/\bforecast\b/i.test(html.replace(/id="[^"]*"/g, '')), false);
  assert.equal(/\bresidual\b/i.test(html), false);
  assert.equal(/\bMAPE\b/i.test(html), false);
  assert.equal(/\btelemetry\b/i.test(html), false);
});
