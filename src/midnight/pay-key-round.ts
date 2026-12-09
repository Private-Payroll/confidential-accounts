/** The proposal that commits a company's account to its pay-record key, and each signer's sealed copy of that key. */
import { canonicalContractAddress, encodeContractAddress } from '@midnight-ntwrk/compact-runtime';
import { sha256 } from '@noble/hashes/sha2.js';

import { fromHex, type Hex, toHex, utf8 } from '../core/crypto.js';
import { type AccountLedgerForAStart, type RoundStanding, standingOf } from './vault-start.js';

const HEX32 = /^[0-9a-f]{64}$/u;
const PAY_KEY_SALT = utf8('confidential-accounts/pay-record-key-proposal/salt/v1');

/** The account's own functions the pay-record key's proposal and copies are made with. */
export interface PayKeyPure {
  payKeyCommitmentOf(key: Uint8Array): Uint8Array;
  payKeyPayload(commitment: Uint8Array): Uint8Array;
  payKeyCommitmentKey(): Uint8Array;
  payKeyWrapKeyOf(account: Uint8Array, sk: Uint8Array, part: bigint): Uint8Array;
  proposalIdOf(payload: Uint8Array, vault: Uint8Array, salt: Uint8Array): Uint8Array;
  noVault(): Uint8Array;
  removalCountKey(): Uint8Array;
  /** One seat's approval marker for one proposal in one account, as the account writes it into `approvals`. */
  approvalNullifierOf(sk: Uint8Array, account: Uint8Array, proposal: Uint8Array): Uint8Array;
}

/** How many 32-byte entries one signer's sealed copy takes on the account. */
export const PAY_KEY_PARTS = 4;

/** The proposal that commits the account to one pay-record key: what it commits to, its salt and its identity. */
export interface PayKeyRound {
  readonly commitment: Hex;
  readonly payload: Hex;
  readonly salt: Hex;
  readonly proposal: Hex;
}

const bytes32 = (name: string, h: string): Uint8Array => {
  if (typeof h !== 'string' || !HEX32.test(h.toLowerCase())) {
    throw new Error(`the ${name} is not thirty-two bytes, so nothing was worked out from it.`);
  }
  return fromHex(h.toLowerCase());
};

/** The proposal for `key`: its salt follows from the commitment, so every device raises the same proposal. */
export function payKeyRoundOf(P: PayKeyPure, key: Hex): PayKeyRound {
  const commitment = P.payKeyCommitmentOf(bytes32('pay-record key', key));
  const payload = P.payKeyPayload(commitment);
  const salt = sha256(new Uint8Array([...PAY_KEY_SALT, ...commitment]));
  return {
    commitment: toHex(commitment),
    payload: toHex(payload),
    salt: toHex(salt),
    proposal: toHex(P.proposalIdOf(payload, P.noVault(), salt))
  };
}

/** The account's map the pay-record key's commitment and copies sit in, as its ledger reads it. */
export interface PayKeyRoles {
  member(k: Uint8Array): boolean;
  lookup(k: Uint8Array): Uint8Array;
}

/**
 * One signer's sealed copy of the pay-record key on the account at `address`, or null when they sealed none.
 * The secret key only works out the entries' keys; it is not looked up and goes nowhere.
 */
export function sealedPayKeyIn(
  P: Pick<PayKeyPure, 'payKeyWrapKeyOf'>,
  roles: PayKeyRoles,
  address: string,
  secretKey: Hex
): Hex[] | null {
  const self = encodeContractAddress(canonicalContractAddress(address));
  const sk = bytes32("signer's secret key", secretKey);
  const keys = Array.from({ length: PAY_KEY_PARTS }, (_, i) => P.payKeyWrapKeyOf(self, sk, BigInt(i)));
  if (!roles.member(keys[0]!)) return null;
  return keys.map((k) => toHex(roles.lookup(k)));
}

/** The account's commitment to its pay-record key, as its ledger holds it, or null when none is written. */
export function payKeyCommitmentIn(P: Pick<PayKeyPure, 'payKeyCommitmentKey'>, roles: PayKeyRoles): Hex | null {
  const at = P.payKeyCommitmentKey();
  return roles.member(at) ? toHex(roles.lookup(at)) : null;
}

/** Where the pay-record key stands on the account, for one signer. */
export interface PayKeyStanding {
  /** The commitment the account holds, or null when none is written yet. */
  readonly committed: Hex | null;
  /** Whether that commitment is to this key. Meaningless while nothing is committed. */
  readonly isThisKey: boolean;
  /** Whether the signer asking has sealed their own copy. */
  readonly sealedMine: boolean;
  /** The proposal that commits the account to this key, with whether the account holds the asking seat's approval of it. */
  readonly round: PayKeyRound & RoundStanding & { readonly approvedHere: boolean };
}

/** The parts of the account's ledger the pay-record key's standing reads. */
export type AccountLedgerForThePayKey = Pick<
  AccountLedgerForAStart,
  'threshold' | 'openProposals' | 'approvalCounts' | 'proposalHolds'
> & {
  readonly signerRoles: PayKeyRoles;
  /** Every approval ever given, as the account's approval markers. */
  readonly approvals: { member(marker: Uint8Array): boolean };
};

/** Where the pay-record key stands on the account at `input.address`, for the signer whose secret key is given. */
export function payKeyStandingOf(
  P: PayKeyPure,
  input: {
    readonly address: string;
    readonly account: AccountLedgerForThePayKey;
    readonly key: Hex;
    readonly secretKey: Hex;
  }
): PayKeyStanding {
  const round = payKeyRoundOf(P, input.key);
  const committed = payKeyCommitmentIn(P, input.account.signerRoles);
  const self = encodeContractAddress(canonicalContractAddress(input.address));
  const sk = bytes32("signer's secret key", input.secretKey);
  /* The asking seat's approval marker, made with the account's own derivation over this account. */
  const mine = (id: Uint8Array): boolean => input.account.approvals.member(P.approvalNullifierOf(sk, self, id));
  const standing = standingOf(P, input.account, round.proposal, input.account.threshold, false, mine);
  return {
    committed,
    isThisKey: committed !== null && committed === round.commitment,
    sealedMine: sealedPayKeyIn(P, input.account.signerRoles, input.address, input.secretKey) !== null,
    round: { ...round, ...standing, approvedHere: standing.approvedHere === true }
  };
}
