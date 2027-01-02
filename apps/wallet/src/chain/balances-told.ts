/** An account's balances and progress, told from the wallet that runs for it, or as it was last saved. */
import type { Observable } from 'rxjs';
import { combineLatest, firstValueFrom, map, throttleTime } from 'rxjs';

import { nameOf } from '../lib/failure-text.js';
import { walletRestoredFrom } from './balance.js';
import type { PartKnown } from './parts-read.js';
import type { OpenWallet, RunningWallet, WalletEnd } from './running-wallet.js';
import { readSaved } from './saved-wallet-state.js';
import { UNSHIELDED_CONFIG, unshieldedRestoredFrom } from './unshielded.js';
import type { PartRead, SavedFigure, SavedFigures, WalletAsks } from './wallet-asks.js';
import { standingOf, type StateOf, type WalletPart } from './wallet-parts.js';

/** A screen is told no oftener than this. */
const NEWS_EVERY_MS = 250;

/**
 * What each part holds. Null where DUST cannot be worked out, since a balance that cannot be shown must stop nothing
 * else.
 */
const BALANCES: { readonly [Part in WalletPart]: (state: StateOf<Part>, at: Date) => PartRead['balances'] | null } = {
  shielded: ({ balances }) => balances,
  unshielded: ({ balances }) => balances,
  dust: (dust, at) => {
    try {
      return { '': dust.balance(at) };
    } catch (cause) {
      console.warn('The balance of DUST could not be worked out.', nameOf(cause));
      return null;
    }
  }
};

/**
 * One part as a screen is told it. Once it is read to its end, this is how it stands now; until then, how it last stood
 * whole, with the time of that.
 */
function toldOf<Part extends WalletPart>(
  part: Part,
  now: StateOf<Part>,
  known: PartKnown<Part> | undefined
): Omit<PartRead, 'again'> {
  const standing = standingOf(part, now);
  const isWhole = standing.connected && standing.complete && known !== undefined && known.isLeft !== true;
  const balances = BALANCES[part](
    known?.state ?? now,
    isWhole || known === undefined ? new Date() : new Date(known.at)
  );
  return balances === null
    ? { ...standing, balances: {}, asOf: null, complete: false }
    : { ...standing, balances, asOf: known?.at ?? null, complete: isWhole };
}

/** Tells one wallet's part until the asker lets go or the wallet ends, and answers why it ended. */
async function toldOfOne(
  wallet: RunningWallet,
  part: WalletPart,
  isReadAgain: boolean,
  tell: (read: PartRead) => void,
  letGo: Promise<unknown>
): Promise<WalletEnd> {
  const again = isReadAgain || wallet.readAgain === 'wallet' || wallet.readAgain === part;
  const telling = combineLatest([wallet.facade.state(), wallet.parts])
    .pipe(
      throttleTime(NEWS_EVERY_MS, undefined, { leading: true, trailing: true }),
      map(([state, known]) => ({ ...toldOf(part, state[part], known[part]), again }))
    )
    /* The wallet ends for it, and this ask with it. */
    .subscribe({ next: tell, error: wallet.failed });
  let over = false;
  wallet
    .untilRead([part], () => !over)
    .catch(() => {
      /* The wallet has heard of it, and the screen has a clock of its own. */
    });
  /* One that ran already may have heard nothing new for a while, and whoever asks now wants to know as of now. */
  void wallet.look();
  const end = await Promise.race([wallet.over, letGo.then((): WalletEnd => 'let-go')]);
  over = true;
  telling.unsubscribe();
  await wallet.release();
  return end;
}

/**
 * Tells one part of an account's wallet until the asker lets go or the wallet is closed. A wallet that ends to be read again
 * is followed by the next.
 *
 * @throws what a wallet failed with.
 */
export async function balancesTold(
  open: () => Promise<RunningWallet>,
  part: WalletPart,
  tell: (read: PartRead) => void,
  letGo: Promise<unknown>
): Promise<null> {
  let isReadAgain = false;
  for (;;) {
    const wallet = await open();
    const end = await toldOfOne(wallet, part, isReadAgain, tell, letGo);
    if (end === 'failed') throw wallet.failure();
    if (end !== 'read-again' && end !== 'dust-read-again') return null;
    isReadAgain = end === 'read-again' || part === 'dust';
  }
}

/** What one part was saved with, opened and never started, so that nothing is asked of any network. */
async function heldBy(
  wallet: {
    readonly state: Observable<{ readonly balances: PartRead['balances'] }>;
    readonly stop: () => Promise<void>;
  },
  asOf: number
): Promise<SavedFigure> {
  const { balances } = await firstValueFrom(wallet.state);
  await wallet.stop();
  return { balances, asOf };
}

/** What an account's money was last saved with, of both kinds. */
export async function savedFigures(
  identity: Pick<OpenWallet, 'cache' | 'savedStateKey'>,
  { account, keys }: WalletAsks['saved']['ask']
): Promise<SavedFigures | null> {
  const place = { cache: identity.cache, key: identity.savedStateKey, account };
  const saved = await readSaved(place, keys, null);
  if (saved === null || saved === 'dropped') return null;
  const { shielded, unshielded } = saved.asOf;
  const read = async (asOf: number | null, open: () => Parameters<typeof heldBy>[0]): Promise<SavedFigure | null> => {
    if (asOf === null) return null;
    try {
      return await heldBy(open(), asOf);
    } catch (cause) {
      console.warn('A saved balance could not be shown.', nameOf(cause));
      return null;
    }
  };
  return {
    shielded: await read(shielded, () => walletRestoredFrom(saved.shielded)),
    unshielded: await read(unshielded, () => unshieldedRestoredFrom(saved.unshielded, UNSHIELDED_CONFIG))
  };
}
