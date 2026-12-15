import { useEffect, useState } from 'react';
import { createNoteDraftSession, NoteDraftSession, useNoteDraftRevocation } from '../noteDraftSession';

// Mounted inside NetworkAccessBoundary. Logout, session/permission changes
// and network revocation dispose this tree even while Chronicle is closed.
export function NoteDraftSessionProvider({ children }) {
  const [session] = useState(createNoteDraftSession);
  useNoteDraftRevocation(session.clearPatient);
  useEffect(() => {
    const preventLoss = event => {
      if (!session.counts().size) return;
      event.preventDefault();
      event.returnValue = true;
    };
    const update = () => {
      if (session.counts().size) window.addEventListener('beforeunload', preventLoss);
      else window.removeEventListener('beforeunload', preventLoss);
    };
    const unsubscribe = session.subscribe(update);
    update();
    return () => {
      unsubscribe();
      window.removeEventListener('beforeunload', preventLoss);
      session.forget(() => true);
    };
  }, [session]);
  return <NoteDraftSession.Provider value={session}>{children}</NoteDraftSession.Provider>;
}
