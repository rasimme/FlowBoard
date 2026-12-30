import { createContext, useCallback, useContext } from 'react';
import { getPortalRoot } from '../utils/portalRoot.js';

/**
 * Where the dialogs of a part of the page go (T-577-2). Inside OpenClaw a view beside the chat is
 * its own small page: it can be there together with the FlowBoard page, whose root is hidden
 * then. Without a provider it is that of the page, see utils/portalRoot.js.
 */
const PortalContext = createContext(null);
export const PortalProvider = PortalContext.Provider;
export function usePortalRoot() {
  const own = useContext(PortalContext);
  return useCallback(() => (own?.isConnected ? own : getPortalRoot()), [own]);
}
