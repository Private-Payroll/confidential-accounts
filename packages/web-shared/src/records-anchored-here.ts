/**
 * The company's records anchored from this device: every filing not yet anchored, in one header of the record tree that
 * moves the head the chain holds in one call, checked from the account's own history at the person's own indexer.
 */
import { type Hex, signingPublicKeyOf } from '../../../src/core/crypto.js';
import { FOUNDING_KEY_EPOCH, foundingStateRefusal, stateRecordId } from '../../../src/core/founding-state.js';
import { proposalFilingRefusal } from '../../../src/core/proposal-filing.js';
import { foundingRosterRefusal, ROSTER_ID } from '../../../src/core/roster-record.js';
import type { SealedProposal } from '../../../src/core/types.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import {
  type BatchHolders,
  companyRecordEntry,
  directoryEntry,
  EMPTY_HEAD,
  ENTRIES_AT_ONCE,
  entryIdOf,
  type ManifestEntry,
  proposalEntry,
  recordKeyOf,
  signManifestEntry,
  supersededSaid
} from '../../../src/midnight/record-manifest.js';
import {
  type CheckedHead,
  checkForward,
  GENESIS,
  type HeadStep,
  headStepOf,
  leafHashOf,
  nextTreeHeader,
  provenRefusal,
  type TransitionInput,
  type TransitionStop,
  transitionStopSaid,
  treeBatchOf,
  type TreeHeader,
  treeKeyOf,
  type TreeLeaf
} from '../../../src/midnight/record-tree.js';
import { DIRECTORY, newestAnchored } from '../../../src/midnight/records-held.js';
import type { SealedCompanyRecord } from '../../../src/midnight/sealed-record-wire.js';
import type { DirectoryFiling } from '../../../src/midnight/seat-directory.js';
import { chainAfterARace, chainNowOf, freshViewAfter, heldHere, throughTheView } from './anchored-through-the-view.js';
import type { BoundariesAtTheRaise } from './boundary-at-the-raise.js';
import type { ViewHeld } from './company-view.js';
import { inParts } from './company-view-batch.js';
import type { AnchorsOnChain, VouchedRunOnTheWire } from './governed-call-builder.js';
import { handedOver, type HandOver, refusedBeforeSending, saysNothingWasSent } from './hand-over.js';
import type { VouchedRunHere } from './payroll-rounds-here.js';
import type { SignerMaterial } from './private-state.js';
import { enteredOnThisPage, letGoOfEntered, type ManifestService, type TreeService } from './record-entered-here.js';
import { AnchorNotMade, headOn, keptAfter, type ReadHere } from './records-as-anchored.js';
import { type CheckedHeadsStore, type HeadersKeptStore, keptWith } from './tree-kept-here.js';
import type { DirectoryBelieved } from './vault-page-doors.js';
import type { AccountCallChainOnTheWire, VaultBuilderClient } from './vault-worker-client.js';

/** What anchoring the company's records asks of this device. */
export interface AnchorDoors {
  readonly accountId: string;
  /** This seat's material: its filing key signs the batch, and its signer's three prove the call. */
  readonly material: SignerMaterial;
  /** The company's manifest: entries entered, and the newest version entered of a record. */
  readonly manifest: ManifestService;
  /** The company's record tree as the service serves it: headers, proofs, the entries not yet anchored. */
  readonly tree: TreeService;
  /** Where this device keeps the heads it checked; absent, nothing is kept and every read checks from the company's first header. */
  readonly checked?: CheckedHeadsStore;
  /** Where this device keeps the headers it signed and the last it checked, to file again; absent, none is kept. */
  readonly headers?: HeadersKeptStore;
  /**
   * The runs that may vouch for a head, for a device new to the company: opened from the served proposals (`vouchedRunsHere`)
   * with the identity each raised (`vouchedRunIdentityOf`). Absent, a company held by more than one key checks from its first header.
   */
  readonly vouching?: {
    readonly runs: (chainIds: readonly string[]) => Promise<readonly VouchedRunHere[]>;
    readonly identity: (run: VouchedRunOnTheWire) => Promise<string | null>;
  };
  /** The company's directory as this device believes it, read afresh. */
  readonly directory: () => Promise<DirectoryBelieved>;
  /**
   * The seats an approved removal is about and the boundary each keeps (`leavingBoundariesHere`): nothing such a seat filed past
   * its boundary is anchored or believed. Absent, no removal is known and only an anchored retirement stops a seat's filings.
   */
  readonly leaving?: () => Promise<BoundariesAtTheRaise>;
  /** Every filing of the company's directory, as the service serves them. */
  readonly directoryFilings: () => Promise<readonly DirectoryFiling[]>;
  /** Files a change to the company's directory at the version it names; absent, this device files none. */
  readonly fileDirectory?: (filing: DirectoryFiling) => Promise<void>;
  /**
   * Every head the account's history shows, oldest first, with who holds it now, read at the person's own indexer
   * (`VaultBuilderClient.anchorsOnChain`), never from the service; none is the empty head.
   */
  readonly onChain: () => Promise<AnchorsOnChain>;
  readonly service: {
    /**
     * The account's state and ledger parameters at one block, as the service read them: what an anchor call is built on, not
     * believed; a state holding another head than this device read is refused by the account's circuit before any proof.
     */
    callState(accountId: string): Promise<AccountCallChainOnTheWire & { readonly account: string }>;
    /** A call this device proved, sent. */
    sendProven(accountId: string, tx: string): Promise<unknown>;
    /** The company's proposals, as the service keeps them. */
    sealedProposals(accountId: string): Promise<readonly SealedProposal[]>;
    /** The first version of the company's state and of its roster, as the service keeps them; null for one it keeps none of. */
    foundingRecords(
      accountId: string
    ): Promise<{ readonly state: SealedCompanyRecord | null; readonly roster: SealedCompanyRecord | null }>;
  };
  readonly builder: Pick<VaultBuilderClient, 'anchorHeads' | 'anchor' | 'anchorTag'>;
  /** Where the proven anchor goes: through the service (the default), or straight to the chain from the person's wallet. */
  readonly handOver?: HandOver;
  /**
   * Which seat each tag is, from the openings in the directory this device believes (`tagSeatsHere`): a header naming one seat's
   * key and another's tag is false. Absent, no tag is mapped.
   */
  readonly tagSeats?: (here: DirectoryBelieved) => Promise<ReadonlyMap<string, string>>;
  readonly now?: () => Date;
  /**
   * How often the account's history is read again while a send has not answered, and how this device waits between reads;
   * absent, every `ANCHOR_SEND_WATCH_MS` on the page's own clock.
   */
  readonly watch?: { readonly everyMs: number; readonly sleep: (ms: number) => Promise<void> };
  /**
   * The step's one read of the company: every door above that reads or writes it is the current view's (`throughTheView`),
   * every write probed first; an attempt after a race reads from a fresh view.
   */
  readonly view: ViewHeld<unknown>;
}

/** How often, while an anchor's send has not answered, the account's history is read again for where its head went. */
const ANCHOR_SEND_WATCH_MS = 5_000;

/**
 * Where a sent anchor went, read from the account's history while its send has not answered: `landed` at this batch's head,
 * `superseded` at any head but the one the call names, never resolved while the head is unmoved; `settled` stops the reads.
 */
export const whereTheSendWent = (
  doors: Pick<AnchorDoors, 'onChain' | 'watch'>,
  from: string,
  to: string,
  settled: { done: boolean }
): Promise<'landed' | 'superseded'> => {
  const everyMs = doors.watch?.everyMs ?? ANCHOR_SEND_WATCH_MS;
  const sleep =
    doors.watch?.sleep ??
    ((ms: number) =>
      new Promise<void>((r) => {
        setTimeout(r, ms);
      }));
  return (async () => {
    for (;;) {
      await sleep(everyMs);
      if (settled.done) return new Promise<never>(() => undefined);
      const head = headOn((await doors.onChain()).landed);
      if (head === to.toLowerCase()) return 'landed';
      if (head !== from.toLowerCase()) return 'superseded';
    }
  })();
};

/**
 * The account's history, read in the page's vault worker at the indexer the person's own wallet named (`indexer`) and
 * nowhere else; refused, saying what resolves it, when the wallet named none.
 */
export const anchorsOnChainAt = async (
  builder: Pick<VaultBuilderClient, 'anchorsOnChain'>,
  account: string,
  indexer: { readonly indexerUri: string; readonly indexerWsUri: string } | null
): Promise<AnchorsOnChain> => {
  if (indexer === null) {
    throw new Error(
      "your wallet did not name the indexer it reads the chain through, so the company's anchor on chain was not read. " +
        'Open your wallet, check its network, and reload the page'
    );
  }
  return builder.anchorsOnChain({ account, indexer });
};

/** What anchoring did: how many entries its header holds, and the head the chain holds after it. */
export interface Anchored {
  readonly anchored: number;
  readonly head: Hex;
  /** This device's own filings superseded by a later version before the anchor held them: said, never entered again. */
  readonly superseded?: readonly string[];
}

export { AnchorNotMade, headOn, keptAfter, type ReadHere, seatAsAnchoredHere } from './records-as-anchored.js';

/** How many times this device reads the head again after another device anchored first, before it says so. */
const ANCHOR_ATTEMPTS = 3;

/** Every directory version the manifest does not name yet, entered by this seat as their witness. */
async function directoryWitnessed(doors: AnchorDoors): Promise<void> {
  const [filings, [named]] = await Promise.all([
    doors.directoryFilings(),
    doors.manifest.newest(doors.accountId, [DIRECTORY])
  ]);
  const owed = filings
    .filter((f) => f.version > (named ?? 0))
    .sort((a, b) => a.version - b.version)
    .map((f) => signManifestEntry(doors.accountId, directoryEntry(f), doors.material.signingSecret as Hex));
  for (let i = 0; i < owed.length; i += ENTRIES_AT_ONCE)
    await doors.manifest.enter(doors.accountId, owed.slice(i, i + ENTRIES_AT_ONCE));
}

/**
 * Every proposal this seat wrote down that the manifest does not name, entered by this seat, its filer: only one whose filing
 * this seat's own signature covers, so nothing the service made up under this seat's key is entered.
 */
async function ownProposalsEntered(doors: AnchorDoors): Promise<void> {
  const secret = doors.material.signingSecret as Hex;
  const mine = signingPublicKeyOf(secret);
  const proposals = (await doors.service.sealedProposals(doors.accountId))
    .filter((p) => p.accountId === doors.accountId && p.filedBy?.publicKey.toLowerCase() === mine)
    .filter((p) => proposalFilingRefusal(doors.accountId, p) === null);
  const owed: ManifestEntry[] = [];
  for (let i = 0; i < proposals.length; i += ENTRIES_AT_ONCE * 4) {
    const some = proposals.slice(i, i + ENTRIES_AT_ONCE * 4);
    const versions = await doors.manifest.newest(
      doors.accountId,
      some.map((p) => ({ store: 'proposal' as const, kind: 'proposal', id: p.id }))
    );
    some.forEach((p, j) => {
      if ((versions[j] ?? 0) === 0)
        owed.push(signManifestEntry(doors.accountId, proposalEntry(doors.accountId, p), secret));
    });
  }
  for (let i = 0; i < owed.length; i += ENTRIES_AT_ONCE)
    await doors.manifest.enter(doors.accountId, owed.slice(i, i + ENTRIES_AT_ONCE));
}

/**
 * The records this seat founded the company with (first state and roster, each signed by it as founder), offered by version
 * each time: the first anchor must hold them and an entered one answers as entered. Any other seat enters nothing here.
 */
async function foundingRecordsEntered(doors: AnchorDoors): Promise<void> {
  const company = doors.accountId;
  const secret = doors.material.signingSecret as Hex;
  const mine = signingPublicKeyOf(secret);
  const founding = await doors.service.foundingRecords(company);
  const owed = [
    founding.state !== null && foundingStateRefusal(founding.state, company, mine) === null ? founding.state : null,
    founding.roster !== null && foundingRosterRefusal(founding.roster, company, mine) === null ? founding.roster : null
  ]
    .filter((r): r is SealedCompanyRecord => r !== null)
    .map((r) => signManifestEntry(company, companyRecordEntry(r), secret));
  if (owed.length > 0) await doors.manifest.enter(company, owed);
}

/**
 * Why this device does not make the company's first anchor from these records: it must hold the founding state and roster,
 * each entered by the seat anchoring it. Null when they hold both, or when something is anchored already.
 */
const firstAnchorRefusal = (
  doors: AnchorDoors,
  head: Hex,
  records: readonly {
    readonly store: string;
    readonly kind: string;
    readonly id: string;
    readonly version: number;
    readonly filer: string;
  }[]
): string | null => {
  if (head !== EMPTY_HEAD) return null;
  const mine = signingPublicKeyOf(doors.material.signingSecret as Hex);
  const held = (kind: 'state' | 'roster', id: string) =>
    records.some(
      (e) =>
        e.store === 'company' && e.kind === kind && e.id === id && e.version === 1 && e.filer.toLowerCase() === mine
    );
  if (held('state', stateRecordId(FOUNDING_KEY_EPOCH)) && held('roster', ROSTER_ID)) return null;
  return (
    "the company's first anchor holds the records it was founded with - its first state and its first roster - entered by " +
    "its founding signer's device, and this device did not enter them. Nothing was sent. The company's founding signer's " +
    'next action in their wallet anchors them'
  );
};

/**
 * The entries a batch is cut from, with the directory and the founding state and roster this seat entered put first while
 * nothing is anchored: the first anchor must hold them, and its header names the directory version it is read from.
 */
const foundingFirstWhileNothingIsAnchored = (
  doors: AnchorDoors,
  head: Hex,
  entries: readonly ManifestEntry[]
): readonly ManifestEntry[] => {
  if (head !== EMPTY_HEAD) return entries;
  const mine = signingPublicKeyOf(doors.material.signingSecret as Hex);
  const founding = (e: ManifestEntry) =>
    e.store === 'company' &&
    e.version === 1 &&
    e.filedBy.publicKey.toLowerCase() === mine &&
    ((e.kind === 'state' && e.id === stateRecordId(FOUNDING_KEY_EPOCH)) || (e.kind === 'roster' && e.id === ROSTER_ID));
  const first = (e: ManifestEntry) => e.store === 'directory' || founding(e);
  return [...entries.filter(first), ...entries.filter((e) => !first(e))];
};

/**
 * Puts each record's versions in ascending order, in the places its entries already hold, so a batch never takes a later
 * version of a record before an earlier one entered after it (a founding record entered late).
 */
const eachRecordInVersionOrder = (entries: readonly ManifestEntry[]): ManifestEntry[] => {
  const byRecord = new Map<string, ManifestEntry[]>();
  for (const e of entries) byRecord.set(recordKeyOf(e), [...(byRecord.get(recordKeyOf(e)) ?? []), e]);
  for (const versions of byRecord.values()) versions.sort((a, b) => a.version - b.version);
  const taken = new Map<string, number>();
  return entries.map((e) => {
    const key = recordKeyOf(e);
    const i = taken.get(key) ?? 0;
    taken.set(key, i + 1);
    return byRecord.get(key)![i]!;
  });
};

/**
 * Every entry this page signed that the served manifest does not name, entered again; one superseded by a newer version is
 * let go of and returned. Whether the rest is given is asked of the header's own read (`ownFilingsLeftOut`), by `READ_AT_ONCE`.
 */
async function ownFilingsEntered(doors: AnchorDoors): Promise<string[]> {
  const company = doors.accountId;
  const mine = signingPublicKeyOf(doors.material.signingSecret as Hex);
  const own = enteredOnThisPage(company).filter((e) => e.filedBy.publicKey.toLowerCase() === mine);
  if (own.length === 0) return [];
  const names = [...new Map(own.map((e) => [recordKeyOf(e), { store: e.store, kind: e.kind, id: e.id }])).values()];
  const versions = await inParts(names, (part) => doors.manifest.newest(company, part));
  const newest = new Map(names.map((r, i) => [recordKeyOf(r), versions[i] ?? 0] as const));
  const superseded = own
    .filter((e) => (newest.get(recordKeyOf(e)) ?? 0) > e.version)
    .map((e) => supersededSaid(e, newest.get(recordKeyOf(e))!));
  letGoOfEntered(company, (e) => (newest.get(recordKeyOf(e)) ?? 0) > e.version);
  const missing = own.filter((e) => (newest.get(recordKeyOf(e)) ?? 0) < e.version);
  if (missing.length === 0) return superseded;
  try {
    for (let i = 0; i < missing.length; i += ENTRIES_AT_ONCE)
      await doors.manifest.enter(company, missing.slice(i, i + ENTRIES_AT_ONCE));
  } catch (e) {
    throw new AnchorNotMade(
      `${missing.length} filing(s) this device made were not in the company's records and could not be entered ` +
        `again (${messageOf(e)}). Reload the page and anchor again`,
      { cause: e }
    );
  }
  return superseded;
}

/**
 * Why this device does not anchor from a read that leaves out a filing of its own seat's not yet anchored: the header made
 * from it would leave that record at its last anchored version. Null when none is.
 */
const ownFilingsLeftOut = (doors: AnchorDoors, read: ReadHere): string | null => {
  const mine = signingPublicKeyOf(doors.material.signingSecret as Hex);
  const still = enteredOnThisPage(doors.accountId).filter(
    (e) =>
      e.filedBy.publicKey.toLowerCase() === mine &&
      !read.pending.has(entryIdOf(e)) &&
      newestAnchored(read.records, e) < e.version
  );
  if (still.length === 0) return null;
  const e = still[0]!;
  return (
    `the service keeps leaving version ${e.version} of ${e.store} record ${e.id}, which this device filed and entered, out of ` +
    `the company's records${still.length > 1 ? `, and ${still.length - 1} more` : ''}, so it would never be anchored. Nothing was ` +
    'sent. Reload the page; if it happens again, the service is withholding it'
  );
};

/** What one attempt came to: what it anchored, nothing to anchor, or raced - another device anchored first or the holders moved. */
type Attempted = Anchored | 'raced';

/**
 * Every filing not yet anchored, anchored from this device a header's worth at a time; nothing to anchor is an answer.
 * Refused, with nothing sent, when it cannot check up to the chain's head or other devices kept moving the head first.
 */
export async function anchorTheRecordsHere(doors: AnchorDoors): Promise<Anchored> {
  for (let attempt = 0; attempt < ANCHOR_ATTEMPTS; attempt += 1) {
    const done = await anchorAttempt(throughTheView(doors), attempt + 1 < ANCHOR_ATTEMPTS);
    if (done !== 'raced') return done;
  }
  throw new AnchorNotMade(
    `other devices anchored the company's records first, or who holds the company's account changed, ${ANCHOR_ATTEMPTS} times running. ` +
      'What was anchored is believed; reload the page to anchor what is left'
  );
}

/** One attempt: what this device owes entered, the records read, and the batch made, kept, filed and sent. `mayRetry` while attempts are left. */
async function anchorAttempt(doors: AnchorDoors, mayRetry: boolean): Promise<Attempted> {
  const company = doors.accountId;
  await directoryWitnessed(doors);
  if ((await doors.onChain()).landed.length === 0) await foundingRecordsEntered(doors);
  await ownProposalsEntered(doors);
  const superseded = await ownFilingsEntered(doors);
  const told = superseded.length === 0 ? {} : { superseded };
  const own = enteredOnThisPage(company).map((e) => ({ store: e.store, kind: e.kind, id: e.id }));
  const read = await heldHere(doors, { everyPending: true, records: own });
  const { records } = read;
  /* What this page entered is let go of once the anchor holds it, and not before. */
  letGoOfEntered(company, (e) => newestAnchored(records, e) >= e.version);
  if (records.stopped !== null) throw new AnchorNotMade(transitionStopSaid(records.stopped));
  const leftOut = ownFilingsLeftOut(doors, read);
  if (leftOut !== null) throw new AnchorNotMade(leftOut);
  if (records.notYetAnchored.length === 0) return { anchored: 0, head: records.head, ...told };
  const first = firstAnchorRefusal(
    doors,
    records.head,
    records.notYetAnchored.map((e) => ({ ...e, filer: e.filedBy.publicKey }))
  );
  if (first !== null) throw refusedBeforeSending(new AnchorNotMade(first));
  /* Who holds the account as this device judges the batch: what the history shows now, which must be what the wallet read. */
  const judged = read.now.now;
  const wallet = new Set(read.here.holders.seats.map((x) => x.toLowerCase()));
  if (
    judged.approvals !== read.here.holders.approvals ||
    read.now.seatsNow.length !== wallet.size ||
    read.now.seatsNow.some((x) => !wallet.has(x.toLowerCase()))
  ) {
    if (mayRetry) {
      freshViewAfter(doors, "who holds the company was read otherwise by the wallet and the account's history");
      return 'raced';
    }
    throw refusedBeforeSending(
      new AnchorNotMade(
        "who holds the company's account, as your wallet read it, is not what the account's history at its " +
          'indexer shows yet. Nothing was sent. Wait for your wallet to catch up, then reload the page and anchor again'
      )
    );
  }
  const made = await batchMadeHere(doors, read, judged);
  if (made === null) return { anchored: 0, head: records.head, ...told };
  return anchorSent(doors, records.head, made.header, made.batch, judged, told);
}

/** **THE BATCH THIS ATTEMPT ANCHORS**: its header made from the read, kept on this device and filed before anything is sent. */
async function batchMadeHere(
  doors: AnchorDoors,
  read: ReadHere,
  judged: BatchHolders
): Promise<{ readonly header: TreeHeader; readonly batch: ReturnType<typeof treeBatchOf> } | null> {
  const company = doors.accountId;
  const secret = doors.material.signingSecret as Hex;
  const { records } = read;
  /* The tag this seat anchors under, as the account's call will work it out: the header names it, and the head binds it. */
  const tag = (await doors.builder.anchorTag({
    account: String(read.here.holders.account),
    material: doors.material
  })) as Hex;
  const made = await treeHeaderHere(
    {
      accountId: company,
      tree: doors.tree,
      signingSecret: secret,
      held: judged,
      tag,
      at: (doors.now ?? (() => new Date()))()
    },
    records.reached,
    foundingFirstWhileNothingIsAnchored(doors, records.head, eachRecordInVersionOrder(records.notYetAnchored)).slice(
      0,
      ENTRIES_AT_ONCE
    )
  );
  if (made === null) return null;
  const { header } = made;
  const firstBatch = firstAnchorRefusal(
    doors,
    records.head,
    header.changes.map((c) => ({ ...c.leaf, filer: c.leaf.filedBy }))
  );
  if (firstBatch !== null) throw refusedBeforeSending(new AnchorNotMade(firstBatch));
  const batch = treeBatchOf(header);
  /* Kept on this device first, with what checking it needs, so a header the service loses is filed again from here. */
  const olderGiven = new Map(made.older.map((l) => [leafHashOf(l), l] as const));
  await doors.headers?.signed(
    company,
    keptWith(
      header,
      (id) => records.notYetAnchored.find((e) => entryIdOf(e) === id),
      (h) => olderGiven.get(h)
    )
  );
  /* Kept before the call is sent, so a header the chain takes is never one no device was given. */
  await doors.tree.fileHeader(company, header);
  return { header, batch };
}

/** **THE ANCHOR CALL PROVEN AND SENT** from the head read, and where the head went: anchored, or raced when the head or the holders moved. */
async function anchorSent(
  doors: AnchorDoors,
  head: Hex,
  header: TreeHeader,
  batch: ReturnType<typeof treeBatchOf>,
  judged: BatchHolders,
  told: Pick<Anchored, 'superseded'>
): Promise<Attempted> {
  const company = doors.accountId;
  const held = { approvals: header.held.approvals, signerRoot: header.held.signerRoot };
  try {
    const chain = await doors.service.callState(company);
    const { tx } = await doors.builder.anchor({
      account: chain.account,
      material: doors.material,
      chain,
      previous: head,
      batch,
      held
    });
    const after = await doors.builder.anchorHeads({ after: [headStepOf(header)] });
    const ours = after.after[0]! as Hex;
    /* The send's answer, or where the head went while it gave none: a call the head moved past is not waited on. */
    const settled = { done: false };
    const went = await Promise.race([
      handedOver(doors.handOver, {
        tx,
        call: { kind: 'account-call', contract: chain.account, circuit: 'anchor' },
        viaService: () => doors.service.sendProven(company, tx),
        after: async () => undefined
      }).then(() => 'answered' as const),
      whereTheSendWent({ ...doors, onChain: chainNowOf(doors) }, head, ours, settled)
    ]).finally(() => {
      settled.done = true;
    });
    if (went === 'superseded')
      throw new Error(
        'the head moved on while this anchor was being sent: another anchor of its head landed, or this one did and another after it'
      );
    const sent = new Set(header.changes.map((c) => c.leaf.entryId));
    letGoOfEntered(company, (e) => sent.has(entryIdOf(e)));
    return { anchored: header.changes.length, head: ours, ...told };
  } catch (e) {
    /*
     * Read again: the head moved, or the account's approvals or signers changed since the batch was judged; the account refused
     * the call unchanged, so read and anchor again. Neither moved: the refusal is something else, and it is said.
     */
    const again = await chainAfterARace(
      doors,
      'the anchor was not sent as it was made, so it is judged again from a fresh read'
    );
    const moved =
      headOn(again.landed) !== head ||
      again.now.approvals !== judged.approvals ||
      again.now.signerRoot !== judged.signerRoot;
    if (!moved) {
      const notMade = new AnchorNotMade(`the anchor was not sent (${messageOf(e)}). Reload the page and anchor again`, {
        cause: e
      });
      throw saysNothingWasSent(e) ? refusedBeforeSending(notMade) : notMade;
    }
    return 'raced';
  }
}

/* ------------------------------------------------------------------ the full check */

/** What the full check asks of this device. */
export interface FullCheckDoors {
  readonly accountId: string;
  readonly tree: TreeService;
  /** The account's history at the indexer the person's own wallet names. */
  readonly onChain: () => Promise<Pick<AnchorsOnChain, 'landed'>>;
  /** The head after each step, by the account's own functions in the page's worker. */
  readonly headsOf: (steps: readonly HeadStep[]) => Promise<readonly Hex[]>;
  /** Which seat the directory as anchored at a version says holds a key, for a filing or for anchoring. */
  readonly seatOf: TransitionInput['seatOf'];
  readonly checked: CheckedHeadsStore;
  readonly pageSize?: number;
}

/** Where a full check's progress is kept beside the heads a device that started from a later head keeps. */
const FULL_CHECK_APART = '#checked-from-the-first';

/**
 * The full check: every header of the company's records from the first, checked here against the one before it up to the
 * chain's head, a page at a time from the last head checked; `not-given` where withheld, `dishonest` naming the key.
 */
export async function fullCheckHere(
  doors: FullCheckDoors
): Promise<{ readonly reached: CheckedHead; readonly stop: TransitionStop | null }> {
  const company = doors.accountId;
  const { landed } = await doors.onChain();
  const kept = await doors.checked.read(company);
  /*
   * A device that started from a later head (`CheckedHeads.from`) keeps that start while this check runs, its progress apart,
   * and holds this check's heads in their place only once it reaches the head on chain whole.
   */
  const own = kept === null || kept.from === undefined;
  const where = own ? company : `${company}${FULL_CHECK_APART}`;
  let progress = own ? kept : await doors.checked.read(where);
  const chainHead = landed.length === 0 ? GENESIS.head : landed[landed.length - 1]!.head.toLowerCase();
  const r = await checkForward({
    company,
    from: progress?.fromZero ?? GENESIS,
    landed: new Set(landed.map((l) => l.head.toLowerCase())),
    chainHead,
    headersAfter: (seq, limit) => doors.tree.headersAfter(company, seq, limit),
    headsOf: doors.headsOf,
    seatOf: doors.seatOf,
    pageSize: doors.pageSize,
    keep: async (c) => {
      progress = keptAfter(progress, c, true);
      await doors.checked.write(where, progress);
    }
  });
  if (!own && r.stop === null && r.reached.head === chainHead && progress !== null)
    await doors.checked.write(company, progress);
  return r;
}

/**
 * The next header of the company's records, made here after `before` for `entries` in filing order: each leaf proven against
 * that head's root and checked; stale versions left out. Null when nothing is left; refused when the proof fails.
 */
export async function treeHeaderHere(
  doors: {
    readonly accountId: string;
    readonly tree: TreeService;
    readonly signingSecret: Hex;
    readonly held: BatchHolders;
    readonly at: Date;
    /** The tag this seat anchors under (`anchorTagOf`): the header names it, and the head the call makes binds it. */
    readonly tag: Hex;
    /** For a recovery: the head the chain holds now and the salt its proposal was raised with; `before` is where it resumes. */
    readonly recovery?: { readonly previous: Hex; readonly salt: Hex };
  },
  before: CheckedHead,
  entries: readonly ManifestEntry[]
): Promise<{
  readonly header: TreeHeader;
  readonly leftOut: readonly ManifestEntry[];
  readonly older: readonly TreeLeaf[];
} | null> {
  const records = [...new Map(entries.map((e) => [treeKeyOf(e), { store: e.store, kind: e.kind, id: e.id }])).values()];
  const given = await doors.tree.proofs(doors.accountId, { root: before.root, records, kinds: [] });
  if (given === null) {
    throw refusedBeforeSending(
      new AnchorNotMade(
        'the service keeps no header that makes the root this device checked last. Nothing was sent. Reload the page; ' +
          "if it happens again, the service is withholding the company's records"
      )
    );
  }
  const leaves = records.map((r, i) => ({ name: r, leaf: given.records[i] ?? null }));
  const why = provenRefusal(before.root, { records: leaves }, given.proof);
  if (why !== null)
    throw refusedBeforeSending(
      new AnchorNotMade(
        `${why}. Nothing was sent. Reload the page; if it happens again, the service is changing the company's records`
      )
    );
  const older = new Map(given.older.map((l) => [leafHashOf(l), l] as const));
  const made = nextTreeHeader(
    {
      company: doors.accountId,
      before,
      entries,
      current: new Map(leaves.map((l) => [treeKeyOf(l.name), l.leaf])),
      proof: given.proof,
      priorChain: (h) => older.get(h),
      held: doors.held,
      at: doors.at.toISOString(),
      tag: doors.tag,
      ...(doors.recovery === undefined ? {} : { recovery: doors.recovery })
    },
    doors.signingSecret
  );
  return made === null ? null : { ...made, older: [...older.values()] };
}
