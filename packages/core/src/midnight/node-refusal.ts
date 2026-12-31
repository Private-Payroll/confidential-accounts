/** What the network says when it does not take a transaction in: its refusal, read from the wallet SDK, and its codes. */
import { classifySubmissionFailure, SubmissionFailure } from '@midnightntwrk/wallet-sdk/capabilities/submission';
import { Predicate } from 'effect';

import { messageOf } from '../core/what-was-thrown.js';
import type { PoolRefusal } from './pool-refusal.js';
import { causesOf, submissionRejectionOf } from './wallet-sdk-failure.js';

/** The node's custom refusal codes by name, from its `From<LedgerApiError> for u8`. */
export const NODE_ERROR_CODES: Record<string, string> = {
  '104': 'Transcript — the call does not run on the contract as it stands now',
  '110': 'VerifierKeyNotSet',
  '111': 'TransactionTooLarge',
  '113': 'VerifierKeyNotPresent',
  '114': 'ContractNotPresent',
  '115': 'InvalidProof — the zero-knowledge proof did not verify',
  '116': 'BindingCommitmentOpeningInvalid',
  '117':
    'NotNormalized — the transaction is not in canonical form. In our case: empty DustActions, i.e. the fee balancer selected no dust to spend because the computed fee was 0',
  '118': 'FallibleWithoutCheckpoint',
  '137': 'TooManyZswapEntries — the transaction has more Zswap inputs/outputs than the ledger allows',
  '138': 'BalanceCheckOverspend — the transaction spends more than it provides',
  '166': 'InvalidNetworkId — built for a different network than the one it was sent to',
  '167': 'IllegallyDeclaredGuaranteed',
  '169': 'InvalidDustRegistrationSignature',
  '170':
    'InvalidDustSpendProof — the dust fee payment proof did not verify. Usually the dust wallet had not finished syncing when the proof was built',
  '171': 'OutOfDustValidityWindow — the dust spend was proved for a time window the block is outside of',
  '172': 'MultipleDustRegistrationsForKey',
  '173': 'InsufficientDustForRegistrationFee',
  '174': 'MalformedContractDeploy',
  '175': 'IntentSignatureVerificationFailure',
  '176': 'IntentSignatureKeyMismatch',
  '177': 'IntentSegmentIdCollision',
  '178': 'IntentAtGuaranteedSegmentId',
  '179':
    'UnsupportedProofVersion — the proof format does not match what this chain accepts. ' +
    'Every major ZKIR release changes the format, and verifier keys carry a versioned header ' +
    '(verifier-key[v6], [v7], ...). A contract compiled by one compactc, proved by a proof server ' +
    'that does not handle that header, or submitted to a node expecting another, fails here. ' +
    'Check that compactc, the proof server image and the network are the matched set.',
  '231': 'FeeCalculation: OutsideTimeToDismiss',
  '232': 'FeeCalculation: BlockLimitExceeded — the transaction is too big for a block',
  '228': 'IntentTtlExpired — the transaction took too long between being built and submitted',
  '229': 'IntentTtlTooFarInFuture',
  '230': 'IntentAlreadyExists — the chain already holds this exact intent',
  '242': 'IntentTtlExpired — found while applying the transaction',
  '243': 'IntentTtlTooFarInFuture — found while applying the transaction',
  '244': 'IntentAlreadyExists — found while applying the transaction',
  '195': 'InputNotInUtxos — a public coin it spends is not there, or is already spent',
  '196': 'DustDoubleSpend — the DUST paying the fee is already spent',
  '239': 'NullifierAlreadyPresent — a private coin it spends is already spent',
  '235': 'InvalidProof of a private coin — the proof of a coin spent or made did not verify',
  '153': 'ContractCallCostError',
  '154': 'BlockLimitExceededError',
  '155': 'FeeCalculationError',
  '156': 'ContractNotPresent — no contract at that address'
};

/** The node's codes for an intent the chain may already hold: such a refusal is never read as nothing sent. */
const INTENT_ALREADY_ON_CHAIN = 244;
const INTENT_ALREADY_EXISTS = 230;

/** A JSON-RPC answer from the node: a numeric code and its words. */
const isNodeAnswer = (x: unknown): x is { code: number; message: string } =>
  Predicate.hasProperty(x, 'code') &&
  typeof x.code === 'number' &&
  Predicate.hasProperty(x, 'message') &&
  typeof x.message === 'string';

/** The node's custom code in a refusal's data; the wallet SDK gives it no typed field. */
const customCodeOf = (data: unknown): number | null => {
  const m = typeof data === 'string' ? /^Custom error: (\d+)$/u.exec(data.trim()) : null;
  return m ? Number(m[1]) : null;
};

/** The node's answers about a transaction it had already taken in; the wallet SDK exports neither class. */
const TAKEN_IN_FIRST = ['TransactionInvalidError', 'TransactionUsurpedError'] as const;

/** Whether the node was never reached, or answered the submission call itself with a refusal. */
const refusedAtTheDoor = (causes: readonly unknown[]): boolean =>
  !causes.some((c) => TAKEN_IN_FIRST.some((tag) => Predicate.isTagged(c, tag))) &&
  causes.some(
    (c) =>
      Predicate.isTagged(c, 'ConnectionError') ||
      (Predicate.isTagged(c, 'SubmissionError') && Predicate.hasProperty(c, 'cause') && isNodeAnswer(c.cause))
  );

/**
 * The network's refusal, read from the error a submission threw, or null when a block may hold the transaction.
 *
 * @param e What the submission rejected with.
 * @returns The refusal when the wallet SDK finds the transaction in no block and the chain does not already hold its
 *   intent; otherwise null. A cause not known to be a refusal at the door reads as `later`.
 */
export function poolRefusalOf(e: unknown): PoolRefusal | null {
  const rejection = submissionRejectionOf(e);
  if (SubmissionFailure.$is('Undetermined')(classifySubmissionFailure(rejection))) return null;
  const causes = causesOf(rejection);
  const answer = causes.find(isNodeAnswer);
  const letGo = causes.find((c) => TAKEN_IN_FIRST.some((tag) => Predicate.isTagged(c, tag)));
  const custom = answer && Predicate.hasProperty(answer, 'data') ? customCodeOf(answer.data) : null;
  if (custom === INTENT_ALREADY_ON_CHAIN || custom === INTENT_ALREADY_EXISTS) return null;
  return {
    when: refusedAtTheDoor(causes) ? 'at-the-door' : 'later',
    custom,
    text: messageOf(answer ?? letGo ?? rejection).slice(0, 240)
  };
}
