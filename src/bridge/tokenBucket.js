// Per-guest intent rate limit (10 intents per second).
import { INTENTS_PER_SECOND } from './protocol.js';

export function createTokenBucket({ ratePerSecond = INTENTS_PER_SECOND, burst = INTENTS_PER_SECOND } = {}) {
  let tokens = burst;
  let at = null;
  return {
    take(now) {
      if (at !== null) tokens = Math.min(burst, tokens + ((now - at) / 1000) * ratePerSecond);
      at = now;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}
