/** The coins of one send, from their choice until it has left or was given up. */

/** One send whose coins are chosen. */
export interface CoinsInHand<T> {
  readonly chosen: T;
  /** Asked as its bytes are about to leave. False when the wallet is ending: its coins are given back and nothing may leave. */
  leaves(): boolean;
  /**
   * Gives up the send and returns its coins, with `revert` when one is given. Does nothing more when the wallet is
   * ending and has already begun to return them.
   */
  giveBack(revert?: () => Promise<void>): Promise<void>;
  /** Its hand-over has been answered, or its coins came back by themselves. */
  over(): void;
}

/** Chooses a send's coins, and names how they are given back. */
export type ChoosesCoins = <T>(
  choose: () => Promise<T>,
  giveBack: (chosen: T) => Promise<void>
) => Promise<CoinsInHand<T>>;

/** Coins held by nobody but the send, where no running wallet holds them with it. */
export const heldAlone: ChoosesCoins = async (choose, giveBack) => {
  const chosen = await choose();
  return {
    chosen,
    leaves: () => true,
    giveBack: (revert = () => giveBack(chosen)) => revert(),
    over: () => undefined
  };
};

/** Asked just before anything leaves the wallet: whoever speaks for the person says whether it may leave now. */
export interface TheDoorOut {
  /** Throws when it may not. Once it answers, what was asked about counts as gone. */
  readonly leave: () => Promise<void>;
  /** Told when it did not leave after all. */
  readonly notLeft?: () => Promise<void>;
  /** Saves the wallet with these coins set aside, just before they leave. */
  readonly saveNow?: () => Promise<unknown>;
}

/**
 * Asks whether this send may leave, and throws when it may not. After a throw the coins are still set aside, so the
 * caller must give them back.
 */
export async function leftBy(coins: Pick<CoinsInHand<unknown>, 'leaves'>, door: TheDoorOut): Promise<void> {
  await door.leave();
  if (!coins.leaves()) {
    await door.notLeft?.();
    throw new Error('the wallet was closed before it left');
  }
  await door.saveNow?.();
}
