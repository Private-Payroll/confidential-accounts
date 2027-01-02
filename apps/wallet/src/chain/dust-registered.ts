/** Turns this wallet's NIGHT into a source of DUST: registered with the network, it makes the DUST that pays fees. */
import { Transaction } from '@midnightntwrk/ledger-v9';
import { isInsufficientDustForFeeError, type WalletFacade } from '@midnightntwrk/wallet-sdk';
import {
  type DustRegistrationWallet,
  isNight,
  type NightOwner,
  registerNightForDust,
  unregisteredNight
} from 'vaults-core/midnight/dust-registration.js';
import { poolRefusalOf } from 'vaults-core/midnight/node-refusal.js';
import { MayStillLand } from 'vaults-web-shared/hand-over.js';

import { carriedBy } from './carried.js';
import { type ChoosesCoins, type CoinsInHand, leftBy, type TheDoorOut } from './coins-in-hand.js';
import { FeeRefused, said } from './fee-refused.js';
import type { NightTurned } from './night-into-dust.js';
import { ownPartsOf } from './own-wallet.js';
import type { RunningWallet } from './running-wallet.js';
import { networkSaid, type ReadBesideASend, submittedAndSeen } from './submitted-and-seen.js';
import { nightHeld } from './too-little-dust.js';

/** The parts of the wallet's facade that register its NIGHT. */
type RegisteringFacade = DustRegistrationWallet &
  Pick<WalletFacade, 'unshielded' | 'dust' | 'state' | 'finalizeRecipe' | 'submitTransaction' | 'revert'>;

/** What turning NIGHT into DUST asks of the person's own wallet. */
export interface NightIntoDustDoors extends ReadBesideASend, TheDoorOut {
  readonly facade: () => Promise<RegisteringFacade>;
  readonly untilRead: RunningWallet['untilRead'];
  readonly owner: () => NightOwner;
  /** Chooses the NIGHT, held under whoever runs the wallet. */
  readonly inHand: ChoosesCoins;
}

/** How long the NIGHT is read for after a refusal, before the refusal is told without it. */
const NIGHT_READ_WITHIN_MS = 30_000;

/** The network refused this registration because the same NIGHT was registered meanwhile, as from another window. */
class RegisteredMeanwhile extends Error {}

const nameOf = (coin: { readonly utxo: { readonly intentHash: string; readonly outputNo: number } }): string =>
  `${coin.utxo.intentHash}:${coin.utxo.outputNo}`;

/**
 * Reads the wallet's NIGHT once after a refused registration, and always throws: `RegisteredMeanwhile` when the NIGHT
 * was registered elsewhere, otherwise the refusal.
 */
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

type UnprovenRegistration = Awaited<ReturnType<DustRegistrationWallet['registerNightUtxosForDustGeneration']>>;

/** The wallet as a registration uses it, with the NIGHT it chooses held until the registration has left or was given up. */
function nightInHand(facade: RegisteringFacade, inHand: ChoosesCoins) {
  let night: CoinsInHand<UnprovenRegistration> | null = null;
  /** Whether nothing is left to give back: it was, or the registration has left. */
  let isDone = false;
  const wallet: DustRegistrationWallet = {
    waitForSyncedState: () => facade.waitForSyncedState(),
    calculateTransactionFee: (tx) => facade.calculateTransactionFee(tx),
    waitForGeneratedDust: (coins, fee, limit) => facade.waitForGeneratedDust(coins, fee, limit),
    registerNightUtxosForDustGeneration: async (...asked) => {
      const coins = await inHand(
        () => facade.registerNightUtxosForDustGeneration(...asked),
        (chosen) => facade.revert(chosen)
      );
      const done = <T>(say: () => T): T => {
        isDone = true;
        return say();
      };
      night = {
        chosen: coins.chosen,
        leaves: () => {
          isDone = coins.leaves();
          return isDone;
        },
        giveBack: (revert) => done(() => coins.giveBack(revert)),
        over: () => done(coins.over)
      };
      return coins.chosen;
    }
  };
  return {
    wallet,
    night: (): CoinsInHand<UnprovenRegistration> => {
      if (night === null) throw new Error('no NIGHT was chosen');
      return night;
    },
    /** Gives back NIGHT that was chosen for a registration nobody sent. */
    end: async (): Promise<void> => {
      if (isDone) night?.over();
      else await night?.giveBack();
    }
  };
}

/** The registration finished, sent, and its ending read from the chain. */
async function sentAndSeen(
  doors: NightIntoDustDoors,
  facade: RegisteringFacade,
  night: CoinsInHand<UnprovenRegistration>,
  asked: readonly string[],
  stillWanted: () => boolean
): Promise<string> {
  const left = async (): Promise<never> => {
    await night.giveBack();
    throw new FeeRefused('you left before the registration was sent, so nothing was sent');
  };
  if (!stillWanted()) return left();
  /* When finishing fails, the wallet SDK gives the coins back itself. */
  const finished = await facade.finalizeRecipe(night.chosen).catch((e: unknown) => {
    night.over();
    throw e;
  });
  const carried = carriedBy(finished);
  if (!(carried instanceof Transaction)) {
    await night.giveBack(() => facade.revert(finished));
    throw new FeeRefused('this wallet could not read the registration it made, so nothing was sent');
  }
  const identifiers = carried.identifiers();
  if (!stillWanted()) return left();
  await leftBy(night, doors).catch(left);
  const ended = await submittedAndSeen(
    doors,
    { identifiers, parts: ownPartsOf(carried) },
    () => facade.submitTransaction(finished),
    poolRefusalOf
  );
  if ('refusal' in ended) {
    const why = networkSaid(ended.refusal);
    /* Another node may still hold what this one let go of, and a block may yet carry it. */
    if (ended.refusal.when === 'later') throw new MayStillLand(why);
    return refusedAsTheNightStands(facade, asked, why);
  }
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
    await doors.untilRead(['unshielded', 'dust'], stillWanted).catch((e: unknown) => {
      throw new FeeRefused(`${said(e)}. Nothing was paid and nothing was sent`);
    });
    const [unshielded, dust] = await Promise.all([
      facade.unshielded.waitForSyncedState(),
      facade.dust.waitForSyncedState()
    ]);
    if (!unshielded.availableCoins.some(isNight)) return { name: 'no-night' };
    const asked = unregisteredNight(unshielded.availableCoins).map(nameOf);
    const held = nightInHand(facade, doors.inHand);
    try {
      const done = await registerNightForDust(held.wallet, doors.owner(), {
        whenTooEarly: 'refuse',
        synced: async () => ({ unshielded, dust }),
        send: () => sentAndSeen(doors, facade, held.night(), asked, stillWanted)
      });
      return 'fee' in done ? { name: 'turned', coins: done.registered, fee: done.fee } : { name: 'already' };
    } finally {
      await held.end();
    }
  } catch (e) {
    if (e instanceof RegisteredMeanwhile) return { name: 'already' };
    if (!isInsufficientDustForFeeError(e)) throw e;
    return { name: 'too-early', at: e.estimate._tag === 'Reachable' ? e.estimate.at : null };
  }
}
