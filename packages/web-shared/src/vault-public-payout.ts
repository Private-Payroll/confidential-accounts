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
import { refuseUnlessPayableNow } from './payment-payable-now.js';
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

interface PublicPayoutDoors extends Pacing {
  /** Where the payout goes: from the person's own wallet, or through the service the company hosts itself. */
  readonly handOver: HandOver;
  readonly builder: VaultBuilderClient;
  readonly account: AccountAddress;
  readonly onChain: VaultOnChainDoors['onChain'];
  readonly indexer: ChainHereDoors['indexer'];
  readonly now?: () => Date;
  /** Whether the company's account records this payment as made, asked again after it is sent; `null` when this
   * deployment cannot say. */
  readonly paidYet: () => Promise<boolean | null>;
}

/** Pays one person publicly out of the company's vault against a round the company approved; done when the account
 * records it, the same record that refuses paying them twice. Nothing on this device changes. */
export async function payPubliclyFromCompanyVault(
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
  const chain = await chainAtOneBlockHere(doors, vault);

  doors.progress?.('building the payment');
  const { payments: _all, ...round } = order;
  const built = await doors.builder.payoutPublicly({
    vault,
    account: chain.account,
    order: round,
    payment,
    chain: {
      blockHash: chain.blockHash,
      vaultState: chain.vaultState,
      zswapState: chain.zswapState,
      parameters: chain.parameters,
      accountState: chain.accountState
    }
  });

  doors.progress?.('sending the payment');
  try {
    await handedOver(doors.handOver, {
      tx: built.tx,
      call: { kind: 'public-payout', contract: vault, circuit: 'payoutUnshielded', account: doors.account },
      before: THE_CHAIN_IS_THE_RECORD
    });
  } catch (e) {
    if (saysNothingWasSent(e)) throw e;
    /* It may have left all the same: the account's own record says whether this person is paid. */
    if (await recordedAsPaid(doors)) return;
    throw new PublicPaymentNotYetSeen(vault, messageOf(e));
  }

  /* ---- from here the money may have moved, and every failure says so ---- */
  doors.progress?.('waiting for the payment');
  const recorded = await until(doors, async () => ((await recordedAsPaid(doors)) ? true : null)).catch((e: unknown) => {
    throw new PublicPaymentNotYetSeen(vault, messageOf(e));
  });
  if (recorded === null) throw new PublicPaymentNotYetSeen(vault);
  doors.progress?.('done');
}

/** Whether the company's account shows this payment made now; a read that failed is not a yes. */
async function recordedAsPaid(doors: Pick<PublicPayoutDoors, 'paidYet'>): Promise<boolean> {
  const [read] = await Promise.allSettled([doors.paidYet()]);
  return read.status === 'fulfilled' && read.value === true;
}
