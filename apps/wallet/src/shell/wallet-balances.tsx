/** What each account of the wallet was last known to hold. */
import type { Identity } from 'midnight-identity';
import type { ReactNode } from 'react';
import { useContext, useEffect, useRef, useState } from 'react';

import { loadWalletCheckpoint } from '../accounts/saved-balances.js';
import { WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { openWalletId } from '../accounts/wallets-held.js';
import { nightFromStars } from '../chain/amount.js';
import type { StopBalance } from '../chain/balance.js';
import { coinPublicKeyOf } from '../chain/balance.js';
import { GIVE_UP_AFTER_MS } from '../chain/balance.js';
import { BalanceEnginesContext } from '../chain/balance-context.js';
import type { OtherTokens } from '../chain/shielded-tokens.js';
import { holdsAnyOther, otherTokenLines, shortColour, smallestUnits } from '../chain/shielded-tokens.js';

/** What each account of the wallet was last known to hold: one reading, shown in the switcher and in the short list
 * at home. */

/** Moved out of `screens/home.tsx` unchanged — the money card never called it;
 * it formats the AGE on an every-wallet row, and it moves with the rows. */
export const asMoment = (ms: number): string =>
  new Date(ms).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });

/** Zero and unknown are different facts: only `known` carries a number, with the moment it was true. */
export type WalletBalanceRow =
  | { readonly kind: 'unknown' }
  | { readonly kind: 'checking' }
  /* `others` is every other private token the slot held at `asOf`, or absent
   * when the figure did not record them. Absent is not none. */
  | {
      readonly kind: 'known';
      readonly night: bigint;
      readonly asOf: number;
      readonly others?: OtherTokens;
    }
  | { readonly kind: 'failed' };

export type WalletBalanceRows = Readonly<Record<number, WalletBalanceRow>>;

/** How long the check waits on one account for a live figure. The engine stops its own clock once a saved figure is
 * on screen. */
export const SWEEP_SLOT_GIVE_UP_MS = GIVE_UP_AFTER_MS;

/** Whether an account holds more than nothing, of any token. One that was never checked is unknown, and is not
 * counted. */
export const holdsMoney = (row: WalletBalanceRow): boolean =>
  row.kind === 'known' && (row.night > 0n || holdsAnyOther(row.others));

/** What earns an account a place in the short list: money, or a saved figure that did not record its other tokens
 * and so cannot say there is none. */
export const earnsAPreviewPlace = (row: WalletBalanceRow): boolean =>
  holdsMoney(row) || (row.kind === 'known' && row.others === undefined);

/** Tells every list on the page what a check has just found, so that none goes on saying an account was never
 * checked. */
type Answer = (answers: Readonly<Record<number, WalletBalanceRow>>) => void;

const listeners = new Set<Answer>();

function announce(answers: Readonly<Record<number, WalletBalanceRow>>): void {
  for (const listener of [...listeners]) listener(answers);
}

/** What is saved wins where there is any. A row being checked, or found here for an account with nothing saved, is
 * kept. */
function mergeStored(
  now: WalletBalanceRows,
  loaded: Record<number, WalletBalanceRow>
): Record<number, WalletBalanceRow> {
  const next = { ...loaded };
  for (const [key, mine] of Object.entries(now)) {
    const account = Number(key);
    if (mine.kind === 'checking' || (next[account] ?? { kind: 'unknown' }).kind === 'unknown') {
      next[account] = mine;
    }
  }
  return next;
}

/** A known row, carrying the other tokens only when they were recorded, so an
 * unrecorded figure never turns into "holds no other token" on the way. */
const knownRow = (night: bigint, asOf: number, others: OtherTokens | undefined): WalletBalanceRow =>
  others === undefined ? { kind: 'known', night, asOf } : { kind: 'known', night, asOf, others };

export const rowFor = (rows: WalletBalanceRows, account: number): WalletBalanceRow =>
  rows[account] ?? { kind: 'unknown' };

export const anyNeverChecked = (rows: WalletBalanceRows): boolean =>
  WALLET_ACCOUNTS.some((account) => rowFor(rows, account).kind === 'unknown');

/** The saved figures, read again whenever `changed` moves, and the check of every account, one at a time on the
 * same engine. */
export function useWalletBalances(
  identity: Identity,
  changed = 0
): {
  readonly rows: WalletBalanceRows;
  readonly sweeping: boolean;
  readonly sweep: () => void;
} {
  const engines = useContext(BalanceEnginesContext);
  const [rows, setRows] = useState<WalletBalanceRows>({});
  const [sweeping, setSweeping] = useState(false);
  /* Bumped by the change event above, so every reader re-reads the stored
   * summaries when a sweep has written new ones. */
  const [announced, setAnnounced] = useState(0);
  useEffect(() => {
    const listener: Answer = (answers) => {
      setRows((now) => ({ ...now, ...answers }));
      /* The engine saved a figure for every account that answered, so they are read again. */
      setAnnounced((n) => n + 1);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  const cancelled = useRef(false);
  const stopCurrent = useRef<StopBalance | null>(null);
  useEffect(
    () => () => {
      cancelled.current = true;
      stopCurrent.current?.();
    },
    []
  );

  useEffect(() => {
    let stale = false;
    /* Read before the first await: another wallet may be open by the time the later figures are read. */
    const walletId = openWalletId();
    void (async (): Promise<void> => {
      const loaded: Record<number, WalletBalanceRow> = {};
      for (const account of WALLET_ACCOUNTS) {
        /* Nothing is asked for once the list is gone from the screen. */
        if (stale) return;
        const checkpoint = await loadWalletCheckpoint({
          identity,
          walletId,
          account,
          coinPublicKey: coinPublicKeyOf(identity, account)
        });
        loaded[account] = checkpoint
          ? knownRow(checkpoint.night, checkpoint.asOf, checkpoint.others)
          : { kind: 'unknown' };
      }
      if (!stale) setRows((now) => mergeStored(now, loaded));
    })();
    return () => {
      stale = true;
    };
  }, [identity, changed, announced]);

  /* Reads one account live. An engine first replays its saved figure, so only one established after the check began
   * ends it. The stop handle is this account's own: a shared one would stop the next. */
  const checkOne = (account: number): Promise<WalletBalanceRow> =>
    new Promise((resolve) => {
      const startedAt = Date.now();
      let finished = false;
      let stop: StopBalance | null = null;
      let replayed: WalletBalanceRow | null = null;
      let deadline: ReturnType<typeof setTimeout> | null = null;
      const finish = (row: WalletBalanceRow): void => {
        if (finished) return;
        finished = true;
        if (deadline !== null) clearTimeout(deadline);
        resolve(row);
        if (stop !== null) {
          stop();
          if (stopCurrent.current === stop) stopCurrent.current = null;
        }
      };
      const handle = engines.shielded(identity, account, (state) => {
        if (state.name === 'synced') {
          const row = knownRow(state.night, state.asOf, state.others);
          if (state.asOf >= startedAt) finish(row);
          else replayed = row;
        } else if (state.name === 'failed') {
          finish(replayed ?? { kind: 'failed' });
        }
      });
      stop = handle;
      if (finished) {
        /* It answered before its handle was returned. */
        handle();
        return;
      }
      stopCurrent.current = handle;
      deadline = setTimeout(() => finish(replayed ?? { kind: 'failed' }), SWEEP_SLOT_GIVE_UP_MS);
    });

  const runSweep = async (): Promise<void> => {
    setSweeping(true);
    for (const account of WALLET_ACCOUNTS) {
      if (cancelled.current) break;
      announce({ [account]: { kind: 'checking' } });
      const outcome = await checkOne(account);
      if (cancelled.current) break;
      /* Told to every list, this one too, through the subscription above. */
      announce({ [account]: outcome });
    }
    if (!cancelled.current) setSweeping(false);
  };

  return {
    rows,
    sweeping,
    sweep: () => {
      void runSweep();
    }
  };
}

/** One row's words. A failure is said not to be a zero, and a figure names the kind of money that was read. */
export function WalletBalanceCell({ row }: { readonly row: WalletBalanceRow }): ReactNode {
  return (
    <>
      {row.kind === 'unknown' && <span className="text-xs text-warn-text">never checked</span>}
      {row.kind === 'checking' && <span className="text-xs text-muted-foreground">checking…</span>}
      {row.kind === 'failed' && <span className="text-xs text-warn-text">couldn&rsquo;t check — not a zero</span>}
      {/* The line has no fixed length, so it may break anywhere: one that could not would push the switcher wider
       * than the screen. */}
      {row.kind === 'known' && (
        <span className="text-xs break-words text-muted-foreground">
          {nightFromStars(row.night)} tNIGHT shielded &middot; {asMoment(row.asOf)}
          {row.others === undefined ? (
            <> &middot; other private tokens not recorded</>
          ) : (
            otherTokenLines(row.others).map(([colour, amount]) => (
              <span key={colour} data-token={colour}>
                {' '}
                &middot; {smallestUnits(amount)} of token <span title={colour}>{shortColour(colour)}</span>
              </span>
            ))
          )}
        </span>
      )}
    </>
  );
}
