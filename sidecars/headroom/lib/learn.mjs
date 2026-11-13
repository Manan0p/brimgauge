import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { SAFE_CONV_ID_RE, resolveSafeBrainPath } from './paths.mjs';
import { parseTranscript } from './parse.mjs';
import { resolveModel } from './models.mjs';

const MAX_TRANSCRIPT_BYTES = 50 * 1024 * 1024; // 50MB

export function learnFromSessions(sessions, config = {}) {
  const manualBelowFraction = config.learning?.manualBelowFraction ?? 0.9;
  const clampFraction = config.learning?.clampFraction ?? 0.1;
  const defaultCompactAt = config.defaultCompactAt ?? 255500;

  // Track stats per normalized model key
  // key -> { lowestTrigger, highestSafe, autoCount, manualCount, defaultCompactAt }
  const modelStats = new Map();

  function getStats(rawModelName) {
    const modelInfo = resolveModel(rawModelName, config);
    const key = modelInfo.normalizedModel.toLowerCase();
    if (!modelStats.has(key)) {
      modelStats.set(key, {
        key,
        rawModel: modelInfo.rawModel,
        normalizedModel: modelInfo.normalizedModel,
        defaultLimit: modelInfo.compactAt ?? defaultCompactAt,
        window: modelInfo.window,
        lowestTrigger: Infinity,
        highestSafe: 0,
        autoTriggers: [],
        autoCount: 0,
        manualCount: 0
      });
    }
    return modelStats.get(key);
  }

  for (const session of sessions) {
    const parsed = session.parsed || session;
    const events = parsed.events || [];
    if (!events.length) continue;

    // Track active model as events progress
    let currentModelStr = session.model || parsed.model || null;

    for (let i = 0; i < events.length; i++) {
      const event = events[i];

      if (event.type === 'USER_INPUT' && event.modelChange) {
        currentModelStr = event.modelChange;
      }

      if (event.type === 'CHECKPOINT') {
        const stats = getStats(currentModelStr);
        if (stats.defaultLimit === null) continue; // Unknown limit model like GPT OSS

        // Find last PLANNER_RESPONSE before checkpoint
        let lastBefore = null;
        for (let j = i - 1; j >= 0; j--) {
          if (events[j].type === 'PLANNER_RESPONSE') {
            lastBefore = events[j];
            break;
          }
        }

        // Check if a manual compact (/compact) was triggered in this segment
        let hasManualCompact = false;
        for (let j = i - 1; j >= 0; j--) {
          if (events[j].type === 'CHECKPOINT') break;
          if (events[j].type === 'USER_INPUT' && events[j].isManualCompact) {
            hasManualCompact = true;
            break;
          }
        }

        if (lastBefore) {
          const triggerSize = lastBefore.context_size;
          const manualThreshold = stats.defaultLimit * manualBelowFraction;

          if (hasManualCompact || triggerSize < manualThreshold) {
            // Manual compaction: exclude from auto trigger learning
            stats.manualCount++;
          } else {
            // Auto compaction trigger observation
            stats.autoCount++;
            stats.autoTriggers.push(triggerSize);
            if (triggerSize < stats.lowestTrigger) {
              stats.lowestTrigger = triggerSize;
            }
          }
        }
      } else if (event.type === 'PLANNER_RESPONSE') {
        const stats = getStats(currentModelStr);
        if (stats.defaultLimit === null) continue;

        const size = event.context_size;

        // Is this the last response before a checkpoint?
        let nextEvent = null;
        for (let j = i + 1; j < events.length; j++) {
          if (events[j].type === 'PLANNER_RESPONSE' || events[j].type === 'CHECKPOINT') {
            nextEvent = events[j];
            break;
          }
        }

        const isBeforeCheckpoint = nextEvent && nextEvent.type === 'CHECKPOINT';
        if (!isBeforeCheckpoint) {
          // Safe response that did NOT trigger compaction
          if (size > stats.highestSafe) {
            stats.highestSafe = size;
          }
        }
      }
    }
  }

  // Calculate final learned limits per model
  const results = new Map();

  for (const [key, stats] of modelStats.entries()) {
    const defaultLimit = stats.defaultLimit;
    if (defaultLimit === null) {
      results.set(key, {
        limit: null,
        source: 'default',
        compactionsCount: 0,
        warning: null
      });
      continue;
    }

    let learned = null;
    let source = 'default';
    let compactionsCount = stats.autoCount;
    let warning = null;

    if (stats.autoCount > 0 && stats.highestSafe > 0 && stats.highestSafe < stats.lowestTrigger) {
      learned = Math.round((stats.highestSafe + stats.lowestTrigger) / 2);
      source = 'measured';
    } else if (stats.autoTriggers && stats.autoTriggers.length >= 2) {
      // Require at least 2 trigger observations within about 1% of each other
      const sortedTriggers = [...stats.autoTriggers].sort((a, b) => a - b);
      let consistentPair = false;
      for (let t = 0; t < sortedTriggers.length - 1; t++) {
        const diff = Math.abs(sortedTriggers[t + 1] - sortedTriggers[t]);
        if (diff / sortedTriggers[t] <= 0.01) {
          consistentPair = true;
          break;
        }
      }
      if (consistentPair) {
        learned = Math.round(stats.lowestTrigger * 0.995);
        source = 'measured (approximate)';
      } else {
        learned = defaultLimit;
        source = 'default';
        compactionsCount = 0;
      }
    } else {
      learned = defaultLimit;
      source = 'default';
      compactionsCount = 0;
    }

    // Never accept a learned limit below any context size observed without a compaction
    if (stats.highestSafe > 0 && learned !== null && learned < stats.highestSafe) {
      learned = stats.highestSafe;
    }

    // Sanity clamp: ±clampFraction of defaultLimit
    if (source !== 'default' && learned !== null) {
      const minAllowed = defaultLimit * (1 - clampFraction);
      const maxAllowed = defaultLimit * (1 + clampFraction);
      if (learned < minAllowed || learned > maxAllowed) {
        warning = `Learned compaction limit (${learned}) was outside ±${clampFraction * 100}% sanity clamp; using default (${defaultLimit}).`;
        learned = defaultLimit;
        source = 'default';
        compactionsCount = 0;
      }
    }

    results.set(key, {
      limit: learned,
      source,
      compactionsCount,
      warning
    });
  }

  return results;
}

export function learnFromBrainDirectory(brainBase, config = {}, fileCache = null, ttlCache = null) {
  if (!brainBase || !existsSync(brainBase)) {
    return new Map();
  }

  const cacheKey = `learned_limits:${brainBase}`;
  if (ttlCache) {
    const cached = ttlCache.get(cacheKey);
    if (cached) return cached;
  }

  const maxSessions = config.learning?.maxSessions ?? 10;
  const sessions = [];

  try {
    const entries = readdirSync(brainBase, { withFileTypes: true });
    const dirEntries = [];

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
          if (st.size <= MAX_TRANSCRIPT_BYTES) {
            activePath = logFull;
            mtimeMs = st.mtimeMs;
          }
        } catch {}
      } else if (existsSync(logNorm)) {
        try {
          const st = statSync(logNorm);
          if (st.size <= MAX_TRANSCRIPT_BYTES) {
            activePath = logNorm;
            mtimeMs = st.mtimeMs;
          }
        } catch {}
      }

      if (activePath && mtimeMs > 0) {
        dirEntries.push({ activePath, mtimeMs });
      }
    }

    dirEntries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const topEntries = dirEntries.slice(0, maxSessions);

    for (const item of topEntries) {
      let parsed = fileCache ? fileCache.get(item.activePath) : null;
      if (!parsed) {
        try {
          const content = readFileSync(item.activePath, 'utf8');
          parsed = parseTranscript(content);
          if (fileCache) {
            const st = statSync(item.activePath);
            fileCache.set(item.activePath, st, parsed);
          }
        } catch {}
      }
      if (parsed) {
        sessions.push({ parsed, model: parsed.model });
      }
    }
  } catch {}

  const learnedMap = learnFromSessions(sessions, config);

  if (ttlCache) {
    // Cache for 60 seconds
    ttlCache.set(cacheKey, learnedMap, 60000);
  }

  return learnedMap;
}

export function resolveLearnedLimitForModel(learnedMap, modelInfo, config = {}) {
  const defaultCompactAt = config.defaultCompactAt ?? 255500;
  const defaultLimit = modelInfo.compactAt !== undefined ? modelInfo.compactAt : defaultCompactAt;

  if (defaultLimit === null) {
    return {
      limit: null,
      source: 'default',
      compactionsCount: 0,
      warning: null
    };
  }

  const key = modelInfo.normalizedModel ? modelInfo.normalizedModel.toLowerCase() : '';
  if (learnedMap && learnedMap.has(key)) {
    return learnedMap.get(key);
  }

  return {
    limit: defaultLimit,
    source: 'default',
    compactionsCount: 0,
    warning: null
  };
}
