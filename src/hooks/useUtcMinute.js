'use client';

import { useEffect, useState } from 'react';

/**
 * The current UTC minute (ms since epoch / 60000), ticking once a minute
 * while `enabled`: for names that depend on what is on the air now, without
 * re-rendering on a faster clock.
 */
export default function useUtcMinute(enabled = true) {
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60000));
  useEffect(() => {
    if (!enabled) return undefined;
    const id = setInterval(() => setMinute(Math.floor(Date.now() / 60000)), 60000);
    return () => clearInterval(id);
  }, [enabled]);
  return minute;
}
