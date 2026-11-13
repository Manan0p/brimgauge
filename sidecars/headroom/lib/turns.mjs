import { calculatePercentile } from './analyze.mjs';

function formatCompactK(n) {
  if (n === null || n === undefined || isNaN(n)) return '0';
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return Math.round(n / 1000) + 'k';
  return String(n);
}

export function buildTurnsAnalysis(events, headroom = null, maxRecent = 8) {
  if (!Array.isArray(events) || events.length === 0) {
    return { turns: [], turnStats: null };
  }

  // Find checkpoint boundary for current segment
  let lastCheckpointIdx = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === 'CHECKPOINT') {
      lastCheckpointIdx = i;
      break;
    }
  }
  const currentSegmentStartIndex = lastCheckpointIdx >= 0 ? lastCheckpointIdx + 1 : 0;

  const inputIndices = [];
  for (let i = 0; i < events.length; i++) {
    if (events[i].type === 'USER_INPUT') inputIndices.push(i);
  }

  const completedTurns = [];
  let currentTurn = null;

  for (let u = 0; u < inputIndices.length; u++) {
    const isCurrent = (u === inputIndices.length - 1);
    const startIdx = inputIndices[u];
    const endIdx = isCurrent ? events.length : inputIndices[u + 1];

    // Find response before startIdx
    let respBefore = null;
    for (let j = startIdx - 1; j >= 0; j--) {
      if (events[j].type === 'PLANNER_RESPONSE') {
        respBefore = events[j];
        break;
      }
    }

    const turnEvents = events.slice(startIdx + 1, endIdx);
    const hasCheckpoint = turnEvents.some(e => e.type === 'CHECKPOINT');
    const turnResponses = turnEvents.filter(e => e.type === 'PLANNER_RESPONSE');

    if (isCurrent) {
      // Current in-progress turn
      let currentGrowth = 0;
      let hasBaseline = false;

      if (startIdx >= currentSegmentStartIndex) {
        let baselineResp = null;
        for (let j = startIdx - 1; j >= currentSegmentStartIndex; j--) {
          if (events[j].type === 'PLANNER_RESPONSE') {
            baselineResp = events[j];
            break;
          }
        }
        if (baselineResp && turnResponses.length > 0) {
          hasBaseline = true;
          currentGrowth = Math.max(0, turnResponses[turnResponses.length - 1].context_size - baselineResp.context_size);
        }
      }

      currentTurn = {
        index: u,
        growth: currentGrowth,
        inProgress: true,
        hasBaseline
      };
    } else {
      // Completed turn
      if (u > 0 && !hasCheckpoint && respBefore && turnResponses.length > 0) {
        const lastResp = turnResponses[turnResponses.length - 1];
        const growth = lastResp.context_size - respBefore.context_size;
        if (growth > 0) {
          completedTurns.push({
            index: u,
            growth,
            inProgress: false
          });
        }
      }
    }
  }

  const recentCompleted = completedTurns.slice(-maxRecent);
  const turns = [...recentCompleted];
  if (currentTurn) {
    turns.push(currentTurn);
  }

  // Turn statistics
  let turnStats = null;
  if (recentCompleted.length >= 3) {
    const growths = recentCompleted.map(t => t.growth).sort((a, b) => a - b);
    const median = calculatePercentile(growths, 50);
    const p25 = calculatePercentile(growths, 25);
    const p75 = calculatePercentile(growths, 75);
    const max = growths[growths.length - 1];
    const maxFits = headroom !== null ? max <= headroom : true;

    const typicalLine = `A typical turn adds about ${formatCompactK(median)} (range ${formatCompactK(p25)} to ${formatCompactK(p75)}).`;
    let overflowLine;
    if (headroom !== null) {
      if (maxFits) {
        overflowLine = `Your biggest recent turn (${formatCompactK(max)}) would fit in your ${formatCompactK(headroom)} left.`;
      } else {
        overflowLine = `Your biggest recent turn (${formatCompactK(max)}) would overflow your ${formatCompactK(headroom)} left.`;
      }
    } else {
      overflowLine = `Your biggest recent turn added ${formatCompactK(max)}.`;
    }

    turnStats = {
      median,
      p25,
      p75,
      max,
      maxFits,
      typicalLine,
      overflowLine,
      completedCount: recentCompleted.length
    };
  }

  return { turns, turnStats };
}
