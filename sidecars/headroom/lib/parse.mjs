export const MODEL_RE = /changed setting `Model Selection` from .+? to (.+?)\.(?=\s*(?:[A-Z]|<|\n|$))/;
export const SETTINGS_BLOCK_RE = /<USER_SETTINGS_CHANGE>([\s\S]*?)<\/USER_SETTINGS_CHANGE>/gi;

export function isValidModelName(name) {
  if (!name || typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 60) return false;
  if (trimmed.includes('`')) return false;
  if (trimmed.includes('\n') || trimmed.includes('\r')) return false;
  return true;
}

export function parseTranscript(text) {
  const events = [];
  const modelChanges = [];
  const checkpoints = [];
  const responses = [];
  let currentModel = null;
  let pendingToolCalls = [];

  if (!text || typeof text !== 'string') {
    return { events, responses, checkpoints, modelChanges, model: null };
  }

  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      // Ignore malformed or partial trailing line
      continue;
    }

    if (!obj || typeof obj !== 'object') continue;

    const stepIndex = typeof obj.step_index === 'number' ? obj.step_index : i;
    const createdAt = obj.created_at || null;
    const type = obj.type;

    if (type === 'USER_INPUT') {
      pendingToolCalls = [];
      let modelChange = null;
      const content = typeof obj.content === 'string' ? obj.content : '';
      const isManualCompact = content.includes('/compact');

      // Only read model changes from inside <USER_SETTINGS_CHANGE>...</USER_SETTINGS_CHANGE> blocks
      const blockMatches = [...content.matchAll(SETTINGS_BLOCK_RE)];
      for (const blockMatch of blockMatches) {
        const blockContent = blockMatch[1] || '';
        const globalRe = new RegExp(MODEL_RE.source, 'g');
        const matches = [...blockContent.matchAll(globalRe)];

        for (const match of matches) {
          const candidate = match[1] ? match[1].trim() : '';
          if (isValidModelName(candidate)) {
            modelChange = candidate;
            currentModel = candidate;
            modelChanges.push({ step_index: stepIndex, model: candidate, created_at: createdAt });
          }
        }
      }

      events.push({
        step_index: stepIndex,
        created_at: createdAt,
        type: 'USER_INPUT',
        modelChange,
        isManualCompact
      });
    } else if (type === 'CHECKPOINT') {
      pendingToolCalls = [];
      const isCompaction = typeof obj.content === 'string'
        ? obj.content.startsWith('# Resuming from a compaction')
        : true;

      if (isCompaction) {
        const cpEvent = {
          step_index: stepIndex,
          created_at: createdAt,
          type: 'CHECKPOINT'
        };
        events.push(cpEvent);
        checkpoints.push(cpEvent);
      }
    } else if (type === 'PLANNER_RESPONSE') {
      const input = Number(obj.input_tokens) || 0;
      const cache = Number(obj.cache_read_tokens) || 0;
      const output = Number(obj.output_tokens) || 0;
      const contextSize = input + cache + output;

      const rawCalls = obj.tool_calls || obj.tools || [];
      const tools = [];
      if (Array.isArray(rawCalls)) {
        for (const tc of rawCalls) {
          const name = typeof tc === 'string' ? tc : (tc?.name || 'tool');
          const callObj = { name, resultLength: 0 };
          tools.push(callObj);
          pendingToolCalls.push(callObj);
        }
      }

      const respEvent = {
        step_index: stepIndex,
        created_at: createdAt,
        type: 'PLANNER_RESPONSE',
        input_tokens: input,
        cache_read_tokens: cache,
        output_tokens: output,
        context_size: contextSize,
        tools
      };
      events.push(respEvent);
      responses.push(respEvent);
    } else if (type === 'GENERIC') {
      const call = pendingToolCalls.shift();
      if (call) {
        const len = typeof obj.result_length === 'number'
          ? obj.result_length
          : (typeof obj.content === 'string' ? obj.content.length : 0);
        call.resultLength = len;
      }
    }
  }

  return {
    events,
    responses,
    checkpoints,
    modelChanges,
    model: currentModel
  };
}
