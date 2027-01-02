/**
 * The wallet, in the form the converter's library asks for. It pays for the one conversion it was given, after reading
 * it, and sends nothing else.
 */
import { ErrorCodes } from '@midnightntwrk/dapp-connector-api';
import { Transaction } from '@midnightntwrk/ledger-v9';
import {
  createLedger9MidnightProvider,
  createLedger9WalletProvider,
  LedgerTransaction,
  type PublicDataProvider
} from '@midnightntwrk/midnight-js-types';
import type { FinalizedTx, SignSegment } from '@midnightntwrk/wallet-sdk';
import type { ConverterProviders, ConverterRequest } from 'native-token-converter';
import { toBase64 } from 'vaults-core/core/base64-bytes.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { dustCoinsSpentBy } from 'vaults-core/midnight/fee-ceiling.js';
import { deadlineOf, INTENT_LIFETIME_MS, mayLandUntil } from 'vaults-core/midnight/intent-lifetime.js';
import { poolRefusalOf } from 'vaults-core/midnight/node-refusal.js';

import { checkedByTheLedger } from '../../chain/a-finished-call-checked.js';
import { BalanceRefused, saysNotEnough, shortOf } from '../../chain/balance-refused.js';
import { carriedBy } from '../../chain/carried.js';
import { type CoinsInHand, leftBy, type TheDoorOut } from '../../chain/coins-in-hand.js';
import type { FacadeForBalancing } from '../../chain/deposit-paid-here.js';
import type { RunningWallet } from '../../chain/running-wallet.js';
import { feeFromRecipe, unsignedUnshieldedInputs } from '../../chain/send-recipe.js';
import {
  type OwnMoney,
  proven,
  refuseWhatIsAlreadyOurs,
  whatLeavesThisWallet
} from '../../chain/what-leaves-this-wallet.js';
import { nameOf } from '../../lib/failure-text.js';
import type { WhyNotPaid } from './conversion-asked.js';
import { onlyThisConversion } from './only-this-conversion.js';

/**
 * This wallet paid nothing. `code` is one of the wallet connector's codes, from which the library knows that no
 * finished payment exists.
 */
export class NothingWasPaid extends Error {
  readonly code: string;
  readonly why: WhyNotPaid;
  readonly short: ReturnType<typeof shortOf>;
  constructor(why: WhyNotPaid, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'NothingWasPaid';
    this.why = why;
    this.code = why === 'not-enough' ? ErrorCodes.InsufficientFunds : ErrorCodes.Rejected;
    this.short = shortOf(options?.cause);
  }
}

/** The running wallet of the account that pays, and who answers for the person. */
export interface ConversionPayer {
  readonly networkId: string;
  readonly facade: Pick<
    FacadeForBalancing,
    'adoptTransaction' | 'balanceUnboundTransaction' | 'signRecipe' | 'finalizeRecipe' | 'submitTransaction' | 'revert'
  >;
  readonly untilRead: RunningWallet['untilRead'];
  /** Chooses the coins and sets them aside, so that no other payment of this wallet uses them. */
  readonly inHand: RunningWallet['send'];
  readonly refused: RunningWallet['refused'];
  readonly own: OwnMoney;
  readonly signSegment: SignSegment;
  /** Shows the person the fee, in SPECKs, and is true only on their yes. */
  readonly confirm: (fee: bigint) => Promise<boolean>;
  readonly door: TheDoorOut;
}

/** A conversion that is paid, signed and finished, and has not left. */
interface Finished {
  readonly coins: CoinsInHand<unknown>;
  readonly handle: FinalizedTx;
  readonly bytes: Uint8Array;
}

/** Logs that coins could not be given back. The payment they were for was still not sent. */
export const notGivenBack = (why: unknown): void => {
  console.warn('The coins of a conversion that was not sent were not given back.', nameOf(why));
};

/** Runs one step while coins are set aside. If the step fails, the coins are given back once. */
async function orGivenBack<T>(coins: CoinsInHand<unknown>, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (cause) {
    await coins.giveBack().catch(notGivenBack);
    throw cause;
  }
}

/** Pays for the call in `handed`: reads it, asks the person, signs and finishes it. Nothing has left when this answers. */
async function paidFor(payer: ConversionPayer, request: ConverterRequest, handed: Uint8Array): Promise<Finished> {
  const { facade, own } = payer;
  const pays = request.kind === 'wrap' ? 'unshielded' : 'shielded';
  const call = proven(handed);
  refuseWhatIsAlreadyOurs(call, own);
  const expires = deadlineOf(call);
  if (expires === null)
    throw new BalanceRefused('this wallet could not read until when it can be sent. Nothing has been paid.');
  /*
   * The time this try can land by was just recorded from the same clock. The call must not be able to land after that
   * time.
   */
  if (expires > mayLandUntil(Date.now() + INTENT_LIFETIME_MS))
    throw new BalanceRefused('the clock of this device was set back while it was being made. Nothing has been paid.');
  await payer.untilRead([pays, 'dust']);
  /*
   * What the wallet adds expires together with the call, so no part of the payment can land after the recorded time.
   */
  const coins = await payer.inHand(
    () =>
      facade.balanceUnboundTransaction(facade.adoptTransaction(handed, 'Unbound'), {
        ttl: new Date(expires),
        tokenKindsToBalance: [pays, 'dust']
      }),
    (booked) => facade.revert(booked)
  );
  const recipe = coins.chosen;
  const signed = await orGivenBack(coins, async () => {
    const reading = whatLeavesThisWallet(handed, recipe, own);
    onlyThisConversion(handed, request, reading, own);
    if (feeFromRecipe(recipe) !== reading.fee)
      throw new BalanceRefused('this wallet could not read the fee it was about to pay. Nothing has been paid.');
    if (!(await payer.confirm(reading.fee)))
      throw new NothingWasPaid('declined', 'you did not approve the network fee, so nothing was signed or sent');
    const withSignatures = await facade.signRecipe(recipe, payer.signSegment);
    if (unsignedUnshieldedInputs(withSignatures) > 0)
      throw new BalanceRefused('this wallet did not sign for all it spends. Nothing has been paid.');
    return withSignatures;
  });
  const handle = await facade.finalizeRecipe(signed).catch((cause: unknown) => {
    /* The wallet library has given the coins back itself. */
    coins.over();
    throw cause;
  });
  return orGivenBack(coins, async () => {
    checkedByTheLedger(handle, recipe.blockData, { networkId: payer.networkId, now: new Date() });
    return { coins, handle, bytes: handle.serialize() };
  });
}

/** Every way a payment stops before it is finished, as the library and the page are told it. */
const nothingWasPaid = (cause: unknown): NothingWasPaid => {
  if (cause instanceof NothingWasPaid) return cause;
  if (saysNotEnough(cause))
    return new NothingWasPaid('not-enough', 'this wallet does not hold enough for it', { cause });
  return new NothingWasPaid(cause instanceof BalanceRefused ? 'refused' : 'failed', messageOf(cause), { cause });
};

/** One conversion's wallet, for the library's providers. */
export interface ConversionWallet extends Pick<ConverterProviders, 'walletProvider' | 'midnightProvider'> {
  /** Whether the finished transaction was handed to the network. */
  readonly hasLeft: () => boolean;
  /** The same indexer, but waiting for a transaction stops at once when this run has ended and nothing was sent. */
  readonly heardBy: (indexer: PublicDataProvider) => PublicDataProvider;
  /** Lets nothing more leave, and gives back the coins of what was finished and did not. */
  readonly end: () => Promise<void>;
}

/** The wallet that pays for `request` and for nothing else. */
export function walletThatPaysFor(request: ConverterRequest, payer: ConversionPayer): ConversionWallet {
  let finished: Finished | null = null;
  let isLeft = false;
  let isOver = false;
  let tellOver!: () => void;
  const overUnsent = new Promise<void>((resolve) => {
    tellOver = resolve;
  });

  const end = async (): Promise<void> => {
    isOver = true;
    if (isLeft) return;
    tellOver();
    const held = finished;
    finished = null;
    await held?.coins.giveBack();
  };

  const sent = async (tx: { serialize(): Uint8Array }): Promise<string> => {
    const ready = finished;
    if (ready === null || isLeft || toBase64(tx.serialize()) !== toBase64(ready.bytes))
      throw new Error('this is not the transaction this wallet finished, so it was not sent');
    await leftBy(ready.coins, payer.door).catch(async (cause: unknown) => {
      await end().catch(notGivenBack);
      throw cause;
    });
    /*
     * The run may have ended while the person was asked or the wallet was saved. Its coins were then already given
     * back.
     */
    if (isOver) {
      await payer.door.notLeft?.();
      throw new Error('this conversion was over before it left');
    }
    isLeft = true;
    try {
      return await payer.facade.submitTransaction(ready.handle);
    } catch (cause) {
      const refusal = poolRefusalOf(cause);
      if (refusal !== null) payer.refused(refusal, dustCoinsSpentBy(carriedBy(ready.handle)));
      throw cause;
    } finally {
      ready.coins.over();
    }
  };

  return {
    walletProvider: createLedger9WalletProvider({
      getCoinPublicKey: () => payer.own.zswap.coinPublicKey,
      getEncryptionPublicKey: () => payer.own.zswap.encryptionPublicKey,
      balanceTx: async (tx) => {
        try {
          finished = await paidFor(payer, request, tx.deserialize({ v9: Transaction }).serialize());
        } catch (cause) {
          throw nothingWasPaid(cause);
        }
        return LedgerTransaction.fromBytes('v9', 'Finalized', finished.bytes);
      }
    }),
    midnightProvider: createLedger9MidnightProvider(sent),
    hasLeft: () => isLeft,
    heardBy: (indexer) =>
      Object.create(indexer, {
        watchForTxData: {
          value: (...asked: Parameters<PublicDataProvider['watchForTxData']>) =>
            Promise.race([
              indexer.watchForTxData(...asked),
              overUnsent.then(() => {
                throw new Error('nothing of this conversion left, so nothing is waited for');
              })
            ])
        }
      }),
    end
  };
}
