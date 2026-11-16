export const KNOWN_TOOLS = {
  'read_file': 'Read file',
  'write_file': 'Write file',
  'edit_file': 'Edit file',
  'run_command': 'Run command',
  'call_mcp_tool': 'Call MCP tool',
  'manage_task': 'Manage task',
  'schedule': 'Schedule',
  'Your messages': 'Your messages',
  'Agent thinking': 'Agent thinking',
  'Other': 'Other'
};

export function formatToolName(name) {
  if (!name) return 'Other';
  if (KNOWN_TOOLS[name]) return KNOWN_TOOLS[name];
  return 'Other';
}

export function calculateToolUsage(events, scope = 'session') {
  if (!Array.isArray(events) || events.length === 0) {
    return { list: [], biggestJumps: [], totalTokens: 0 };
  }

  // Find segment boundaries
  let segmentStartIdx = 0;
  if (scope === 'cycle') {
    for (let i = events.length - 1; i >= 0; i--) {
      if (events[i].type === 'CHECKPOINT') {
        segmentStartIdx = i + 1;
        break;
      }
    }
  }

  const targetEvents = events.slice(segmentStartIdx);
  const responses = targetEvents.filter(e => e.type === 'PLANNER_RESPONSE');

  const toolStats = new Map();
  const allJumps = [];
  let totalScopeTokens = 0;

  function addToolTokens(toolName, tokens, countCall = true) {
    if (!toolStats.has(toolName)) {
      toolStats.set(toolName, { tokens: 0, calls: 0 });
    }
    const stat = toolStats.get(toolName);
    stat.tokens += tokens;
    if (countCall) stat.calls += 1;
    totalScopeTokens += tokens;
  }

  for (let i = 0; i < responses.length - 1; i++) {
    const a = responses[i];
    const b = responses[i + 1];

    const idxA = targetEvents.indexOf(a);
    const idxB = targetEvents.indexOf(b);
    const inBetween = targetEvents.slice(idxA + 1, idxB);

    // Skip if checkpoint occurred in between
    if (inBetween.some(e => e.type === 'CHECKPOINT')) continue;

    const delta = b.context_size - a.context_size;
    if (delta <= 0) continue; // Skip non-positive growth

    const hasUser = inBetween.some(e => e.type === 'USER_INPUT');

    if (hasUser) {
      addToolTokens('Your messages', delta, true);
      allJumps.push({
        step: b.step_index,
        time: b.created_at,
        delta,
        tool: 'Your messages'
      });
    } else {
      const toolCalls = a.tools || [];
      if (toolCalls.length === 0) {
        addToolTokens('Agent thinking', delta, true);
        allJumps.push({
          step: b.step_index,
          time: b.created_at,
          delta,
          tool: 'Agent thinking'
        });
      } else if (toolCalls.length === 1) {
        const tName = toolCalls[0].name;
        addToolTokens(tName, delta, true);
        allJumps.push({
          step: b.step_index,
          time: b.created_at,
          delta,
          tool: tName
        });
      } else {
        // Multiple tool calls: split in proportion to result lengths
        const totalLen = toolCalls.reduce((sum, c) => sum + (c.resultLength || 0), 0);
        let distributed = 0;

        for (let k = 0; k < toolCalls.length; k++) {
          const call = toolCalls[k];
          let share;
          if (k === toolCalls.length - 1) {
            share = delta - distributed; // Ensure exact sum
          } else if (totalLen > 0) {
            share = Math.round((call.resultLength / totalLen) * delta);
          } else {
            share = Math.round(delta / toolCalls.length);
          }
          distributed += share;
          addToolTokens(call.name, share, true);
        }

        allJumps.push({
          step: b.step_index,
          time: b.created_at,
          delta,
          tool: toolCalls.map(c => c.name).join(', ')
        });
      }
    }
  }

  // Sort tools by tokens descending
  const sorted = Array.from(toolStats.entries())
    .map(([tool, stat]) => ({
      tool,
      tokens: stat.tokens,
      share: totalScopeTokens > 0 ? stat.tokens / totalScopeTokens : 0,
      calls: stat.calls,
      avgPerCall: stat.calls > 0 ? Math.round(stat.tokens / stat.calls) : 0
    }))
    .sort((a, b) => b.tokens - a.tokens);

  // Top 6 plus "other"
  let list = sorted.slice(0, 6);
  if (sorted.length > 6) {
    const otherItems = sorted.slice(6);
    const otherTokens = otherItems.reduce((sum, item) => sum + item.tokens, 0);
    const otherCalls = otherItems.reduce((sum, item) => sum + item.calls, 0);
    list.push({
      tool: 'Other',
      tokens: otherTokens,
      share: totalScopeTokens > 0 ? otherTokens / totalScopeTokens : 0,
      calls: otherCalls,
      avgPerCall: otherCalls > 0 ? Math.round(otherTokens / otherCalls) : 0
    });
  }

  // Attach displayName in sentence case
  list = list.map(item => ({
    ...item,
    displayName: formatToolName(item.tool)
  }));

  // Top 3 biggest single jumps
  const biggestJumps = allJumps
    .sort((a, b) => b.delta - a.delta)
    .slice(0, 3)
    .map(j => ({
      ...j,
      displayName: formatToolName(j.tool)
    }));

  return {
    list,
    biggestJumps,
    totalTokens: totalScopeTokens
  };
}

export function buildToolBreakdown(events) {
  return {
    cycle: calculateToolUsage(events, 'cycle').list,
    session: calculateToolUsage(events, 'session').list,
    biggestJumps: calculateToolUsage(events, 'session').biggestJumps
  };
}
