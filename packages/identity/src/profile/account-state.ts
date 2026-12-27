/**
 * Who holds a company's account and what it asks for: its committee and their threshold, every seat, its approval
 * bars and the vaults it lists, read from the fields the compiled account contract's own `ledger()` decodes.
 */
import { ContractState } from '@midnightntwrk/ledger-v9';
import { bytesToHex } from '@noble/hashes/utils.js';

import { countIn, NOT_AN_ACCOUNT } from './account-count.js';
import { authorityIn } from './contract-authority.js';
import type { AccountGovernance, AccountHolders, AccountSeats } from './records-key.js';
import { seatBarOf } from './seat-bar.js';

/** The account's fields these reads take, as the caller's compiled account contract decodes them. */
export interface AccountFields {
  readonly signerLeaves: Iterable<Uint8Array>;
  readonly threshold: bigint;
  readonly thresholds: Iterable<[Uint8Array, bigint]>;
  readonly vaults: Iterable<Uint8Array>;
  readonly retiredAt: Iterable<[Uint8Array, bigint]>;
}

const hexOf = bytesToHex;

/**
 * Who holds an account: every seat from its set of seated signers, and its committee and their threshold from the
 * state's maintenance authority.
 * @throws when the state's authority is not an account's, saying why.
 */
export function seatsInAccountState(serialized: Uint8Array, fields: Pick<AccountFields, 'signerLeaves'>): AccountSeats {
  const authority = authorityIn(ContractState.deserialize(serialized));
  if ('why' in authority) throw new Error(NOT_AN_ACCOUNT.slice(0, -1) + ': ' + authority.why);
  const seats = Object.freeze([...fields.signerLeaves].map(hexOf));
  return Object.freeze({ committee: authority.committee, threshold: authority.threshold, seats });
}

/**
 * Who holds an account, what it asks for, the vaults it has adopted and those it has retired.
 * @param policyBarKey the key the account's own `policyBarKey` makes, from the caller's compiled contract.
 */
export function holdersInAccountState(
  serialized: Uint8Array,
  fields: Pick<AccountFields, 'signerLeaves' | 'threshold' | 'thresholds' | 'vaults' | 'retiredAt'>,
  policyBarKey: string
): Omit<AccountHolders, 'founding' | 'foundingCommittee'> {
  const adoptedVaults = Object.freeze([...fields.vaults].map(hexOf));
  return Object.freeze({
    ...seatsInAccountState(serialized, fields),
    ...governanceInAccountState(fields, policyBarKey),
    adoptedVaults,
    retiredVaults: Object.freeze(vaultsInAccountState(fields).filter((v) => !adoptedVaults.includes(v)))
  });
}

/**
 * The approvals an account asks for: its own threshold, each vault's, the row under `policyBarKey` as a policy
 * change's (null where none is held), and from those the approvals a change of who is seated needs.
 * @param policyBarKey the key the account's own `policyBarKey` makes, from the caller's compiled contract.
 * @throws when the key is not thirty-two bytes of hex, or the account's threshold is below one.
 */
export function governanceInAccountState(
  fields: Pick<AccountFields, 'threshold' | 'thresholds'>,
  policyBarKey: string
): AccountGovernance {
  const barKey = String(policyBarKey).toLowerCase();
  if (!/^[0-9a-f]{64}$/u.test(barKey))
    throw new Error(
      "the key the approvals a policy change needs are kept under was not given, so the account's approvals were not read."
    );
  const approvals = countIn(fields.threshold);
  if (approvals < 1) throw new Error(NOT_AN_ACCOUNT);
  let policyBar: number | null = null;
  const vaultThresholds: { vault: string; threshold: number }[] = [];
  for (const [key, bar] of fields.thresholds) {
    const row = hexOf(key);
    if (row === barKey) policyBar = countIn(bar);
    else vaultThresholds.push(Object.freeze({ vault: row, threshold: countIn(bar) }));
  }
  return Object.freeze({
    approvals,
    vaultThresholds: Object.freeze(vaultThresholds),
    policyBar,
    seatBar: seatBarOf(approvals, policyBar)
  });
}

/** Every vault a company's account lists, each it adopted and each it retired, once. */
export function vaultsInAccountState(fields: Pick<AccountFields, 'vaults' | 'retiredAt'>): readonly string[] {
  return Object.freeze([
    ...new Set([...[...fields.vaults].map(hexOf), ...[...fields.retiredAt].map(([vault]) => hexOf(vault))])
  ]);
}
