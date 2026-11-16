import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanTitleText, formatRelativeTime, disambiguateSessionTitles } from '../lib/titles.mjs';

test('cleanTitleText strips XML/HTML tags, takes first non-empty line and strips heading', () => {
  const raw = '<USER_REQUEST>\n  # Brimgauge: implementation plan  \n\n  A context gauge for Antigravity.  \n</USER_REQUEST>';
  const title = cleanTitleText(raw);
  assert.equal(title, 'Brimgauge: implementation plan');
});

test('cleanTitleText takes only first non-empty line without joining next line', () => {
  const raw = '<USER_REQUEST>\n  Rebuild the visual design  \n  and experience of the portfolio.  \n</USER_REQUEST>';
  const title = cleanTitleText(raw);
  assert.equal(title, 'Rebuild the visual design');
});

test('cleanTitleText skips trivial words', () => {
  assert.equal(cleanTitleText('hi'), null);
  assert.equal(cleanTitleText('hello'), null);
  assert.equal(cleanTitleText('continue'), null);
  assert.equal(cleanTitleText('short'), null); // < 15 chars
});

test('cleanTitleText truncates at 48 characters with an ellipsis', () => {
  const longSentence = 'This is a very long sentence that will definitely exceed forty eight characters in length and keep going.';
  const title = cleanTitleText(longSentence, 48);
  assert.ok(title.length <= 49); // 48 chars + ellipsis
  assert.ok(title.endsWith('…'));
});

test('disambiguateSessionTitles makes duplicate titles distinct using relative time', () => {
  const sessions = [
    { id: 'sess-1', title: 'Fix bug', relativeTime: '2h ago' },
    { id: 'sess-2', title: 'Fix bug', relativeTime: '5m ago' },
    { id: 'sess-3', title: 'New feature', relativeTime: '1d ago' }
  ];

  const result = disambiguateSessionTitles(sessions);
  assert.equal(result[0].displayTitle, 'Fix bug · 2h ago');
  assert.equal(result[1].displayTitle, 'Fix bug · 5m ago');
  assert.equal(result[2].displayTitle, 'New feature'); // unique, no relative time added
});

test('formatRelativeTime formats durations correctly', () => {
  const now = 1000000000000;
  assert.equal(formatRelativeTime(now - 30000, now), 'just now');
  assert.equal(formatRelativeTime(now - 300000, now), '5m ago');
  assert.equal(formatRelativeTime(now - 7200000, now), '2h ago');
  assert.equal(formatRelativeTime(now - 172800000, now), '2d ago');
});
