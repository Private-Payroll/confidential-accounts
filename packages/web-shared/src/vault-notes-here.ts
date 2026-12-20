/**
 * **A VAULT'S NOTES REBUILT ON THIS DEVICE** from the chain and the company's
 * records (`vaultNotesHere`).
 */
import type { Hex } from '../../../src/core/crypto.js';
import { signingPublicKeyOf } from '../../../src/core/crypto.js';
import type { Role } from '../../../src/core/types.js';
import { type SeatRights } from '../../../src/core/vault-approvers.js';
import { noteKey } from '../../../src/midnight/vault-journal.js';
import type { Note } from '../../../src/midnight/vault-notes.js';
import {
  type FiledPoolVersion,
  isALostPoolRace,
  openPool,
  type PassedOverVersion,
  type PoolSigner,
  SealedNotePool
} from '../../../src/midnight/vault-pool.js';
import { type DeviceRecords, type DeviceSigner } from './deposit-on-device.js';
import { versionsBelievedOf } from './http-sealed-pool-store.js';
import { ownCopyAmong } from './own-copy-opened.js';
import type { UnnamedNotesKeptStore } from './tree-kept-here.js';
import { type CoinsKeptHere } from './vault-coins-kept-here.js';
import { type ChainHereDoors, type VaultChainView } from './vault-doors.js';
import {
  coinsKeptFor,
  coinWire,
  newestPaymentJournalOf,
  nonceSecretsHere,
  paymentsRead,
  poolRecordHere
} from './vault-notes-read-here.js';
import { type DirectoryRead, seatNotBelievedHere } from './vault-page-doors.js';
import { NO_VAULT_YET, NOT_PINNED_WHY, readHere, vaultStandingHere } from './vault-read-here.js';
import {
  failedSaying,
  filableHere,
  leaversVersionsFiledAgain,
  type NotSealed,
  readersMissing,
  sealedToEverySigner
} from './vault-records-filed-again-here.js';
import { creatingTransactionOfOutput } from './vault-step-reads.js';
import type { VaultBuilderClient } from './vault-worker-client.js';
import { type VaultRebuildAsked, type VaultRebuilt } from './vault-worker-client.js';

/** What a rebuild of a vault's notes needs: the vault read at the wallet's indexer, this signer's keys, the records and the coins kept. */
export interface RebuildDoors extends ChainHereDoors {
  readonly builder: Pick<
    VaultBuilderClient,
    'vaultOnChain' | 'commitments' | 'creatingTransaction' | 'eventsOf' | 'createdBy'
  > &
    Partial<Pick<VaultBuilderClient, 'vaultRebuilt'>>;
  readonly me: DeviceSigner;
  readonly records: DeviceRecords;
  readonly signers: () => Promise<readonly PoolSigner[]>;
  readonly kept?: CoinsKeptHere;
  /** This device's own seat as its believed directory holds it, or null; left out, the rebuild is a read that files nothing. */
  readonly seatHere?: () => Promise<{ readonly role: Role | null; readonly retired: unknown } | null>;
  /** Chain notes already looked for in every version of the records and found named by none; left out, each read looks again. */
  readonly unnamed?: UnnamedNotes;
}

/** The unnamed notes kept for one company: each note (as `vault:note`) with what it was last looked for in (`lookedForText`). */
interface UnnamedNotes {
  lookedIn(notes: readonly string[]): Promise<readonly (string | null)[]>;
  keep(notes: readonly string[], lookedIn: string): Promise<void>;
}

/** The unnamed notes the device's stores of a view's company keep, for the rebuild's doors; nothing when it keeps none. */
export const unnamedKeptIn = (view: {
  readonly company: string;
  readonly stores: { readonly unnamed?: UnnamedNotesKeptStore };
}): Pick<RebuildDoors, 'unnamed'> => {
  const store = view.stores.unnamed;
  return store === undefined
    ? {}
    : {
        unnamed: {
          lookedIn: (notes) => store.lookedIn(view.company, notes),
          keep: (notes, lookedIn) => store.keep(view.company, notes, lookedIn)
        }
      };
};

/**
 * This device's own seat in the directory it believes, found by the key it files with, or null when it holds none or
 * one this device does not believe (`seatNotBelievedHere`).
 */
export const seatHereIn = async (
  directory: DirectoryRead,
  signingSecret: Hex
): Promise<{ readonly role: Role | null; readonly retired: unknown; readonly rights?: SeatRights } | null> => {
  const me = signingPublicKeyOf(signingSecret).toLowerCase();
  const here = await directory();
  const mine = here.dir.seats.find((x) => x.signingKey.toLowerCase() === me);
  return mine === undefined || seatNotBelievedHere(here, mine) !== null ? null : mine;
};

/**
 * How a rebuild ended: `as-filed` and `filed` are planned from, `not-filed` holds notes found but unfiled, `not-read` none.
 * `said` is for a person; `leaver` and `unsealed` (as codes) are what a leaving seat's filings left and the records not sealed to every signer.
 */
export type NotesHere = (
  | {
      readonly of: 'as-filed' | 'filed' | 'not-filed';
      readonly notes: readonly Note[];
      readonly unexplained: number;
      readonly said: readonly string[];
    }
  | { readonly of: 'not-read'; readonly said: readonly string[] }
) & { readonly leaver?: readonly string[]; readonly unsealed?: readonly NotSealed[] };

const REBUILD_ATTEMPTS = 5;

type PoolLoaded = Awaited<ReturnType<SealedNotePool['load']>> | null;

/** What a note was looked for in, and by whom: the signer, and the newest versions of the vault's pool, payment journal and nonce secrets it read. */
interface LookedForIn {
  readonly signer: string;
  readonly pool: number;
  readonly payments: number;
  readonly nonceSecret: number;
}

/** What a note was looked for in, as it is kept, so the same signer does not look again in the same records for a stranger's deposit. */
const lookedForText = (at: LookedForIn): string => `${at.signer}:${at.pool}:${at.payments}:${at.nonceSecret}`;

/** Whether every one of `notes` was kept as looked for already in `lookedIn`; with nothing kept on this device, none was. */
const everyLookedIn = async (
  unnamed: UnnamedNotes | undefined,
  notes: readonly string[],
  lookedIn: string
): Promise<boolean> =>
  unnamed !== undefined && notes.length > 0 && (await unnamed.lookedIn(notes)).every((kept) => kept === lookedIn);

const newestOf = (versions: readonly { readonly version: number }[]): number =>
  versions.reduce((n, v) => Math.max(n, v.version), 0);

const sameNote = (a: Note, b: Note): boolean =>
  a.nonce.toLowerCase() === b.nonce.toLowerCase() &&
  a.token.toLowerCase() === b.token.toLowerCase() &&
  a.value === b.value;
const noteText = (n: Note): string =>
  `${n.nonce.toLowerCase()}:${n.token.toLowerCase()}:${n.value}:${n.createdIn ?? ''}`;

/**
 * The rebuild made again with this signer's own sealed copy as `copySecret` when the records' secrets lack it, so the
 * worker walks back from it to every earlier secret.
 */
async function rebuiltWithOwnCopy(
  me: DeviceSigner,
  rebuild: (input: VaultRebuildAsked) => Promise<VaultRebuilt>,
  vault: Hex,
  asked: Omit<VaultRebuildAsked, 'copyFor' | 'copySecret'>,
  secrets: readonly string[],
  said: string[]
): Promise<{ readonly rebuilt: VaultRebuilt; readonly copySecret?: string }> {
  if (me.ownCopy === undefined) return { rebuilt: await rebuild(asked) };
  const rebuilt = await rebuild({ ...asked, copyFor: me.signerId.toLowerCase() });
  if (rebuilt.copy === null) return { rebuilt };
  const own = ownCopyAmong(me, vault, [{ reader: me.signerId, parts: rebuilt.copy }]);
  if (own === null)
    said.push("this signer's sealed copy of the vault's secret on the chain does not open with this signer's own key");
  if (own === null || secrets.includes(own)) return { rebuilt };
  return { rebuilt: await rebuild({ ...asked, copySecret: own }), copySecret: own };
}

const notesOfPage = (page: unknown): unknown =>
  typeof page === 'object' && page !== null && 'notes' in page ? page.notes : undefined;

const isNoteList = (v: unknown): v is Note[] => Array.isArray(v);

/** A step the payment journal names, as the vault worker is handed one. */
const stepWire = (a: {
  spent: Note | { nonce: string; token: string; value: bigint };
  further?: readonly { nonce: string; token: string; value: bigint }[];
  amount: bigint;
  merge?: boolean;
}) => ({
  spent: coinWire(a.spent),
  amount: a.amount.toString(),
  ...(a.further === undefined || a.further.length === 0 ? {} : { further: a.further.map(coinWire) }),
  ...(a.merge === true ? { merge: true } : {})
});

/**
 * The second pass, for a note the first left unnamed: every believed version of the pool and the payment journal, and
 * the walk from the chain's deposits through every amount paid. `whole` is false when any version was not read, so what is left unnamed may yet be named.
 */
async function rebuiltFromEveryVersion(
  doors: RebuildDoors,
  vault: Hex,
  said: string[],
  rebuild: (input: VaultRebuildAsked) => Promise<VaultRebuilt>,
  {
    asked,
    secrets,
    copySecret,
    loaded,
    newestRead,
    journals
  }: {
    readonly asked: Omit<VaultRebuildAsked, 'copyFor' | 'copySecret'>;
    readonly secrets: string[];
    readonly copySecret: string | undefined;
    readonly loaded: Awaited<ReturnType<SealedNotePool['load']>> | null;
    readonly newestRead: { readonly payments: FiledPoolVersion[] };
    readonly journals: (payments: readonly (FiledPoolVersion | PassedOverVersion)[]) => ReturnType<typeof paymentsRead>;
  }
): Promise<{ readonly rebuilt: VaultRebuilt; readonly whole: boolean }> {
  let whole = true;
  const every = async (record: 'pool' | 'payment-journal'): Promise<FiledPoolVersion[]> => {
    try {
      /* A version the company's records do not believe is said and left out; every other version is still read. */
      const listed = await versionsBelievedOf(doors.records(record), vault);
      if (listed.refused.length > 0) whole = false;
      for (const r of listed.refused)
        said.push(
          `version ${r.version} of this vault's ${record} is not believed, because ${r.why}, so it is left out and every other version is read`
        );
      return listed.versions.filter((v): v is FiledPoolVersion => v.neverEntered !== true);
    } catch (e) {
      said.push(`every version of this vault's ${record} was not read: ${failedSaying(e)}`);
      whole = false;
      return [];
    }
  };
  const versions: { version: number; notes: readonly ReturnType<typeof coinWire>[] }[] = [];
  for (const v of await every('pool')) {
    try {
      const notes = notesOfPage(openPool(v.sealed, doors.me.signerId, doors.me.wrappingSecret, { record: 'pool' }));
      if (isNoteList(notes)) versions.push({ version: v.version, notes: notes.map(coinWire) });
    } catch (e) {
      said.push(`version ${v.version} of this vault's pool does not open for this signer: ${failedSaying(e)}`);
      whole = false;
    }
  }
  if (loaded !== null && !versions.some((v) => v.version === loaded!.readAt.version)) versions.push(asked.versions[0]!);
  /* The journal's newest version read above is kept even when every version could not be listed, as the pool's is. */
  const listed = await every('payment-journal');
  const all = journals([...listed, ...newestRead.payments.filter((n) => !listed.some((v) => v.version === n.version))]);
  if (all.unread.length > 0) whole = false;
  const rebuilt = await rebuild({
    ...asked,
    secrets,
    versions,
    ...(copySecret === undefined ? {} : { copySecret }),
    attempted: { payments: all.payments.map(stepWire) },
    walk: {
      paid: all.payments
        .filter((p) => p.merge !== true)
        .map((p) => ({ token: p.spent.token, amount: p.amount.toString() }))
    }
  });
  return { rebuilt, whole };
}

/**
 * The notes the record holds once the chain is read, kept or dropped by what the chain shows, then every note the
 * rebuild found that the record does not name.
 */
async function notesTheChainHolds(
  doors: RebuildDoors,
  vault: Hex,
  view: VaultChainView,
  {
    poolNotes,
    rebuilt,
    onChain,
    held
  }: {
    readonly poolNotes: readonly Note[];
    readonly rebuilt: VaultRebuilt;
    readonly onChain: Set<string>;
    readonly held: (n: {
      readonly nonce: string;
      readonly token: string;
      readonly value: bigint | string;
    }) => Promise<string>;
  }
): Promise<Note[]> {
  const rebuiltHeld = new Map(rebuilt.held.map((h) => [h.nonce.toLowerCase(), h]));
  const next: Note[] = [];
  let again: Set<string> | 'keep-every-note' | null = null;
  for (const n of poolNotes) {
    const h = rebuiltHeld.get(n.nonce.toLowerCase());
    if (h !== undefined && sameNote(n, { nonce: h.nonce, token: h.token, value: BigInt(h.value) } as Note)) {
      next.push(n);
      continue;
    }
    if (onChain.has(await held(n))) {
      next.push(n);
      continue;
    }
    /* Made and spent only when the history shows it made and a second read, after that history, still shows it gone. */
    const { output } = await doors.builder.commitments({ vault, coin: coinWire(n) });
    const made = (view.everCreated ?? []).some(
      (c) => c.toLowerCase().replace(/^0x/u, '') === output.toLowerCase().replace(/^0x/u, '')
    );
    if (made && again === null) {
      /* A second read that fails or holds no notes confirms nothing: every pool note is then kept. */
      try {
        const read = await readHere(doors, vault);
        again =
          read.onChain && Array.isArray(read.notes)
            ? new Set(read.notes.map((x) => x.toLowerCase()))
            : 'keep-every-note';
      } catch {
        again = 'keep-every-note';
      }
    }
    if (!made || again === 'keep-every-note' || again!.has(await held(n))) next.push(n);
  }
  for (const h of rebuilt.held) {
    if (next.some((n) => n.nonce.toLowerCase() === h.nonce.toLowerCase())) continue;
    const found = await creatingTransactionOfOutput(doors, vault, h.output, null, 'a note this vault holds');
    next.push({
      nonce: h.nonce,
      token: h.token,
      value: BigInt(h.value),
      ...(found.state === 'found' ? { createdIn: found.createdIn } : {})
    } as Note);
  }
  return next;
}

/** The notes found, filed as the vault's record only when they change it and this device's seat may file it; what was not filed is said. */
async function filedIfItChanges(
  doors: RebuildDoors,
  vault: Hex,
  said: string[],
  unsealed: NotSealed[],
  {
    pool,
    loaded,
    poolNotes,
    next,
    readers,
    filable,
    notFiledBecause,
    unexplained
  }: {
    readonly pool: SealedNotePool;
    readonly loaded: Awaited<ReturnType<SealedNotePool['load']>> | null;
    readonly poolNotes: readonly Note[];
    readonly next: Note[];
    readonly readers: Awaited<ReturnType<typeof readersMissing>>;
    readonly filable: Awaited<ReturnType<typeof filableHere>>;
    readonly notFiledBecause: string;
    readonly unexplained: number;
  }
): Promise<NotesHere | 'lost-a-race'> {
  const before = new Set(poolNotes.map(noteText));
  const changed = next.length !== poolNotes.length || next.some((n) => !before.has(noteText(n)));
  if (!changed) {
    if (loaded !== null && readers.length > 0)
      await sealedToEverySigner(doors, vault, pool, loaded, readers, filable, said, unsealed);
    return { of: loaded === null ? 'not-filed' : 'as-filed', notes: poolNotes, unexplained: unexplained, said };
  }
  if (loaded === null) {
    said.push("the notes found are not filed, because this vault's record of its notes could not be read to build on");
    return { of: 'not-filed', notes: next, unexplained: unexplained, said };
  }
  if (!filable.has('pool')) {
    said.push(notFiledBecause);
    return { of: 'not-filed', notes: next, unexplained: unexplained, said };
  }
  try {
    await pool.save(vault, { notes: next }, loaded.readAt);
  } catch (e) {
    if (isALostPoolRace(e)) return 'lost-a-race';
    said.push(`the notes found were not filed: ${failedSaying(e)}`);
    return { of: 'not-filed', notes: next, unexplained: unexplained, said };
  }
  if (readers.length > 0) await sealedToEverySigner(doors, vault, null, null, readers, filable, said, unsealed);
  return { of: 'filed', notes: next, unexplained: unexplained, said };
}

/**
 * Rebuilds every note a vault holds from the chain and the company's records, and files them so every signer's device
 * reaches them. It never throws: what it cannot do is returned and said, so a step goes on from the record as filed.
 */
export async function vaultNotesHere(doors: RebuildDoors, vault: Hex, view?: VaultChainView): Promise<NotesHere> {
  const said: string[] = [];
  const leaver: string[] = [];
  const unsealed: NotSealed[] = [];
  try {
    for (let attempt = 1; ; attempt += 1) {
      const done = await rebuiltOnce(doors, vault, attempt === 1 ? view : undefined, said, leaver, unsealed);
      if (done !== 'lost-a-race') return { ...done, leaver, unsealed };
      if (attempt === REBUILD_ATTEMPTS) {
        said.push(
          `another device filed this vault's record first on all ${REBUILD_ATTEMPTS} attempts, so nothing was filed from here`
        );
        return { of: 'not-read', said, leaver, unsealed };
      }
    }
  } catch (e) {
    said.push(failedSaying(e));
    return { of: 'not-read', said, leaver, unsealed };
  }
}

/** The vault as the chain stands, read here unless the caller gave it; or why it could not be read, as a result. */
async function chainStanding(
  doors: RebuildDoors,
  vault: Hex,
  given: VaultChainView | undefined,
  said: string[]
): Promise<{ readonly view: VaultChainView; readonly chainNotes: string[] } | NotesHere> {
  let view = given;
  if (view === undefined) {
    const standing = await vaultStandingHere(doors, vault);
    if (!standing.onChain) return { of: 'not-read', said: [...said, standing.view.why ?? NO_VAULT_YET] };
    if (standing.unread !== null) return { of: 'not-read', said: [...said, standing.unread.says] };
    if (!standing.pinned) return { of: 'not-read', said: [...said, NOT_PINNED_WHY] };
    view = standing.view;
  }
  if (view.onChain !== true || !Array.isArray(view.notes)) {
    return {
      of: 'not-read',
      said: [...said, view.notesWhy ?? 'the chain was read and did not say which notes this vault holds']
    };
  }
  return { view, chainNotes: view.notes.map((n) => n.toLowerCase()) };
}

/** The hash a note is held on the chain by, asked of the vault worker once for each note. */
const heldReader = (doors: RebuildDoors, vault: Hex) => {
  const heldOf = new Map<string, string>();
  const held = async (n: {
    readonly nonce: string;
    readonly token: string;
    readonly value: bigint | string;
  }): Promise<string> => {
    const key = noteKey(n);
    if (!heldOf.has(key))
      heldOf.set(key, (await doors.builder.commitments({ vault, coin: coinWire(n) })).held.toLowerCase());
    return heldOf.get(key)!;
  };
  return { held, heldOf };
};

/** Why what was found is not filed from this device, said when a read or a seat that may not file leaves it unfiled. */
const notFiledBecauseOf = (doors: RebuildDoors): string =>
  doors.seatHere === undefined
    ? "a read files nothing, so what was found is not filed from here; it is owed a filing by a seat action in a signer's wallet"
    : "this device's seat may not file this vault's records (its role files none, or this device does not believe " +
      'the seat), so what was found is not filed from this device';

/** Step 1: the newest of each record, the secrets and the coins kept here, reconciled with the chain in the vault worker. */
async function firstRebuild(
  doors: RebuildDoors,
  vault: Hex,
  { view, chainNotes }: { readonly view: VaultChainView; readonly chainNotes: string[] },
  { loaded, poolNotes }: { readonly loaded: PoolLoaded; readonly poolNotes: readonly Note[] },
  said: string[]
) {
  const { secrets, version: nonceSecret } = await nonceSecretsHere(doors, vault, said);
  const journals = (payments: readonly (FiledPoolVersion | PassedOverVersion)[]) => paymentsRead(doors, payments, said);
  const kept = await coinsKeptFor(doors, vault, said);
  const newestRead = { payments: await newestPaymentJournalOf(doors, vault, said) };
  const newest = journals(newestRead.payments);
  const asked = {
    vault,
    ...(view.state === undefined ? {} : { state: view.state }),
    chain: {
      notes: chainNotes,
      everCreated: view.everCreated ?? [],
      ...(view.nonceCommitment === undefined ? {} : { nonceCommitment: view.nonceCommitment }),
      ...(view.splitJournal === undefined ? {} : { splitJournal: view.splitJournal })
    },
    secrets,
    versions: loaded === null ? [] : [{ version: loaded.readAt.version, notes: poolNotes.map(coinWire) }],
    attempted: { payments: newest.payments.map(stepWire) },
    named: kept
  };
  const first = await rebuiltWithOwnCopy(doors.me, (i) => doors.builder.vaultRebuilt!(i), vault, asked, secrets, said);
  return { asked, secrets, nonceSecret, journals, newestRead, first };
}

/** Step 2: every version and the walk, only for a note still unnamed and not looked for in these same records. */
async function rebuiltForUnnamed(
  doors: RebuildDoors,
  vault: Hex,
  loaded: PoolLoaded,
  gathered: Awaited<ReturnType<typeof firstRebuild>>,
  said: string[]
): Promise<VaultRebuilt> {
  const { asked, secrets, nonceSecret, journals, newestRead, first } = gathered;
  let rebuilt = first.rebuilt;
  const at: LookedForIn = {
    signer: doors.me.signerId,
    pool: loaded?.readAt.version ?? 0,
    payments: newestOf(newestRead.payments),
    nonceSecret
  };
  const [lookedFor, lookedIn] = [rebuilt.unexplained.map((note) => `${vault}:${note}`), lookedForText(at)];
  if (rebuilt.unexplained.length > 0 && !(await everyLookedIn(doors.unnamed, lookedFor, lookedIn))) {
    const slow = await rebuiltFromEveryVersion(doors, vault, said, (i) => doors.builder.vaultRebuilt!(i), {
      asked,
      secrets,
      copySecret: first.copySecret,
      loaded,
      newestRead,
      journals
    });
    rebuilt = slow.rebuilt;
    /* Kept only for notes a pass that read every version still leaves unnamed; a pass that missed one keeps nothing. */
    if (rebuilt.unexplained.length > 0 && slow.whole)
      await doors.unnamed?.keep(
        rebuilt.unexplained.map((note) => `${vault}:${note}`),
        lookedIn
      );
  }
  said.push(...rebuilt.said);
  if (rebuilt.unexplained.length > 0) {
    said.push(
      `the chain holds ${rebuilt.unexplained.length} note(s) for this vault that no record this device can read names. They are ` +
        "the vault's and stay on the chain; they are named once a record that names them can be read here"
    );
  }
  return rebuilt;
}

async function rebuiltOnce(
  doors: RebuildDoors,
  vault: Hex,
  given: VaultChainView | undefined,
  said: string[],
  leaver: string[],
  unsealed: NotSealed[]
): Promise<NotesHere | 'lost-a-race'> {
  const standing = await chainStanding(doors, vault, given, said);
  if ('of' in standing) return standing;
  const { view, chainNotes } = standing;
  const onChain = new Set(chainNotes);
  const { held, heldOf } = heldReader(doors, vault);

  /* What this seat may file, asked once, before anything is filed: a seat that may not file files nothing. */
  const filable = await filableHere(doors, said);
  const notFiledBecause = notFiledBecauseOf(doors);

  await leaversVersionsFiledAgain(doors, vault, { filable, notFiledBecause, onChain, held }, said, leaver);

  const pool = new SealedNotePool(
    doors.records('pool'),
    { signerId: doors.me.signerId, wrappingSecret: doors.me.wrappingSecret },
    doors.signers
  );
  const loaded = await poolRecordHere(pool, vault, said);
  const poolNotes: readonly Note[] = loaded?.notes ?? [];
  const recorded = new Set<string>();
  for (const n of poolNotes) recorded.add(await held(n));
  const unnamed = chainNotes.filter((c) => !recorded.has(c));
  const notHeld = poolNotes.filter((n) => !onChain.has(heldOf.get(noteKey(n))!));
  const readers = await readersMissing(doors, vault, said, unsealed);

  if (loaded !== null && unnamed.length === 0 && notHeld.length === 0) {
    if (readers.length > 0) await sealedToEverySigner(doors, vault, pool, loaded, readers, filable, said, unsealed);
    return { of: 'as-filed', notes: poolNotes, unexplained: 0, said };
  }
  if (doors.builder.vaultRebuilt === undefined) {
    said.push("this page cannot rebuild the vault's notes; reload it to use the current build");
    return { of: 'not-filed', notes: poolNotes, unexplained: unnamed.length, said };
  }

  if (view.nonceCommitment === undefined || view.splitJournal === undefined) {
    said.push(
      "the read of the chain did not give the vault's secret commitment and split journal, so its notes are not rebuilt; " +
        'a journal not read is not an empty one'
    );
    return { of: 'not-read', said };
  }

  const gathered = await firstRebuild(doors, vault, standing, { loaded, poolNotes }, said);
  const rebuilt = await rebuiltForUnnamed(doors, vault, loaded, gathered, said);
  const next = await notesTheChainHolds(doors, vault, view, { poolNotes, rebuilt, onChain, held });
  return filedIfItChanges(doors, vault, said, unsealed, {
    pool,
    loaded,
    poolNotes,
    next,
    readers,
    filable,
    notFiledBecause,
    unexplained: rebuilt.unexplained.length
  });
}
