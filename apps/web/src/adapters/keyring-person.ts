import {
  currentUser,
  forgetLocally,
  resumeSession,
  seatHeldHere,
  type SeatPublicHalves
} from 'vaults-web-shared/keyring.js';

import { readSignIn } from './kept-sign-in.js';
import { tabStorage } from './kept-skips.js';

/* After a reload the keyring knows nobody. The service does not say again which address signed in, so the one this tab
 * kept is handed back with it, and is taken only for the person the service names. */

/** Whether the keyring now acts for `personId`: true, or false when the service says somebody else, or nobody, is signed in. It throws when the service cannot be asked. */
export async function keyringFor(personId: string): Promise<boolean> {
  const held = currentUser();
  if (held?.id === personId) return true;
  /* Several readings of a page just loaded ask this at once: forgetting nobody would end each other's. */
  if (held !== null) forgetLocally();
  await resumeSession(readSignIn(tabStorage()));
  return currentUser()?.id === personId;
}

/** This person's seat on a company, public halves only, as this tab read it; null when none was read. Opening a company
 * signs and files nothing: what it is owed of this seat is done by the person's next action in their wallet. */
export async function keysOnTheWayIn(companyId: string): Promise<SeatPublicHalves | null> {
  return seatHeldHere(companyId);
}
