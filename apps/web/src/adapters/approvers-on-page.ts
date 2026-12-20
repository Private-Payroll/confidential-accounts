import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { approversFrom, rightsBelievedIn, seatAndThreshold } from 'vaults-web-shared/approvers-read.js';

import { isSignerRole } from '../../../../src/core/roles.js';
import { invitedSeatRightsOf, scopeOfRole } from '../../../../src/core/seat-rights.js';
import { refusalSaid, seatThresholdRefusal } from '../../../../src/core/vault-approvers.js';
import { companyKeysQuietlyFor, directoryHereFor, openedQuietly, type PageView, sealedIn } from './filing-judge.js';
import { keysOnTheWayIn } from './keyring-person.js';
import { theVaultBuilder } from './vault-builder.js';

/*
 * The wallet's check of an invitation's threshold (`seatThresholdRefusal` over `approversFrom`), made on the page first.
 * It does not read the runs open on the chain, so it only ever lets more through; the wallet stays the final check.
 */

/** The signer an invitation seats, as the form asks it, and the approvals the company would then need. */
interface SeatAsked {
  readonly role: string;
  readonly threshold: number;
}

/** What the count needs, as this page reads it with its own read key and its own wallet. */
type CountRead = Omit<Parameters<typeof approversFrom>[0], 'rights'> & {
  readonly believed: Parameters<typeof rightsBelievedIn>[0];
};

/** What the count is made from, read here, or null when this page cannot read it: no saved keys, or the roster, the
 * directory or the chain not read. Only the reads are caught, so a fault in the count is never taken for a failed read. */
async function countReadHere(view: PageView): Promise<CountRead | null> {
  try {
    const sealed = await sealedIn(view);
    const label = readCompanyLabel(sealed.companyLabel);
    const address = readAccountAddress(sealed.contractAddress);
    const keys = await keysOnTheWayIn(view.company);
    if (label === null || address === null || keys === null) return null;
    const account = await openedQuietly(view, sealed);
    if (account === null) return null;
    const viewingKey = await companyKeysQuietlyFor(view, sealed, { signingPublicKey: keys.signingPublicKey });
    const [holders, here, wide] = await Promise.all([
      view.holders(),
      directoryHereFor(view, label, address, viewingKey, async () => account)(),
      theVaultBuilder().then((builder) => builder.companyWide())
    ]);
    return { held: holders, companyWide: wide, believed: here.dir.seats };
  } catch {
    /* A read this page could not make is not a refusal: the wallet reads the same things at its own doors and refuses there. */
    return null;
  }
}

/** Why the wallet would refuse to seat `asked`, in its sentence, or null when it would not or this page cannot read
 * what the count needs (`countReadHere`) or the role holds no signer's seat: the wallet stays the final check. */
export async function seatThresholdRefusedOnThePage(view: PageView, asked: SeatAsked): Promise<string | null> {
  const role = asked.role;
  if (!isSignerRole(role)) return null;
  const read = await countReadHere(view);
  if (read === null) return null;
  const rights = invitedSeatRightsOf({ role }, scopeOfRole(role));
  const { believed, ...from } = read;
  const roster = approversFrom({ ...from, rights: rightsBelievedIn(believed) });
  const no = seatThresholdRefusal(roster, { seats: read.held.seats.length }, seatAndThreshold(rights, asked.threshold));
  return no === null ? null : refusalSaid(no);
}
