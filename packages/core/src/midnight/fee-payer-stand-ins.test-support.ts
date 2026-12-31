/** Stand-ins for the wallet SDK the fee payer drives: the wallet itself, and the failures the SDK rejects with. */
import { SerializedTransaction } from '@midnightntwrk/wallet-sdk';
import { SubmissionError } from '@midnightntwrk/wallet-sdk/capabilities/submission';
import { WalletError } from '@midnightntwrk/wallet-sdk/dust/v2';
import type { LifecycleEntry } from '@midnightntwrk/wallet-sdk/facade';
import { NodeClientError } from '@midnightntwrk/wallet-sdk/node-client/effect';
import { StartMaterial } from '@midnightntwrk/wallet-sdk/runtime/abstractions';
import { Data, Effect, Option } from 'effect';

import type { SponsorWallet, SponsorWalletHeld } from './sponsor.js';

const STEPS = [
  'handleOf',
  'ledgerTransactionOf',
  'balanceFinalizedTransaction',
  'finalizeRecipe',
  'revert',
  'estimateFee',
  'paidFee',
  'balances',
  'lifecycle'
] as const satisfies readonly (keyof SponsorWallet)[];

/**
 * A stand-in wallet for the fee payer, checked to carry every step the fee payer takes.
 *
 * @param standIn The test's own steps.
 * @returns The stand-in, as the fee payer reads it.
 * @throws {Error} When a step is missing.
 */
export const sponsorWalletStandIn = (standIn: object): SponsorWallet => {
  const complete = (wallet: object): wallet is SponsorWallet =>
    STEPS.every((step) => typeof Reflect.get(wallet, step) === 'function');
  if (!complete(standIn)) throw new Error('the stand-in wallet lacks a step the fee payer takes');
  return standIn;
};

/** Where a wallet is held that is never built again and has given no fee; a test says what of it is otherwise. */
export const heldAsItIs: SponsorWalletHeld = {
  next: () => null,
  recover: () => undefined,
  waits: () => false,
  feeGiven: () => Promise.resolve(),
  lastFeeEnds: () => null,
  noFeeBefore: () => null,
  neverLanded: () => undefined,
  save: () => Promise.resolve()
};

/**
 * A lifecycle record as the wallet SDK reads it.
 *
 * @param identifiers The transaction's identifiers.
 * @param status What has become of it.
 * @returns The record.
 */
export const lifecycleEntry = (identifiers: readonly string[], status: LifecycleEntry['status']): LifecycleEntry => ({
  identifiers,
  transaction: Option.none(),
  submittedAt: Option.none(),
  authoredFor: Option.none(),
  status
});

const rejectionOf = (failure: unknown): Promise<unknown> =>
  Effect.runPromise(Effect.fail(failure)).then(
    () => {
      throw new Error('the stand-in did not fail');
    },
    (e: unknown) => e
  );

/**
 * The error a submission rejects with when the node refuses it at its door, with the node's code and data.
 *
 * @param code The node's JSON-RPC code.
 * @param data The node's data, such as `Custom error: 170`.
 * @returns The rejection, as the wallet SDK's promise gives it.
 */
export function refusedAtTheDoor(code: number, data?: string): Promise<unknown> {
  const answer = { code, message: `${code}: refused${data ? `: ${data}` : ''}`, data };
  const txData = SerializedTransaction.of(new Uint8Array(1));
  const inner = new NodeClientError.SubmissionError({
    message: 'Transaction submission failed',
    txData,
    cause: answer
  });
  return rejectionOf(new SubmissionError({ message: 'Transaction submission error', cause: inner }));
}

/**
 * The error a submission rejects with when the node lets go of a transaction it had already taken in.
 *
 * @param as Whether the node says it is invalid now, or that another took its place.
 * @returns The rejection, as the wallet SDK's promise gives it.
 */
export function letGoLater(as: 'invalid' | 'usurped'): Promise<unknown> {
  const said = { message: `the transaction was ${as}`, txData: SerializedTransaction.of(new Uint8Array(1)) };
  const cause =
    as === 'invalid'
      ? new NodeClientError.TransactionInvalidError(said)
      : new NodeClientError.TransactionUsurpedError(said);
  return rejectionOf(new SubmissionError({ message: 'Transaction submission error', cause }));
}

/**
 * The error a submission rejects with when no connection to the node was made, so nothing was sent.
 *
 * @returns The rejection, as the wallet SDK's promise gives it.
 */
export const neverReached = (): Promise<unknown> =>
  rejectionOf(
    new SubmissionError({
      message: 'Transaction submission error',
      cause: new NodeClientError.ConnectionError({ message: 'the node did not answer the connection' })
    })
  );

/* The DUST wallet's own cause for trees at no recent block; the SDK does not export its class. */
class DustTreesNotAtBlock extends Data.TaggedError('DustTreesNotAtBlock') {}

/**
 * The error a DUST wallet rejects a balance with when its trees are not at a recent block.
 *
 * @returns The rejection, as the wallet SDK's promise gives it.
 */
export const dustCannotDate = (): Promise<unknown> =>
  rejectionOf(
    new WalletError.SyncWalletError({ message: 'No Dust spend can be dated yet', cause: new DustTreesNotAtBlock() })
  );

/**
 * The error a DUST wallet rejects with for a sync failure of any other kind.
 *
 * @returns The rejection, as the wallet SDK's promise gives it.
 */
export const dustSyncFailed = (): Promise<unknown> =>
  rejectionOf(new WalletError.SyncWalletError({ message: 'the indexer closed the DUST events' }));

/**
 * The error a wallet rejects with when it holds no key material.
 *
 * @returns The rejection, as the wallet SDK's promise gives it.
 */
export const noKeyMaterial = (): Promise<unknown> =>
  rejectionOf(
    new StartMaterial.MissingStartAuxError({ message: 'This wallet holds no key material', variantTag: 'v2' })
  );
