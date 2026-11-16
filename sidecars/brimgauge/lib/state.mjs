import { existsSync, statSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { resolveSafeBrainPath, redactHomePath } from './paths.mjs';
import { parseTranscript } from './parse.mjs';
import { resolveModel } from './models.mjs';
import { analyzeTranscript } from './analyze.mjs';
import { learnFromBrainDirectory, resolveLearnedLimitForModel } from './learn.mjs';
import { readFirstLineFromTranscript, extractTitleFromFirstLine } from './titles.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MAX_TRANSCRIPT_BYTES = 50 * 1024 * 1024; // 50MB

function loadDefaultConfig() {
  const localCfg = join(__dirname, 'brimgauge.config.json');
  const parentCfg = join(__dirname, '..', 'brimgauge.config.json');
  const cfgPath = existsSync(localCfg) ? localCfg : parentCfg;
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

export function emptyState(conversationId = null, error = null, extra = {}) {
  const shortId = conversationId ? conversationId.slice(0, 8) : 'Unknown';
  return {
    conversationId: conversationId || null,
    chatTitle: shortId,
    titleSource: 'id',
    model: {
      raw: null,
      normalized: 'Unknown'
    },
    window: 1048576,
    compactionLimit: 255500,
    limitSource: 'default',
    limitCompactionsCount: 0,
    contextUsed: 0,
    headroom: null,
    progress: null,
    statusKey: error ? 'error' : 'waiting',
    statusLabel: error || 'Waiting for first model response',
    statusNote: null,
    pace: null,
    currentTurnGrowth: null,
    turns: [],
    turnStats: null,
    toolUsage: { cycle: [], session: [], biggestJumps: [] },
    cycles: { number: 1, sinceLastCompactionMs: 0, avgActiveMs: null, avgTurns: null, floors: null, floorTrend: null },
    cache: { latest: null, cycleAvg: null, isFreshCompaction: false },
    projection: null,
    compact: {
      canSend: true,
      template: "/compact Preserve: (1) the current task and next steps, (2) key decisions and why, (3) files created or changed, (4) open errors and failing tests, (5) constraints I stated. Drop: exploratory reads, resolved errors, verbose tool output."
    },
    series: [],
    checkpointSteps: [],
    history: [],
    warnings: [],
    error: error || null,
    ...extra
  };
}

export function buildSessionState(conversationId, options = {}) {
  const config = options.config || loadDefaultConfig();
  const brainBase = options.brainBase || config.brainDir || join(homedir(), '.gemini', 'antigravity', 'brain');
  const fileCache = options.fileCache || null;
  const ttlCache = options.ttlCache || null;

  const rawConvId = conversationId ? String(conversationId).trim() : '';
  if (!rawConvId) {
    return emptyState(null, 'No conversation selected');
  }

  const brainPath = resolveSafeBrainPath(brainBase, rawConvId);
  if (!brainPath) {
    return emptyState(rawConvId, 'Invalid conversation ID format');
  }

  // Resolve chat title
  let chatTitle = rawConvId.slice(0, 8);
  let titleSource = 'id';

  let parsed = options.parsed || null;
  let activePath = null;

  if (!parsed) {
    const logFull = join(brainPath, '.system_generated', 'logs', 'transcript_full.jsonl');
    const logNorm = join(brainPath, '.system_generated', 'logs', 'transcript.jsonl');

    if (existsSync(logFull)) {
      activePath = logFull;
    } else if (existsSync(logNorm)) {
      activePath = logNorm;
    }

    if (!activePath) {
      return emptyState(rawConvId, 'No transcript found for this session', {
        brainPath: redactHomePath(brainPath)
      });
    }

    try {
      const st = statSync(activePath);
      if (st.size > MAX_TRANSCRIPT_BYTES) {
        return emptyState(rawConvId, 'Transcript file exceeds 50MB safety limit', {
          brainPath: redactHomePath(brainPath)
        });
      }

      if (fileCache) {
        parsed = fileCache.get(activePath);
      }

      if (!parsed) {
        const text = readFileSync(activePath, 'utf8');
        parsed = parseTranscript(text);
        if (fileCache) {
          fileCache.set(activePath, st, parsed);
        }
      }
    } catch {
      return emptyState(rawConvId, 'Failed reading conversation transcript', {
        brainPath: redactHomePath(brainPath)
      });
    }
  }

  // Extract title from first line if available
  if (activePath) {
    const firstLine = readFirstLineFromTranscript(activePath, 256 * 1024);
    const extracted = extractTitleFromFirstLine(firstLine, config.titleMaxChars || 48);
    if (extracted) {
      chatTitle = extracted;
      titleSource = 'first message';
    }
  } else if (options.chatTitle) {
    chatTitle = options.chatTitle;
    titleSource = options.titleSource || 'first message';
  }

  // Model resolution
  const modelInfo = resolveModel(parsed.model, config);

  // Learning limit
  let limitInfo = {
    limit: modelInfo.compactAt !== undefined ? modelInfo.compactAt : (config.defaultCompactAt ?? 255500),
    source: 'default',
    compactionsCount: 0,
    warning: null
  };

  if (config.learning?.enabled !== false && modelInfo.compactAt !== null) {
    let learnedMap = options.learnedMap || null;
    if (!learnedMap && brainBase) {
      learnedMap = learnFromBrainDirectory(brainBase, config, fileCache, ttlCache);
    }
    if (learnedMap) {
      limitInfo = resolveLearnedLimitForModel(learnedMap, modelInfo, config);
    }
  }

  // Perform core analysis
  const analysis = analyzeTranscript(parsed, {
    config,
    model: modelInfo,
    compactionLimit: limitInfo.limit,
    limitSource: limitInfo.source,
    limitCompactionsCount: limitInfo.compactionsCount,
    warning: limitInfo.warning
  });

  return {
    conversationId: rawConvId,
    chatTitle,
    titleSource,
    model: {
      raw: modelInfo.rawModel,
      normalized: modelInfo.normalizedModel
    },
    window: analysis.window,
    compactionLimit: analysis.compactionLimit,
    limitSource: analysis.limitSource,
    limitCompactionsCount: analysis.limitCompactionsCount,
    contextUsed: analysis.contextUsed,
    headroom: analysis.headroom,
    progress: analysis.progress,
    statusKey: analysis.statusKey,
    statusLabel: analysis.statusLabel,
    statusNote: analysis.statusNote,
    pace: analysis.pace,
    currentTurnGrowth: analysis.currentTurnGrowth,
    turns: analysis.turns,
    turnStats: analysis.turnStats,
    toolUsage: analysis.toolUsage,
    cycles: analysis.cycles,
    cache: analysis.cache,
    projection: analysis.projection,
    compact: {
      canSend: true,
      template: config.compactTemplate || "/compact Preserve: (1) the current task and next steps, (2) key decisions and why, (3) files created or changed, (4) open errors and failing tests, (5) constraints I stated. Drop: exploratory reads, resolved errors, verbose tool output."
    },
    series: analysis.series,
    checkpointSteps: analysis.checkpointSteps,
    history: analysis.history,
    warnings: analysis.warnings,
    error: null
  };
}
