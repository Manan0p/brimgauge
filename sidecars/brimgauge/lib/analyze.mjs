import { buildToolBreakdown } from './tools.mjs';
import { buildTurnsAnalysis } from './turns.mjs';
import { buildCycleRhythm } from './cycles.mjs';
import { calculateProjection } from './projection.mjs';

export function calculatePercentile(sortedArr, p) {
  if (!sortedArr.length) return 0;
  if (sortedArr.length === 1) return sortedArr[0];
  const index = (p / 100) * (sortedArr.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  return Math.round(sortedArr[lower] * (1 - weight) + sortedArr[upper] * weight);
}

export function downsampleSeries(points, maxPoints = 300) {
  if (!points || points.length <= maxPoints) {
    return points || [];
  }
  const result = [points[0]];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let i = 1; i < maxPoints - 1; i++) {
    const idx = Math.round(i * step);
    result.push(points[idx]);
  }
  result.push(points[points.length - 1]);
  return result;
}

export function analyzeTranscript(parsed, options = {}) {
  const config = options.config || {};
  const states = config.states || { ok: 0.6, watch: 0.8, soon: 0.92 };
  const recentTurnsLimit = config.recentTurns || 8;

  const events = parsed.events || [];
  const responses = parsed.responses || [];
  const checkpoints = parsed.checkpoints || [];

  const rawModel = options.model?.rawModel || parsed.model || null;
  const modelWindow = options.model?.window ?? (config.defaultWindow ?? 1048576);

  // Compaction limit & source
  let compactionLimit = options.compactionLimit !== undefined
    ? options.compactionLimit
    : (options.model?.compactAt !== undefined ? options.model.compactAt : (config.defaultCompactAt ?? 255500));

  const limitSource = options.limitSource || 'default';
  const limitCompactionsCount = options.limitCompactionsCount || 0;

  // Segments: split by checkpoints
  let lastCheckpointIdx = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === 'CHECKPOINT') {
      lastCheckpointIdx = i;
      break;
    }
  }

  const currentSegmentStartIndex = lastCheckpointIdx >= 0 ? lastCheckpointIdx + 1 : 0;
  const currentSegmentEvents = events.slice(currentSegmentStartIndex);
  const currentSegmentResponses = currentSegmentEvents.filter(e => e.type === 'PLANNER_RESPONSE');

  // Context used: latest PLANNER_RESPONSE in current segment with input + cache > 0
  let latestResponse = null;
  for (let i = currentSegmentResponses.length - 1; i >= 0; i--) {
    const r = currentSegmentResponses[i];
    if ((r.input_tokens + r.cache_read_tokens) > 0) {
      latestResponse = r;
      break;
    }
  }

  const contextUsed = latestResponse ? latestResponse.context_size : 0;

  // Headroom & Progress
  let headroom = null;
  let progress = null;

  if (compactionLimit !== null) {
    headroom = Math.max(0, compactionLimit - contextUsed);
    progress = compactionLimit > 0 ? Math.min(1.0, contextUsed / compactionLimit) : 0;
  } else if (modelWindow) {
    progress = Math.min(1.0, contextUsed / modelWindow);
  }

  // Status computation
  let statusKey = 'ok';
  let statusLabel = 'Plenty of room';
  let statusNote = null;

  if (!latestResponse && responses.length === 0) {
    statusKey = 'waiting';
    statusLabel = 'Waiting for first model response';
  } else if (compactionLimit === null) {
    statusKey = 'unknown_limit';
    statusLabel = 'Compaction point unknown for this model';
  } else if (checkpoints.length > 0 && currentSegmentResponses.length <= 2) {
    statusKey = 'fresh';
    statusLabel = 'Just compacted';
  } else if (progress >= states.soon) {
    statusKey = 'imminent';
    statusLabel = 'Compaction imminent';
    statusNote = 'A single long agent run can cross the limit and compact mid-task.';
  } else if (progress >= states.watch) {
    statusKey = 'soon';
    statusLabel = 'Compact soon';
  } else if (progress >= states.ok) {
    statusKey = 'watch';
    statusLabel = 'Filling up';
  } else {
    statusKey = 'ok';
    statusLabel = 'Plenty of room';
  }

  // Compaction history
  const history = [];
  const manualBelowFraction = config.learning?.manualBelowFraction ?? 0.9;
  const defaultThreshold = config.defaultCompactAt ?? 255500;

  for (let c = 0; c < checkpoints.length; c++) {
    const cp = checkpoints[c];
    const cpIndexInEvents = events.indexOf(cp);

    // Find last PLANNER_RESPONSE before checkpoint
    let lastBefore = null;
    for (let i = cpIndexInEvents - 1; i >= 0; i--) {
      if (events[i].type === 'PLANNER_RESPONSE') {
        lastBefore = events[i];
        break;
      }
    }

    // Find first PLANNER_RESPONSE after checkpoint
    let firstAfter = null;
    for (let i = cpIndexInEvents + 1; i < events.length; i++) {
      if (events[i].type === 'PLANNER_RESPONSE') {
        firstAfter = events[i];
        break;
      }
    }

    const beforeTokens = lastBefore ? lastBefore.context_size : 0;
    const afterTokens = firstAfter ? firstAfter.context_size : 0;
    const freed = Math.max(0, beforeTokens - afterTokens);

    let hasManualPrompt = false;
    for (let i = cpIndexInEvents - 1; i >= 0; i--) {
      if (events[i].type === 'CHECKPOINT') break;
      if (events[i].type === 'USER_INPUT' && events[i].isManualCompact) {
        hasManualPrompt = true;
        break;
      }
    }
    const isManual = hasManualPrompt || (beforeTokens > 0 && beforeTokens < (defaultThreshold * manualBelowFraction));

    history.push({
      step: cp.step_index,
      time: cp.created_at,
      before: beforeTokens,
      after: afterTokens,
      freed,
      type: isManual ? 'manual' : 'auto'
    });
  }

  // Turns and current-turn growth (lib/turns.mjs)
  const { turns, turnStats } = buildTurnsAnalysis(events, headroom, recentTurnsLimit);

  // Backward compatible currentTurnGrowth
  const currentTurnObj = turns.find(t => t.inProgress);
  const currentTurnGrowth = currentTurnObj && currentTurnObj.hasBaseline ? currentTurnObj.growth : null;

  // Backward compatible pace summary
  let pace = null;
  if (turnStats && headroom !== null && headroom > 0 && turnStats.median > 0) {
    const turnsLeftLow = Math.max(1, Math.floor(headroom / turnStats.p75));
    const turnsLeftHigh = Math.max(turnsLeftLow, Math.floor(headroom / turnStats.p25));
    const turnsLeftMedian = Math.max(1, Math.floor(headroom / turnStats.median));

    const pluralWord = turnsLeftMedian === 1 ? 'turn' : 'turns';
    const turnsLeftText = turnsLeftLow === turnsLeftHigh
      ? `About ${turnsLeftMedian} more ${pluralWord} at your current pace.`
      : `Roughly ${turnsLeftLow} to ${turnsLeftHigh} more turns at your current pace.`;

    pace = {
      medianGrowth: turnStats.median,
      lowGrowth: turnStats.p25,
      highGrowth: turnStats.p75,
      turnsLeftMedian,
      turnsLeftLow,
      turnsLeftHigh,
      turnsLeftText,
      sampleCount: turnStats.completedCount
    };
  }

  // Tool Usage (Section 3.1)
  const toolUsage = buildToolBreakdown(events);

  // Cycle Rhythm and Cache (Section 3.5 & 3.6)
  const { cycles, cache } = buildCycleRhythm(parsed, config);

  // Projection (Section 3.3)
  const projection = calculateProjection(currentSegmentResponses, headroom, config);

  // Downsampled series with step, time, context, delta, tool, cycle
  // Assign cycle number to each response
  let activeCycle = 1;
  const fullSeries = [];

  for (let i = 0; i < responses.length; i++) {
    const r = responses[i];
    // Check if checkpoint occurred before this response
    if (i > 0) {
      const idxPrev = events.indexOf(responses[i - 1]);
      const idxCur = events.indexOf(r);
      if (events.slice(idxPrev + 1, idxCur).some(e => e.type === 'CHECKPOINT')) {
        activeCycle++;
      }
    }

    const prevResp = i > 0 ? responses[i - 1] : null;
    const delta = prevResp ? Math.max(0, r.context_size - prevResp.context_size) : 0;

    let primaryTool = null;
    if (prevResp) {
      const idxPrev = events.indexOf(prevResp);
      const idxCur = events.indexOf(r);
      const inBetween = events.slice(idxPrev + 1, idxCur);
      if (inBetween.some(e => e.type === 'USER_INPUT')) {
        primaryTool = 'Your messages';
      } else if (prevResp.tools && prevResp.tools.length > 0) {
        primaryTool = prevResp.tools[0].name;
      }
    }

    fullSeries.push({
      step: r.step_index,
      time: r.created_at,
      context: r.context_size,
      delta,
      tool: primaryTool,
      cycle: activeCycle
    });
  }

  const series = downsampleSeries(fullSeries, 300);

  // Warnings
  const warnings = [];
  if (options.model?.warning) {
    warnings.push(options.model.warning);
  }
  if (options.warning) {
    warnings.push(options.warning);
  }

  return {
    rawModel,
    window: modelWindow,
    compactionLimit,
    limitSource,
    limitCompactionsCount,
    contextUsed,
    headroom,
    progress,
    statusKey,
    statusLabel,
    statusNote,
    pace,
    currentTurnGrowth,
    turns,
    turnStats,
    toolUsage,
    cycles,
    cache,
    projection,
    history: history.reverse(), // Newest first
    series,
    checkpointSteps: checkpoints.map(c => c.step_index),
    warnings
  };
}
