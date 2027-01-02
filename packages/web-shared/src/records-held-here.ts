/**
 * The company's records as the anchor on chain holds them, read on this device: every header checked from the last head
 * this device checked to the chain's, and the leaves a read asks proven against that root, never the service's word.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { isManifestEntry } from 'vaults-core/core/filings-checked.js';
import {
  boundaryKeyOfEntry,
  type DirectoryAsAnchored,
  EMPTY_HEAD,
  entryIdOf,
  filedKindOfEntry,
  type ManifestEntry,
  type ManifestEntryBody,
  recordKeyOf
} from 'vaults-core/midnight/record-manifest.js';
import {
  checkedAfter,
  type CheckedHead,
  GENESIS,
  headStepOf,
  type KindAsked,
  PROVEN_AT_ONCE,
  provenRefusal,
  type RecordName,
  type TransitionInput,
  transitionRefusal,
  type TreeHeader,
  treeHeaderReadable,
  type TreeLeaf
} from 'vaults-core/midnight/record-tree.js';
import {
  DIRECTORY,
  type DirectoryVersionHeld,
  directoryVersionsOf,
  type HeldVersion,
  kindKeyOf,
  type RecordsAsked,
  recordsProvenFor,
  versionsOf
} from 'vaults-core/midnight/records-held.js';
import { filingRefusalOf } from 'vaults-core/midnight/seat-directory.js';

import { raiseHeadsOf, retiredBoundariesIn } from './boundary-at-the-raise.js';
import type { AnchorsOnChain } from './governed-call-builder.js';
import { checkedForwardHere, seatOfAsAnchored } from './held-checked-forward.js';
import {
  type DirectoryAsAnchoredHere,
  directoryAsAnchoredHere,
  headerAtHead,
  type HeadsHere,
  headsHere,
  type HeldDoors,
  heldKey,
  NOT_PROVEN,
  olderOf,
  ROOT_NOT_KEPT,
  type SeatsHere,
  seatsHere
} from './held-heads-here.js';
import { enteredHereByNumber, numberOf } from './record-entered-here.js';
import { pastTheRaisedBoundary } from './record-refused-here.js';
import { AnchorNotMade, headOn, type ReadHere, seatAsAnchoredHere } from './records-as-anchored.js';
import type { CheckedHeads, StartedFrom } from './tree-kept-here.js';
import type { DirectoryBelieved, HeldAsAnchored, LeavingBoundaries, RecordsHeldHere } from './vault-page-doors.js';

/**
 * Which seat this device believes signed: in an anchored batch, by the directory as anchored with it; for an entry not
 * yet anchored, the seat holding the key if it may file that record at that version now (`filingRefusalOf`).
 */
const seatOfHere = (here: DirectoryBelieved, held: HeldAsAnchored) => {
  /* The directory now, each version anchored counted against who held the account as it was anchored. */
  const now = here.at(here.dir.version, held)?.dir ?? here.dir;
  return (publicKey: Hex, entry?: ManifestEntryBody, asAnchored?: DirectoryAsAnchored): string | null => {
    if (asAnchored !== undefined) return seatAsAnchoredHere(here, asAnchored, publicKey, entry, held);
    const seat = now.seats.find((x) => x.signingKey === publicKey.toLowerCase());
    if (seat === undefined || entry === undefined) return null;
    return filingRefusalOf(now, here.holders, publicKey, filedKindOfEntry(entry), boundaryKeyOfEntry(entry)) === null
      ? seat.seat
      : null;
  };
};

/**
 * Where a device new to the company starts checking. For a head vouched for by a run, `holds` is the record its
 * approvers vouched with, which must prove into the root reached.
 */
export interface StartHere {
  readonly from: CheckedHead;
  readonly said: StartedFrom;
  readonly holds?: { readonly name: RecordName; readonly digest: Hex };
}

/** What a device keeps at the moment it starts at `start`: that one head, as the first of its heads. */
const keptAt = (start: StartHere): CheckedHeads => ({
  latest: start.from,
  fromZero: null,
  heads: [start.from.head],
  base: start.from.seq,
  from: start.said
});

/** A start a device passed over: the record its run vouched with does not prove into the root reached from it. */
class PassedOver extends Error {}

/**
 * Where a device new to the company may start, newest first, never from the service's word alone: at threshold one the
 * header before the latest; otherwise each head a run the chain shows approved vouches for. None: from the first header.
 */
async function* startsHere(doors: HeldDoors, now: AnchorsOnChain): AsyncGenerator<StartHere> {
  const landed = now.landed.map((l) => l.head.toLowerCase() as Hex);
  if (landed.length === 0) return;
  if (now.now.approvals <= 1) {
    const latest = await headerAtHead(doors, landed[landed.length - 1]!, landed.length - 2);
    if (latest === null || latest.seq === 0) return;
    const before = await headerAtHead(doors, latest.previous, latest.seq - 2);
    if (before === null || before.seq !== latest.seq - 1) return;
    const from = checkedAfter(before, latest.previous);
    yield { from, said: { by: 'latest', seq: from.seq, head: from.head } };
    return;
  }
  if (doors.vouching === undefined || (now.vouching ?? []).length === 0) return;
  const at = new Map(now.vouching.map((v) => [v.chainId.toLowerCase(), v.at]));
  const order = new Map(landed.map((h, i) => [h, i]));
  const claims = (await doors.vouching.runs([...at.keys()]))
    .filter((c) => at.has(c.chainId) && order.has(c.run.vouched.head))
    .sort((a, b) => order.get(b.run.vouched.head)! - order.get(a.run.vouched.head)!);
  for (const c of claims) {
    const { run } = c;
    const id = await doors.vouching.identity({
      root: run.root,
      payees: String(run.payees),
      opensAt: String(run.opensAt),
      closesAt: String(run.closesAt),
      required: String(run.required),
      vault: run.vault,
      head: run.vouched.head,
      r: run.vouched.r
    });
    if (id === null || id.toLowerCase() !== c.chainId) continue;
    const header = await headerAtHead(doors, run.vouched.head, order.get(run.vouched.head)! - 1);
    if (header === null) continue;
    const from = checkedAfter(header, run.vouched.head);
    yield {
      from,
      said: {
        by: 'vouched',
        seq: from.seq,
        head: from.head,
        run: c.chainId,
        ...(at.get(c.chainId) === undefined ? {} : { at: at.get(c.chainId)! })
      },
      holds: { name: { store: 'proposal', kind: 'proposal', id: c.proposal }, digest: c.entryDigest }
    };
  }
}

/**
 * The company's records as the head on chain at the wallet's indexer holds them, for what one read asked: every header
 * since the last head this device checked, checked forward, then the entries waiting and the leaves asked, proven.
 */
export async function recordsHeldHere(doors: HeldDoors, asked: RecordsAsked): Promise<ReadHere> {
  const [now, here] = await Promise.all([doors.onChain(), doors.directory()]);
  let kept = (await doors.checked?.read(doors.accountId)) ?? null;
  /* Only heads checked from the company's first header, or from a start this device chose, say which head each batch left. */
  if (kept !== null && kept.fromZero === null && kept.from === undefined) kept = null;
  if (kept !== null) return heldFrom(doors, asked, now, here, kept, null);
  /* A device new to the company keeps nothing until the read from a start holds what it must; with none, the first header. */
  for await (const start of startsHere(doors, now)) {
    try {
      return await heldFrom(doors, asked, now, here, keptAt(start), start);
    } catch (e) {
      if (!(e instanceof PassedOver)) throw e;
    }
  }
  return heldFrom(doors, asked, now, here, null, null);
}

/**
 * Every record and kind asked for, proven against one anchored root in parts the service answers at once, and each
 * record's versions as that proof holds them. A part the service does not keep, or does not prove, refuses the read.
 */
async function provenAt(doors: HeldDoors, root: Hex, names: readonly RecordName[], kinds: readonly KindAsked[]) {
  const company = doors.accountId;
  const leaves: { readonly name: RecordName; readonly leaf: TreeLeaf | null }[] = [];
  let kindLeaves: { readonly kind: KindAsked; readonly leaves: TreeLeaf[] }[] = [];
  const olderGiven: unknown[] = [];
  for (let i = 0; i === 0 || i < names.length; i += PROVEN_AT_ONCE) {
    const part = names.slice(i, i + PROVEN_AT_ONCE);
    const partKinds = i === 0 ? kinds : [];
    const given = await doors.tree.proofs(company, { root: root, records: part, kinds: partKinds });
    if (given === null) throw new AnchorNotMade(ROOT_NOT_KEPT);
    const partLeaves = part.map((name, k) => ({ name, leaf: given.records[k] ?? null }));
    const partKindLeaves = partKinds.map((kind, k) => ({ kind, leaves: [...(given.kinds[k] ?? [])] }));
    if (provenRefusal(root, { records: partLeaves, kinds: partKindLeaves }, given.proof) !== null)
      throw new AnchorNotMade(NOT_PROVEN);
    leaves.push(...partLeaves);
    if (i === 0) kindLeaves = partKindLeaves;
    olderGiven.push(...given.older);
  }
  const older = olderOf(olderGiven);
  const history = new Map<string, readonly HeldVersion[]>();
  for (const l of [...leaves.map((x) => x.leaf), ...kindLeaves.flatMap((k) => k.leaves)]) {
    if (l === null) continue;
    const versions = versionsOf(l, older);
    if (versions === null) throw new AnchorNotMade(NOT_PROVEN);
    history.set(recordKeyOf(l), versions);
  }
  return { leaves, older, history };
}

const INDEXER_BEHIND =
  "the account's history at your wallet's indexer is behind what this device has already checked, so nothing is " +
  "read from it now. Wait a minute and reload the page; if it stays behind, your wallet's indexer is serving an older chain";

/** **THE READ ITSELF**, from what this device kept (`kept`), or from a start it chose (`start`), or from the company's first header. */
async function heldFrom(
  doors: HeldDoors,
  asked: RecordsAsked,
  now: AnchorsOnChain,
  here: DirectoryBelieved,
  keptBefore: CheckedHeads | null,
  chosen: StartHere | null
): Promise<ReadHere> {
  const company = doors.accountId;
  const { landed } = now;
  const head = headOn(landed);
  let kept = keptBefore;
  const from: CheckedHead = kept?.latest ?? GENESIS;
  const heads = headsHere(doors, landed, kept);
  const { headsBySeq, headsBefore } = heads;
  /* The chain as the wallet's indexer shows it, behind a head this device already checked: nobody's doing yet, and nothing is read. */
  if (
    from.seq >= 0 &&
    head !== from.head &&
    (head === EMPTY_HEAD || [...headsBySeq].some(([seq, h]) => h === head && seq < from.seq))
  ) {
    throw new AnchorNotMade(INDEXER_BEHIND);
  }
  const seats = seatsHere(doors);
  const anchored = directoryAsAnchoredHere(doors, seats, heads);
  const { dirAt, directoryOfLeaf } = anchored;
  if (from.head !== head && from.dirVersion > 0) {
    await directoryOfLeaf(from.root);
    await headsBefore([...dirAt.values()].map((d) => d.batch));
  }
  const { seatOf, servedShort: shortOf } = seatOfAsAnchored(here, anchored);
  const checked = await checkedForwardHere(
    { doors, landed, head, here, kept, chosen, heads, seats, anchored, seatOf },
    from
  );
  const { forward, reached, stop, first } = checked;
  kept = checked.kept;
  const { pending, wanted, kindKeys, history, directory, held, leaving, leftUnchecked, notYetAnchored, seenWaiting } =
    await heldAtTheRoot(doors, asked, chosen, reached, stop, { here, now }, anchored, seats, heads);
  const founding = await foundingAsked(doors, asked, reached, first, seatOf, heads, seats, landed);
  const servedShort = shortOf();
  /* A start this device chose is kept only now, the read from it holding what it must. */
  /* The heads before the start this read found are kept with the rest, so the next read does not read their headers again. */
  const before = heads.beforeToKeep();
  if (before !== null && kept !== null) kept = { ...kept, before };
  if ((chosen !== null || before !== null) && kept !== null) await doors.checked?.write(company, kept);
  const records: RecordsHeldHere = {
    ...(kept?.from === undefined ? {} : { checkedFrom: kept.from }),
    ...(forward.recovered === undefined ? {} : { recovered: forward.recovered }),
    head,
    reached,
    stopped: stop,
    asked: { records: wanted, kinds: kindKeys },
    history,
    notYetAnchored,
    seenWaiting,
    directory,
    held,
    deployed: now.deployed ?? null,
    ...founding,
    ...(leaving === undefined ? {} : { leaving }),
    ...(leftUnchecked.size === 0 ? {} : { leftUnchecked }),
    seqAtHead: async (h: string) => {
      await heads.headsBackTo([h]);
      return heads.seqOfHead(h);
    },
    landedOf: heads.landedOf,
    lastRecovery: landed.filter((l) => l.recovered === true).at(-1)?.at ?? null,
    lastRemoval: now.lastRemoval,
    ...(stop !== null && servedShort !== undefined ? { directoryServed: servedShort } : {})
  };
  return { landed, now, here, records, pending: new Set(pending.map(entryIdOf)) };
}

/** The newest version of each asked record the service gave as waiting, whether this read believed that entry or left it out. */
export const newestWaitingOf = (
  pending: readonly ManifestEntry[],
  ofAsked: (e: ManifestEntryBody) => boolean
): ReadonlyMap<string, number> => {
  const newest = new Map<string, number>();
  for (const e of pending)
    if (ofAsked(e)) newest.set(recordKeyOf(e), Math.max(e.version, newest.get(recordKeyOf(e)) ?? 0));
  return newest;
};

/**
 * The entries not anchored yet, at most one for each version of an asked record newer than its leaf: this page's own
 * (`own`) where the service lists it, else the first by a seat that may file now. None past a leaving seat's boundary.
 */
const waitingAmong = (
  pending: readonly ManifestEntry[],
  history: ReadonlyMap<string, readonly HeldVersion[]>,
  ofAsked: (e: ManifestEntryBody) => boolean,
  seatNow: (publicKey: Hex, entry: ManifestEntryBody) => string | null,
  own: ReadonlyMap<string, ManifestEntry>,
  leaving?: LeavingBoundaries
): ManifestEntry[] => {
  const out: ManifestEntry[] = [];
  const named = new Set<string>();
  const listed = new Set(pending.map(entryIdOf));
  /* The service lists entries in the order it likes, so the first at a number is never taken over this page's own. */
  const yieldsToOwn = (e: ManifestEntry): boolean => {
    const mine = own.get(numberOf(e));
    return mine !== undefined && entryIdOf(mine) !== entryIdOf(e) && listed.has(entryIdOf(mine));
  };
  const seen = new Map<string, Hex[]>([...history].map(([k, v]) => [k, v.map((x) => x.digest)]));
  for (const e of pending) {
    const key = recordKeyOf(e);
    const at = history.get(key);
    const anchored = at === undefined || at.length === 0 ? 0 : at[at.length - 1]!.version;
    if (!ofAsked(e) || anchored >= e.version || named.has(numberOf(e)) || yieldsToOwn(e)) continue;
    if (seatNow(e.filedBy.publicKey, e) === null || (seen.get(key) ?? []).includes(e.digest)) continue;
    if (
      e.store !== 'directory' &&
      pastTheRaisedBoundary(leaving, e.filedBy.publicKey, boundaryKeyOfEntry(e), e.version)
    )
      continue;
    named.add(numberOf(e));
    seen.set(key, [...(seen.get(key) ?? []), e.digest]);
    out.push(e);
  }
  return out;
};

/** **WHAT THE ROOT REACHED HOLDS** of what the read asked: the entries not yet anchored at it, and every leaf the read needs, proven. */
async function heldAtTheRoot(
  doors: HeldDoors,
  asked: RecordsAsked,
  chosen: StartHere | null,
  reached: CheckedHead,
  stop: RecordsHeldHere['stopped'],
  { here, now }: { readonly here: DirectoryBelieved; readonly now: AnchorsOnChain },
  anchored: DirectoryAsAnchoredHere,
  seats: SeatsHere,
  heads: HeadsHere
) {
  const company = doors.accountId;
  const { dirAt, accountHeldOf } = anchored;
  const { readSeats } = seats;
  const { headsBefore } = heads;
  /* The entries not yet anchored at the root reached, then every leaf this read needs, proven against that root. */
  const pendingGiven = await doors.tree.pending(company, reached.root);
  if (pendingGiven === null) throw new AnchorNotMade(ROOT_NOT_KEPT);
  const pending = pendingGiven.filter((e) => isManifestEntry(company, e));
  const names = recordsProvenFor(asked);
  /* From a vouched head: the proposal its run's approvers approved, which must prove into the root reached. */
  if (chosen?.holds !== undefined && !names.some((n) => recordKeyOf(n) === recordKeyOf(chosen.holds!.name)))
    names.push(chosen.holds.name);
  const wanted = new Set(names.map(recordKeyOf));
  const kinds = asked.kinds ?? [];
  const kindKeys = new Set(kinds.map(kindKeyOf));
  const ofAsked = (e: ManifestEntryBody) =>
    asked.everyPending === true || wanted.has(recordKeyOf(e)) || kindKeys.has(kindKeyOf(e));
  for (const e of pending) {
    if (asked.everyPending === true && !wanted.has(recordKeyOf(e))) {
      wanted.add(recordKeyOf(e));
      names.push({ store: e.store, kind: e.kind, id: e.id });
    }
  }
  /* An anchoring read asking every waiting entry's record asks in parts one request may hold, each proven at one root. */
  const { leaves, older, history } = await provenAt(doors, reached.root, names, kinds);
  if (
    chosen?.holds !== undefined &&
    !(history.get(recordKeyOf(chosen.holds.name)) ?? []).some((v) => v.digest === chosen.holds!.digest)
  ) {
    throw new PassedOver();
  }
  const dirLeaf = leaves.find((x) => recordKeyOf(x.name) === recordKeyOf(DIRECTORY))!.leaf;
  const directory = dirLeaf === null ? new Map<number, DirectoryVersionHeld>() : directoryVersionsOf(dirLeaf, older);
  if (directory === null) throw new AnchorNotMade(NOT_PROVEN);
  for (const [v, d] of directory) dirAt.set(v, d);
  await readSeats([...directory.values()].map((d) => d.held));
  await headsBefore([...directory.values()].map((d) => d.batch));
  const maxAnchored = Math.max(0, ...directory.keys());
  const held: HeldAsAnchored = (version) => {
    const d = directory.get(version);
    if (d !== undefined) return accountHeldOf(d);
    /* A version below the newest anchored that no leaf holds was passed over, never entered: its change is never applied. */
    if (version < maxAnchored) return null;
    /* Past a header this device could not check, a version may be anchored by a batch whose holders are not known. */
    return stop !== null && version > maxAnchored ? null : undefined;
  };

  /* Each retired or removed seat's boundary is worked out here, at its last removal's raise, beside the leaving ones given. */
  await heads.headsBackTo(raiseHeadsOf(here.dir.seats, now));
  const given = await doors.leaving?.();
  const retired = retiredBoundariesIn(here.dir.seats, now, history, heads.seqOfHead);
  const leaving =
    given === undefined && retired.boundaries.size === 0
      ? undefined
      : new Map([...(given?.boundaries ?? []), ...retired.boundaries]);
  const notYetAnchored = waitingAmong(
    pending,
    history,
    ofAsked,
    seatOfHere(here, held),
    enteredHereByNumber(company),
    leaving
  );
  return {
    pending,
    wanted,
    kindKeys,
    history,
    directory,
    held,
    leaving,
    leftUnchecked: new Set([...(given?.unchecked ?? []), ...retired.unchecked]),
    notYetAnchored,
    seenWaiting: newestWaitingOf(pending, ofAsked)
  };
}

/** Who founded the company, when the read asked it. */
async function foundingAsked(
  doors: HeldDoors,
  asked: RecordsAsked,
  reached: CheckedHead,
  first: TreeHeader | undefined,
  seatOf: TransitionInput['seatOf'],
  heads: HeadsHere,
  seats: SeatsHere,
  landed: ReadHere['landed']
) {
  const { headsBySeq } = heads;
  const { readSeats, seatsByHeld } = seats;
  /* Who founded the company: the first header, checked against the empty tree and folded to the first head this device checked. */
  let founding: { first?: TreeHeader | null; firstSeats?: readonly string[] | null } = {};
  if (asked.founding === true) {
    if (reached.seq < 0) {
      founding = { first: null };
    } else {
      const h0 =
        first ??
        (await firstHeaderHere(doors, seatOf, headsBySeq.get(0) ?? (landed[0]?.head.toLowerCase() as Hex | undefined)));
      await readSeats([h0.held]);
      founding = { first: h0, firstSeats: seatsByHeld.get(heldKey(h0.held)) ?? null };
    }
  }
  return founding;
}

/**
 * The company's first header, believed only once it is an honest first step from the empty tree and its head is the
 * first head this device checked.
 */
async function firstHeaderHere(
  doors: HeldDoors,
  seatOf: TransitionInput['seatOf'],
  firstHead: Hex | undefined
): Promise<TreeHeader> {
  const company = doors.accountId;
  const page = await doors.tree.headersAfter(company, -1, 1);
  /* Every first header the service keeps - one filed before a call the chain refused among them - and the one whose head the chain took. */
  const candidates = (page.headers ?? []).filter(
    (h): h is TreeHeader => treeHeaderReadable(h) && h.seq === 0 && h.previous === EMPTY_HEAD
  );
  const heads =
    candidates.length === 0 || firstHead === undefined
      ? []
      : (await doors.builder.anchorHeads({ after: candidates.map(headStepOf) })).after;
  const h0 = candidates.find((_, i) => String(heads[i] ?? '').toLowerCase() === firstHead);
  const entries = new Map(
    (page.entries ?? []).filter((e) => isManifestEntry(company, e)).map((e) => [entryIdOf(e), e])
  );
  const refused =
    h0 === undefined
      ? null
      : transitionRefusal({
          company,
          before: GENESIS,
          header: h0,
          entry: (id) => entries.get(id),
          priorChain: () => undefined,
          seatOf
        });
  if (h0 === undefined || refused !== null) {
    throw new AnchorNotMade(
      "the service did not give the company's first header as the chain holds it, so who founded the company " +
        'cannot be said. Reload the page; if it happens again, the service is withholding it'
    );
  }
  return h0;
}

/**
 * The one way a device's reads believe the company's records: for a directory just believed and what a read asked, the
 * records as the head on chain holds them now (`DirectoryHereDeps.anchored`).
 */
export const heldFor =
  (doors: Omit<HeldDoors, 'directory'>) =>
  async (directory: DirectoryBelieved, asked: RecordsAsked): Promise<RecordsHeldHere> =>
    (await recordsHeldHere({ ...doors, directory: async () => directory }, asked)).records;
