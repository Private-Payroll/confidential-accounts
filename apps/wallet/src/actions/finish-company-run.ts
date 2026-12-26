/** One press of finishing a company: what it builds, reads and sends with, and what it keeps as it goes. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { CreationUpdate } from 'midnight-identity/profile/contract-keys';
import type { CreationLedger } from 'midnight-identity/profile/creation-sign';
import { type SavedCreation, withCreation } from 'vaults-web-shared/keyring-blob.js';

import type { ConstructionDeps } from '../chain/account-as-constructed.js';
import type { AccountBuilding } from '../chain/account-builder-client.js';
import type { CreationChain } from '../chain/creation-chain.js';
import type { BuiltAccountKeys } from '../chain/this-builds-account-keys.js';
import type { CompanyChain } from './company-reach.js';
import type { StepContext } from './definition.js';
import type { Found } from './finish-company-founding.js';

/** The ledger's own check of one signature over the bytes a signer signs. */
interface ChecksASignature {
  verifySignature(
    key: { readonly tag: 'schnorr'; readonly value: string },
    data: Uint8Array,
    signature: { readonly tag: 'schnorr'; readonly value: string }
  ): boolean;
}

/** What the action builds, reads and sends with. Each part is this wallet's own; a test hands in its own. */
export interface FinishCompanyReach<K = object, I = object, U extends CreationUpdate = CreationUpdate> {
  readonly build: AccountBuilding;
  readonly chain: CreationChain;
  /** The person's own wallet, which sends every transaction and pays a fee from their own DUST on their yes. */
  readonly ownWallet?: CompanyChain['ownWallet'];
  readonly ledger: () => Promise<CreationLedger<K, I, U> & ChecksASignature>;
  readonly construction: () => Promise<ConstructionDeps>;
  readonly built: () => BuiltAccountKeys;
  readonly verifiers: () => ReadonlyMap<string, Uint8Array> | null;
  readonly network: string;
  /** A reader of the label an account's state carries, made once the compiled account contract has loaded. */
  readonly labelIn: () => Promise<(serializedState: Uint8Array) => CompanyLabel | null>;
  /** Waits `ms`, or rejects when `signal` aborts. */
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly now: () => number;
  /** A built transaction's time to live, in milliseconds, or null when it cannot be read. */
  readonly timeToLive: (tx: string) => Promise<number | null>;
}

/** How often the chain is read again while a step waits for the chain to show what landed. */
export const LOOK_AGAIN_MS = 5_000;

/** How far this device's clock may be from the chain's before a step that did not land names it. */
export const CLOCK_OFF_MS = 5 * 60_000;

/** The chain's clock as this wallet read it, and whether the account is on the chain. */
export interface Clock {
  readonly held: boolean;
  readonly skew: number;
  now(): number;
}

/** One step of a press: its context, what the action reaches, and what the press found and keeps. */
export interface CreationRun<K, I, U extends CreationUpdate> {
  readonly reach: FinishCompanyReach<K, I, U>;
  readonly ctx: StepContext;
  readonly f: Found;
  readonly press: Press;
}

/** What one press knows of the creation beyond the saved keys. */
export interface Press {
  /** An earlier press may have handed the kept transactions over, so none is said to have gone nowhere. */
  mayHaveGone: boolean;
  /** The newest copy was not kept by our service, which then answers for an older one that ends sooner. */
  newestUnrecorded: boolean;
}

/** A creation whose deploy and later steps are built, signed and kept. */
export type BuiltCreation = SavedCreation & {
  readonly deploy: NonNullable<SavedCreation['deploy']> & { readonly account: AccountAddress };
  readonly signed: NonNullable<SavedCreation['signed']>;
};

export const isBuilt = (c: SavedCreation): c is BuiltCreation => c.deploy !== null && c.signed !== null;

/** Keeps the creation in the saved keys as `next`. */
export const keptAs = async (run: Pick<CreationRun<never, never, never>, 'ctx' | 'f'>, next: SavedCreation) => {
  await run.ctx.keyring!.keep((k) => withCreation(k, next));
  run.f.creation = next;
};

/**
 * The chain's clock from this wallet's own indexer, carried forward by this device's: every time to live is judged by
 * it, never by a device clock that may be wrong.
 */
export const chainClock = async (reach: Pick<FinishCompanyReach, 'chain' | 'now'>, account: string): Promise<Clock> => {
  const readAt = reach.now();
  const seen = await reach.chain.presence(account);
  const skew = seen.blockTime - readAt;
  return { held: seen.held, skew, now: () => reach.now() + skew };
};
