import { SidecarApp, Response } from 'sidecar_sdk';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

import { SAFE_CONV_ID_RE, resolveSafeBrainPath, redactHomePath } from './lib/paths.mjs';
import { createFileCache, createTtlCache } from './lib/cache.mjs';
import { buildSessionState } from './lib/state.mjs';
import { readFirstLineFromTranscript, extractTitleFromFirstLine, formatRelativeTime, disambiguateSessionTitles } from './lib/titles.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = new SidecarApp();

const fileCache = createFileCache(20);
const ttlCache = createTtlCache(30000, 20);

function loadConfig() {
  const cfgPath = join(__dirname, 'brimgauge.config.json');
  if (existsSync(cfgPath)) {
    try {
      return JSON.parse(readFileSync(cfgPath, 'utf8'));
    } catch {}
  }
  return {
    models: [
      { match: 'gemini 3.8', window: 1048576, compactAt: 255500 },
      { match: 'gemini 3', window: 1048576, compactAt: 255500 },
      { match: 'gemini 2.5', window: 1048576, compactAt: 255500 },
      { match: 'sonnet 5.5', window: 1000000, compactAt: 255500 },
      { match: 'opus 5.5', window: 1000000, compactAt: 255500 },
      { match: 'sonnet 4.6', window: 1000000, compactAt: 255500 },
      { match: 'opus 4.6', window: 1000000, compactAt: 255500 },
      { match: 'gpt-oss', window: 128000, compactAt: null },
      { match: 'gpt oss', window: 128000, compactAt: null }
    ],
    defaultWindow: 1048576,
    defaultCompactAt: 255500,
    states: { ok: 0.6, watch: 0.8, soon: 0.92 },
    learning: { enabled: true, maxSessions: 10, manualBelowFraction: 0.9, clampFraction: 0.1 },
    paceTurns: 5,
    recentTurns: 8,
    activeGapMinutes: 10,
    projectionWindowMinutes: 15,
    titleMaxChars: 48,
    compactTemplate: "/compact Preserve: (1) the current task and next steps, (2) key decisions and why, (3) files created or changed, (4) open errors and failing tests, (5) constraints I stated. Drop: exploratory reads, resolved errors, verbose tool output.",
    brainDir: null,
    pollSeconds: 3
  };
}

app.page('/', () => {
  const htmlPath = join(__dirname, 'index.html');
  const html = existsSync(htmlPath) ? readFileSync(htmlPath, 'utf8') : '<h1>Brimgauge</h1>';
  return new Response(html, {
    contentType: 'text/html; charset=utf-8',
    headers: {
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self' http: ws:;",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    }
  });
});

function getRecentSessions(config = loadConfig()) {
  const brainBase = config.brainDir || join(homedir(), '.gemini', 'antigravity', 'brain');
  if (!existsSync(brainBase)) return [];

  const cacheKey = `recent_sessions:${brainBase}`;
  const cached = ttlCache.get(cacheKey);
  if (cached) return cached;

  const recents = [];
  try {
    const entries = readdirSync(brainBase, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory() || !SAFE_CONV_ID_RE.test(ent.name)) continue;
      const bPath = resolveSafeBrainPath(brainBase, ent.name);
      if (!bPath) continue;

      const logFull = join(bPath, '.system_generated', 'logs', 'transcript_full.jsonl');
      const logNorm = join(bPath, '.system_generated', 'logs', 'transcript.jsonl');
      let activePath = null;
      let mtimeMs = 0;

      if (existsSync(logFull)) {
        try {
          const st = statSync(logFull);
          mtimeMs = st.mtimeMs;
          activePath = logFull;
        } catch {}
      } else if (existsSync(logNorm)) {
        try {
          const st = statSync(logNorm);
          mtimeMs = st.mtimeMs;
          activePath = logNorm;
        } catch {}
      }

      if (activePath && mtimeMs > 0) {
        let title = ent.name.slice(0, 8);
        let titleSource = 'id';

        const firstLine = readFirstLineFromTranscript(activePath, 256 * 1024);
        const extracted = extractTitleFromFirstLine(firstLine, config.titleMaxChars || 48);
        if (extracted) {
          title = extracted;
          titleSource = 'first message';
        }

        recents.push({
          id: ent.name,
          mtimeMs,
          title,
          titleSource,
          relativeTime: formatRelativeTime(mtimeMs),
          brainPath: redactHomePath(bPath)
        });
      }
    }
  } catch {}

  recents.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const topRecents = disambiguateSessionTitles(recents.slice(0, 5));
  ttlCache.set(cacheKey, topRecents, 3000);
  return topRecents;
}

app.api('/api/sessions', () => {
  return getRecentSessions();
}, 'POST');

app.api('/api/sessions', () => {
  return getRecentSessions();
}, 'GET');

function handleStateRequest(data = {}) {
  const config = loadConfig();
  let rawConvId = data && data.conversationId ? String(data.conversationId).trim() : '';
  if (!rawConvId) {
    const recents = getRecentSessions(config);
    if (recents.length > 0) {
      rawConvId = recents[0].id;
    }
  }
  return buildSessionState(rawConvId, {
    config,
    fileCache,
    ttlCache
  });
}

app.api('/api/state', (data = {}) => {
  return handleStateRequest(data);
}, 'POST');

app.api('/api/state', (data = {}) => {
  return handleStateRequest(data);
}, 'GET');

app.api('/status', () => {
  return { status: 'ok', time: new Date().toISOString() };
}, 'GET');

app.run();
