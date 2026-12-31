/** What sending asks of the person's own wallet, and how it says that a send ended. */
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import type { PoolRefusal } from 'vaults-core/midnight/pool-refusal.js';

import type { ChainReader } from './seen-on-the-chain.js';

/** The ledger as this wallet reads what it sends with it: proven, or finished. */
export interface LedgerForSending {
  readonly Transaction: {
    deserialize(s: 'signature', p: 'proof', b: 'pre-binding' | 'binding', raw: Uint8Array): SubmittedTransaction;
  };
}

/** What the chain is asked about a transaction by: its names, and which parts of it are its own. */
export interface AskedAbout {
  readonly identifiers: readonly string[];
  readonly parts: readonly number[];
}

/** How one submission ended: on the chain, or refused by the network with its words. */
export type Ended = { readonly landed: true } | { readonly refusal: PoolRefusal };

/** The chain took the transaction and its own part failed there: it is over, and its fee may have been spent. */
export class FailedOnTheChain extends Error {
  constructor() {
    super('the chain took this call and refused what it does. Its network fee may have been spent.');
    this.name = 'FailedOnTheChain';
  }
}

/** What whoever else submits a paid transaction came to: it has it, or the wallet hands it to the network itself. */
export type TakenElsewhere =
  | 'taken'
  /** `mayBeHeld`: a copy of it may be on its way already, so a refusal of the wallet's own says nothing of that one. */
  | { readonly mayBeHeld: boolean };

/** Who is asked as the person's own DUST pays a fee, and who submits the transaction then. */
export interface FeeAsks {
  readonly stillWanted: () => boolean;
  /** Shows the person the most the fee may cost, in SPECKs, and is true only on their yes. Absent, they chose it already. */
  readonly confirm?: (fee: bigint) => Promise<boolean>;
  /** Told just before the paid transaction leaves: from then on it may land. */
  readonly handedOver: () => void;
  /** Told when it did not leave after all. */
  readonly notHandedOver?: () => void;
  /** Whoever submits it, as base64; absent, the wallet hands it to the network. */
  readonly submit?: (paid: string) => Promise<TakenElsewhere>;
}

/** What sending asks of the person's own wallet. */
export interface OwnWalletDoors {
  readonly ledger: () => Promise<LedgerForSending>;
  /**
   * Pays the fee of a finished transaction, as base64, from the person's own DUST, and sends it.
   *
   * @throws OwnFeeNotPaid when nothing was paid and nothing was sent, MayStillLand when nobody has said how it ended.
   */
  readonly fee: (finished: string, mine: AskedAbout, asks: FeeAsks) => Promise<Ended>;
  /**
   * The node alone, for a call finished and paid for elsewhere: no wallet is opened. `paid` is asked for its bytes, as
   * base64, only once the node's client stands, and nothing is sent when it throws.
   */
  readonly node: (mine: AskedAbout, paid: () => Promise<string>) => Promise<Ended>;
  /** The chain read beside a send, from the wallet's own indexer. Absent, only the submission itself says how it ended. */
  readonly chain?: ChainReader;
  /** How often it is read, and how long a send with no answer is waited for. */
  readonly pace?: { readonly lookEveryMs: number; readonly noAnswerAfterMs: number };
}

/** The numbers of the parts a transaction carries before anybody adds to it. */
export const ownPartsOf = (tx: Pick<SubmittedTransaction, 'intents' | 'fallibleOffer'>): readonly number[] => [
  ...(tx.intents?.keys() ?? []),
  ...(tx.fallibleOffer?.keys() ?? [])
];
