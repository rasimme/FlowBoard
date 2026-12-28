// When somebody last had the overview of a project open, in one place for every widget that
// asks (T-305, T-557). It is noted when they leave: when the last of these widgets is gone, or
// the page. So all of them see the same time, however late one comes and whichever goes first.
const keyOf = project => `ov-visit:${project}`;
const visits = new Map(); // project -> the visit going on: { stored, since, users, note }
const ended = new Map(); // project -> the last one: { since, noted, at }

// The overview takes its widgets away and brings them back while a layout loads, after a change
// of the project, and when somebody starts or ends editing it. That is still the same visit.
const SAME_VISIT_MS = 10 * 1000;

function read(project) {
  try { return localStorage.getItem(keyOf(project)) || null; } catch { return null; } // no storage: nothing is known
}
function write(project) {
  const time = new Date().toISOString();
  try { localStorage.setItem(keyOf(project), time); } catch { /* the same */ }
  return time;
}

/**
 * A widget of the overview of `project` is there: `{ since, stored, leave }`. `since` is when the
 * visit before this one ended, or null. `stored` is what was noted when the widgets came, which
 * is a moment ago if they were only away for that long: what the widget of T-305 goes by.
 */
export function startVisit(project) {
  let visit = visits.get(project);
  if (!visit) {
    const stored = read(project);
    const before = ended.get(project);
    // Another time in the storage is from another window.
    const goesOn = before && before.noted === stored && performance.now() - before.at < SAME_VISIT_MS;
    visit = { stored, since: goesOn ? before.since : stored, users: 0, note: () => write(project) };
    visits.set(project, visit);
    window.addEventListener('beforeunload', visit.note);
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
    ended.set(project, { since: visit.since, noted: visit.note(), at: performance.now() });
  };
  return { since: visit.since, stored: visit.stored, leave };
}
