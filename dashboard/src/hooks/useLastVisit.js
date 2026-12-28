import { useEffect, useState } from 'react';
import { startVisit } from '../utils/lastVisit.mjs';

/** `{ since }`, the last visit to the overview of a project, `since` null without one. Null until it is read. */
export function useLastVisit(project) {
  const [visit, setVisit] = useState(null);
  useEffect(() => {
    if (!project) return undefined;
    const { since, leave } = startVisit(project);
    setVisit({ since });
    return leave;
  }, [project]);
  return visit;
}
