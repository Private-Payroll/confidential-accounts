/** The one transaction in which a wallet comes to this browser with the records it brings. */
import type { Secret } from '../keys/derivation.js';
import { sameBytes } from '../passkey/bytes.js';
import type { Passkey } from '../passkey/verify.js';
import { type Step, StorageError } from './database.js';
import { WalletKinds } from './kinds.js';
import {
  findRows,
  meetRow,
  OF_THE_BROWSER,
  type Owner,
  readAll,
  refuseNewer,
  type RowToKeep,
  WALLETS,
  writeRow
} from './record-row.js';
import {
  type Arrived,
  isFields,
  isNewer,
  listed,
  type ListedWallet,
  namesItsPasskeys,
  newerRow,
  noWallet,
  openedRoot,
  passkeyParted,
  ROW_VERSION,
  sameSealedRoot,
  type WalletRow,
  withPasskey
} from './wallet-row.js';

/** A wallet to keep in this browser. */
export interface Landing {
  readonly root: Secret;
  readonly arrived: Arrived;
  /** The passkeys made for it, beside those it has here already. Left out, it is one kept again, which must not be new here. */
  readonly passkeys?: readonly Passkey[];
  /** Rows of any kind that come with it; one that is here already is met by its kind's own rule. */
  readonly records?: readonly RowToKeep[];
  /** The ids of the wallets the screen was drawn for: a new wallet is not kept beside one that is not among them. */
  readonly seen: readonly string[];
  /** The id of a wallet this one takes the place of. */
  readonly replaces?: string;
}

/** What this tab holds of a wallet, put back where its row is no longer there. */
export interface StillHeld {
  readonly wallet: ListedWallet;
  readonly rows: readonly RowToKeep[];
}

/** A landing made ready before its transaction, since sealing a root cannot wait inside one. */
export interface ReadyToLand {
  readonly landing: Landing;
  readonly owner: Owner;
  readonly sealed: Pick<WalletRow, 'root' | 'key'>;
  /** The row found before, whose root was opened and compared. */
  readonly before: unknown;
  readonly still: StillHeld | null;
  /** Whether this tab had found the wallet gone, whoever has put its row back since. */
  readonly wasGone: boolean;
}

/**
 * Refuses to land over another wallet's root. One that does not open is landed over: that is how a wallet whose key is lost
 * comes back.
 */
export async function refuseAnotherRoot(row: unknown, id: string, root: Secret): Promise<void> {
  if (row === undefined) return;
  let held: Secret;
  try {
    held = await openedRoot(row, id);
  } catch (cause) {
    if (cause instanceof StorageError) return;
    throw cause;
  }
  if (!sameBytes(held, root))
    throw new StorageError(
      'damaged',
      'This browser keeps another wallet where this one belongs. Nothing was changed or saved.'
    );
}

const rowOf = (
  { landing, owner, sealed, still }: ReadyToLand,
  here: unknown,
  passkeys: readonly unknown[]
): WalletRow => {
  const read = here === undefined ? undefined : listed(owner.id, here);
  const was = read?.state === 'whole' ? read : (still?.wallet ?? read);
  return {
    v: ROW_VERSION,
    addedAt: was?.addedAt ?? Date.now(),
    arrived: was?.arrived ?? landing.arrived,
    ...sealed,
    passkeys,
    ...(typeof was?.replacedBy === 'string' ? { replacedBy: was.replacedBy } : {})
  };
};

/**
 * The passkey entries that a wallet landed without any keeps: its row's own, as they were written, where the whole row reads;
 * otherwise those this tab holds, beside whatever the row still has.
 */
function entriesKept(id: string, row: unknown, still: StillHeld | null): readonly unknown[] {
  const read = listed(id, row);
  const own: readonly unknown[] = isFields(row) && Array.isArray(row.passkeys) ? row.passkeys : [];
  const held = still?.wallet.passkeys ?? [];
  if (namesItsPasskeys(read)) return own;
  return held.reduce<readonly unknown[]>(withPasskey, read.state === 'whole' || held.length === 0 ? own : []);
}

/** Refuses a wallet that nothing would open. */
function refuseWithoutPasskey(id: string, entries: readonly unknown[]): void {
  if (listed(id, { passkeys: entries }).passkeys.length === 0)
    throw new StorageError('no-passkey', 'No passkey would open this wallet, so it was not kept.');
}

/** Marks the wallet that this one takes the place of; one no longer here needs no mark. */
function markReplaced<T>({ store, read }: Step<T>, old: string, by: string): void {
  read(store(WALLETS).get(old), (row) => {
    if (row === undefined) return;
    if (isNewer(row, ROW_VERSION)) throw newerRow();
    if (isFields(row)) store(WALLETS).put({ ...row, replacedBy: by }, old);
  });
}

/** Puts rows where each is to be kept, met by its kind's own rule where one is there already. */
export function meetAll<T>(step: Step<T>, owner: Owner, [row, ...rest]: readonly RowToKeep[], then: () => void): void {
  if (row === undefined) then();
  else
    meetRow(step, owner, row, () => {
      meetAll(step, owner, rest, then);
    });
}

/**
 * Writes the wallet, its records and that it was open last. `then` is told `false`, with nothing written, when the row is no
 * longer the one that was compared.
 *
 * @throws StorageError `unseen` beside a wallet its screen did not know of; `gone` when kept again after a forget; or `no-passkey`.
 */
export function land<T>(step: Step<T>, ready: ReadyToLand, then: (landed: boolean) => void): void {
  const { landing, owner, before } = ready;
  const browser: Owner = { id: OF_THE_BROWSER, key: null };
  readAll(step, WALLETS, undefined, (wallets) => {
    const here = wallets.find(([id]) => id === owner.id)?.[1];
    if ((here === undefined) !== (before === undefined) || !sameSealedRoot(here, before)) {
      then(false);
      return;
    }
    if (isNewer(here, ROW_VERSION)) throw newerRow();
    // What this tab holds of a wallet that was gone may be nowhere else, also when another tab was first to keep it again.
    const still = here === undefined || ready.wasGone ? ready.still : null;
    const isNew = here === undefined && still === null;
    // Only a wallet that is kept again says nothing of passkeys: with nothing left of it, it was forgotten meanwhile.
    if (isNew && landing.passkeys === undefined) throw noWallet();
    if (isNew && wallets.some(([id]) => typeof id === 'string' && !landing.seen.includes(id)))
      throw new StorageError('unseen', 'Another wallet was added to this browser meanwhile. This one was not saved.');

    const parted = landing.passkeys?.map(passkeyParted);
    const passkeys = (parted ?? []).reduce<readonly unknown[]>(
      (entries, { kept }) => withPasskey(entries, kept),
      entriesKept(owner.id, here, ready.still)
    );
    refuseWithoutPasskey(owner.id, passkeys);
    step.store(WALLETS).put(rowOf(ready, here, passkeys), owner.id);
    if (landing.replaces !== undefined) markReplaced(step, landing.replaces, owner.id);
    const uses = (parted ?? []).map(({ kept, use }) => ({
      kind: WalletKinds.passkeyUse,
      sub: [kept.credentialId],
      value: use
    }));
    const coming = [...(still?.rows ?? []), ...uses, ...(landing.records ?? [])];
    meetAll(step, owner, coming, () => {
      const openLast = { kind: WalletKinds.openLast };
      findRows(step, browser, [openLast], ([last]) => {
        refuseNewer(last ?? []);
        writeRow(step, browser, { ...openLast, value: owner.id });
        then(true);
      });
    });
  });
}
