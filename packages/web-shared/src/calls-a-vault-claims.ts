/** The calls into other contracts a transaction carries only because a vault's own call claims them. */
import type { ContractCall, entryPointHash, Proofish } from '@midnightntwrk/ledger-v9';

import { bare, nameOf, toHex } from '../../../src/core/crypto.js';

/** A contract call as the ledger types it, reduced to what a claim names and what it claims. */
export type ClaimableCall = Pick<
  ContractCall<Proofish>,
  'address' | 'entryPoint' | 'communicationCommitment' | 'guaranteedTranscript' | 'fallibleTranscript'
>;

/** One call as a claim names it, and the calls its proof claims, each as its contract, entry point hash and commitment. */
export interface CallAndItsClaims {
  readonly address: string;
  readonly circuit: string;
  readonly named: string;
  readonly claims: readonly string[];
}

const claimOf = (address: string, hash: string, commitment: string): string =>
  `${bare(address)}/${hash.toLowerCase()}/${commitment.toLowerCase()}`;

/**
 * A call and the calls it claims, keyed as the ledger matches a claim to a call.
 * @param hashOf The ledger's `entryPointHash`.
 */
export const callAndItsClaims = (call: ClaimableCall, hashOf: typeof entryPointHash): CallAndItsClaims => ({
  address: bare(call.address),
  circuit: nameOf(call.entryPoint),
  named: claimOf(call.address, hashOf(call.entryPoint), call.communicationCommitment),
  claims: [call.guaranteedTranscript, call.fallibleTranscript].flatMap((transcript) =>
    (transcript?.effects.claimedContractCalls ?? []).map(([, to, hash, commitment]) =>
      claimOf(to, hash, toHex(commitment))
    )
  )
});

/**
 * The calls of one intent into contracts other than the claimers that no claimer's call claims; each claim is taken
 * by one call only, as the ledger takes it.
 * @param isClaimer Whether a contract (as `bare` spells it) is one whose claims are taken.
 */
export function unclaimedCalls<C extends CallAndItsClaims>(
  intent: readonly C[],
  isClaimer: (address: string) => boolean
): C[] {
  const open = new Map<string, number>();
  for (const call of intent.filter((c) => isClaimer(c.address))) {
    for (const claim of call.claims) open.set(claim, (open.get(claim) ?? 0) + 1);
  }
  return intent.filter((call) => {
    if (isClaimer(call.address)) return false;
    const left = open.get(call.named) ?? 0;
    open.set(call.named, Math.max(0, left - 1));
    return left === 0;
  });
}

/**
 * Whether one intent is a deposit into `vault` and nothing else: each call to the vault is its private `deposit`, or its
 * public `depositUnshielded` when `account` is null, and each other call is one the vault's calls claim, at `account`.
 */
export function isADepositIntoThisVault(
  intent: readonly CallAndItsClaims[],
  vault: string,
  account: string | null
): boolean {
  const isTheVault = (address: string): boolean => address === bare(vault);
  const deposit = account === null ? 'depositUnshielded' : 'deposit';
  return (
    intent.every((call) =>
      isTheVault(call.address) ? call.circuit === deposit : account !== null && call.address === bare(account)
    ) && unclaimedCalls(intent, isTheVault).length === 0
  );
}
