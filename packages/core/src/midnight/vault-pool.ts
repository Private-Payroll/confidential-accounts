/** The vault's note pool, sealed afresh on every write and wrapped to each signer, so it is
 * read only by the signers it is sealed to, never by all the company's seats; unreadable is refused, never empty. */
import { z } from 'zod';

import {
  canonical,
  type Hex,
  HEX64,
  newSymmetricKey,
  parseCanonical,
  seal,
  type Sealed,
  unseal,
  unwrapKey,
  wrapKey
} from '../core/crypto.js';
import type { CarriedCopy } from './on-chain-seal.js';
import type { LoadedNotes, NotePool, PoolVersion } from './vault-note-pool.js';
import type { Note, VaultNotes } from './vault-notes.js';
import type { RecordOfANote, SettledByTheChain } from './vault-pool-reconciled.js';

/** A signer, as this file needs them: an id and the public half they publish. */
export interface PoolSigner {
  id: string;
  /** The x25519 public key their device holds the secret for. */
  wrappingPublicKey: Hex;
}

/** The sealed records this file seals and opens: the pool and its two journals. */
export type SealedPageKind = 'pool' | 'deposit-journal' | 'payment-journal';

/** Which of a vault's sealed records a record is; the nonce secret is sealed by its own module. */
export type SealedRecordKind = SealedPageKind | 'nonce-secret';

/** What a sealed record says it is, sealed inside it: an open refuses a record moved to another vault, version or
 * kind. */
export interface SealedLabel {
  readonly record: SealedRecordKind;
  readonly vault: string;
  readonly version: number;
}

/** The key the label is sealed under, inside the record's body. */
export const SEALED_LABEL_KEY = '$label';

/** What each kind of record seals: the pool's notes, or a journal's lines, each line read by its journal. */
export interface SealedPages {
  readonly pool: VaultNotes;
  readonly 'deposit-journal': { readonly notes: readonly unknown[] };
  readonly 'payment-journal': { readonly attempts: readonly unknown[] };
}

/* Keyed by the type's own kinds, so a kind added to RecordOfANote and not here fails the typecheck. */
const RECORDS_OF_A_NOTE: {
  readonly [K in RecordOfANote['kind']]: z.ZodType<Extract<RecordOfANote, { readonly kind: K }>>;
} = {
  'pool version': z.looseObject({ kind: z.literal('pool version'), version: z.number() }),
  'payment journal': z.looseObject({ kind: z.literal('payment journal') }),
  'company records': z.looseObject({ kind: z.literal('company records') })
};
const coinRecord: z.ZodType<RecordOfANote> = z.union(Object.values(RECORDS_OF_A_NOTE));
/** A coin's colour and value, as a sealed page holds them. */
const heldValue = { token: z.string(), value: z.bigint() };
/** A coin as a sealed page or a journal line names it. */
export const sealedCoin = z.object({ nonce: z.string(), ...heldValue });
const heldCoin = z.looseObject({ ...heldValue, records: z.array(coinRecord) });
const note: z.ZodType<Note> = z.looseObject({
  ...sealedCoin.shape,
  index: z.bigint().optional(),
  createdIn: z.string().optional()
});
const settled: z.ZodType<SettledByTheChain> = z.looseObject({
  nonce: z.string(),
  chainHolds: heldCoin.optional(),
  setAside: z.array(heldCoin),
  heldWhenFiled: z.looseObject({ version: z.number(), ...heldValue }).optional()
});
/* Loose, so a key this build does not read survives the next seal of the page. */
const PAGES: { readonly [K in SealedPageKind]: z.ZodType<SealedPages[K]> } = {
  pool: z.looseObject({ notes: z.array(note), settled: z.array(settled).optional() }),
  'deposit-journal': z.looseObject({ notes: z.array(z.unknown()) }),
  'payment-journal': z.looseObject({ attempts: z.array(z.unknown()) })
};

/** How an open treats a record sealed before labels were written. */
export interface OpenExpecting<K extends SealedPageKind = SealedPageKind> {
  /** The kind of record the reader asked for. `pool` when not said. */
  readonly record?: K;
  /** A record with no label inside is refused unless its store says it holds records written before labels
   * (`unlabelledRecordsFiled`). */
  readonly unlabelled?: 'accept' | 'refuse';
}

/** One signer's copy of the key that opens a pool. */
export interface WrappedPoolKey {
  signerId: string;
  wrapped: { ephemeral: Hex } & Sealed;
}

/** One seat's sealed copy of a vault's secret, as the vault's 'nonce-secret' record carries it. */
export interface CarriedSeatCopy {
  signerId: string;
  wrapped: CarriedCopy;
}

const curveWrapOf = (rec: SealedPool, signerId: string): WrappedPoolKey['wrapped'] | undefined => {
  const mine = rec.wrapped.find((w) => w.signerId === signerId)?.wrapped;
  return mine === undefined || 'format' in mine ? undefined : mine;
};

/** A pool as stored: the sealed text, padded to a size bucket, and one wrapped key per signer; only `vault` and
 * `version` are readable. */
export interface SealedPool {
  vault: string;
  /** Rises by one on every write; a store refuses any other, since two beliefs about which notes exist have no
   * correct merge. */
  version: number;
  sealed: Sealed;
  wrapped: (WrappedPoolKey | CarriedSeatCopy)[];
  /** The filing signer's signing public key and signature over the record (`signFiling`); absent on a record nobody
   * signed. */
  filedBy?: { publicKey: Hex; signature: Hex };
}

/** Thrown rather than answering with a pool nobody should act on. */
export class VaultPoolUnreadable extends Error {
  constructor(
    readonly vault: string,
    why: string
  ) {
    super(
      `this vault's note pool could not be read: ${why}. **This is not the same as the vault ` +
        'holding nothing** — an empty pool is a claim that the vault has no money, and a pool ' +
        'we could not open is our ignorance. Acting on the first when the second is true spends ' +
        'nothing and reports a balance of zero; the notes stay on chain and nobody can say what ' +
        'they are. Rebuild it from the chain and the history with replayVault.' +
        /* The vault's address stays on the error's `vault` property and out of the message, which a person may see. */
        ' (the vault is not named here — its address is the one value that destroys money when ' +
        "somebody pastes it into a wallet. It is this error's `vault` property, and an " +
        'instrument names the vault by the NAME it was deployed under.)'
    );
    this.name = 'VaultPoolUnreadable';
  }
}

/** The pool moved after the read this write was built on: nothing is written, since the write would erase what came
 * in between. */
export class VaultPoolAdvancedSinceRead extends Error {
  constructor(
    readonly vault: string,
    readonly builtOn: number,
    readonly found: number
  ) {
    super(
      `this vault's note pool was at version ${builtOn} when the change being saved was read, and ` +
        `it is at version ${found} now: another process wrote it in between. **Nothing has been ` +
        'written**, so what that process recorded is still there. If the change being saved ' +
        "records money that has already moved on chain (a deposit's note, or a payment's " +
        'change), the chain holds it and this pool does not yet: rebuild the pool from the chain ' +
        'and the history with replayVault before paying from this vault again. Otherwise read ' +
        'the pool again and redo the change from what it holds now.' +
        ' (the vault is not named here: its address is the one value that destroys money when ' +
        "somebody pastes it into a wallet. It is this error's `vault` property.)"
    );
    this.name = 'VaultPoolAdvancedSinceRead';
  }
}

/** This version was already filed by another writer and nothing was written here: the race two current copies run,
 * which a store settles by claiming the version number. `isALostPoolRace` reads it by name. */
export class VaultPoolVersionAlreadyFiled extends Error {
  constructor(
    readonly vault: string,
    readonly version: number
  ) {
    super(
      `version ${version} of this vault's note pool has already been filed by another writer, so ` +
        '**nothing has been written here** and what that writer recorded is intact. This is two ' +
        'writers having read the same version, not a damaged record and not a stale copy. Read the ' +
        'pool again and apply this change to what it holds NOW. If the change records money that ' +
        "has already moved on chain — a deposit's note, or a payment's change — it has to be " +
        'applied to the pool as it stands rather than abandoned, because the chain holds that ' +
        'money and this pool does not yet. ' +
        '**A WRITE THAT IS A WHOLE POOL RATHER THAN A CHANGE CANNOT BE RE-APPLIED**, and there is ' +
        'no correct merge of two disagreeing records of which notes exist — the union invents ' +
        'notes the chain never had and the intersection drops ones it does. Reconcile against the ' +
        'chain with replayVault and write once.' +
        ' (the vault is not named here: its address is the one value that destroys money when ' +
        "somebody pastes it into a wallet. It is this error's `vault` property.)"
    );
    this.name = 'VaultPoolVersionAlreadyFiled';
  }
}

/** A store refused to file this record for a reason that will not change on its own; nothing was written. */
export class VaultRecordRefused extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'VaultRecordRefused';
  }
}

/** Whether a write lost a race and left the pool as it was: the two refusals above, read by name. Nothing else,
 * since a damaged record or an unreachable store says nothing about what the pool holds. */
export const isALostPoolRace = (cause: unknown): boolean =>
  cause instanceof Error &&
  (cause.name === 'VaultPoolAdvancedSinceRead' || cause.name === 'VaultPoolVersionAlreadyFiled');

/** The smallest size a sealed record is padded to: a record's length would otherwise tell its note count, so it is
 * padded with spaces to 4 KiB or the next power of two above, which a JSON reader ignores. */
export const SEALED_RECORD_BUCKET = 4096;

export const paddedToABucket = (text: string): string => {
  const bytes = new TextEncoder().encode(text).length;
  let bucket = SEALED_RECORD_BUCKET;
  while (bucket < bytes) bucket *= 2;
  return text + ' '.repeat(bucket - bytes);
};

/** Seals a page for a set of signers under a fresh key made here and kept by nobody: only the wrapped copies survive
 * this call. */
export function sealPool(vault: string, notes: VaultNotes, signers: readonly PoolSigner[], version: number): SealedPool;
export function sealPool<K extends SealedPageKind>(
  vault: string,
  page: SealedPages[K],
  signers: readonly PoolSigner[],
  version: number,
  record: K
): SealedPool;
export function sealPool(
  vault: string,
  page: SealedPages[SealedPageKind],
  signers: readonly PoolSigner[],
  version: number,
  record: SealedPageKind = 'pool'
): SealedPool {
  if (signers.length === 0) {
    /* Ciphertext wrapped to nobody has no key anywhere, and the money in it would be gone. */
    throw new Error(
      `refusing to seal ${vault}'s note pool to no signers: the key would exist in no ` +
        'device anywhere, and the pool would be unreadable by everyone including its owner'
    );
  }
  const key = newSymmetricKey();
  return {
    vault,
    version,
    sealed: seal(
      paddedToABucket(
        canonical({
          ...page,
          [SEALED_LABEL_KEY]: { record, vault, version } satisfies SealedLabel
        })
      ),
      key
    ),
    wrapped: signers.map((s) => ({ signerId: s.id, wrapped: wrapKey(key, s.wrappingPublicKey) }))
  };
}

const pageOf = <K extends SealedPageKind>(vault: string, kind: K, body: unknown): SealedPages[K] => {
  const read = PAGES[kind].safeParse(body);
  if (!read.success)
    throw new VaultPoolUnreadable(vault, `what it opened does not read as the ${kind}: ${z.prettifyError(read.error)}`);
  return read.data;
};

/** Opens a sealed record with one signer's own wrapping secret, as the page its kind holds. No copy for this signer
 * and a copy that will not open are refused apart; so is a page that does not read as its kind. */
export function openPool(
  rec: SealedPool,
  signerId: string,
  wrappingSecret: Hex,
  expect?: OpenExpecting<'pool'>
): VaultNotes;
export function openPool<K extends SealedPageKind>(
  rec: SealedPool,
  signerId: string,
  wrappingSecret: Hex,
  expect: OpenExpecting<K> & { readonly record: K }
): SealedPages[K];
export function openPool(
  rec: SealedPool,
  signerId: string,
  wrappingSecret: Hex,
  expect: OpenExpecting = {}
): SealedPages[SealedPageKind] {
  const mine = curveWrapOf(rec, signerId);
  if (!mine) {
    throw new VaultPoolUnreadable(
      rec.vault,
      `no copy of the key is wrapped for signer ${signerId}. Either they joined after this ` +
        `pool was last written — any signer who can open it can call wrapFor — or they were ` +
        'removed'
    );
  }
  let key: Hex;
  try {
    key = unwrapKey(mine, wrappingSecret);
  } catch {
    throw new VaultPoolUnreadable(
      rec.vault,
      `signer ${signerId}'s copy of the key would not unwrap with the secret given`
    );
  }
  let opened: unknown;
  try {
    opened = parseCanonical(unseal(rec.sealed, key));
  } catch {
    /* `parseCanonical` revives each bigint `canonical` wrote; a plain parse would leave an object where an amount
     * belongs. */
    throw new VaultPoolUnreadable(rec.vault, 'the key unwrapped but the pool itself did not open or did not parse');
  }
  const record = z.record(z.string(), z.unknown()).safeParse(opened);
  if (!record.success) {
    throw new VaultPoolUnreadable(rec.vault, 'the key unwrapped but what it opened is not a record');
  }
  const { [SEALED_LABEL_KEY]: label, ...body } = record.data;
  const wanted = expect.record ?? 'pool';
  if (label === undefined) {
    if (expect.unlabelled !== 'accept') {
      throw new VaultPoolUnreadable(
        rec.vault,
        'what is sealed inside does not say which record, vault and version it is, so nothing ' +
          'stops it being another record presented as this one. Only a store that kept records ' +
          'before they were labelled may hand back one without a label'
      );
    }
    return pageOf(rec.vault, wanted, body);
  }
  const l = typeof label === 'object' && label !== null ? label : {};
  if (!('vault' in l) || l.vault !== rec.vault) {
    throw new VaultPoolUnreadable(
      rec.vault,
      'what is sealed inside names a different vault than the record it is filed as'
    );
  }
  const sealedVersion = 'version' in l ? l.version : undefined;
  if (sealedVersion !== rec.version) {
    throw new VaultPoolUnreadable(
      rec.vault,
      `it is filed as version ${rec.version} and what is sealed inside says ${JSON.stringify(sealedVersion)}`
    );
  }
  const sealedRecord = 'record' in l ? l.record : undefined;
  if (sealedRecord !== wanted) {
    throw new VaultPoolUnreadable(
      rec.vault,
      `the ${wanted} was asked for and what is sealed inside says it is the ${JSON.stringify(sealedRecord)}`
    );
  }
  return pageOf(rec.vault, wanted, body);
}

/** Gives more signers a copy of the key without re-sealing, so the version does not move; it takes a signer who can
 * open it. */
export const wrapFor = (
  rec: SealedPool,
  by: { signerId: string; wrappingSecret: Hex },
  added: readonly PoolSigner[]
): SealedPool => {
  const mine = curveWrapOf(rec, by.signerId);
  if (!mine) {
    throw new VaultPoolUnreadable(
      rec.vault,
      `signer ${by.signerId} holds no copy of this pool's key, so they cannot give one to ` + 'anybody else'
    );
  }
  const key = unwrapKey(mine, by.wrappingSecret);
  const already = new Set(rec.wrapped.map((w) => w.signerId));
  /* A signature covers the wrapped list, so a record given a new reader is no longer the one signed. */
  const { filedBy: _signedAsItWas, ...unsigned } = rec;
  return {
    ...unsigned,
    wrapped: [
      ...rec.wrapped,
      ...added
        .filter((s) => !already.has(s.id))
        .map((s) => ({ signerId: s.id, wrapped: wrapKey(key, s.wrappingPublicKey) }))
    ]
  };
};

/** One filed version of a sealed record, as a store hands it back. */
export interface FiledPoolVersion {
  readonly version: number;
  readonly sealed: SealedPool;
  readonly neverEntered?: false;
}

/** A version a device passes over, one the company's records never entered or one a departed seat filed past its
 * boundary: named so a list never skips one silently, with no bytes, so nothing opens it. */
export interface PassedOverVersion {
  readonly version: number;
  readonly neverEntered: true;
  readonly sealed?: never;
}

/** The bytes of a version a store filed; refused for a version the company's records passed over, which carries none. */
export const sealedOf = (v: FiledPoolVersion | PassedOverVersion): SealedPool => {
  if (v.neverEntered === true) {
    throw new Error(
      `version ${v.version} of this record is one a device passes over - never entered in the company's records, or filed by a seat past the boundary its leaving keeps - so it is not read`
    );
  }
  return v.sealed;
};

/** Where sealed records are kept: `put` files a version once, whole, by one writer, and refuses any other; versions
 * come back in order, and a record is checked at the store's boundary (`whyThisIsNotASealedPool`). */
export interface SealedPoolStore {
  /** True only for a store holding records written before labels were sealed inside them. */
  readonly unlabelledRecordsFiled?: boolean;
  /** The newest filed version, or `null` when none has ever been filed. */
  get(vault: string): Promise<SealedPool | null>;
  put(vault: string, rec: SealedPool): Promise<void>;
  /** Every version filed for this vault, oldest first; one the company's records passed over is said without its
   * bytes. */
  versions(vault: string): Promise<readonly (FiledPoolVersion | PassedOverVersion)[]>;
  /** One filed version, or `null` when that version is not filed. Optional; `versions` answers it otherwise. */
  at?(vault: string, version: number): Promise<SealedPool | null>;
  /** The newest version filed, when the last read passed over versions above the one it answered; undefined
   * otherwise. */
  filedPast?(vault: string): number | undefined;
}

/** No write goes above a version a device passed over: it may hold what the chain did after its filer left, which a
 * write built below it drops. Refused until the record is filed again from the chain. */
export class VaultRecordPassedOverAbove extends Error {
  constructor(
    readonly vault: string,
    readonly record: string,
    readonly read: number,
    readonly filed: number
  ) {
    super(
      `version ${filed} of this vault's ${record} is filed above version ${read}, which this write was built on, by a seat ` +
        'past the boundary its leaving keeps, and no device believes it. Nothing has been written. What resolves it: open the ' +
        'vault on this device, which files the record again from what the chain holds, then make this change again.'
    );
    this.name = 'VaultRecordPassedOverAbove';
  }
}

/** Refuses a write built on version `read` of `vault`'s record when the store's read passed over a version above it. */
export const passedOverAbove = (store: SealedPoolStore, vault: string, record: string, read: number): void => {
  const filed = store.filedPast?.(vault);
  if (filed !== undefined && filed > read) throw new VaultRecordPassedOverAbove(vault, record, read, filed);
};

/** Why a stored record cannot be used as a sealed pool, or null when it can: one check every store asks at its
 * boundary. */
export const whyThisIsNotASealedPool = (parsed: unknown, vault: string): string | null => {
  if (parsed === null || typeof parsed !== 'object') {
    return `it holds ${parsed === null ? 'null' : typeof parsed}, not a record`;
  }
  if (!('vault' in parsed) || typeof parsed.vault !== 'string' || parsed.vault !== vault) {
    return (
      'it is a pool for a DIFFERENT vault than the one this store is for. Opening it would ' +
      'describe somebody else\x27s money in this vault\x27s name'
    );
  }
  const version = 'version' in parsed ? parsed.version : undefined;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return `its version is ${JSON.stringify(version)} rather than a whole number`;
  }
  if (!('wrapped' in parsed) || !Array.isArray(parsed.wrapped) || parsed.wrapped.length === 0) {
    return (
      'it carries no wrapped keys, so there is no device anywhere that could open it. That is ' +
      'not a pool with no notes in it — it is ciphertext with no key in the world'
    );
  }
  if (!('sealed' in parsed) || parsed.sealed === null || typeof parsed.sealed !== 'object') {
    return 'it carries no sealed payload';
  }
  const f = 'filedBy' in parsed ? parsed.filedBy : undefined;
  if (f !== undefined) {
    if (
      f === null ||
      typeof f !== 'object' ||
      !('publicKey' in f) ||
      typeof f.publicKey !== 'string' ||
      !HEX64.test(f.publicKey) ||
      !('signature' in f) ||
      typeof f.signature !== 'string' ||
      !/^[0-9a-f]{128}$/u.test(f.signature)
    ) {
      return 'it says who filed it in a form that is not a signing key and a signature';
    }
  }
  return null;
};

/** Returns when `filing` is the next version after `newest` (null for none); an older one is
 * `VaultPoolVersionAlreadyFiled`, a later one a gap. */
export const assertTheNextVersion = (vault: string, newest: number | null, filing: number): void => {
  const next = (newest ?? 0) + 1;
  if (filing === next) return;
  if (filing < next) throw new VaultPoolVersionAlreadyFiled(vault, filing);
  throw new Error(
    `version ${filing} of this vault's sealed record cannot be filed: the newest filed version is ` +
      `${newest ?? 'none'}, so the next one is ${next}. **Nothing has been written.** A writer builds ` +
      'the version after the one it read, so a gap means this write was built on something other ' +
      'than a read of this store. Read the record again and build the change on what it holds now.' +
      ' (the vault is not named here: its address is the one value that destroys money when ' +
      "somebody pastes it into a wallet. It is this error's `vault` property.)"
  );
};

/** Refuses a write that would drop a signer the record is wrapped for: a fresh seal wraps only to the list handed to
 * it, so the write would succeed and end their access. Every pool and journal writer asks it first. */
export const assertNoSignerWouldLoseAccess = (
  wrappedFor: readonly string[],
  willWrapTo: readonly string[],
  /** What is being written, as the sentence names it. */
  record = 'this pool'
): void => {
  const to = new Set(willWrapTo);
  const dropped = [...new Set(wrappedFor)].filter((id) => !to.has(id));
  if (dropped.length === 0) return;
  throw new Error(
    `${record} is readable by ${dropped.length} signer(s) that the signers file no longer lists ` +
      `(${dropped.join(', ')}), and writing it would re-seal it to the listed ones only. Their ` +
      'access to the record of this vault\x27s money would end, and this run would report success. ' +
      'Nothing is written, and nothing is lost by stopping here. What resolves it: add them back to ' +
      'the signers file and run this again. Taking a signer\x27s access away is a decision about who ' +
      'may read the record of this vault\x27s money, and nothing on this machine makes that decision ' +
      'yet, for this record or any other; until something does, the signers file has to keep ' +
      'listing everyone the record is sealed to.'
  );
};

/** The pool `VaultLedger` uses: it reads with one signer's secret and writes to every signer it is told about. */
export class SealedNotePool implements NotePool {
  constructor(
    private store: SealedPoolStore,
    private me: { signerId: string; wrappingSecret: Hex },
    /** Everybody who must be able to open what this writes. */
    private signers: () => Promise<readonly PoolSigner[]>
  ) {}

  /** An absent record is a refusal, never an empty pool: a vault with no money and a lost record are opposite facts.
   * A new vault starts with `create`. */
  async load(vaultAddress: string): Promise<LoadedNotes> {
    const rec = await this.store.get(vaultAddress);
    if (!rec) {
      throw new VaultPoolUnreadable(
        vaultAddress,
        'the store has no pool for it at all. A vault that has never had one is initialised ' +
          'with create(); a vault that had one and now does not is the store having lost it, ' +
          'and those are not the same event'
      );
    }
    const { notes } = openPool(rec, this.me.signerId, this.me.wrappingSecret, {
      record: 'pool',
      unlabelled: this.store.unlabelledRecordsFiled === true ? 'accept' : 'refuse'
    });
    return { notes, readAt: { vault: vaultAddress, version: rec.version } };
  }

  /** Writes the pool sealed afresh to every signer as the version after the one it was built on: a pool that moved
   * since is refused (`VaultPoolAdvancedSinceRead`), and a lost race files nothing. */
  async save(vaultAddress: string, notes: VaultNotes, builtOn: PoolVersion): Promise<void> {
    const rec = await this.store.get(vaultAddress);
    if (!rec) {
      throw new VaultPoolUnreadable(
        vaultAddress,
        'there is no pool to advance. Saving one here would create a vault record out of a ' +
          'single operation, and a pool that begins mid-history is a pool missing every note ' +
          'before it'
      );
    }
    if (builtOn.vault !== vaultAddress) {
      throw new Error(
        "this write was built on a read of a different vault's pool than the one it is being " +
          "saved to. Nothing has been written. Neither address is printed here, because a vault's " +
          'address pasted into a wallet destroys the money sent to it.'
      );
    }
    if (builtOn.version !== rec.version) {
      throw new VaultPoolAdvancedSinceRead(vaultAddress, builtOn.version, rec.version);
    }
    passedOverAbove(this.store, vaultAddress, 'pool', rec.version);
    /* What a rebuild settled about a contradicted note goes into the version it files: the chain answers it only
     * while it holds the coin. */
    const page: VaultNotes =
      notes.settled !== undefined && notes.settled.length > 0
        ? { notes: notes.notes, settled: notes.settled }
        : { notes: notes.notes };
    /* Asked before the seal: a shorter signer list would end somebody's access while the write reports success. */
    const to = await this.signers();
    assertNoSignerWouldLoseAccess(
      rec.wrapped.map((w) => w.signerId),
      to.map((sig) => sig.id)
    );
    await this.store.put(vaultAddress, sealPool(vaultAddress, page, to, builtOn.version + 1, 'pool'));
  }

  /** The first pool a vault has: only creating may start from nothing, so it is apart from `save`. */
  async create(vaultAddress: string, notes: VaultNotes): Promise<void> {
    if (await this.store.get(vaultAddress)) {
      throw new Error(
        `${vaultAddress} already has a note pool. Creating a second would replace the record ` +
          'of every note it holds with whatever this caller happened to know about'
      );
    }
    await this.store.put(vaultAddress, sealPool(vaultAddress, notes, await this.signers(), 1, 'pool'));
  }
}

/** The smallest store with a store's properties, in memory. */
export class MemorySealedPoolStore implements SealedPoolStore {
  /** Every version filed for each vault, oldest first. Nothing is ever removed. */
  private byVault = new Map<string, SealedPool[]>();

  async get(vault: string): Promise<SealedPool | null> {
    const filed = this.byVault.get(vault);
    return filed?.[filed.length - 1] ?? null;
  }

  async versions(vault: string): Promise<readonly FiledPoolVersion[]> {
    return (this.byVault.get(vault) ?? []).map((sealed) => ({ version: sealed.version, sealed }));
  }

  async at(vault: string, version: number): Promise<SealedPool | null> {
    return (this.byVault.get(vault) ?? []).find((sealed) => sealed.version === version) ?? null;
  }

  async put(vault: string, rec: SealedPool): Promise<void> {
    const filed = this.byVault.get(vault) ?? [];
    const existing = filed[filed.length - 1];
    if (existing && rec.version <= existing.version) {
      /* Refused by the same named error the file store raises, never merged: `advancePool` retries on that name. */
      throw new VaultPoolVersionAlreadyFiled(vault, rec.version);
    }
    /* The same gap refusal every store makes, in the same words. */
    assertTheNextVersion(vault, existing?.version ?? null, rec.version);
    this.byVault.set(vault, [...filed, rec]);
  }
}
