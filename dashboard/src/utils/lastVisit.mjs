// When somebody last had the overview of a project open, in one place for every widget that
// asks (T-305, T-557). It is noted when they leave: when the last of these widgets is gone, or
// the page. So all of them see the same time, however late one comes and whichever goes first.
const keyOf = project => `ov-visit:${project}`;
const visits = new Map(); // project -> the visit going on: { since, users, note }

/** A widget of the overview of `project` is there: `{ since, leave }`, `since` as it was noted, or null. */
export function startVisit(project) {
  let visit = visits.get(project);
  if (!visit) {
    const note = () => { try { localStorage.setItem(keyOf(project), new Date().toISOString()); } catch { /* no storage: nothing is known next time */ } };
    let since = null;
    try { since = localStorage.getItem(keyOf(project)) || null; } catch { /* the same */ }
    visit = { since, users: 0, note };
    visits.set(project, visit);
    window.addEventListener('beforeunload', note);
  }
  visit.users += 1;
  let here = true;
  const leave = () => {
    if (!here) return;
    here = false;
    visit.users -= 1;
    if (visit.users) return;
    visits.delete(project);
    window.removeEventListener('beforeunload', visit.note);
    visit.note();
  };
  return { since: visit.since, leave };
}
