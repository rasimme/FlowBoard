import { useEffect, useState } from 'react';
import { startVisit } from '../utils/lastVisit.mjs';

/** `{ since, stored }`, the last visit to the overview of a project, see lastVisit.mjs. Null until it is read. */
export function useLastVisit(project) {
  const [visit, setVisit] = useState(null);
  useEffect(() => {
    if (!project) return undefined;
    const { since, stored, leave } = startVisit(project);
    setVisit({ since, stored });
    return leave;
  }, [project]);
  return visit;
}
