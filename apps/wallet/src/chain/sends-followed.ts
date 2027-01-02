/** The payments of one account still asked about, followed over the wallet that runs for it. */
import { nameOf } from '../lib/failure-text.js';
import type { RunningWallet, WalletEnd } from './running-wallet.js';
import { type ChainReader, LOOK_EVERY_MS } from './seen-on-the-chain.js';
import type { WalletAsks } from './wallet-asks.js';
import type { Answering } from './wallet-worker.js';
import { type LookAtASend, whatBecameOf } from './what-became-of-a-send.js';

type Followed = WalletAsks['sends-followed'];

/** The wallet that runs for an account, held until the asker lets go, and opened again when it ends to be read again. */
function heldWallet(open: () => Promise<RunningWallet>) {
  let held: RunningWallet | null = null;
  let end: WalletEnd | null = null;
  return {
    /** Whether it was locked, switched or forgotten, and is not to be opened again. */
    isClosed: () => end === 'stopped',
    now: async (): Promise<RunningWallet | null> => {
      if (held !== null && end !== null) await held.release();
      if (held === null || end !== null) {
        end = null;
        held = await open().catch((cause: unknown) => {
          console.warn('No wallet runs, so what became of a payment is asked of the chain alone.', nameOf(cause));
          return null;
        });
        void held?.over.then((why) => {
          end = why;
        });
      }
      return held;
    },
    release: async () => held?.release()
  };
}

/**
 * Follows the payments of one account. What each look learned about a payment is remembered between requests, under the
 * payment's first identifier.
 */
export function followsSends(chain: ChainReader, everyMs = LOOK_EVERY_MS) {
  const looks = new Map<string, LookAtASend>();
  const lookFor = ({ isEnded, ...send }: Followed['ask']['sends'][number]): LookAtASend => {
    const name = JSON.stringify([send.identifiers[0], isEnded]);
    const look = looks.get(name) ?? whatBecameOf(send, chain, isEnded);
    looks.set(name, look);
    return look;
  };

  /**
   * Reports how each payment ended at every look, until the asker lets go, because the asker may fail to save what it
   * was told.
   */
  return async (
    { account, sends }: Followed['ask'],
    { tell, hear, wallet }: Pick<Answering<'sends-followed'>, 'tell' | 'hear' | 'wallet'>
  ): Promise<null> => {
    let isOver = false;
    const letGo = new Promise<void>((resolve) =>
      hear(() => {
        isOver = true;
        resolve();
      })
    );
    const its = heldWallet(() => wallet(account));
    try {
      while (!isOver && !its.isClosed()) {
        /* One that has an end is asked of the chain alone, so a card nobody answers keeps no wallet running. */
        const running = sends.some(({ isEnded }) => !isEnded) ? await its.now() : null;
        await Promise.all(
          sends.map(async (send) => {
            const outcome = await lookFor(send)(running);
            const [key] = send.identifiers;
            if (outcome !== null && key !== undefined && !isOver) tell({ key, outcome });
          })
        );
        if (!isOver) await Promise.race([letGo, new Promise((resolve) => setTimeout(resolve, everyMs))]);
      }
    } finally {
      await its.release();
    }
    return null;
  };
}
