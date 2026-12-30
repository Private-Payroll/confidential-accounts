/** A payment out of a vault while it is on its way: what this device keeps of it, its doors, its failures and when it can
 * still land. */
import type { RecordsOfOne } from 'midnight-identity/store';
import type { Hex } from 'vaults-core/core/crypto.js';
import { mayLandUntil } from 'vaults-core/midnight/intent-lifetime.js';
import type { Note } from 'vaults-core/midnight/vault-notes.js';

import type { HandOver } from './hand-over.js';
import {
  type InFlightOpener,
  type Kept,
  type KeptOnThisDevice,
  sealedOnThisDevice
} from './in-flight-on-this-device.js';
import type { PaymentsProving } from './payment-proved-where-chosen.js';
import { DEPOSIT_TIME_TO_LIVE_MS } from './private-deposit-in-flight.js';
import type { NoteOnTheWire } from './vault-builder.js';
import { type ChainHereDoors, type PoolDoors } from './vault-doors.js';
import type { RebuildDoors } from './vault-notes-here.js';
import { timeShown } from './vault-step-reads.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/* ------------------------------------------------------------ a payment out */

/** One person's payment in one approved proposal, each as the chain names it. */
export interface PaidByAPayment {
  readonly proposal: string;
  readonly leaf: string;
}

/** A private payment handed over to be sent and not yet in the vault's record, sealed on this device until it is. It keeps
 * what nothing else gives back: the change coin, or its transaction's identifiers, the only names a landed payment has. */
export interface PaymentInFlight {
  /** The note the payment spends first. */
  readonly spent: { readonly nonce: Hex; readonly token: Hex; readonly value: string };
  /** Every further note it spends, in place order; absent or empty when it spends one. */
  readonly further?: readonly { readonly nonce: Hex; readonly token: Hex; readonly value: string }[];
  readonly amount: string;
  /** What the payment gives back to the vault, or `null` when it spends the note exactly; a merge's one coin. */
  readonly change: NoteOnTheWire | null;
  /** A merge of the vault's own notes, which sends nothing out; absent on a payment. */
  readonly merge?: true;
  /** When this was written, in milliseconds: after the payment was built and before it was sent. */
  readonly recordedAt: number;
  /** Whose payment it is: the approved proposal and the person's leaf in it. Absent on a merge, whose notes say it. */
  readonly pays?: PaidByAPayment;
  /** Every identifier the chain knows the transaction by, read before the send. This and what follows are absent only on a
   * record from before they were kept. */
  readonly identifiers?: readonly string[];
  /** When the same transaction can no longer land, epoch ms, read from its bytes before any fee. */
  readonly timeToLive?: number;
  /** The same transaction, finished (base64): the very bytes every press sends. */
  readonly transaction?: string;
  /** When a fee a payer may have added to it can no longer land, epoch ms; absent while none can have been added. */
  readonly feeUntil?: number;
  /** The proof server that proved it; absent when this device did. */
  readonly provedAt?: string;
  /** When a payer that said no said it can pay again, epoch ms; absent when it named no time, or none was asked. */
  readonly payerFreeAt?: number;
}

/** One payment in flight per vault on this device, changed or forgotten only under the claim it was kept with. */
export type PaymentsInFlight = KeptOnThisDevice<PaymentInFlight>;

export interface PaymentSettlingDoors extends PoolDoors {
  readonly builder: VaultBuilderClient;
  readonly indexer: ChainHereDoors['indexer'];
  /** Where this device keeps a payment it has sent until the vault's record shows it. */
  readonly inFlight: PaymentsInFlight;
  /** This device's own seat as its believed directory holds it: a rebuild on the way to a payment files only what its role may file. */
  readonly seatHere: RebuildDoors['seatHere'];
  /** Where this act's payments are proved; absent, on this device. */
  readonly proving?: PaymentsProving;
}

/** What a step out of a vault is sent with, beside what settles it. */
export interface PayoutDoors extends PaymentSettlingDoors {
  readonly now?: () => Date;
  /** Where each finished call goes: from the person's own wallet, or through the service the company hosts itself. */
  readonly handOver: HandOver;
}

/** A step kept on its way whose notes the chain still shows unspent, and the time of the block that shows it. */
export interface StepOnItsWay {
  readonly step: Kept<PaymentInFlight>;
  readonly blockTime: number;
}

/** An earlier step out of this vault may still land, so no other note is chosen. `unread`: held until the chain can be read,
 * whatever the time. `mayGoAgain`: the kept step, whose notes the chain shows unspent, so its very bytes may go again. */
export class PaymentStillInFlight extends Error {
  readonly unread: boolean;
  readonly mayGoAgain?: StepOnItsWay;
  constructor(
    readonly vault: Hex,
    readonly until: number,
    why?: string,
    held: { readonly unread?: boolean; readonly mayGoAgain?: StepOnItsWay; readonly named?: string } = {}
  ) {
    const at = timeShown(until);
    super(
      `${held.named ?? 'an earlier payment out of this vault from this browser'} is not in the ` +
        `vault's record yet${why === undefined ? '' : ` (${why})`}, so no other payment is made from here until it is. ` +
        'Nothing new was prepared or sent. Try again in a minute: once the chain shows it, it is recorded first. ' +
        (held.unread === true
          ? 'The chain could not be read just now. This payment stays held, and no other payment leaves this vault from ' +
            'here, until it can be.'
          : `If the chain has not shown it by ${at}, it never will, and after then payments go ahead as soon as this ` +
            "vault's history can be read.")
    );
    this.name = 'PaymentStillInFlight';
    this.unread = held.unread === true;
    if (held.mayGoAgain !== undefined) this.mayGoAgain = held.mayGoAgain;
  }
}

/** Another tab of this browser started a payment out of this vault a moment ago, so this one stops before it is sent. */
export class PaymentStartedElsewhere extends Error {
  constructor(readonly vault: Hex) {
    super(
      'another payment out of this vault started in another tab or window of this browser a moment ago, so this ' +
        'press sent nothing. When the other one has finished, open the run again, and pay this person only if it still ' +
        'shows them unpaid.'
    );
    this.name = 'PaymentStartedElsewhere';
  }
}

/** The payment may have been sent and this device has not seen it land. Raised for every failure once sending began, so no
 * screen reads it as a payment that did not happen. */
export class PaymentNotYetSeen extends Error {
  constructor(
    readonly vault: Hex,
    why?: string
  ) {
    super(
      'the payment may have been sent and this device has not seen it land' +
        `${why === undefined ? '' : ` (${why})`}, so it may still land. Open the run later, and it shows this person ` +
        'paid once the chain does. Paying them again from this browser sends this same payment, never a second one; do ' +
        'not pay them from anywhere else. This browser keeps a locked record of the payment, and the ' +
        "next payment out of this vault from here adds it to the vault's " +
        'record once the chain shows it. Until then, no other payment leaves this vault from this browser.'
    );
    this.name = 'PaymentNotYetSeen';
  }
}

/** The payment landed and the vault's record was not written: the person is paid, and the sealed note of the payment is
 * kept for the next look from this browser to write the record. */
export class PaymentLandedUnrecorded extends Error {
  constructor(
    readonly vault: Hex,
    readonly transactionHash: string,
    why: string
  ) {
    super(
      `the payment landed${transactionHash === '' ? '' : ` (${transactionHash})`} and the vault's record could not ` +
        `be written (${why}). The person is paid: do not pay them again. This browser keeps a locked record of the ` +
        'payment, and the next payment out of this vault from here writes ' +
        'the record.'
    );
    this.name = 'PaymentLandedUnrecorded';
  }
}

/** A transaction under this payment's name is on the chain and is not the payment this device built: nothing is recorded
 * from it, and waiting will not change what it says. */
export class PaymentNotAsBuilt extends Error {
  constructor(
    readonly vault: Hex,
    readonly transactionHash: string,
    why: string
  ) {
    super(
      `the chain holds a transaction under this payment's name${transactionHash === '' ? '' : ` (${transactionHash})`} that is not the payment this ` +
        `device built: ${why}. The vault's record is not changed for it now. Do not pay this person again until the ` +
        "run shows whether they were paid. If the vault's record still holds the note it spent once the chain no " +
        "longer does, the record has to be rebuilt from the company's records before this device spends that note."
    );
    this.name = 'PaymentNotAsBuilt';
  }
}

/** A payment the chain refused: its transaction is on the chain, its payout from this vault did not take effect, so no
 * money left by it and it is let go at once. */
export class PaymentRefusedOnChain extends Error {
  constructor(
    readonly vault: Hex,
    readonly transactionHash: string
  ) {
    super(
      `the chain refused the payment${transactionHash === '' ? '' : ` (${transactionHash})`}, so no money left the ` +
        'vault by it and nobody was paid by it. The run shows whether this person is still owed: open it again before ' +
        'paying them.'
    );
    this.name = 'PaymentRefusedOnChain';
  }
}

/** A note as the page's vault worker is handed one: its value written as whole digits. */
export const wireOf = (n: Note): NoteOnTheWire => ({
  nonce: n.nonce,
  token: n.token,
  value: n.value.toString(),
  ...(n.createdIn === undefined ? {} : { createdIn: n.createdIn })
});
export const noteOf = (n: NoteOnTheWire): Note => ({
  nonce: n.nonce,
  token: n.token,
  value: BigInt(n.value),
  ...(n.createdIn === undefined ? {} : { createdIn: n.createdIn })
});

/** What a payment kept on this device left, once it is settled. */
export type PaymentSettled =
  | {
      readonly state:
        | 'none'
        | 'already-recorded'
        | 'never-landed'
        | 'spent-elsewhere'
        | 'not-matched'
        | 'overtaken'
        | 'paid-otherwise';
    }
  | { readonly state: 'recorded'; readonly createdIn: Hex | null };

/** The one circuit of the vault a payment out of it calls. */
export const A_PAYOUT: readonly string[] = ['payout'];

/** The one circuit of the vault a merge of its notes calls. */
export const A_MERGE_CALL = 'mergeNotes';

/** When a payment on its way can no longer land, as a person is told it: its own transaction's end with the margin, or for a
 * record that kept none, the longest any payment lives from when it was kept. */
export const paymentLandsBy = (p: Pick<PaymentInFlight, 'recordedAt' | 'timeToLive'>): number =>
  typeof p.timeToLive === 'number' && Number.isFinite(p.timeToLive)
    ? mayLandUntil(p.timeToLive)
    : p.recordedAt + DEPOSIT_TIME_TO_LIVE_MS;

/** Where this person's payments on their way from this device are kept. */
export const paymentsInFlight = (records: RecordsOfOne, me: InFlightOpener): PaymentsInFlight =>
  sealedOnThisDevice<PaymentInFlight>(records, me, 'payment', paymentLandsBy);
