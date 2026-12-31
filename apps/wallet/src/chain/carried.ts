import { Transaction } from '@midnightntwrk/ledger-v9';
import type { WalletFacade } from '@midnightntwrk/wallet-sdk';
import { DefaultForkSchedule, ProtocolVersion, WalletTransaction } from '@midnightntwrk/wallet-sdk';
import { Either } from 'effect';
import { filter, firstValueFrom, map } from 'rxjs';

/** Every protocol version a handle may be stamped with: which ledger it carries is read from what it carries. */
const ANY_VERSION = ProtocolVersion.makeRange(ProtocolVersion.MinSupportedVersion, ProtocolVersion.MaxSupportedVersion);

/**
 * The ledger transaction inside a wallet transaction handle, for the checks made before it is signed, proved or sent. A handle
 * carrying another ledger's, or sealed by another copy of the SDK, gives null, which every check refuses; what is no handle stays.
 */
export const carriedBy = (tx: unknown): unknown => {
  if (!WalletTransaction.is(tx)) return tx;
  const carried = Either.getOrNull(WalletTransaction.unwrapWithin<unknown>(tx, ANY_VERSION));
  return carried instanceof Transaction ? carried : null;
};

/**
 * Whether the facade acts on the ledger this wallet builds for. It reads with the lowest version its parts report, so one part
 * that never crosses the fork keeps it from reading any of this wallet's transactions.
 */
export const actsOnThisWalletsLedger = async (
  facade: Pick<WalletFacade, 'state'>,
  waitMs = 7 * 60_000
): Promise<boolean> => {
  /* A part still syncing reports the earlier ledger until it crosses the fork, so this waits for that, up to `waitMs`. */
  const crossed = firstValueFrom(
    facade.state().pipe(
      filter((s) => s.activeProtocolVersion >= DefaultForkSchedule.v9),
      map(() => true)
    )
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), waitMs);
  });
  try {
    return await Promise.race([
      crossed.catch(() => {
        /* A state stream that failed is a facade not on this ledger. */
        return false;
      }),
      late
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Has the part that pays read up to date on this wallet's ledger, once its first read is over: a part calls itself complete at the
 * fork, before the coins received since. False when the facade never crosses in `waitMs`; nothing is read again then.
 */
export const readOnThisWalletsLedger = async (
  facade: Pick<WalletFacade, 'state'>,
  readUp: () => Promise<void>,
  waitMs?: number
): Promise<boolean> => {
  const readOnThisLedger = await actsOnThisWalletsLedger(facade, 0);
  if (!(await actsOnThisWalletsLedger(facade, waitMs))) return false;
  if (!readOnThisLedger) await readUp();
  return true;
};

/** Why nothing was read or paid by a facade that is not on this wallet's ledger, and what clears it. */
export const NOT_ON_THIS_WALLETS_LEDGER =
  'this wallet could not learn from the network which ledger version the chain is on when it opened. It asks the network ' +
  'again the next time it is asked to pay';
