/** How far a topic is, as the server says from its tasks. Never from the file. */
export default function StateMark({ state, children }) {
  return <span className={`design-state is-${state || 'unknown'}`}>{children}</span>;
}
