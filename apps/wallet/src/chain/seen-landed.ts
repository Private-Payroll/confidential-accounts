/** Whether the chain shows what this wallet sent. */
import { type AskedAbout, FailedOnTheChain, type OwnWalletDoors } from './own-wallet.js';
import { answerFor, ownPartOf } from './seen-on-the-chain.js';

/** Whether the chain shows the transaction's own part landed; false while it shows nothing. Throws when that part failed. */
export async function seenLanded(o: Pick<OwnWalletDoors, 'chain'>, mine: AskedAbout): Promise<boolean> {
  if (o.chain === undefined) return false;
  const part = ownPartOf(await answerFor(mine.identifiers, o.chain.status), mine.parts);
  if (part === 'failed') throw new FailedOnTheChain();
  return part === 'landed';
}
