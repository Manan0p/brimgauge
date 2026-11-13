export function calculateActiveDurationMs(responses, maxGapMs = 10 * 60 * 1000) {
  if (!Array.isArray(responses) || responses.length < 2) return 0;

  let activeMs = 0;
  for (let i = 0; i < responses.length - 1; i++) {
    const tA = new Date(responses[i].created_at).getTime();
    const tB = new Date(responses[i + 1].created_at).getTime();
    const diff = tB - tA;
    if (diff > 0 && diff <= maxGapMs) {
      activeMs += diff;
    }
  }
  return activeMs;
}

export function buildCycleRhythm(parsed, config = {}, now = Date.now()) {
  const checkpoints = parsed.checkpoints || [];
  const events = parsed.events || [];
  const responses = parsed.responses || [];
  const activeGapMinutes = config.activeGapMinutes || 10;
  const maxGapMs = activeGapMinutes * 60 * 1000;

  const currentCycleNumber = checkpoints.length + 1;

  // Time since last compaction
  let sinceLastCompactionMs = 0;
  if (checkpoints.length > 0) {
    const lastCp = checkpoints[checkpoints.length - 1];
    const cpTime = new Date(lastCp.created_at).getTime();
    sinceLastCompactionMs = Math.max(0, now - cpTime);
  } else if (events.length > 0 && events[0].created_at) {
    const startTime = new Date(events[0].created_at).getTime();
    sinceLastCompactionMs = Math.max(0, now - startTime);
  }

  // Floors: context size of the first response right after each compaction
  const floorValues = [];
  for (const cp of checkpoints) {
    const cpIdx = events.findIndex(e => e.type === 'CHECKPOINT' && e.step_index === cp.step_index);
    if (cpIdx < 0) continue;
    let firstAfter = null;
    for (let i = cpIdx + 1; i < events.length; i++) {
      if (events[i].type === 'PLANNER_RESPONSE') {
        firstAfter = events[i];
        break;
      }
    }
    if (firstAfter) {
      floorValues.push(firstAfter.context_size);
    }
  }

  let floors = null;
  let floorTrend = null;
  if (floorValues.length > 0) {
    const min = Math.min(...floorValues);
    const max = Math.max(...floorValues);
    const first = floorValues[0];
    const latest = floorValues[floorValues.length - 1];
    if (latest > first * 1.20) {
      floorTrend = 'Summaries are growing';
    }
    floors = { min, max, first, latest, values: floorValues };
  }

  // Completed cycle metrics (requires at least 2 completed cycles)
  let avgActiveMs = null;
  let avgTurns = null;

  if (checkpoints.length >= 2) {
    // Split events by checkpoints into completed cycle segments
    const cycleSegments = [];
    let segStart = 0;
    for (let c = 0; c < checkpoints.length; c++) {
      const cpIdx = events.indexOf(checkpoints[c]);
      cycleSegments.push(events.slice(segStart, cpIdx));
      segStart = cpIdx + 1;
    }

    const activeTimes = [];
    const turnCounts = [];

    for (const seg of cycleSegments) {
      const segResponses = seg.filter(e => e.type === 'PLANNER_RESPONSE');
      const activeMs = calculateActiveDurationMs(segResponses, maxGapMs);
      activeTimes.push(activeMs);

      const userInputs = seg.filter(e => e.type === 'USER_INPUT');
      turnCounts.push(Math.max(1, userInputs.length));
    }

    if (activeTimes.length >= 2) {
      const totalActive = activeTimes.reduce((sum, t) => sum + t, 0);
      avgActiveMs = Math.round(totalActive / activeTimes.length);
      const totalTurns = turnCounts.reduce((sum, n) => sum + n, 0);
      avgTurns = Math.round(totalTurns / turnCounts.length);
    }
  }

  // Cache hit rate (Section 3.6)
  // Per response: cache_read_tokens / (input_tokens + cache_read_tokens)
  let lastCheckpointIdx = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === 'CHECKPOINT') {
      lastCheckpointIdx = i;
      break;
    }
  }
  const currentSegmentEvents = events.slice(lastCheckpointIdx >= 0 ? lastCheckpointIdx + 1 : 0);
  const currentSegmentResponses = currentSegmentEvents.filter(e => e.type === 'PLANNER_RESPONSE');

  let latestCacheRate = null;
  let cycleAvgCacheRate = null;

  if (currentSegmentResponses.length > 0) {
    const rates = currentSegmentResponses.map(r => {
      const totalInput = r.input_tokens + r.cache_read_tokens;
      return totalInput > 0 ? (r.cache_read_tokens / totalInput) : 0;
    });

    latestCacheRate = rates[rates.length - 1];
    const sum = rates.reduce((s, val) => s + val, 0);
    cycleAvgCacheRate = sum / rates.length;
  }

  return {
    cycles: {
      number: currentCycleNumber,
      sinceLastCompactionMs,
      avgActiveMs,
      avgTurns,
      floors,
      floorTrend
    },
    cache: {
      latest: latestCacheRate !== null ? Number((latestCacheRate * 100).toFixed(1)) : null,
      cycleAvg: cycleAvgCacheRate !== null ? Number((cycleAvgCacheRate * 100).toFixed(1)) : null,
      isFreshCompaction: checkpoints.length > 0 && currentSegmentResponses.length <= 1
    }
  };
}
