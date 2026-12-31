/** What a screen drawn by itself is given of the open wallet: a passkey that is used when asked for, and time that does not pass. */
import type { ReactNode } from 'react';
import { standIn } from 'vaults-web-shared/testing/stand-in.js';

import type { Session } from '../session.js';
import { SessionContext } from '../session.js';
import type { AskWhy, Proved } from '../session/proved.js';

/** A passkey as a screen holds it; what it is worth has tests of its own. */
export const usedPasskey = <Why extends AskWhy>(): Proved<Why> => standIn<Proved<Why>>({ use: () => undefined });

/** Asks as `answer` does: the passkey is used where it answers yes. */
export const asksWith =
  (answer: (why: AskWhy) => Promise<boolean>): Session['askAgain'] =>
  async (why) =>
    (await answer(why)) ? usedPasskey() : null;

export function InASession({
  children,
  ...given
}: Partial<Pick<Session, 'askAgain' | 'idle'>> & { readonly children: ReactNode }): ReactNode {
  const session = standIn<Session>({
    askAgain: () => Promise.resolve(usedPasskey()),
    idle: { soon: false, stayOpen: () => undefined, whileWorking: (work) => work },
    ...given
  });
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}
