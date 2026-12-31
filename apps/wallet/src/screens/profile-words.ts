// How a date and a saved detail read on the profile screen.
import type { Says } from 'midnight-identity/profile/model';

/** One wording for a saved detail, wherever it is shown. */
export const saysText = (says: Says): string =>
  says.of === 'value' ? says.value : `${says.predicate}: ${says.result ? 'yes' : 'no'}`;
