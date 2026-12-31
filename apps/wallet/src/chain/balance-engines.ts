/** The three balances of an account as the screens read them, all from the one wallet that runs for it in the worker. */
import type { Identity } from 'midnight-identity';

import { describeFailure } from '../lib/failure-text.js';
import {
  type BalanceEngine,
  type BalanceState,
  GIVE_UP_AFTER_MS,
  NIGHT_RAW,
  NIGHT_UNSHIELDED_RAW,
  QUIET_AFTER_MS
} from './balance-state.js';
import { publicKeysOf } from './public-address.js';
import { splitShielded } from './shielded-tokens.js';
import { theWalletsWorker } from './the-wallets-worker.js';
import type { PartRead } from './wallet-asks.js';
import type { WalletPart } from './wallet-parts.js';

/** The token each part tells as its own, NIGHT or DUST; whatever else it holds is told beside it. */
const OWN_TOKEN: Readonly<Record<WalletPart, string>> = {
  shielded: NIGHT_RAW,
  unshielded: NIGHT_UNSHIELDED_RAW,
  dust: ''
};

type Synced = Extract<BalanceState, { name: 'synced' }>;

/** A figure as of a time, from what a part holds. */
export function syncedFrom(
  part: WalletPart,
  { balances, asOf }: { readonly balances: PartRead['balances']; readonly asOf: number }
): Synced {
  return { name: 'synced', asOf, ...splitShielded(balances, OWN_TOKEN[part]) };
}

/** What an account's money was last saved with, of both kinds, asked of this browser alone; null when nothing is saved. */
export async function savedMoney(
  identity: Identity,
  account: number
): Promise<{ readonly shielded: Synced | null; readonly unshielded: Synced | null } | null> {
  const keys = publicKeysOf(identity, account);
  const saved = await theWalletsWorker(identity).ask('saved', { account, keys }).answer;
  if (saved === null) return null;
  const { shielded, unshielded } = saved;
  return {
    shielded: shielded === null ? null : syncedFrom('shielded', shielded),
    unshielded: unshielded === null ? null : syncedFrom('unshielded', unshielded)
  };
}

const GAVE_UP =
  `nothing answered in ${GIVE_UP_AFTER_MS / 1000} seconds, so the wallet stopped waiting. The indexer never spoke; the ` +
  'connection is the thing that failed.';

/**
 * Tells one part. A number once shown stands until a fresher one replaces it, since its time says how old it is. A connection
 * that is refused is never reported, so silence is said aloud after a while, and is a failure after a while more.
 */
const engineOf =
  (part: WalletPart): BalanceEngine =>
  (identity, account, onState) => {
    let isOver = false;
    let numberShown = false;
    let connecting: Extract<BalanceState, { name: 'connecting' }> = { name: 'connecting' };
    let letGo = (): void => undefined;
    const clocks: ReturnType<typeof setTimeout>[] = [];
    const tell = (state: BalanceState): void => {
      if (isOver) return;
      numberShown ||= state.name === 'synced';
      if (state.name !== 'connecting') clocks.forEach(clearTimeout);
      onState(state);
    };
    const tellConnecting = (more: Partial<typeof connecting>): void => {
      connecting = { ...connecting, ...more };
      tell(connecting);
    };
    const failed = (cause: unknown): void => {
      if (!numberShown) tell({ name: 'failed', message: describeFailure(cause) });
    };
    const stop = (): void => {
      if (isOver) return;
      isOver = true;
      clocks.forEach(clearTimeout);
      letGo();
    };
    const heard = (read: PartRead): void => {
      const { asOf, connected, complete, applied, highest, again } = read;
      const isWhole = connected && complete;
      if (asOf !== null && (isWhole || !numberShown)) tell(syncedFrom(part, { ...read, asOf }));
      else if (numberShown) return;
      else if (connected) tell({ name: 'syncing', applied, highest, ...(again && { again }) });
      else tellConnecting(again ? { again } : {});
    };
    tellConnecting({});
    clocks.push(
      setTimeout(() => tellConnecting({ quietMs: QUIET_AFTER_MS }), QUIET_AFTER_MS),
      setTimeout(() => {
        tell({ name: 'failed', message: GAVE_UP });
        stop();
      }, GIVE_UP_AFTER_MS)
    );
    try {
      const asked = theWalletsWorker(identity).ask('balances', { account, part }, { news: heard });
      ({ letGo } = asked);
      asked.answer.catch(failed);
    } catch (cause) {
      failed(cause);
    }
    return stop;
  };

export const startBalance = engineOf('shielded');
export const startUnshieldedBalance = engineOf('unshielded');
export const startDustBalance = engineOf('dust');
