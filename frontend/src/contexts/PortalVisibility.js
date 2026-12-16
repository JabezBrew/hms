import { createContext, useContext } from 'react';

// A retained workspace can be hidden while its portals still render in body.
// Unmount only the portals so their focus, pointer and screen reader locks
// release. Recovery and sign-in controls live outside the retained workspace.
export const PortalVisibility = createContext(true);
export const usePortalVisible = () => useContext(PortalVisibility);
