import type { Identity } from 'midnight-identity';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';

import type { Hex } from '../../../../src/core/crypto.js';
import { seatAt } from './seat-at.js';

/** Seat 0 of a company this wallet starts, over every vault, made from the wallet's words with the account's own
 * circuits, so the same words make the same founding seat on every device and it is never kept to be had again. */
export interface FoundingSeat {
  readonly signingSecret: Hex;
  readonly wrappingSecret: Hex;
  readonly salt: Hex;
  readonly blinding: Hex;
  readonly signingPublicKey: Hex;
  readonly wrappingPublicKey: Hex;
  /** The company's committee key, which holds the account from its first transaction; the seat's blinding is made from it. */
  readonly walletKey: { readonly tag: 'schnorr'; readonly value: Hex };
  /** The seat's leaf on the account, and the scope it is drawn over: every vault. */
  readonly leaf: Hex;
  readonly scope: Hex;
  /** The seat's public key as the account's circuits work it out. */
  readonly publicKey: Hex;
}

/** The seat a company's founding takes: seat 0. */
export const FOUNDING_SEAT = 0;

export async function foundingSeatOf(identity: Identity, label: CompanyLabel): Promise<FoundingSeat> {
  const { MidnightCommitments } = await import('../../../../src/midnight/commitments.js');
  const s = seatAt(identity, label, FOUNDING_SEAT, MidnightCommitments.allVaults(), MidnightCommitments);
  return Object.freeze({
    signingSecret: s.signingSecret,
    wrappingSecret: s.wrappingSecret,
    salt: s.salt,
    blinding: s.blinding,
    walletKey: s.walletKey,
    scope: s.scope,
    signingPublicKey: s.signingPublicKey,
    wrappingPublicKey: s.wrappingPublicKey,
    leaf: s.leaf,
    publicKey: s.publicKey
  });
}
