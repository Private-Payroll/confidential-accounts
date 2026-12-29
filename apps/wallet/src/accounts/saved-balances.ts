/** Each account's shielded wallet as it was last read, sealed in this browser: a cache, made again by a full sync. */
import type { Identity } from 'midnight-identity/keys/derivation';
import { savedStateKeyOf } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import type { OtherTokens } from '../chain/shielded-tokens.js';
import { otherTokensFromStored, otherTokensToStored } from '../chain/shielded-tokens.js';
import { restorableAs, snapshotFacts } from '../chain/snapshot.js';
import { NETWORK } from '../config.js';
import { isFields } from './record-checks.js';

export interface WalletCheckpoint {
  /** The SDK's own serialized state. */
  readonly serialized: string;
  readonly night: bigint;
  /** Left out by a checkpoint that did not record them, which is not the same as none. */
  readonly others?: OtherTokens;
  /** When it was true, epoch ms. */
  readonly asOf: number;
}

/** Which account's checkpoint: the open wallet's identity, its id read when the work began, and the coin key it must name. */
export interface CheckpointOf {
  readonly identity: Identity;
  readonly walletId: string;
  readonly account: number;
  readonly coinPublicKey: string;
}

/** Keeps a checkpoint and answers whether it may be kept: one with coins set aside for a payment would hold them for ever. */
export async function saveWalletCheckpoint(of: CheckpointOf, checkpoint: WalletCheckpoint): Promise<boolean> {
  const facts = snapshotFacts(checkpoint.serialized);
  if (facts === null || facts.inFlight) return false;
  await walletStore()
    .of(of.walletId)
    .cache.saveState(savedStateKeyOf(of.identity), String(of.account), {
      coinPublicKey: of.coinPublicKey,
      serialized: checkpoint.serialized,
      night: checkpoint.night.toString(),
      ...(checkpoint.others === undefined ? {} : { others: otherTokensToStored(checkpoint.others) }),
      asOf: checkpoint.asOf
    });
  return true;
}

/** The checkpoint kept for this account, or null when there is none this wallet can use. It never throws. */
export async function loadWalletCheckpoint(of: CheckpointOf): Promise<WalletCheckpoint | null> {
  const kept = await walletStore().of(of.walletId).cache.savedState(savedStateKeyOf(of.identity), String(of.account));
  if (!isFields(kept)) return null;
  const { coinPublicKey, serialized, night, asOf, others } = kept;
  if (coinPublicKey !== of.coinPublicKey || typeof serialized !== 'string' || typeof night !== 'string') return null;
  if (!restorableAs(serialized, of.coinPublicKey, NETWORK)) return null;
  if (typeof asOf !== 'number' || !Number.isFinite(asOf)) return null;
  try {
    const read = otherTokensFromStored(others);
    return { serialized, night: BigInt(night), asOf, ...(read === undefined ? {} : { others: read }) };
  } catch {
    return null; // a figure that cannot be read makes this no checkpoint, and the next sync writes another
  }
}
