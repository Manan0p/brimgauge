import { openSync, readSync, closeSync } from 'node:fs';

const TRIVIAL_WORDS = new Set(['hi', 'hello', 'hey', 'continue', 'next', 'ok', 'yes', 'no', 'test']);

export function cleanTitleText(raw, maxLen = 48) {
  if (!raw || typeof raw !== 'string') return null;

  let text = raw;

  // Match inside <USER_REQUEST> tags if present
  const reqMatch = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (reqMatch) text = reqMatch[1];

  // Split by real or literal newline to inspect line by line
  const lines = text.split(/(?:\r?\n|\\n)/);
  let targetLine = null;

  for (const l of lines) {
    // Strip all XML / HTML tags
    let cleanL = l.replace(/<[^>]+>/g, ' ');

    // Strip leading markdown headers and bullets (#, ##, -, *, >)
    cleanL = cleanL.replace(/^[\s#*->]+/, '');

    // Collapse whitespace
    cleanL = cleanL.replace(/\s+/g, ' ').trim();

    if (!cleanL) continue;

    // If trivial, skip to find next line
    if (cleanL.length < 15 || TRIVIAL_WORDS.has(cleanL.toLowerCase())) {
      continue;
    }

    targetLine = cleanL;
    break;
  }

  if (!targetLine) return null;

  // Take first sentence (ends with . ! ? followed by whitespace or end) or first line
  const sentMatch = targetLine.match(/^(.+?[.!?])(?:\s|$)/);
  let sentence = sentMatch ? sentMatch[1] : targetLine;

  if (sentence.length > maxLen) {
    sentence = sentence.slice(0, maxLen).trim() + '…';
  }

  return sentence;
}

export function extractTitleFromFirstLine(firstLine, maxLen = 48) {
  if (!firstLine || typeof firstLine !== 'string') return null;
  try {
    const obj = JSON.parse(firstLine);
    if (obj && typeof obj.content === 'string') {
      return cleanTitleText(obj.content, maxLen);
    }
  } catch {
    // If not JSON, try cleaning raw text directly
    return cleanTitleText(firstLine, maxLen);
  }
  return null;
}

export function readFirstLineFromTranscript(filePath, maxBytes = 256 * 1024) {
  try {
    const fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0);
    closeSync(fd);
    const chunk = buf.toString('utf8', 0, bytesRead);
    return chunk.split('\n')[0] || '';
  } catch {
    return null;
  }
}

export function formatRelativeTime(mtimeMs, now = Date.now()) {
  if (!mtimeMs) return '';
  const diffMs = Math.max(0, now - mtimeMs);
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHours = Math.floor(diffMin / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  return `${diffDays}d ago`;
}

export function disambiguateSessionTitles(sessions) {
  if (!Array.isArray(sessions)) return [];
  const counts = new Map();
  for (const s of sessions) {
    const t = s.title || s.id;
    counts.set(t, (counts.get(t) || 0) + 1);
  }

  return sessions.map(s => {
    const t = s.title || s.id;
    if (counts.get(t) > 1 && s.relativeTime) {
      return {
        ...s,
        displayTitle: `${t} · ${s.relativeTime}`
      };
    }
    return {
      ...s,
      displayTitle: t
    };
  });
}
