/** Turns this wallet's NIGHT into a source of DUST: registered with the network, it makes the DUST that pays fees. */
import { Transaction } from '@midnightntwrk/ledger-v9';
import { isInsufficientDustForFeeError, type WalletFacade } from '@midnightntwrk/wallet-sdk';
import type { Identity } from 'midnight-identity/keys/derivation';
import {
  type DustRegistrationWallet,
  isNight,
  type NightOwner,
  registerNightForDust,
  unregisteredNight
} from 'vaults-core/midnight/dust-registration.js';

import { liveBalanceDoors } from './balance-doors.js';
import { carriedBy, NOT_ON_THIS_WALLETS_LEDGER, readOnThisWalletsLedger } from './carried.js';
import { untilItHasReadTheChain } from './chain-read-wait.js';
import { FeeRefused } from './paid-from-own-dust.js';
import type { ChainReader } from './seen-on-the-chain.js';
import { networkSaid, ownPartsOf, type OwnWalletDoors, submittedAndSeen } from './sent-straight-to-the-chain.js';
import { liveChain } from './the-live-chain.js';
import { nightHeld } from './too-little-dust.js';
import { unshieldedKeystoreFor } from './unshielded.js';

/** The parts of the wallet's facade that register its NIGHT. */
type RegisteringFacade = DustRegistrationWallet &
  Pick<WalletFacade, 'unshielded' | 'dust' | 'state' | 'finalizeRecipe' | 'submitTransaction' | 'revert'>;

/** What turning NIGHT into DUST asks of the person's own wallet. */
export interface NightIntoDustDoors {
  /** The facade with its public and DUST parts started. */
  readonly facade: () => Promise<RegisteringFacade>;
  readonly owner: () => NightOwner;
  readonly chain?: ChainReader;
  readonly pace?: OwnWalletDoors['pace'];
  readonly stop?: () => Promise<void>;
}

/** How long the NIGHT is read for after a refusal, before the refusal is told without it. */
const NIGHT_READ_WITHIN_MS = 30_000;

/** How it ended, when nothing failed. `too-early`: when this NIGHT will have made its fee, or null when it never can. */
export type NightTurned =
  | { readonly name: 'turned'; readonly coins: number; readonly fee: bigint }
  | { readonly name: 'already' }
  | { readonly name: 'no-night' }
  | { readonly name: 'too-early'; readonly at: Date | null };

/** The network refused this registration because the same NIGHT was registered meanwhile, as from another window. */
class RegisteredMeanwhile extends Error {}

const nameOf = (coin: { readonly utxo: { readonly intentHash: string; readonly outputNo: number } }): string =>
  `${coin.utxo.intentHash}:${coin.utxo.outputNo}`;

/** What a refused registration left, read from the wallet once: thrown as registered meanwhile, or as the refusal. */
async function refusedAsTheNightStands(
  facade: RegisteringFacade,
  asked: readonly string[],
  why: string
): Promise<never> {
  const held = await nightHeld(facade, NIGHT_READ_WITHIN_MS);
  if (held === null)
    throw new FeeRefused(`${why}. This wallet could not read whether your NIGHT is registered: press again to see`);
  const idle = new Set(held.idle.map(nameOf));
  if (held.night.length > idle.size && !asked.some((coin) => idle.has(coin))) throw new RegisteredMeanwhile(why);
  throw new FeeRefused(`${why}. Your NIGHT is as it was`);
}

/** The registration finished, sent, and its ending read from the chain. */
async function sentAndSeen(
  doors: NightIntoDustDoors,
  facade: RegisteringFacade,
  registration: Parameters<Parameters<typeof registerNightForDust>[2]['send']>[0],
  asked: readonly string[],
  stillWanted: () => boolean
): Promise<string> {
  if (!stillWanted()) {
    await facade.revert(registration);
    throw new FeeRefused('you left before the registration was sent, so nothing was sent');
  }
  const finished = await facade.finalizeRecipe(registration);
  const carried = carriedBy(finished);
  if (!(carried instanceof Transaction)) {
    await facade.revert(finished);
    throw new FeeRefused('this wallet could not read the registration it made, so nothing was sent');
  }
  const identifiers = carried.identifiers();
  const ended = await submittedAndSeen(doors, { identifiers, parts: ownPartsOf(carried) }, () =>
    facade.submitTransaction(finished)
  );
  if ('refusal' in ended) return refusedAsTheNightStands(facade, asked, networkSaid(ended.refusal));
  return identifiers[0] ?? '';
}

/**
 * Registers every NIGHT coin of this wallet that makes no DUST yet, the fee paid from the DUST that NIGHT has already
 * made. It never waits for DUST: too early is answered with the time.
 *
 * @throws FeeRefused when nothing was sent, and MayStillLand when the network has not said how it ended.
 */
export async function nightTurnedIntoDust(doors: NightIntoDustDoors, stillWanted: () => boolean): Promise<NightTurned> {
  try {
    const facade = await doors.facade();
    const readUp = () => untilItHasReadTheChain([facade.unshielded, facade.dust], { stillWanted });
    await readUp();
    if (!(await readOnThisWalletsLedger(facade, readUp))) throw new FeeRefused(NOT_ON_THIS_WALLETS_LEDGER);
    const [unshielded, dust] = await Promise.all([
      facade.unshielded.waitForSyncedState(),
      facade.dust.waitForSyncedState()
    ]);
    if (!unshielded.availableCoins.some(isNight)) return { name: 'no-night' };
    const asked = unregisteredNight(unshielded.availableCoins).map(nameOf);
    const done = await registerNightForDust(facade, doors.owner(), {
      whenTooEarly: 'refuse',
      synced: async () => ({ unshielded, dust }),
      send: (registration) => sentAndSeen(doors, facade, registration, asked, stillWanted)
    });
    return 'fee' in done ? { name: 'turned', coins: done.registered, fee: done.fee } : { name: 'already' };
  } catch (e) {
    if (e instanceof RegisteredMeanwhile) return { name: 'already' };
    if (!isInsufficientDustForFeeError(e)) throw e;
    return { name: 'too-early', at: e.estimate._tag === 'Reachable' ? e.estimate.at : null };
  } finally {
    await doors.stop?.().catch(() => {
      /* The answer stands whatever stopping the wallet says. */
    });
  }
}

/** One account's NIGHT turned into a source of DUST on the wallet's own network. */
export const turnNightIntoDust = (
  identity: Identity,
  account: number,
  stillWanted: () => boolean
): Promise<NightTurned> => {
  const live = liveBalanceDoors(identity, account);
  const keystore = unshieldedKeystoreFor(identity, account);
  return nightTurnedIntoDust(
    {
      facade: async () => {
        const facade = await live.facade();
        await facade.dust.start(live.dustKeys());
        return facade;
      },
      owner: () => ({ verifyingKey: keystore.getPublicKey(), sign: keystore.signDataAsync }),
      chain: liveChain,
      stop: live.stop
    },
    stillWanted
  );
};
