import { useEffect, useState } from 'react';

export const STEADY_MS = 500;

/**
 * False for a moment after something else came to this place. A second tap was meant for what
 * stood there before.
 */
export function useSteady(key) {
  const [steady, setSteady] = useState(null);
  useEffect(() => {
    const timer = setTimeout(() => setSteady(key), STEADY_MS);
    return () => clearTimeout(timer);
  }, [key]);
  return steady === key;
}
