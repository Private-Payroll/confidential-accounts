import { createContext, type ReactNode, useContext } from 'react';

import type { Company, Person } from './adapters/session.js';
import { FAULT, Fault } from './faults.js';
import type { View, Viewer } from './pages.js';
import type { Preferences } from './preferences.js';

/** What every screen of a signed-in person may read, and the one function that makes each change. */
export interface Session {
  person: Person;
  companies: readonly Company[];
  /** The company shown, by id; null when they sign for none, or for several and have picked none that is listed. */
  company: string | null;
  chooseCompany: (id: string) => void;
  viewer: Viewer;
  chooseView: (view: View) => void;
  preferences: Preferences;
  choose: (change: Partial<Preferences>) => void;
  signOut: () => void;
  /** Ask the service again which companies the person signs for, and show `choose`, one just created, when given. */
  companiesChanged: (choose?: string) => Promise<void>;
  /** The reader's page tells the app that its wallet gave or refused read keys, so the companies read this visit are asked again. */
  readerOpened?: () => void;
  /** Whether this is a Mac, where the command key is held for shortcuts. */
  mac: boolean;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ session, children }: { session: Session; children?: ReactNode }) {
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

/** What a signed-in person's screens read. Only screens shown to a signed-in person ask for it. */
export function useSession(): Session {
  const session = useContext(SessionContext);
  /* Only the frame of a signed-in person shows these screens, and it always provides this. */
  if (session === null) throw new Fault(FAULT.noSession);
  return session;
}

/** What a signed-in person's screens read, or null for a visitor, for a screen shown to both. */
export const useSessionIfAny = (): Session | null => useContext(SessionContext);
