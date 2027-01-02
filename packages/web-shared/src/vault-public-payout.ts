/* A public payment out of a company's vault, and the failure that says it may have been sent. */
import type { AccountAddress } from 'midnight-identity/profile/company-label';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type {
  PrivatePaymentOnTheWire,
  PrivatePaymentOrderOnTheWire
} from 'vaults-core/midnight/private-payment-wire.js';

import {
  handedOver,
  type HandOver,
  refusedBeforeSending,
  saysNothingWasSent,
  THE_CHAIN_IS_THE_RECORD
} from './hand-over.js';
import { lineHere, refuseWhenPaid } from './line-paid-here.js';
import { refuseUnlessPayableNow } from './payment-payable-now.js';
import {
  badProofPointedOn,
  madeAgainHere,
  type PaymentsProving,
  PROVED_HERE,
  sentHere
} from './payment-proved-where-chosen.js';
import { type ChainHereDoors, type Pacing, until, type VaultOnChainDoors } from './vault-doors.js';
import { fundableOrThrow } from './vault-fundable-here.js';
import { chainAtOneBlockHere } from './vault-read-here.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/** A public payment may have been sent and this device has not seen it recorded; raised for every failure after the
 * send began, so no screen reads it as a payment that did not happen. Nothing on this device needs rebuilding. */
export class PublicPaymentNotYetSeen extends Error {
  constructor(
    readonly vault: Hex,
    why?: string
  ) {
    super(
      'the payment may have been sent and this device has not seen it land' +
        `${why === undefined ? '' : ` (${why})`}, so it may still land. Do not pay this person again: open the run ` +
        'later, and it shows them paid once the chain does.'
    );
    this.name = 'PublicPaymentNotYetSeen';
  }
}

/** What a public payment is sent and looked for with. */
interface PublicPayoutDoors extends Pacing {
  /** Where the payout goes: from the person's own wallet, or through the service the company hosts itself. */
  readonly handOver: HandOver;
  readonly builder: VaultBuilderClient;
  readonly account: AccountAddress;
  readonly onChain: VaultOnChainDoors['onChain'];
  readonly indexer: ChainHereDoors['indexer'];
  readonly now?: () => Date;
  /** Where this act's payments are proved; absent, on this device. */
  readonly proving?: PaymentsProving;
}

/** Whether the company's account shows this payment made now; a read that failed is not a yes. */
const recordedAsPaid = async (
  doors: PublicPayoutDoors,
  vault: Hex,
  { leaf }: PrivatePaymentOnTheWire
): Promise<boolean> => (await lineHere(doors, vault, leaf))?.paid === true;

/**
 * Pays one person publicly out of the company's vault against an approved round, done when the account records it: the same
 * record that refuses paying them twice.
 * @throws PersonPaidAlready when the account records them as paid; NotProvedHere when neither its service nor this device proved it
 */
export function payPubliclyFromCompanyVault(
  doors: PublicPayoutDoors,
  input: { readonly order: PrivatePaymentOrderOnTheWire; readonly payment: PrivatePaymentOnTheWire }
): Promise<void> {
  return madeAgainHere(doors.proving, input.payment.leaf, () => paidPublicly(doors, input));
}

async function paidPublicly(
  doors: PublicPayoutDoors,
  input: { readonly order: PrivatePaymentOrderOnTheWire; readonly payment: PrivatePaymentOnTheWire }
): Promise<void> {
  const { order, payment } = input;
  const vault = order.vault.toLowerCase() as Hex;
  if (payment.kind !== 'unshielded') {
    throw refusedBeforeSending(
      new Error('this payment is not a public one, so it is not paid publicly. Nothing was sent.')
    );
  }
  refuseUnlessPayableNow((doors.now ?? (() => new Date()))(), order, payment);
  doors.progress?.('reading the chain');
  const answer = await fundableOrThrow(doors, vault);
  if (answer.of === 'not-on-chain') {
    throw new Error(
      'the chain, as this device read it, does not show this vault, so nothing is paid out of it. Nothing was ' +
        `sent. Reason: ${answer.why}`
    );
  }
  if (answer.of !== 'fundable') {
    throw new Error(
      'No payment can be made out of this vault yet, so none was prepared or recorded. Nothing was ' +
        `sent. Reason: ${answer.why}`
    );
  }
  const { account, ...chain } = await chainAtOneBlockHere(doors, vault);
  await refuseWhenPaid(doors, vault, payment.leaf, chain);

  doors.progress?.('building the payment');
  const { payments: _all, ...round } = order;
  const { built, provedAt } = await (doors.proving ?? PROVED_HERE).proved({
    leaf: payment.leaf,
    build: (prover, stop) =>
      doors.builder.payoutPublicly(
        { vault, account, order: round, payment, chain, ...(prover === undefined ? {} : { prover }) },
        stop
      )
  });

  doors.progress?.('sending the payment');
  try {
    await sentHere(doors.proving, payment.leaf, () =>
      handedOver(doors.handOver, {
        tx: built.tx,
        call: { kind: 'public-payout', contract: vault, circuit: 'payoutUnshielded', account: doors.account },
        before: THE_CHAIN_IS_THE_RECORD,
        shown: () => recordedAsPaid(doors, vault, payment)
      })
    );
  } catch (e) {
    if (saysNothingWasSent(e)) throw badProofPointedOn(e, provedAt);
    /* It may have left all the same: the account's own record says whether this person is paid. */
    if (await recordedAsPaid(doors, vault, payment)) return;
    throw new PublicPaymentNotYetSeen(vault, messageOf(e));
  }

  /* ---- from here the money may have moved, and every failure says so ---- */
  doors.progress?.('waiting for the payment');
  const recorded = await until(doors, async () => ((await recordedAsPaid(doors, vault, payment)) ? true : null)).catch(
    (e: unknown) => {
      throw new PublicPaymentNotYetSeen(vault, messageOf(e));
    }
  );
  if (recorded === null) throw new PublicPaymentNotYetSeen(vault);
  doors.progress?.('done');
}
