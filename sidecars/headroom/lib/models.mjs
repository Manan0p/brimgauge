export function stripEffortSuffix(modelName) {
  if (!modelName || typeof modelName !== 'string') return '';
  return modelName.replace(/\s*\([^)]*\)\s*$/, '').trim();
}

function canonicalize(str) {
  if (!str || typeof str !== 'string') return '';
  return str.toLowerCase().replace(/[-_.]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function resolveModel(rawModelName, config = {}) {
  const defaultWindow = config.defaultWindow ?? 1048576;
  const defaultCompactAt = config.defaultCompactAt ?? 255500;
  const models = Array.isArray(config.models) ? config.models : [];

  if (!rawModelName || typeof rawModelName !== 'string') {
    return {
      rawModel: rawModelName || null,
      normalizedModel: 'Unknown',
      window: defaultWindow,
      compactAt: defaultCompactAt,
      matched: false,
      warning: null
    };
  }

  const raw = rawModelName.trim();
  const stripped = stripEffortSuffix(raw);
  const canon = canonicalize(stripped);

  let bestMatch = null;
  let bestMatchLen = -1;

  for (const m of models) {
    if (!m || typeof m.match !== 'string') continue;
    const mCanon = canonicalize(m.match);
    if (!mCanon) continue;

    // Check if canon contains mCanon or mCanon contains canon
    if (canon.includes(mCanon)) {
      if (mCanon.length > bestMatchLen) {
        bestMatchLen = mCanon.length;
        bestMatch = m;
      }
    }
  }

  if (bestMatch) {
    return {
      rawModel: raw,
      normalizedModel: stripped,
      window: bestMatch.window ?? defaultWindow,
      compactAt: bestMatch.compactAt !== undefined ? bestMatch.compactAt : defaultCompactAt,
      matched: true,
      warning: null
    };
  }

  return {
    rawModel: raw,
    normalizedModel: stripped,
    window: defaultWindow,
    compactAt: defaultCompactAt,
    matched: false,
    warning: `Unrecognized model "${raw}"; using default compaction limit.`
  };
}
