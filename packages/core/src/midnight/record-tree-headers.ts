/** A batch's header, the check of a header against the one before it, and the next header a seat signs. */
import { sha256 } from '@noble/hashes/sha2.js';

import { canonical, fromHex, type Hex, sign, signingPublicKeyOf, toHex, utf8, verify } from '../core/crypto.js';
import { isManifestEntry } from '../core/filings-checked.js';
import {
  type BatchHolders,
  batchHoldersShapeRefusal,
  EMPTY_HEAD,
  ENTRIES_AT_ONCE,
  entryIdOf,
  type ManifestEntry,
  type ManifestEntryBody,
  recordKeyOf
} from './record-manifest.js';
import {
  EMPTY_ROOT,
  HEADER_DOMAIN,
  heldOf,
  HEX64,
  HEX128,
  isWhole,
  leafHashOf,
  rootFrom,
  sameHeld,
  treeKeyOf,
  type TreeLeaf,
  treeLeafRefusal,
  type TreeProof,
  ZERO
} from './record-tree-leaves.js';
import { type TransitionStop, UNOPENED } from './record-tree-stops.js';

export type { TransitionStop } from './record-tree-stops.js';

/* ------------------------------------------------------------------ the header */

/** One change a batch makes: the leaf it replaces (null when this is the record's first), and the new leaf. */
export interface TreeChange {
  readonly prior: TreeLeaf | null;
  readonly leaf: TreeLeaf;
}

/**
 * Where a recovery resumes: a header that its approvers' own devices checked, named by its seq, the head it left and
 * its root. The batches after it are given up.
 */
export interface ResumesFrom {
  readonly seq: number;
  readonly head: Hex;
  readonly root: Hex;
}

/** **A BATCH'S HEADER**, as the anchoring seat signs it. */
export interface TreeHeader {
  readonly company: string;
  /** `anchor` moves the head on from the header before it; `recovery`, approved by a quorum, from `resumesFrom`. */
  readonly kind: 'anchor' | 'recovery';
  /** The tag of the seat that anchored it, as the account writes it (`anchorTagOf`): the head binds it. */
  readonly tag: Hex;
  /** Only for a recovery: the header it resumes from. Approving the recovery fixes that header, by its head. */
  readonly resumesFrom?: ResumesFrom;
  /**
   * Only for a recovery: the salt its proposal was raised with, so that the proposal's identity on the chain can be
   * worked out again from the header.
   */
  readonly salt?: Hex;
  /** 0 for the company's first batch, one more for each after it. */
  readonly seq: number;
  /** The head this batch follows. */
  readonly previous: Hex;
  readonly previousRoot: Hex;
  readonly root: Hex;
  /** The newest directory version anchored through this batch; 0 when none is. */
  readonly dirVersion: number;
  /**
   * In filing order. Two versions of one record are two changes, and the second change's `prior` is the first one's
   * leaf.
   */
  readonly changes: readonly TreeChange[];
  /** The nodes beside the changed positions, which take `previousRoot` to `root`. */
  readonly proof: TreeProof;
  /** Who held the account as the anchoring seat judged the batch; the account's call checks it. */
  readonly held: BatchHolders;
  /** When the anchoring device wrote it, ISO 8601. */
  readonly at: string;
  readonly anchoredBy: { readonly publicKey: Hex; readonly signature: Hex };
}

type Unsigned = Omit<TreeHeader, 'anchoredBy'> & { readonly anchoredBy: { readonly publicKey: Hex } };

/** The exact text the anchoring seat signs, and what the head's batch digest is taken over. */
export const treeHeaderMessage = (h: Unsigned): string =>
  canonical({
    domain: HEADER_DOMAIN,
    company: h.company,
    kind: h.kind,
    tag: h.tag,
    seq: h.seq,
    previous: h.previous,
    previousRoot: h.previousRoot,
    ...(h.kind === 'recovery'
      ? {
          resumesFrom:
            h.resumesFrom === undefined || h.resumesFrom === null
              ? null
              : { seq: h.resumesFrom.seq, head: h.resumesFrom.head, root: h.resumesFrom.root },
          salt: h.salt ?? null
        }
      : {}),
    root: h.root,
    dirVersion: h.dirVersion,
    changes: h.changes.map((c) => ({ prior: c.prior === null ? null : leafHashOf(c.prior), leaf: leafHashOf(c.leaf) })),
    proof: h.proof.siblings.map((s) => ({ depth: s.depth, path: s.path, hash: s.hash })),
    held: heldOf(h.held),
    at: h.at,
    anchoredBy: h.anchoredBy.publicKey
  });

/** A header, signed by the seat anchoring it. The signing secret stays on the device. */
export const signTreeHeader = (h: Omit<TreeHeader, 'anchoredBy'>, signingSecret: Hex): TreeHeader => {
  const publicKey = signingPublicKeyOf(signingSecret);
  const unsigned = { ...h, anchoredBy: { publicKey } };
  return { ...h, anchoredBy: { publicKey, signature: sign(treeHeaderMessage(unsigned), signingSecret) } };
};

/** **THE BATCH THE ACCOUNT FOLDS INTO ITS HEAD**: the SHA-256 of what the anchoring seat signed. */
export const treeBatchOf = (h: TreeHeader): Hex => toHex(sha256(utf8(treeHeaderMessage(h))));

/** Whether the anchoring seat's signature covers exactly this header. */
export const treeHeaderSigned = (h: TreeHeader): boolean => {
  try {
    return verify(treeHeaderMessage(h), h.anchoredBy.signature, h.anchoredBy.publicKey);
  } catch {
    return false;
  }
};

/**
 * The stores whose every version is kept and read back in order. A version missing between two of a record's leaves was
 * never entered, because a later version was anchored past it; `versionsOf` shows it as such, and it is never believed.
 */
export const EVERY_VERSION_KEPT: ReadonlySet<string> = new Set(['company', 'vault', 'directory']);

const hasFields = (x: unknown): x is Readonly<Record<string, unknown>> => typeof x === 'object' && x !== null;

/** Why `r` is not where a recovery resumes, or null. */
const resumesFromRefusal = (r: unknown): string | null => {
  if (!hasFields(r) || !isWhole(r.seq, 0)) return 'it does not name the batch it resumes from';
  return [r.head, r.root].every((x) => typeof x === 'string' && HEX64.test(x))
    ? null
    : 'it does not name the head and root it resumes from';
};

/**
 * Whether the head's digest can be taken over `value`: only then can it be known as the one the chain holds. If it is
 * that and otherwise malformed, the seat that anchored it is at fault, not the service (`transitionRefusal`).
 */
export const treeHeaderReadable = (value: unknown): value is TreeHeader => {
  const h = value;
  if (!hasFields(h) || !isWhole(h.seq, 0) || typeof h.previous !== 'string' || !HEX64.test(h.previous)) return false;
  if (typeof h.tag !== 'string' || !HEX64.test(h.tag)) return false;
  if (h.kind === 'recovery' && resumesFromRefusal(h.resumesFrom) !== null) return false;
  if (batchHoldersShapeRefusal(h.held) !== null) return false;
  /* Taking the digest throws on anything malformed, so nothing else needs checking first. */
  const taken = (x: unknown): x is TreeHeader => hasFields(x);
  try {
    if (taken(value)) treeBatchOf(value);
    return true;
  } catch {
    return false;
  }
};

/**
 * Why `value` cannot be read as a header of `company`, or null when it can.
 */
export const treeHeaderShapeRefusal = (company: string, value: unknown): string | null => {
  const h = value;
  if (!hasFields(h)) return 'it is not a header';
  if (h.company !== company) return 'it is a header of another company';
  if (h.kind !== 'anchor' && h.kind !== 'recovery') return "it is not an anchor's or a recovery's header";
  if (typeof h.tag !== 'string' || !HEX64.test(h.tag)) return 'it does not name the tag of the seat that anchored it';
  if (h.kind === 'recovery') {
    const r = resumesFromRefusal(h.resumesFrom);
    if (r !== null) return r;
    if (typeof h.salt !== 'string' || !HEX64.test(h.salt))
      return 'it does not name the salt its recovery was raised with';
    const from = hasFields(h.resumesFrom) ? h.resumesFrom.seq : null;
    if (typeof from !== 'number' || from + 1 !== h.seq) return 'it is not the batch after the one it resumes from';
  } else if (h.resumesFrom !== undefined || h.salt !== undefined)
    return "an anchor's header names no batch it resumes from";
  if (!isWhole(h.seq, 0) || !isWhole(h.dirVersion, 0)) return 'it does not say which batch it is';
  if (![h.previous, h.previousRoot, h.root].every((x) => typeof x === 'string' && HEX64.test(x)))
    return 'it does not name its head and roots';
  if (
    !Array.isArray(h.changes) ||
    h.changes.some(
      (c: unknown) =>
        !hasFields(c) || (c.prior !== null && treeLeafRefusal(c.prior) !== null) || treeLeafRefusal(c.leaf) !== null
    )
  )
    return 'its changes cannot be read';
  if (!hasFields(h.proof) || !Array.isArray(h.proof.siblings)) return 'it carries no proof';
  if (batchHoldersShapeRefusal(h.held) !== null) return 'it does not name who held the account';
  if (typeof h.at !== 'string' || Number.isNaN(Date.parse(h.at))) return 'it does not say when it was written';
  const by = h.anchoredBy;
  if (
    !hasFields(by) ||
    typeof by.publicKey !== 'string' ||
    !HEX64.test(by.publicKey) ||
    typeof by.signature !== 'string' ||
    !HEX128.test(by.signature)
  ) {
    return 'it is not signed';
  }
  return null;
};

/* ------------------------------------------------------------------ the check */

/**
 * What a device keeps of a header it checked, which is all it needs to check the next one: its seq, the head it left,
 * its root and the newest directory version anchored through it. Its changes are not kept.
 */
export interface CheckedHead {
  readonly seq: number;
  readonly head: Hex;
  readonly root: Hex;
  readonly dirVersion: number;
}

/** Before the company's first batch: the empty head and the empty tree. */
export const GENESIS: CheckedHead = Object.freeze({ seq: -1, head: EMPTY_HEAD, root: EMPTY_ROOT, dirVersion: 0 });

const VOUCHED_DOMAIN = 'confidential-accounts/record-tree/vouched-fresh/v1';

/**
 * What the raiser of a payroll run seals beside its salt: the last head their device checked, and a random value. The
 * fresh half of the salt is made from both, so a run paid with the account's approvals vouches for that head.
 */
export interface Vouched {
  readonly head: Hex;
  readonly r: Hex;
}

/**
 * Why a sealed pair cannot be used to make a run, or null when it can. Each half must be thirty-two bytes, and the head
 * must be one an anchor left.
 */
export const vouchedRefusal = (v: unknown): string | null => {
  if (!hasFields(v) || typeof v.head !== 'string' || typeof v.r !== 'string') {
    return "it names no head of the company's records and no random value";
  }
  if (!HEX64.test(v.head.toLowerCase()) || !HEX64.test(v.r.toLowerCase()))
    return 'its head or its random value is not thirty-two bytes';
  if (v.head.toLowerCase() === EMPTY_HEAD) return 'it names the empty head, which no anchor left';
  return null;
};

/** The fresh half of a payroll run's salt, from what its raiser sealed; the salt is the account's `retrySaltOf(leg, fresh)`. */
export const vouchedFreshOf = (head: Hex, r: Hex): Hex =>
  toHex(sha256(new Uint8Array([...utf8(VOUCHED_DOMAIN), ...fromHex(head.toLowerCase()), ...fromHex(r.toLowerCase())])));

/** What a device keeps once it has checked a header and knows the head it makes. */
export const checkedAfter = (h: TreeHeader, head: Hex): CheckedHead => ({
  seq: h.seq,
  head: head.toLowerCase(),
  root: h.root,
  dirVersion: h.dirVersion
});

export interface TransitionInput {
  readonly company: string;
  /** The header before, as this device checked it. */
  readonly before: CheckedHead;
  /**
   * The header that follows it, as the service gave it. The caller has already checked that it folds to a head the
   * chain holds. Undefined when it was not given.
   */
  readonly header: unknown;
  /** An entry by its id, as the service gave it; undefined when it did not. */
  readonly entry: (id: Hex) => unknown;
  /** An older leaf by its hash, as the service gave it; undefined when it did not. */
  readonly priorChain: (hash: Hex) => TreeLeaf | undefined;
  /**
   * The seat holding `publicKey` in the directory at `dirVersion` that may file `entry`, or anchor when none is given.
   * Null for none; undefined without the whole directory; `UNOPENED` when the key for that seat's entry is not held.
   */
  readonly seatOf: (
    publicKey: Hex,
    entry: ManifestEntryBody | undefined,
    dirVersion: number,
    header: TreeHeader
  ) => string | null | undefined | typeof UNOPENED;
  /**
   * The seat that `tag` belongs to, from the openings its members filed; undefined when no believed seat has it. When
   * this function is left out, tags are not judged.
   */
  readonly tagSeat?: (tag: Hex) => string | undefined;
}

/**
 * Why a batch's proof is wrong, or null. It must take the leaves the batch replaces to the root it follows, and the new
 * leaves to the root it names.
 */
const rootsRefusal = (h: TreeHeader, first: ReadonlyMap<Hex, Hex>, now: ReadonlyMap<Hex, TreeLeaf>): string | null => {
  if (h.changes.length === 0) {
    return h.root === h.previousRoot ? null : 'it holds no changes and names another root than the one it follows';
  }
  if (rootFrom(first, h.proof) !== h.previousRoot)
    return 'its proof and the leaves it replaces do not make the root it follows';
  const after = new Map([...now].map(([k, l]) => [k, leafHashOf(l)] as const));
  return rootFrom(after, h.proof) === h.root ? null : 'its proof and its new leaves do not make the root it names';
};

/** A change a batch makes, with the leaf it replaces: the record's leaf before it, or the batch's own earlier one. */
interface Step {
  readonly l: TreeLeaf;
  readonly was: TreeLeaf | null;
}

/** A header's changes one by one, with the leaves before and after them by position; or why they do not follow one another. */
const stepsOf = (
  h: TreeHeader
):
  | string
  | {
      readonly first: ReadonlyMap<Hex, Hex>;
      readonly now: ReadonlyMap<Hex, TreeLeaf>;
      readonly steps: readonly Step[];
    } => {
  /* Per position: the leaf before this batch (the first change's prior) and the leaf now. */
  const first = new Map<Hex, Hex>();
  const now = new Map<Hex, TreeLeaf>();
  /* Each change with the leaf it replaces, in filing order. */
  const steps: Step[] = [];
  for (const c of h.changes) {
    const l = c.leaf;
    const key = treeKeyOf(l);
    const was = now.has(key) ? now.get(key)! : c.prior;
    if (now.has(key) && (c.prior === null || leafHashOf(c.prior) !== leafHashOf(now.get(key)!))) {
      return 'a second change to one record does not follow the first';
    }
    if (!first.has(key)) first.set(key, c.prior === null ? ZERO : leafHashOf(c.prior));
    if (was !== null && recordKeyOf(was) !== recordKeyOf(l)) return "a change replaces another record's leaf";
    if (l.prior !== (was === null ? ZERO : leafHashOf(was))) return 'a leaf does not name the leaf it replaces';
    if (was !== null && l.version <= was.version) {
      return 'a version does not follow the one before it';
    }
    if (l.batch !== h.seq || l.dirVersion !== h.dirVersion)
      return 'a leaf does not name this batch and the directory through it';
    if (l.store === 'directory' ? !(l.held !== undefined && sameHeld(l.held, h.held)) : l.held !== undefined) {
      return "a directory version's leaf does not name the holders its header names";
    }
    now.set(key, l);
    steps.push({ l, was });
  }
  return { first, now, steps };
};

/**
 * Why this header is not an honest next step from the one before it, or null. The caller has already checked that it
 * folds to a head the chain holds.
 */
export const transitionRefusal = (input: TransitionInput): TransitionStop | null => {
  const seq = input.before.seq + 1;
  const notGiven = (what: string): TransitionStop => ({ stop: 'not-given', seq, what });
  const { header: h } = input;
  if (h === undefined || h === null) return notGiven('its header');
  /* A header whose digest cannot be taken cannot be the one the chain holds: it was not given. */
  if (!treeHeaderReadable(h)) return notGiven('its header as given');
  const by = typeof h.anchoredBy?.publicKey === 'string' ? h.anchoredBy.publicKey : '';
  /*
   * The head binds the header's message, not its signature, so the message is judged first. The signature then decides
   * only two things: whether a false header can be blamed on its signer, and whether an honest one was given whole.
   */
  const signed = treeHeaderSigned(h);
  const dishonest = (why: string): TransitionStop => ({ stop: 'dishonest', seq, anchoredBy: signed ? by : null, why });
  /*
   * This header folds to the head on the chain, and the head binds every field of it. So if its shape is wrong, the
   * seat that anchored it is at fault.
   */
  const shape = treeHeaderShapeRefusal(input.company, h);
  if (shape !== null) return dishonest(`its header is not one a seat may anchor (${shape})`);
  /*
   * First come the checks that need only the header. A false message is then reported as false even when the service
   * also withholds what the later checks need.
   */
  if (h.seq !== seq) return dishonest(`it says it is batch ${h.seq + 1}, and it follows batch ${seq}`);
  /*
   * A recovery follows the header it resumes from, whatever head the chain held when it was carried out. The new head
   * binds both.
   */
  if (h.kind === 'recovery') {
    if (h.resumesFrom!.head !== input.before.head || h.resumesFrom!.root !== input.before.root) {
      return dishonest('it does not resume from the header before it');
    }
  } else if (h.previous !== input.before.head) return dishonest('it does not follow the head before it');
  if (h.previousRoot !== input.before.root) return dishonest('the root it follows is not the root before it');
  const fewest = h.kind === 'recovery' ? 0 : 1;
  if (h.changes.length < fewest || h.changes.length > ENTRIES_AT_ONCE) {
    return dishonest(`it holds ${h.changes.length} changes, and a batch holds ${fewest} to ${ENTRIES_AT_ONCE}`);
  }
  const dirs = h.changes.filter((c) => c.leaf.store === 'directory').map((c) => c.leaf.version);
  if (h.dirVersion !== Math.max(input.before.dirVersion, ...dirs))
    return dishonest('it names another directory version than the one anchored through it');
  const changed = stepsOf(h);
  if (typeof changed === 'string') return dishonest(changed);
  const { first, now, steps } = changed;
  const roots = rootsRefusal(h, first, now);
  if (roots !== null) return dishonest(roots);
  /* Then what needs the directory, the entries and the older leaves the service gives. */
  const anchoring = input.seatOf(by, undefined, h.dirVersion, h);
  if (anchoring === undefined) return notGiven(`the company's directory at version ${h.dirVersion}`);
  const unreadable: TransitionStop = { stop: 'unreadable', seq, anchoredBy: signed ? by : null };
  if (anchoring === UNOPENED) return unreadable;
  if (anchoring === null)
    return dishonest('it was anchored by a key no seat that may anchor held, in the directory as anchored with it');
  /*
   * The head binds the tag of the seat whose call moved it. A header that names one seat's key and another seat's tag
   * is false.
   */
  const tagged = input.tagSeat?.(h.tag);
  if (tagged !== undefined && tagged !== anchoring) {
    return dishonest('it names the key of one seat and was anchored by the call of another, whose tag it names');
  }
  /*
   * The leaves this header names, by hash. An older version among them can also be an ancestor of a later version in
   * the same batch.
   */
  const own = new Map<Hex, TreeLeaf>();
  for (const { l, was } of steps) {
    const e = input.entry(l.entryId);
    if (e === undefined || e === null)
      return notGiven(`the entry of version ${l.version} of ${l.store} record ${l.id}`);
    if (!isManifestEntry(input.company, e) || entryIdOf(e) !== l.entryId) {
      return dishonest('a leaf names an entry that is not signed by its filer');
    }
    if (
      e.store !== l.store ||
      e.kind !== l.kind ||
      e.id !== l.id ||
      e.version !== l.version ||
      e.digest !== l.digest ||
      e.filedBy.publicKey.toLowerCase() !== l.filedBy
    )
      return dishonest('a leaf does not say what its entry says');
    const filer = input.seatOf(l.filedBy, e, h.dirVersion, h);
    if (filer === undefined) return notGiven(`the company's directory at version ${h.dirVersion}`);
    if (filer === UNOPENED) return unreadable;
    if (filer === null) return dishonest('it holds a filing signed by a key no seat that may file it held');
    /* A newer version that carries the same bytes as an older one is a record rolled back. */
    for (let p: TreeLeaf | null = was; p !== null;) {
      if (p.digest === l.digest) return dishonest('it holds a record rolled back to the bytes of an older version');
      if (p.prior === ZERO) break;
      const older = own.get(p.prior) ?? input.priorChain(p.prior);
      if (older === undefined || leafHashOf(older) !== p.prior)
        return notGiven(`an older version of ${l.store} record ${l.id}`);
      p = older;
    }
    own.set(leafHashOf(l), l);
  }
  /*
   * The message is honest but the signature beside it does not verify. The service may have swapped the signature, so
   * the header counts as not given.
   */
  if (!signed) return notGiven('its header as its anchoring seat signed it');
  return null;
};

/* ------------------------------------------------------------------ the next header */

export interface NextHeaderInput {
  readonly company: string;
  /** The header this device checked last, which the new one follows. */
  readonly before: CheckedHead;
  /** The entries to anchor, in filing order, each signed by a seat that may file it now. */
  readonly entries: readonly ManifestEntry[];
  /** The leaf now at each entry's position, null for none, as the service gave it; checked here against `before.root`. */
  readonly current: ReadonlyMap<Hex, TreeLeaf | null>;
  /** The proof for those positions, as the service gave it. */
  readonly proof: TreeProof;
  /** An older leaf by its hash, for the rolled-back check. */
  readonly priorChain: (hash: Hex) => TreeLeaf | undefined;
  readonly held: BatchHolders;
  readonly at: string;
  /** The tag of the anchoring seat, as the account works it out from the seat its call proves (`anchorTagOf`). */
  readonly tag: Hex;
  /**
   * Only for a recovery: the head the chain holds now and the salt of the recovery's proposal. `before` is then the
   * header it resumes from, and the batch may anchor no entries.
   */
  readonly recovery?: { readonly previous: Hex; readonly salt: Hex };
}

/**
 * The next header as an anchoring device makes it, and the entries left out for being no newer than their record's leaf
 * or an older version's bytes. Null when nothing is left.
 * @throws When the leaves given do not make the root it follows, or an older leaf was not given.
 */
export const nextTreeHeader = (
  input: NextHeaderInput,
  signingSecret: Hex
): { readonly header: TreeHeader; readonly leftOut: readonly ManifestEntry[] } | null => {
  if (input.entries.length > ENTRIES_AT_ONCE)
    throw new Error(`a batch holds at most ${ENTRIES_AT_ONCE} changes; anchor the rest in the next`);
  const before = new Map<Hex, Hex>();
  for (const e of input.entries) {
    const key = treeKeyOf(e);
    if (!input.current.has(key)) throw new Error(`the leaf of ${e.store} record ${e.id} was not given`);
    const l = input.current.get(key)!;
    before.set(key, l === null ? ZERO : leafHashOf(l));
  }
  /* A recovery anchoring nothing needs no leaves: it holds the root it resumes from. */
  if (input.entries.length > 0 && rootFrom(before, input.proof) !== input.before.root) {
    throw new Error('the leaves the service gave do not make the root this device checked last');
  }
  const seq = input.before.seq + 1;
  /*
   * An entry goes in only when it is newer than its record's leaf and does not carry the bytes of any older version.
   * Entries already kept from this list count too.
   */
  const latest = new Map<Hex, { readonly version: number; readonly digests: readonly Hex[] }>();
  const chainOf = (l: TreeLeaf | null): Hex[] => {
    const out: Hex[] = [];
    for (let p = l; p !== null;) {
      out.push(p.digest);
      if (p.prior === ZERO) break;
      const older = input.priorChain(p.prior);
      if (older === undefined || leafHashOf(older) !== p.prior)
        throw new Error(`an older version of ${l!.store} record ${l!.id} was not given`);
      p = older;
    }
    return out;
  };
  const kept: ManifestEntry[] = [];
  const leftOut: ManifestEntry[] = [];
  for (const e of input.entries) {
    const key = treeKeyOf(e);
    const was =
      latest.get(key) ??
      (() => {
        const l = input.current.get(key)!;
        return { version: l?.version ?? 0, digests: chainOf(l) };
      })();
    if (e.version <= was.version || was.digests.includes(e.digest)) {
      leftOut.push(e);
      continue;
    }
    /*
     * If a version in between was never entered, this one is anchored past it. Should the missing one be entered later,
     * it is older than the leaf and can never be anchored.
     */
    kept.push(e);
    latest.set(key, { version: e.version, digests: [e.digest, ...was.digests] });
  }
  if (kept.length === 0 && input.recovery === undefined) return null;
  const dirVersion = Math.max(
    input.before.dirVersion,
    ...kept.filter((e) => e.store === 'directory').map((e) => e.version)
  );
  const now = new Map<Hex, TreeLeaf | null>(input.current);
  const changes: TreeChange[] = kept.map((e) => {
    const key = treeKeyOf(e);
    const was = now.get(key) ?? null;
    const leaf: TreeLeaf = {
      store: e.store,
      kind: e.kind,
      id: e.id,
      version: e.version,
      digest: e.digest,
      filedBy: e.filedBy.publicKey.toLowerCase(),
      entryId: entryIdOf(e),
      batch: seq,
      dirVersion,
      prior: was === null ? ZERO : leafHashOf(was),
      ...(e.store === 'directory' ? { held: heldOf(input.held) } : {})
    };
    now.set(key, leaf);
    return { prior: was, leaf };
  });
  const after = new Map<Hex, Hex>();
  for (const k of before.keys()) {
    const l = now.get(k) ?? null;
    after.set(k, l === null ? ZERO : leafHashOf(l));
  }
  const root = changes.length === 0 ? input.before.root : rootFrom(after, input.proof)!;
  const proof = changes.length === 0 ? { siblings: [] } : input.proof;
  const r = input.recovery;
  const header = signTreeHeader(
    {
      company: input.company,
      kind: r === undefined ? 'anchor' : 'recovery',
      tag: input.tag.toLowerCase(),
      seq,
      previous: r === undefined ? input.before.head : r.previous.toLowerCase(),
      ...(r === undefined
        ? {}
        : {
            resumesFrom: { seq: input.before.seq, head: input.before.head, root: input.before.root },
            salt: r.salt.toLowerCase()
          }),
      previousRoot: input.before.root,
      root,
      dirVersion,
      changes,
      proof,
      held: heldOf(input.held),
      at: input.at
    },
    signingSecret
  );
  return { header, leftOut };
};

/** What a device says of batches it checked that a recovery gave up: the quorum's doing, never the service's. */
export const recoveredSaid = (r: { readonly resumedFrom: CheckedHead; readonly gaveUpTo: number }): string => {
  const first = r.resumedFrom.seq + 1;
  const batches = first === r.gaveUpTo ? `batch ${first}` : `batches ${first} to ${r.gaveUpTo}`;
  return (
    `The company's signers recovered its records from batch ${r.resumedFrom.seq}, giving up ${batches} that this device had checked: ` +
    `what was anchored in ${first === r.gaveUpTo ? 'it' : 'them'} is no longer the company's, and what was filed for ${first === r.gaveUpTo ? 'it' : 'them'} waits to be anchored again.`
  );
};
