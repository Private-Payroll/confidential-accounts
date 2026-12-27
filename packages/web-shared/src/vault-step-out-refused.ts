/* Why a step out of a vault did not end as sent: a merge not yet seen, landed unrecorded or not as built, or notes
 * that moved under a step before or after it was sent. */
import type { Hex } from 'vaults-core/core/crypto.js';

import type { VaultStage } from './vault-doors.js';
import {
  PaymentLandedUnrecorded,
  PaymentNotAsBuilt,
  PaymentNotYetSeen,
  PaymentRefusedOnChain
} from './vault-payment-in-flight.js';

/** A merge of the vault's notes may have been sent and this device has not seen it land; nothing left the vault,
 * and no other step leaves it from this browser until the chain shows it. */
export class MergeNotYetSeen extends Error {
  constructor(
    readonly vault: Hex,
    why?: string
  ) {
    super(
      "the merge of this vault's notes may have been sent and this device has " +
        `not seen it land${why === undefined ? '' : ` (${why})`}. Nothing left the vault either way. This browser keeps ` +
        "a locked record of it, and the next payment out of this vault from here adds it to the vault's record once " +
        'the chain shows it. Until then, no other payment leaves this vault from this browser.'
    );
    this.name = 'MergeNotYetSeen';
  }
}

/** **THE MERGE LANDED, AND THE VAULT'S RECORD WAS NOT WRITTEN.** The next look from this browser writes it. */
export class MergeLandedUnrecorded extends Error {
  constructor(
    readonly vault: Hex,
    readonly transactionHash: string,
    why: string
  ) {
    super(
      `the merge of this vault's notes landed${transactionHash === '' ? '' : ` (${transactionHash})`} and the ` +
        `vault's record could not be written (${why}). Nothing left the vault. This browser keeps a locked record of ` +
        'it, and the next payment out of this vault from here writes the record.'
    );
    this.name = 'MergeLandedUnrecorded';
  }
}

/** **A TRANSACTION UNDER THIS MERGE'S NAME IS ON THE CHAIN, AND IT IS NOT THE MERGE THIS DEVICE BUILT.** */
export class MergeNotAsBuilt extends Error {
  constructor(
    readonly vault: Hex,
    readonly transactionHash: string,
    why: string
  ) {
    super(
      `the chain holds a transaction under this merge's name${transactionHash === '' ? '' : ` (${transactionHash})`} ` +
        `that is not the merge this device built: ${why}. The vault's record is not changed for it now. If the ` +
        "vault's record still holds the notes it spent once the chain no longer does, the record has to be rebuilt " +
        "from the company's records before this device spends them."
    );
    this.name = 'MergeNotAsBuilt';
  }
}

/** A merge the chain took and refused: the vault holds the notes it would have combined, and it is let go at once. */
export class MergeRefusedOnChain extends Error {
  constructor(
    readonly vault: Hex,
    readonly transactionHash: string
  ) {
    super(
      `the chain refused the merge of this vault's notes${transactionHash === '' ? '' : ` (${transactionHash})`}, so the ` +
        'vault still holds them as they were. Nothing left the vault. Try again.'
    );
    this.name = 'MergeRefusedOnChain';
  }
}

/** The vault's notes moved under a step before it was sent: another step landed first; nothing was written down or
 * sent, and the step is planned again from the record as it stands. */
export class NotesMovedUnderAStep extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotesMovedUnderAStep';
  }
}

/** A step sent and overtaken: another step spent a note it spends and landed first, so nothing left the vault for
 * it; that step is recorded as the chain holds it and this one planned again. */
export class StepOvertaken extends NotesMovedUnderAStep {
  constructor(
    readonly vault: Hex,
    what: string
  ) {
    super(
      `${what} did not land: another step out of this vault spent a note it spends and landed first, and that step ` +
        `is recorded as the chain holds it. Nothing left the vault for ${what}. Plan it again from the record as it is now.`
    );
    this.name = 'StepOvertaken';
  }
}

/* How a step out of the vault is spoken of: its refusals once it may have been sent and the stages a person watches;
 * a payment pays a person, a merge only reshapes the vault's notes. */
export interface StepWords {
  readonly what: string;
  readonly writing: VaultStage;
  readonly building: VaultStage;
  readonly sending: VaultStage;
  readonly waiting: VaultStage;
  readonly recording: VaultStage;
  notYetSeen(vault: Hex, why?: string): Error;
  refusedOnChain(vault: Hex, transactionHash: string): Error;
  landedUnrecorded(vault: Hex, transactionHash: string, why: string): Error;
  notAsBuilt(vault: Hex, transactionHash: string, why: string): Error;
}

export const A_PAYMENT: StepWords = {
  what: 'this payment',
  writing: 'writing the payment down',
  building: 'building the payment',
  sending: 'sending the payment',
  waiting: 'waiting for the payment',
  recording: 'recording the payment',
  notYetSeen: (vault, why) => new PaymentNotYetSeen(vault, why),
  refusedOnChain: (vault, hash) => new PaymentRefusedOnChain(vault, hash),
  landedUnrecorded: (vault, hash, why) => new PaymentLandedUnrecorded(vault, hash, why),
  notAsBuilt: (vault, hash, why) => new PaymentNotAsBuilt(vault, hash, why)
};

export const A_MERGE: StepWords = {
  what: 'this merge',
  writing: 'writing the merge down',
  building: 'building the merge',
  sending: 'sending the merge',
  waiting: 'waiting for the merge',
  recording: 'recording the merge',
  notYetSeen: (vault, why) => new MergeNotYetSeen(vault, why),
  refusedOnChain: (vault, hash) => new MergeRefusedOnChain(vault, hash),
  landedUnrecorded: (vault, hash, why) => new MergeLandedUnrecorded(vault, hash, why),
  notAsBuilt: (vault, hash, why) => new MergeNotAsBuilt(vault, hash, why)
};
