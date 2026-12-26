/**
 * Conversations with an agent (T-543-14). FlowBoard has no chat of its own: a host
 * page that has one installs it here, see openclaw/native-ui/lib/host-chat.js.
 * Standalone there is none, and a prepared text is copied instead.
 *
 * `refusal()` says why no conversation can be started, or is null. `start(subject)`
 * creates an empty one, or is null for whoever asked before the last one did;
 * `open(conversation, text)` goes there with the text in the
 * input field and answers false if this page is not on screen any more, `show`
 * goes there without a text. `stay()` calls `open` off while the page is still here. `tell(message)` is a notice of the host, or false. Nothing is ever sent.
 */
let installed = null;

export function setAgentChat(chat) {
  installed = chat || null;
}

export function getAgentChat() {
  return installed;
}
