import { useEffect, useState } from 'react';

const EVERY_MS = 30000;

/** The time, for what is said or decided by it. It goes on while `runs`: nobody sees it otherwise. */
export function useNow(runs = true) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!runs) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), EVERY_MS);
    return () => clearInterval(timer);
  }, [runs]);
  return now;
}
