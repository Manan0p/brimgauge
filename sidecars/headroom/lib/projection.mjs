export function calculateProjection(responses, headroom, config = {}, now = Date.now()) {
  if (!Array.isArray(responses) || responses.length < 5 || headroom === null || headroom <= 0) {
    return null;
  }

  const maxGapMs = (config.activeGapMinutes || 10) * 60 * 1000;
  const targetWindowMs = (config.projectionWindowMinutes || 15) * 60 * 1000;
  const minActiveMs = 3 * 60 * 1000; // 3 active minutes minimum

  let accumulatedActiveMs = 0;
  let accumulatedGrowth = 0;
  let pointsCount = 1;

  for (let i = responses.length - 1; i >= 1; i--) {
    const cur = responses[i];
    const prev = responses[i - 1];

    const tCur = new Date(cur.created_at).getTime();
    const tPrev = new Date(prev.created_at).getTime();
    const diff = tCur - tPrev;

    if (diff > 0 && diff <= maxGapMs) {
      accumulatedActiveMs += diff;
      const growth = cur.context_size - prev.context_size;
      if (growth > 0) {
        accumulatedGrowth += growth;
      }
    }

    pointsCount++;
    if (accumulatedActiveMs >= targetWindowMs) {
      break;
    }
  }

  if (pointsCount < 5 || accumulatedActiveMs < minActiveMs) {
    return null;
  }

  const activeMinutes = accumulatedActiveMs / 60000;
  const ratePerActiveMinute = accumulatedGrowth / activeMinutes;

  if (ratePerActiveMinute <= 0) {
    return null;
  }

  const minutesLeft = Math.round(headroom / ratePerActiveMinute);

  // Must have an ETA under 24 hours (1440 minutes)
  if (minutesLeft <= 0 || minutesLeft > 24 * 60) {
    return null;
  }

  const etaDate = new Date(now + minutesLeft * 60000);

  return {
    etaTime: etaDate.toISOString(),
    minutes: minutesLeft,
    ratePerActiveMinute: Math.round(ratePerActiveMinute)
  };
}
