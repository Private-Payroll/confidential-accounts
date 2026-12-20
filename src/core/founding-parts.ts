import { FieldKeyError, fieldShaped } from 'midnight-identity/profile/field-key';
import { nanoid } from 'nanoid';

import { canonical, fromHex, type Hex, seal, toHex } from './crypto.js';
import type { SealedStateAt } from './ledger.js';
import type { RosterSecrets } from './roster-record.js';
import { inboxPublicKey, sealRecord } from './sealed-records.js';
import type {
  Account,
  PendingSigner,
  Policy,
  Role,
  SealedAccount,
  ShieldedState,
  Signer,
  StateBlinding
} from './types.js';

/*
 * What a company is founded with, in one place: its ids, first seat, record, state secrets and their sealing. Used by the
 * founding signer's wallet for a chain and by the service for the simulated ledger, so both found a company with one code.
 */

/** The epoch a new account is sealed under; the record and the state blob must agree on it or the account is unreadable. */
export const GENESIS_KEY_EPOCH = 0;

/** A policy with no ceilings. The account's threshold is not in it: the chain holds that number. */
export const defaultPolicy = (): Policy => ({
  limitsByRole: {}
});

/**
 * Who a seat is founded for: their name and person id, and a role only where the service's own account code founds it;
 * a seat founded on a device carries none, since its role is the one the company's directory holds.
 */
export interface SignerSpec {
  name: string;
  role?: Role;
  userId?: string | null;
}

/* ---------------- a company as it is founded ---------------- */

/** A company's id: `acc_` and twelve characters. Made where the company is made. */
export const newAccountId = (): string => 'acc_' + nanoid(12);
/** A signer's id: `sgn_` and ten characters. Made where the seat is made. */
export const newSignerId = (): string => 'sgn_' + nanoid(10);
/** Whether a value is shaped as an id `newAccountId` makes. */
export const isAccountId = (v: unknown): v is string => typeof v === 'string' && /^acc_[A-Za-z0-9_-]{12}$/u.test(v);
/** Whether a value is shaped as an id `newSignerId` makes. */
export const isSignerId = (v: unknown): v is string => typeof v === 'string' && /^sgn_[A-Za-z0-9_-]{10}$/u.test(v);

/** A seat as its company is founded with it: active, its two public halves and its leaf; the blinding stays on the device. */
export function seatAtFounding(
  id: string,
  spec: SignerSpec,
  keys: { signingPublicKey: Hex; wrappingPublicKey: Hex; leaf: Hex }
): Signer {
  return {
    id,
    name: spec.name,
    ...(spec.role === undefined ? {} : { role: spec.role }),
    status: 'active',
    userId: spec.userId ?? null,
    signingPublicKey: keys.signingPublicKey,
    wrappingPublicKey: keys.wrappingPublicKey,
    leafCommitment: keys.leaf
  };
}

/** A company as it is founded: its seats, the default policy at its threshold, the viewing key wrapped to each seat, a recovery rule over every seat. */
export function companyAtItsFounding(input: {
  id: string;
  name: string;
  signers: Signer[];
  threshold: number;
  wrappedKeys: Account['wrappedKeys'];
  recoveryThreshold?: number;
  createdAt: string;
}): Account {
  return {
    id: input.id,
    name: input.name,
    signers: input.signers,
    policy: defaultPolicy(),
    wrappedKeys: input.wrappedKeys,
    recovery: {
      signerIds: input.signers.map((s) => s.id),
      threshold: input.recoveryThreshold ?? Math.min(input.threshold, input.signers.length)
    },
    createdAt: input.createdAt
  };
}

/* ---------------- a company's state secrets, and their sealing ---------------- */

/**
 * A new company's state secrets: its first pay key, and the asset blinding `assetBlindingOf` derives from it as the
 * contract derives it; every payout seed derives from a pay key, so none is kept.
 */
export function newStateBlinding(assetBlindingOf: (firstPayKey: Hex) => Hex, firstPayKey: Hex): StateBlinding {
  if (toHex(fieldShaped(fromHex(firstPayKey))) !== firstPayKey.toLowerCase())
    throw new FieldKeyError("the company's first pay key is not one field element, so no company was made.");
  return {
    /* Never changed, not even by a change of the company's key: every approved change names an asset through it. */
    assetBlinding: assetBlindingOf(firstPayKey),
    /* Each later epoch's pay key is on the chain, its link leading back to this one. */
    payRecordKey: firstPayKey
  };
}

/**
 * A company's state, sealed under its viewing key: the one sealing, for the simulated ledger and the founding device alike.
 * `canonical`, not `JSON.stringify`, because amounts are bigints; `parseCanonical` reads it back.
 */
export function sealState(
  state: ShieldedState,
  blinding: StateBlinding,
  viewingKey: Hex,
  keyEpoch: number
): SealedStateAt {
  return { keyEpoch, sealed: seal(canonical({ state, blinding }), viewingKey) };
}

/* ---------------- sealing the account ---------------- */

/** What the policy envelope holds. */
export interface PolicySecrets {
  policy: Policy;
  recovery: Account['recovery'];
}

/**
 * Turns an account into what the database may hold; `openAccount` is the other half. Pending signers pass through untouched:
 * the invitation route appends them without a key, and the signer routes drop them once the seat is admitted.
 */
export function sealAccount(
  account: Account,
  viewingKey: Hex,
  pendingSigners: PendingSigner[],
  keyEpoch = 0
): SealedAccount {
  // `openAccount` composes pending signers into `signers` so callers see one
  // list. Filtering them back out is what makes the trip there and back lossless.
  const roster = account.signers.filter((s) => s.status !== 'pending');
  return {
    id: account.id,
    createdAt: account.createdAt,
    keyEpoch,
    signerCount: roster.length,
    memberUserIds: roster.filter((s) => s.userId).map((s) => s.userId!),
    pendingSigners,
    wrappedKeys: account.wrappedKeys,
    inboxPublicKey: inboxPublicKey(viewingKey, account.id),
    sealedRoster: sealRecord<RosterSecrets>('roster', account.id, { name: account.name, signers: roster }, viewingKey),
    sealedPolicy: sealRecord<PolicySecrets>(
      'policy',
      account.id,
      { policy: account.policy, recovery: account.recovery },
      viewingKey
    ),
    /*
     * Carried, not recomputed: every part is written from what this function returns (`writeEveryPart`), so a field it does not
     * copy is lost at the next whole write. The company's keyring key is derived from this string.
     */
    contractAddress: account.contractAddress ?? null,
    /* And its provenance, for the same reason: a dropped source reads as unknown, which fails closed. */
    addressSource: account.addressSource ?? null,
    /* And its label: every signer's keys for this company are derived from it. */
    companyLabel: account.companyLabel ?? null,
    /* And the ledger that wrote it: dropped, nothing could establish it again. */
    wiring: account.wiring ?? null
  };
}
