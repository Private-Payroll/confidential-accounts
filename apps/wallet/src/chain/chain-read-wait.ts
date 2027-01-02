/** Waits until parts of a wallet have read the chain to its end, and gives up when the chain stops or goes quiet. */
import type { WalletFacade } from '@midnightntwrk/wallet-sdk';
import {
  distinctUntilChanged,
  first,
  firstValueFrom,
  forkJoin,
  map,
  type Observable,
  tap,
  throwError,
  timeout
} from 'rxjs';

import { GIVE_UP_AFTER_MS } from './balance-state.js';
import { NOT_ON_THIS_WALLETS_LEDGER, readOnThisWalletsLedger } from './carried.js';
import { type Standing, standingOf, type StateOf, type WalletPart } from './wallet-parts.js';

/** The chain was not read to its end, so what this wallet holds is not known. Its words stand inside a sentence. */
export class ChainUnread extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChainUnread';
  }
}

/**
 * How long each part may go without progress before the wait gives up; any progress starts it again. DUST gets longer:
 * its first read reports nothing until it ends, and searches the chain once for each fee ever paid.
 */
export const GIVES_UP_AFTER_MS: Readonly<Record<WalletPart, number>> = {
  shielded: GIVE_UP_AFTER_MS,
  unshielded: GIVE_UP_AFTER_MS,
  dust: 7 * 60_000
};

export const CHAIN_WOULD_NOT_ANSWER =
  'this wallet could not reach the network to find your coins. Check your connection and try again; if your connection is ' +
  'working, the network may be unavailable, so try again later';

export const CHAIN_STOPPED =
  'this wallet stopped reading the network before it had found your coins. Check your connection and try again';

export const CHAIN_WENT_QUIET =
  'this wallet stopped hearing from the network part of the way through finding your coins. Check your connection and try again';

/** What is waited for: the wallet's parts and the state of the whole. */
export type ReadingWallet = Pick<WalletFacade, WalletPart | 'state'>;

const isRead = ({ connected, complete }: Standing): boolean => connected && complete;

/** A report that repeats itself is silence. */
const isSame = (one: Standing, next: Standing): boolean =>
  isRead(one) === isRead(next) &&
  one.connected === next.connected &&
  one.applied === next.applied &&
  one.highest === next.highest;

/** Emits once when a part has read everything the indexer has announced to it, or fails with `ChainUnread`. */
function readToItsEnd<Part extends WalletPart>(part: Part, states: Observable<StateOf<Part>>): Observable<Standing> {
  let everConnected = false;
  return states.pipe(
    map((state) => standingOf(part, state)),
    tap(({ connected }) => {
      everConnected ||= connected;
    }),
    distinctUntilChanged(isSame),
    timeout({
      each: GIVES_UP_AFTER_MS[part],
      with: () => throwError(() => new ChainUnread(everConnected ? CHAIN_WENT_QUIET : CHAIN_WOULD_NOT_ANSWER))
    }),
    first(isRead)
  );
}

/**
 * Resolves once each of these parts has read the chain to its end on the ledger this wallet builds for: a part that crossed
 * the fork while it was read was read at the fork, so it is then read again.
 *
 * @param gaveUp Told, and waited for, when a part gave no sign for its time or its reports ended.
 * @throws ChainUnread
 */
export async function untilRead(
  wallet: ReadingWallet,
  parts: readonly WalletPart[],
  gaveUp: () => Promise<void> = async () => undefined
): Promise<void> {
  const reads: Readonly<Record<WalletPart, () => Observable<Standing>>> = {
    shielded: () => readToItsEnd('shielded', wallet.shielded.state),
    unshielded: () => readToItsEnd('unshielded', wallet.unshielded.state),
    dust: () => readToItsEnd('dust', wallet.dust.state)
  };
  const readUp = async (): Promise<void> => {
    try {
      await firstValueFrom(forkJoin(parts.map((part) => reads[part]())));
    } catch (cause) {
      await gaveUp();
      throw cause instanceof ChainUnread ? cause : new ChainUnread(CHAIN_STOPPED);
    }
  };
  await readUp();
  if (!(await readOnThisWalletsLedger(wallet, readUp))) throw new ChainUnread(NOT_ON_THIS_WALLETS_LEDGER);
}
