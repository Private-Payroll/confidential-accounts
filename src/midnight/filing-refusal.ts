/** Whether a member's device believes a filing: the seat that signed it, its role, and whether the chain holds it now. */

import type { AccountSeats } from 'midnight-identity/profile/records-key';

import type { Hex } from '../core/crypto.js';
import { type FiledKind, mayFile } from '../core/roles.js';
import { isRecoveryWindowKey } from './recovery-window-record.js';
import type { Directory, DirectorySeat } from './seat-directory.js';
import { notOnTheChainNow } from './seat-held-now.js';

/** Why a device does not believe a filing signed by `publicKey`, or null when it does. */
export type FilingRefusal = 'no-entry' | 'no-account' | 'seat-not-seated' | 'role-may-not-file' | 'past-its-boundary';

export const FILING_REFUSAL: Readonly<Record<FilingRefusal, string>> = Object.freeze({
  'no-entry': "it is signed by a key that has no entry in the company's directory that this device believes",
  'no-account':
    'it is signed by a seat of a company whose account on the chain could not be read, so whether the account holds that seat is not known',
  'seat-not-seated': "it is signed by a seat the company's account no longer holds, and no retirement names it",
  'role-may-not-file': 'it is signed by a seat whose role may not file this kind of record',
  'past-its-boundary':
    'it is signed by a retired seat, and is later than the last version that seat filed before it left'
});

/** Whether a seat's role files `kind`; any seat files the recovery window, to add its own signature to it. */
export const mayFileTheRecord = (seat: Pick<DirectorySeat, 'role'>, kind: FiledKind, recordKey: string): boolean =>
  mayFile(seat).includes(kind) || isRecoveryWindowKey(recordKey);

/**
 * Why this device does not believe a filing of `kind` under `recordKey` signed by `publicKey`, or null when it does;
 * a retired seat files nothing more.
 * @param chain the seats this device's own wallet read off the chain for this read.
 */
export const filingRefusalOf = (
  dir: Directory,
  chain: AccountSeats,
  publicKey: Hex,
  kind: FiledKind,
  recordKey: string
): FilingRefusal | null => {
  const seat = dir.seats.find((x) => x.signingKey === publicKey.toLowerCase());
  if (seat === undefined) return 'no-entry';
  if (!mayFileTheRecord(seat, kind, recordKey)) return 'role-may-not-file';
  /* A retirement is filed after its removal is carried, and the boundary holds only what was anchored by its raise. */
  if (seat.retired !== null) return 'past-its-boundary';
  return notOnTheChainNow(seat, chain);
};
