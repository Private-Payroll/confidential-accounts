import { isId, keep, KEPT, keptUnder } from './kept-sign-in.js';

/** The companies `personId`'s saved keys were last read in this tab to hold a seat in; none when they were not read. */
function readSeats(storage: Pick<Storage, 'getItem'> | null, personId: string): readonly string[] {
  const { personId: whose, seats } = keptUnder(storage, KEPT.seats);
  return whose === personId && Array.isArray(seats) ? seats.filter(isId) : [];
}

/**
 * Whether the person's saved keys, as their wallet read them in this tab, hold a seat in a company `listed` leaves out.
 * False while nothing has been read, so its silence says nothing.
 */
export async function aCompanyIsNotListed(
  personId: string,
  listed: readonly string[],
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): Promise<boolean> {
  /* Loaded with the first company opened, and before that there is nothing read to compare. */
  const { companiesWithASeatHere, currentUser } = await import('vaults-web-shared/keyring.js');
  const read = currentUser()?.id === personId ? companiesWithASeatHere() : null;
  const before = readSeats(storage, personId);
  /* A reload lets go of the saved keys, and an action leaves its own company's alone: what they said before still holds. */
  const seats = read === null ? before : read.all ? read.ids : [...new Set([...before, ...read.ids])];
  if (read !== null) keep(storage, KEPT.seats, { personId, seats });
  return seats.some((id) => !listed.includes(id));
}
