// A root that is in this page and not kept yet: a new wallet's, or one brought here by its words, its pieces or another device.
import type { PairingRequest, RecoverySession, SealedKeys, Secret } from 'midnight-identity';
import { completeRecovery, newSecret, readPieceHeader, secretFromWords } from 'midnight-identity';
import type { RowToKeep, Unpacked } from 'midnight-identity/store';
import { WalletKinds } from 'midnight-identity/store';

import { placedAs } from '../accounts/pieces.js';

/** How a root came to this page. */
export type HowItCame = 'made' | 'words' | 'pieces' | 'device';

/** The records that another device sent with a wallet; null where they could not be read, though the wallet could. */
export type CameWithIt = Unpacked | null;

/**
 * The class is not exported: a screen that only holds an open wallet's root cannot make one of these, and so cannot
 * have a passkey made.
 */
class RootNotKept<How extends HowItCame> {
  readonly #secret: Secret;
  constructor(
    readonly how: How,
    secret: Secret,
    /** What is kept with it, in the one transaction. */
    readonly records: readonly RowToKeep[],
    /** What another device sent with it; undefined where none did. */
    readonly cameWithIt?: CameWithIt
  ) {
    this.#secret = secret;
  }

  get secret(): Secret {
    return this.#secret;
  }
}
export type ArrivingRoot = RootNotKept<Exclude<HowItCame, 'made'>>;
export type AnyRootNotKept = RootNotKept<HowItCame>;

/** The root of a wallet that never was before. */
export const newRoot = (): RootNotKept<'made'> => new RootNotKept('made', newSecret(), []);

/** @throws DerivationError `wrong-word-count` or `not-a-recovery-phrase`, for words that are no wallet's. */
export const arrivingFromWords = (typed: string): ArrivingRoot =>
  new RootNotKept('words', secretFromWords(typed), [{ kind: WalletKinds.words, value: { at: Date.now() } }]);

/** Which pieces rebuilt a wallet. A plan that does not stand up is left out, and the day they were used is kept all the same. */
async function piecesUsed(
  secret: Secret,
  threshold: number,
  used: RecoverySession['gathered']
): Promise<readonly RowToKeep[]> {
  const at = Date.now();
  const [first] = used;
  if (first === undefined) return [{ kind: WalletKinds.piecesUsed, value: { at } }];
  const { fingerprint, setId } = readPieceHeader(first.bytes);
  const which = used.map(({ bytes }) => readPieceHeader(bytes).which);
  const day: RowToKeep = { kind: WalletKinds.piecesUsed, value: { at, setId, which } };
  try {
    const pieces = used.map(({ holder, bytes }) => ({ placement: { label: holder, holder }, bytes }));
    const seen = Object.fromEntries(used.map(({ holder }) => [holder, at]));
    return [day, await placedAs(secret, { threshold, fingerprint, setId, pieces }, seen, { partial: true })];
  } catch (cause) {
    console.warn('Which pieces brought this wallet back was not written down.', cause);
    return [day];
  }
}

/** @throws RecoveryError when the pieces gathered do not rebuild a wallet. */
export async function arrivingFromPieces(recovery: RecoverySession): Promise<ArrivingRoot> {
  const { secret, session } = await completeRecovery(recovery, Date.now());
  return new RootNotKept('pieces', secret, await piecesUsed(secret, session.threshold, recovery.gathered));
}

/** What opens the wallet another device sent did not load, so nothing was opened. */
export class OpenerNotLoaded extends Error {
  constructor(options: ErrorOptions) {
    super('What opens a wallet from another device did not load. Nothing was opened.', options);
    this.name = 'OpenerNotLoaded';
  }
}

/**
 * Opens what another device sent, once. Records that cannot be read never keep the wallet from coming.
 *
 * @throws PairingError when the sealed wallet does not open, or nobody said that the numbers match; OpenerNotLoaded.
 */
export async function arrivingFromDevice(
  request: PairingRequest,
  revealed: string,
  sealed: SealedKeys
): Promise<ArrivingRoot> {
  const { openedFromDevice } = await import('./opened-from-device.js').catch((cause: unknown) => {
    throw new OpenerNotLoaded({ cause });
  });
  const { secret, came } = await openedFromDevice(request, revealed, sealed);
  return new RootNotKept('device', secret, came?.rows ?? [], came);
}
