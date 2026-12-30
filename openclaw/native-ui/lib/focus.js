/**
 * Which board the plugin watches for this Control UI (T-577-2). One connection has one: that of
 * the conversation while something beside the chat can be seen, else that of the FlowBoard page,
 * which can stay in the background. Nothing is sent as long as it is the same.
 *
 * @param {(project: string | null) => void} send
 */
export function createFocus(send) {
  let page = null;
  let beside = null;
  let sent = null;
  const tell = () => {
    const wanted = beside || page;
    if (wanted === sent) return;
    sent = wanted;
    send(wanted);
  };
  return {
    page(project) {
      page = project || null;
      tell();
    },
    beside(project) {
      beside = project || null;
      tell();
    },
    /** The connection is a new one: it knows nothing yet. */
    renew() {
      sent = null;
      tell();
    },
  };
}
