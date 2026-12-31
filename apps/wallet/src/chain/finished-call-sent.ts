/** A call finished and paid for elsewhere, handed to the node by the wallet SDK's own client: no wallet is opened for it. */
import { Transaction } from '@midnightntwrk/ledger-v9';
import { DefaultForkSchedule, type FinalizedTx, WalletTransaction } from '@midnightntwrk/wallet-sdk';
import { makeDefaultSubmissionService } from '@midnightntwrk/wallet-sdk/capabilities/submission';
import { fromBase64 } from 'vaults-core/core/base64-bytes.js';
import { poolRefusalOf } from 'vaults-core/midnight/node-refusal.js';

import { NODE_RPC_URL } from '../config.js';
import type { AskedAbout, Ended } from './own-wallet.js';
import { type ReadBesideASend, submittedAndSeen, whySending } from './submitted-and-seen.js';

/**
 * Sends the bytes `paid` answers with, once it answers. The node's client stands before anybody is asked for them, since a
 * wallet that cannot send must not have a fee paid for it.
 */
export async function finishedCallSent(
  o: ReadBesideASend,
  mine: AskedAbout,
  paid: () => Promise<string>
): Promise<Ended> {
  const node = makeDefaultSubmissionService<FinalizedTx>({ relayURL: new URL(NODE_RPC_URL) });
  try {
    const bytes = fromBase64(await paid());
    const finished = Transaction.deserialize('signature', 'proof', 'binding', bytes);
    const handle: FinalizedTx = WalletTransaction.adopt('Finalized', finished, DefaultForkSchedule.v9);
    return await submittedAndSeen(o, mine, () => node.submitTransaction(handle, 'Finalized'), poolRefusalOf);
  } finally {
    await node.close().catch((e: unknown) => {
      console.warn(`the connection to the node did not close: ${whySending(e)}`);
    });
  }
}
