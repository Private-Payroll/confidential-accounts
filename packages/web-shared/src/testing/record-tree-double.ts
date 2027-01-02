/** A company's record tree for a test, built as devices build it, and what one device read holds of it:
 * what a device would be served, which a test can withhold, change or race. */
import { CompactTypeBytes, CompactTypeMerkleTreeDigest, StateBoundedMerkleTree } from '@midnight-ntwrk/compact-runtime';
import { seatBarOf } from 'midnight-identity/profile/records-key';
import { pureCircuits } from 'vaults-contracts/account';
import { type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { isManifestEntry } from 'vaults-core/core/filings-checked.js';
import type { SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import type { RemovalOnChain } from 'vaults-core/midnight/account-rounds-read.js';
import {
  type BatchHolders,
  companyRecordEntry,
  directoryEntry,
  EMPTY_HEAD,
  entryIdOf,
  type ManifestEntry,
  type ManifestEntryBody,
  proposalEntry,
  runEntry,
  signManifestEntry
} from 'vaults-core/midnight/record-manifest.js';
import {
  checkedAfter,
  type CheckedHead,
  GENESIS,
  headersPageOf,
  type HeadStep,
  headStepOf,
  type KeptTree,
  type KindAsked,
  leafHashOf,
  nextTreeHeader,
  pendingAt,
  type ProofsAsk,
  proofsOf,
  SparseTree,
  type TreeHeader,
  treeHeaderFilingRefusal,
  TreeKept,
  treeKeyOf,
  type TreeLeaf
} from 'vaults-core/midnight/record-tree.js';
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';
import {
  COMPANY_RECORD_KINDS,
  type SealedCompanyRecord,
  WIRE_RECORDS
} from 'vaults-core/midnight/sealed-record-wire.js';
import type { AccountHeld, CommitteeKey, DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import {
  type AccountDeployed,
  anchorHeadsAfter,
  type AnchorLanded,
  type AnchorsOnChain,
  anchorTagIn,
  type GovernedCallDeps,
  type HeadStepAsked,
  type RoundOnChain,
  seatOpeningsIn,
  type SignerMaterial,
  signerRootOf,
  type VouchingRun
} from 'vaults-web-shared/governed-call-builder.js';
import type { Filed, RecordsEntered, TreeService } from 'vaults-web-shared/record-entered-here.js';
import { heldFor, recordsHeldHere } from 'vaults-web-shared/records-held-here.js';
import { serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import type { CheckedHeads, CheckedHeadsStore } from 'vaults-web-shared/tree-kept-here.js';
import type { DirectoryBelieved, DirectoryHereDeps, RecordsHeldHere } from 'vaults-web-shared/vault-page-doors.js';

import { enteringInto } from './records-entered.js';

/** The account's own functions and signer tree, as a test's worker holds them. */
const accountHere: Pick<GovernedCallDeps, 'accountPure' | 'accountTree'> = {
  accountPure: pureCircuits,
  accountTree: { StateBoundedMerkleTree, CompactTypeBytes, CompactTypeMerkleTreeDigest }
};

/** The head one step makes, by the worker's own `anchorHeadsAfter`. */
export const headAfterStep = (step: HeadStepAsked): Hex =>
  anchorHeadsAfter(accountHere, { after: [step] }).after[0]! as Hex;

/** The head the account moves to from `previous` with `batch` judged against `held` by the seat whose tag is `tag`, by the worker's own `anchorHeadsAfter`. */
export const headAfter = (previous: string, batch: string, held: BatchHolders, tag: string): Hex =>
  headAfterStep({ previous, batch, held, tag });

/** The account a test's own headers are anchored in, where a test names none: what each seat's tag is worked out over. */
export const ACCOUNT_IN_A_TEST: Hex = 'ac'.repeat(32);
/** **A STAND-IN, NAMED**: the blinding a test's seat known only by its signing secret anchors with. */
const BLINDING_IN_A_TEST: Hex = '0b'.repeat(32);

/** The tag a test's seat anchors under in `account`, by the worker's own `anchorTagIn` over its signing secret and blinding. */
export const tagInATest = (
  signingSecret: Hex,
  account: Hex = ACCOUNT_IN_A_TEST,
  blinding: Hex = BLINDING_IN_A_TEST
): Hex => anchorTagIn(accountHere, account, { signingSecret, blinding }) as Hex;

/** Who held a test company's account as a batch's header names them: its seats in the order the test lists them, and their signer root. */
export const holdersOf = (h: Pick<AccountHeld, 'approvals' | 'seats'>): BatchHolders => {
  const signers = h.seats.map((x) => x.toLowerCase() as Hex);
  return { approvals: h.approvals, signerRoot: signerRootOf(accountHere, signers) as Hex, signers };
};

/** The approvals a change of who is seated needs on a test's chain; refused where the test names none, never read as no bar. */
export const barOnATestChain = (held: { readonly seatBar?: number }): number => {
  const bar = held.seatBar;
  if (bar === undefined || !Number.isSafeInteger(bar) || bar < 1) {
    throw new Error("the test's chain names no seat bar: a test says what its chain holds");
  }
  return bar;
};

/** One filing, as the entry naming it and the signing secret of the seat that filed it. */
export interface FiledBy {
  readonly entry: ManifestEntryBody;
  readonly signingSecret: Hex;
}

/** What a test company was founded with on its chain: its founding seat, and the records and directory versions its first header anchors. */
export interface FoundedWith {
  readonly seat: string;
  readonly signingSecret: Hex;
  readonly records: readonly SealedCompanyRecord[];
  readonly directory?: readonly DirectoryFiling[];
  /** The founding seat's committee key alone: the account is deployed held by it (`deployedOnTheDevice`). */
  readonly committee?: readonly CommitteeKey[];
  /** The key that signed the entries of `records`, when another seat's than the founding one: what no device believes as founding. */
  readonly enteredBy?: Hex;
  /** Company records the same seat anchored in a second batch, after the first: never records the company was founded with. */
  readonly thenAnchored?: readonly SealedCompanyRecord[];
  /** The leaves the founding header names in place of the founding seat's, over the same root: leaves that do not make it. */
  readonly leaves?: readonly string[];
  /** How the account was deployed, when not on the founding signer's device (`deployedOnTheDevice`): what founds nothing. */
  readonly deployed?: AccountDeployed | null;
  /** Who holds the account now, as the wallet's read of the chain shows it; absent, the founding seat alone at one approval. */
  readonly account?: AccountHeld;
}

/** What a test anchored after its founding: each batch of the filings up to `upTo`, and each removal raised over a batch's head. */
interface AnchoredAfter {
  readonly batches: readonly { readonly upTo: number; readonly signingSecret: Hex }[];
  readonly removals: readonly { readonly seat: string; readonly afterBatch: number; readonly seatBar: number }[];
}

/** Every kind a company's records hold: what a test's records are proven for when a read names none of its own. */
const EVERY_KIND: readonly KindAsked[] = [
  ...COMPANY_RECORD_KINDS.map((kind) => ({ store: 'company' as const, kind })),
  ...WIRE_RECORDS.map((kind) => ({ store: 'vault' as const, kind })),
  { store: 'run', kind: 'run' },
  { store: 'proposal', kind: 'proposal' },
  { store: 'directory', kind: 'directory' }
];

/** **A COMPANY'S RECORD TREE AS DEVICES BUILD IT**, for a test: each header made from the leaves before it and proven against them. */
const aTreeBuilt = (company: string) => {
  const tree = new SparseTree();
  const current = new Map<Hex, TreeLeaf>();
  const byHash = new Map<Hex, TreeLeaf>();
  const headers: TreeHeader[] = [];
  const entries: ManifestEntry[] = [];
  /** The head the chain moved to after each header, in order. */
  const heads: Hex[] = [];
  let at: CheckedHead = GENESIS;
  return {
    current,
    byHash,
    headers,
    entries,
    heads,
    get at(): CheckedHead {
      return at;
    },
    /** Anchors `es`, signed by `secret`, judged against `held`: the header an honest anchoring device makes. */
    anchor: (es: readonly ManifestEntry[], secret: Hex, held: BatchHolders, when: string): void => {
      const keys = [...new Set(es.map(treeKeyOf))];
      const made = nextTreeHeader(
        {
          company,
          before: at,
          entries: es,
          current: new Map(keys.map((k) => [k, current.get(k) ?? null])),
          proof: tree.proofFor({ keys }),
          priorChain: (h) => byHash.get(h),
          held,
          at: when,
          tag: tagInATest(secret)
        },
        secret
      );
      if (made === null) return;
      for (const c of made.header.changes) {
        current.set(treeKeyOf(c.leaf), c.leaf);
        tree.set(treeKeyOf(c.leaf), leafHashOf(c.leaf));
        byHash.set(leafHashOf(c.leaf), c.leaf);
      }
      entries.push(...es);
      headers.push(made.header);
      at = checkedAfter(made.header, headAfterStep(headStepOf(made.header)));
      heads.push(at.head);
    }
  };
};

/** A test company's tree: its first header, and the second its founding seat anchored after it; empty when not founded. */
const foundedTree = (company: string, f?: FoundedWith) => {
  const built = aTreeBuilt(company);
  if (f === undefined) return built;
  const held = holdersOf({ approvals: 1, seats: [f.seat] });
  built.anchor(
    [
      ...(f.directory ?? []).map((d) => signManifestEntry(company, directoryEntry(d), f.signingSecret)),
      ...f.records.map((r) => signManifestEntry(company, companyRecordEntry(r), f.enteredBy ?? f.signingSecret))
    ],
    f.signingSecret,
    f.leaves === undefined ? held : { ...held, signers: f.leaves.map((l) => l.toLowerCase() as Hex) },
    '2026-10-01T00:00:00.000Z'
  );
  if ((f.thenAnchored ?? []).length > 0) {
    built.anchor(
      f.thenAnchored!.map((r) => signManifestEntry(company, companyRecordEntry(r), f.signingSecret)),
      f.signingSecret,
      held,
      '2026-10-02T00:00:00.000Z'
    );
  }
  return built;
};

/** The company's first header as its founding seat anchored it: its entries, the header, and the head it left. */
export const firstBatchOf = (
  company: string,
  f: FoundedWith
): { readonly entries: readonly ManifestEntry[]; readonly header: TreeHeader; readonly head: Hex } => {
  const built = foundedTree(company, { ...f, thenAnchored: [] });
  return { entries: built.entries, header: built.headers[0]!, head: built.at.head };
};

/* The directory a read is judged by where a test hands none: nobody's, for a read with no filing and no founded company.
   A read with either is refused, so a test hands the directory its own reader built. */
const directoryOfNobody = (
  company: string,
  founded: FoundedWith | undefined,
  filed: readonly FiledBy[]
): DirectoryBelieved => {
  if (founded !== undefined || filed.length > 0) {
    throw new Error(
      'a read of filings, or of a founded company, hands its directory: the double judges them by no directory of its own'
    );
  }
  const dir = { company, version: 0, seats: [] };
  /* Nobody is seated, so the stand-in names no founding seat and no committee. */
  const holders: DirectoryBelieved['holders'] = {
    seats: [],
    committee: [],
    threshold: 1,
    founding: '',
    foundingCommittee: [],
    approvals: 1,
    vaultThresholds: [],
    policyBar: null,
    seatBar: seatBarOf(1, null),
    adoptedVaults: [],
    account: accountAddressFrom(ACCOUNT_IN_A_TEST)
  };
  return {
    dir,
    holders,
    another: new Set(),
    leafOf: () => null,
    retiredOnChain: () => null,
    at: (version) => (version === 0 ? { dir, digests: [] } : null)
  };
};

/* A stand-in: a directory a test wrote out by hand cannot say what it held earlier, so it is read as itself at every version
   up to its own, with the founding directory digests; one whose `at` answers is left as it is. */
const handMade = (reader: DirectoryBelieved, digests: readonly Hex[]): DirectoryBelieved => {
  if (typeof reader.at === 'function' && reader.at(0) !== null) return reader;
  const last = Math.max(reader.dir.version, digests.length);
  return {
    ...reader,
    at: (version) => (version < 0 || version > last ? null : { dir: reader.dir, digests: digests.slice(0, version) })
  };
};

/** An account deployed on its founding signer's device: their seat and committee key alone, a threshold of one, no update and no second step. */
export const deployedOnTheDevice = (seat: string, committee: readonly CommitteeKey[]): AccountDeployed => ({
  seats: [seat.toLowerCase()],
  committee: committee.map((k) => ({ tag: k.tag, value: k.value.toLowerCase() })),
  threshold: 1,
  updates: 0,
  ranALaterStep: false
});

/** How a test's `founded` company's account was deployed: on its founding signer's device, unless the test says otherwise. */
const deployedAs = (founded: FoundedWith): AccountDeployed | null =>
  founded.deployed !== undefined ? founded.deployed : deployedOnTheDevice(founded.seat, founded.committee ?? []);

/** The account's own anchor functions as a test's worker answers them: each batch's head and its holders' seats, and no call built. */
export const anchorFunctions = {
  anchorHeads: async ({ after, holders }: { after: readonly HeadStepAsked[]; holders?: readonly BatchHolders[] }) =>
    anchorHeadsAfter(accountHere, { after, holders: holders ?? [] }),
  anchorTag: async ({
    account,
    material
  }: {
    account: string;
    material: Pick<SignerMaterial, 'signingSecret' | 'blinding'>;
  }) => anchorTagIn(accountHere, account, material),
  seatOpenings: async (input: Parameters<typeof seatOpeningsIn>[1]) => seatOpeningsIn(accountHere, input),
  anchor: async (): Promise<{ tx: string }> => {
    throw new Error('a read anchors nothing');
  }
};

/* What one read holds of a test company's records for what it `asked`, by the device's own read over the test's chain and a service
   listing every filing named as waiting; each filing is judged by `reader`'s directory, and only `checked` keeps anything. */
const heldAsAsked = async (
  company: string,
  filed: readonly FiledBy[],
  founded: FoundedWith | undefined,
  asked: RecordsAsked | 'every',
  reader?: DirectoryBelieved,
  checked?: CheckedHeadsStore,
  /** What a lying service lists as not yet anchored, given what an honest one would and every entry it holds: the read must still drop what is not waiting. */
  lists?: (honest: readonly ManifestEntry[], everyEntry: readonly ManifestEntry[]) => readonly ManifestEntry[],
  after: AnchoredAfter = { batches: [], removals: [] }
): Promise<RecordsHeldHere> => {
  const built = foundedTree(company, founded);
  /* **A STAND-IN, NAMED**: who holds the account now is the founding seat alone at one approval, unless the test names others (`account`). */
  const now = holdersOf(founded?.account ?? { approvals: 1, seats: founded === undefined ? [] : [founded.seat] });
  const signed = (fs: readonly FiledBy[]) => fs.map((f) => signManifestEntry(company, f.entry, f.signingSecret));
  const headAfterBatch: Hex[] = [];
  let from = 0;
  for (const b of after.batches) {
    built.anchor(signed(filed.slice(from, b.upTo)), b.signingSecret, now, '2026-10-03T00:00:00.000Z');
    headAfterBatch.push(built.at.head);
    from = b.upTo;
  }
  const kept = new TreeKept(built.headers);
  const entered = new Map<Hex, ManifestEntry>(built.entries.map((e) => [entryIdOf(e), e]));
  const waiting = signed(filed.slice(from));
  const tree: TreeService = {
    headersAfter: async (_, seq, limit) => headersPageOf(kept, (id) => entered.get(id), seq, limit),
    fileHeader: async () => {
      throw new Error('a read files no header');
    },
    proofs: async (_, ask) => proofsOf(kept, ask),
    pending: async (_, root) => {
      const every = [...built.entries, ...waiting];
      const honest = pendingAt(kept, every, root);
      return honest === null || lists === undefined ? honest : [...lists(honest, every)];
    }
  };
  const removals: Record<string, RemovalOnChain[]> = {};
  for (const r of after.removals) {
    const head = headAfterBatch[r.afterBatch - 1] ?? built.heads.at(-1) ?? EMPTY_HEAD;
    (removals[r.seat.toLowerCase()] ??= []).push({ proposal: '0e'.repeat(32), head, seatBar: r.seatBar });
  }
  const onChain = async (): Promise<AnchorsOnChain> => ({
    /* Each founding header landed while the founding seat alone held the account, with no policy bar stored. */
    landed: built.headers.map((h, i) => ({
      head: built.heads[i]!,
      seatBar: seatBarOf(h.held.approvals, null),
      tag: h.tag,
      height: i + 1,
      at: Date.parse(h.at)
    })),
    now,
    seatsNow: now.signers.filter((x) => removals[x] === undefined),
    deployed: founded === undefined ? null : deployedAs(founded),
    vouching: [],
    removals,
    /* The last of them landed with the newest batch at the latest. */
    lastRemoval: after.removals.length === 0 ? null : Date.parse(built.headers.at(-1)?.at ?? new Date(0).toISOString())
  });
  const directory =
    reader === undefined
      ? directoryOfNobody(company, founded, filed)
      : handMade(
          reader,
          (founded?.directory ?? []).map((d) => directoryEntry(d).digest as Hex)
        );
  const read = await recordsHeldHere(
    {
      accountId: company,
      tree,
      onChain,
      builder: anchorFunctions,
      directory: async () => directory,
      ...(checked === undefined ? {} : { checked })
    },
    asked === 'every' ? { kinds: EVERY_KIND, founding: true } : asked
  );
  return read.records;
};

/** Every filing the test names, entered by its own filer and waiting for the next anchor, every kind proven, after a founded company's first header. */
export const heldEntering = (
  company: string,
  filed: readonly FiledBy[] = [],
  founded?: FoundedWith,
  reader?: DirectoryBelieved,
  lists?: Parameters<typeof heldAsAsked>[6]
): Promise<RecordsHeldHere> => heldAsAsked(company, filed, founded, 'every', reader, undefined, lists);

/** For a directory's reads: what each read holds of the records `heldEntering` builds, for what that read asked, worked out again at each read. */
export const anchoredEntering =
  (
    company: string,
    filed: () => readonly FiledBy[] = () => [],
    founded?: FoundedWith,
    after?: AnchoredAfter
  ): DirectoryHereDeps['anchored'] =>
  async (directory, asked) =>
    heldAsAsked(company, filed(), founded, asked ?? {}, directory, undefined, undefined, after);

/** One company's records as a test keeps them: each filing entered by its own filer (`enteredBy`), nothing anchored but a founded company's first header. */
export const aCompanysRecords = (company: string, founded?: FoundedWith) => {
  const filed: FiledBy[] = [];
  const enteredBy = (signingSecret: Hex): RecordsEntered & { readonly filed: Filed[][] } => {
    const mine: Filed[][] = [];
    const enter = async (batch: readonly Filed[]): Promise<void> => {
      mine.push([...batch]);
      for (const f of batch) {
        const entry =
          'run' in f
            ? runEntry(
                company,
                f.run,
                filed.filter((x) => x.entry.store === 'run' && x.entry.id === f.run.id).length + 1
              )
            : f;
        filed.push({ entry, signingSecret });
      }
    };
    return { filed: mine, ...enteringInto(enter, { accountId: company, signingSecret }) };
  };
  const after = {
    batches: [] as AnchoredAfter['batches'][number][],
    removals: [] as AnchoredAfter['removals'][number][]
  };
  return {
    filed,
    enteredBy,
    /** Anchors every filing not anchored yet in a batch of its own, sent by the seat holding `signingSecret`. */
    anchorTheFiled: (signingSecret: Hex) => after.batches.push({ upTo: filed.length, signingSecret }),
    /** `seat`'s removal, carried, raised over the head the last batch left at a seat bar of `seatBar`. */
    removalRaisedNow: (seat: string, seatBar: number) =>
      after.removals.push({ seat, afterBatch: after.batches.length, seatBar }),
    anchored: anchoredEntering(company, () => filed, founded, after)
  };
};

/** The entries of every run and proposal served whose filer's secret is among `secrets`, each entered by that filer. */
const servedFiledBy = (
  company: string,
  served: { readonly runs?: readonly SealedRun[]; readonly proposals?: readonly SealedProposal[] },
  secrets: readonly Hex[]
): FiledBy[] => {
  const secretOf = new Map(secrets.map((s) => [signingPublicKeyOf(s), s] as const));
  const filed: FiledBy[] = [];
  for (const run of served.runs ?? []) {
    const s = run.filedBy === undefined ? undefined : secretOf.get(run.filedBy.publicKey.toLowerCase() as Hex);
    if (s !== undefined) filed.push({ entry: runEntry(company, run, 1), signingSecret: s });
  }
  for (const p of served.proposals ?? []) {
    const s = p.filedBy === undefined ? undefined : secretOf.get(p.filedBy.publicKey.toLowerCase() as Hex);
    if (s !== undefined) filed.push({ entry: proposalEntry(company, p), signingSecret: s });
  }
  return filed;
};

/** Every run and proposal a test serves, entered by its own filer and none anchored; one filed under a key not in `secrets` is left out. */
export const heldServing = (
  company: string,
  served: { readonly runs?: readonly SealedRun[]; readonly proposals?: readonly SealedProposal[] },
  secrets: readonly Hex[],
  founded?: FoundedWith,
  reader?: DirectoryBelieved
): Promise<RecordsHeldHere> => heldEntering(company, servedFiledBy(company, served, secrets), founded, reader);

/** A company's records as a device reads a run from them, every run and proposal entered by its filer, worked out again at each read. */
export const everyRunAndProposalEntered = (
  records: CompanyRecordsHere,
  company: string,
  secrets: readonly Hex[],
  founded?: FoundedWith
): CompanyRecordsHere => ({
  ...records,
  directory: async (asked) => {
    const read = await records.directory(asked);
    return {
      ...read,
      records: await heldAsAsked(
        company,
        servedFiledBy(company, { runs: await records.runs(), proposals: (await records.proposals?.()) ?? [] }, secrets),
        founded,
        asked ?? {},
        read
      )
    };
  }
});

/** The account's history as a wallet's indexer shows it: the heads that landed, and who holds the account now. */
export const onChainOf = (
  landed: readonly AnchorLanded[],
  held: Pick<AccountHeld, 'approvals' | 'seats'>,
  deployed: AccountDeployed | null = null,
  vouching: readonly VouchingRun[] = [],
  removals: AnchorsOnChain['removals'] = {},
  lastRemoval: number | null = null
): AnchorsOnChain => {
  const now = holdersOf(held);
  return { landed, now, seatsNow: [...now.signers], deployed, vouching, removals, lastRemoval };
};

/** One account's anchor on a test's chain: moved only by a call naming the head and holders the account holds, each landing
 * kept with its block at `clock()`; what a wallet's indexer shows of it is `onChain`. */
export const aChainAnchor = (
  held: () => HeldOnATestChain,
  clock: () => number = () => Date.now(),
  /** How the account was deployed; absent, on the device of the seat that holds it when the test's chain is first read. */
  deployed?: () => AccountDeployed | null
) => {
  const landed: AnchorLanded[] = [];
  let first: AccountDeployed | null | undefined;
  const deployedNow = (): AccountDeployed | null => {
    if (deployed !== undefined) return deployed();
    if (first === undefined) {
      const h = held();
      first = h.seats.length === 1 ? deployedOnTheDevice(h.seats[0]!, h.committee) : null;
    }
    return first;
  };
  const head = (): Hex => (landed.length === 0 ? EMPTY_HEAD : (landed[landed.length - 1]!.head as Hex));
  /** The runs the account's history shows vouching for a head, as a case sets them. */
  const vouching: VouchingRun[] = [];
  const removals: Record<string, RemovalOnChain[]> = {};
  const removalsNow = (): AnchorsOnChain['removals'] =>
    Object.fromEntries(Object.entries(removals).map(([seat, each]) => [seat, [...each]]));
  return {
    landed,
    vouching,
    head,
    /** One anchor call by the seat whose tag is `tag`, refused as the account's circuit refuses one not naming its head and holders. */
    move: (
      previous: string,
      batch: string,
      named: Pick<BatchHolders, 'approvals' | 'signerRoot'>,
      tag: string
    ): void => {
      if (previous !== head()) throw new Error('the transaction was refused: a read did not match');
      const h = held();
      const now = holdersOf(h);
      if (named.approvals !== now.approvals)
        throw new Error('the approvals the account requires changed after this device judged the batch');
      if (named.signerRoot !== now.signerRoot)
        throw new Error("the account's signers changed after this device judged the batch");
      landed.push({
        head: headAfter(previous, batch, now, tag),
        seatBar: barOnATestChain(h),
        tag: tag.toLowerCase(),
        height: landed.length + 1,
        at: clock()
      });
    },
    /** One approved recovery by the seat whose tag is `tag`: refused as `move` refuses, its head folded as a recovery's from `resumesFrom`. */
    recover: (
      previous: string,
      batch: string,
      named: Pick<BatchHolders, 'approvals' | 'signerRoot'>,
      tag: string,
      resumesFrom: string
    ): void => {
      if (previous !== head()) throw new Error('the transaction was refused: a read did not match');
      const h = held();
      const now = holdersOf(h);
      if (named.approvals !== now.approvals || named.signerRoot !== now.signerRoot)
        throw new Error("the account's signers changed after this device judged the batch");
      landed.push({
        head: headAfterStep({ previous, batch, held: now, tag, resumesFrom }),
        seatBar: barOnATestChain(h),
        tag: tag.toLowerCase(),
        height: landed.length + 1,
        at: clock()
      });
    },
    /** A call that lands at `next` whatever head it names: what a test's signer outside the device's rules does. */
    landAt: (next: string): void => {
      landed.push({ head: next, seatBar: barOnATestChain(held()), height: landed.length + 1, at: clock() });
    },
    /** A removal of `seat` the account carried, raised over `removal.head`, as the account's history shows it. */
    carried: (seat: string, removal: RemovalOnChain): void => {
      (removals[seat.toLowerCase()] ??= []).push(removal);
    },
    /** The account's history now, as a wallet's indexer shows it. */
    read: (): AnchorsOnChain => onChainOf([...landed], held(), deployedNow(), [...vouching], removalsNow()),
    onChain: async (): Promise<AnchorsOnChain> =>
      onChainOf([...landed], held(), deployedNow(), [...vouching], removalsNow())
  };
};

/** Who held a test company's account as its wallet reads the chain, with the committee keys the test's chain deployed it with. */
export type HeldOnATestChain = AccountHeld & { readonly committee: readonly CommitteeKey[] };

/** Who held a test company's account, as its wallet's read of the chain holds it. */
export const heldBy = (chain: {
  readonly seats: { readonly seats: readonly string[]; readonly committee: readonly CommitteeKey[] };
  readonly approvals: number;
  readonly seatBar: number;
}): HeldOnATestChain => ({
  approvals: chain.approvals,
  seats: [...chain.seats.seats],
  committee: [...chain.seats.committee],
  seatBar: barOnATestChain(chain)
});

/** The company's records as a device reads them over a service's tree routes and the chain `onChain()` shows; a founding header the
 * service lacks is the test's own, `besides` are filings kept outside the service, and `checked` keeps the heads a read checked. */
export const anchoredOver = (
  api: Parameters<typeof serviceSource>[0],
  company: string,
  onChain: () => AnchorsOnChain = () => onChainOf([], { approvals: 1, seats: [] }),
  besides: () => readonly FiledBy[] = () => [],
  founded?: FoundedWith & { readonly committee: readonly CommitteeKey[] },
  checked?: CheckedHeadsStore
): DirectoryHereDeps['anchored'] => {
  const service = treeServiceOf(serviceSource(api, company));
  const first = founded === undefined ? null : firstBatchOf(company, founded);
  const besideOf = (c: string) => besides().map((f) => signManifestEntry(c, f.entry, f.signingSecret));
  const tree: TreeService =
    first === null
      ? {
          ...service,
          pending: async (c, root) => {
            const p = await service.pending(c, root);
            return p === null ? null : [...p, ...besideOf(c)];
          }
        }
      : (() => {
          /* The test's own tree: the founding header, and every header a device files after it. */
          const kept = new TreeKept([first.header]);
          const entered = async (c: string): Promise<ManifestEntry[]> => [
            ...first.entries,
            ...((await service.pending(c, GENESIS.root)) ?? []).map((e) => {
              if (!isManifestEntry(c, e))
                throw new Error('the service served as waiting what is no entry of this company');
              return e;
            }),
            ...besideOf(c)
          ];
          const byId = async (c: string) => new Map((await entered(c)).map((e) => [entryIdOf(e), e] as const));
          return {
            headersAfter: async (c, seq, limit) => {
              const ids = await byId(c);
              return headersPageOf(kept, (id) => ids.get(id), seq, limit);
            },
            fileHeader: async (c, h) => {
              const ids = await byId(c);
              const why = treeHeaderFilingRefusal(kept, (id) => ids.get(id), h);
              if (why !== null) throw new Error(why);
              kept.keep(h);
            },
            proofs: async (_, ask) => proofsOf(kept, ask),
            pending: async (c, root) => pendingAt(kept, await entered(c), root)
          };
        })();
  return heldFor({
    accountId: company,
    tree,
    onChain: async () => {
      const read = onChain();
      return first === null
        ? read
        : {
            ...read,
            landed: [
              { head: first.head, seatBar: seatBarOf(first.header.held.approvals, null), height: 0, at: 0 },
              ...read.landed
            ],
            deployed: deployedAs(founded!)
          };
    },
    builder: anchorFunctions,
    ...(checked === undefined ? {} : { checked })
  });
};

/** An anchor call as a test's worker builds it: no proof, its own fields, and the tag the account's circuit would work out (`anchorTagIn`). */
export const anchorSentInATest = async ({
  account,
  material,
  previous,
  batch,
  held
}: {
  account: string;
  material: Pick<SignerMaterial, 'signingSecret' | 'blinding'>;
  previous: string;
  batch: string;
  held: Pick<BatchHolders, 'approvals' | 'signerRoot'>;
}): Promise<{ tx: string }> => ({
  tx: Buffer.from(
    JSON.stringify({ circuit: 'anchor', previous, batch, held, tag: anchorTagIn(accountHere, account, material) })
  ).toString('base64')
});

/** Company records filed by the seats whose signing secrets are `secrets`, each entered by its own filer; nothing anchored but what `founded` founded the company with. */
export const heldFiledBy = (
  company: string,
  recs: readonly SealedCompanyRecord[],
  secrets: readonly Hex[],
  founded?: FoundedWith,
  reader?: DirectoryBelieved
): Promise<RecordsHeldHere> => {
  const secretOf = new Map(secrets.map((s) => [signingPublicKeyOf(s), s] as const));
  return heldEntering(
    company,
    recs.flatMap((r) => {
      const s = r.filedBy === undefined ? undefined : secretOf.get(r.filedBy.publicKey.toLowerCase() as Hex);
      return s === undefined ? [] : [{ entry: companyRecordEntry(r), signingSecret: s }];
    }),
    founded,
    reader
  );
};

/** Where each proposal stands on a test's chain as a wallet's indexer shows it: `openNow` open, one gone since closed by `closedBy`.
 * A stand-in: the chain keeps no history, so one raised and closed between two reads reads as never held. */
export const roundsOnATestChain = (
  openNow: () => Promise<
    readonly {
      readonly id: string;
      readonly approvals: number;
      readonly approvedBy?: Iterable<string>;
      readonly raisedBy?: string;
      readonly atRaise?: RoundOnChain['atRaise'];
      readonly opensAt?: number;
    }[]
  >,
  closedBy: (chainId: string) => readonly string[] = () => ['a call this test does not name']
): ((chainIds: readonly string[], seat?: string) => Promise<Record<string, RoundOnChain>>) => {
  const raised = new Map<string, number>();
  const headAtRaise = new Map<string, Pick<RoundOnChain, 'atRaise'>>();
  return async (chainIds, seat) => {
    const now = await openNow();
    const open = new Map(now.map((p) => [p.id.toLowerCase(), p.approvals] as const));
    const by = new Map(
      now.map((p) => [p.id.toLowerCase(), new Set([...(p.approvedBy ?? [])].map((x) => x.toLowerCase()))] as const)
    );
    const held = new Map(now.map((p) => [p.id.toLowerCase(), p] as const));
    const at = Date.now();
    for (const id of open.keys()) if (!raised.has(id)) raised.set(id, at);
    for (const [id, p] of held) {
      if (p.atRaise === undefined || headAtRaise.has(id)) continue;
      headAtRaise.set(id, { atRaise: p.atRaise });
    }
    return Object.fromEntries(
      chainIds.map((asked) => {
        const id = asked.toLowerCase();
        const first = raised.get(id);
        const approvals = open.get(id);
        const mine = seat === undefined ? {} : { approvedHere: by.get(id)?.has(seat.toLowerCase()) ?? false };
        const atRaise = headAtRaise.get(id) ?? {};
        const round: RoundOnChain =
          first === undefined
            ? { held: 'never', approvals: 0, ...mine }
            : approvals !== undefined
              ? {
                  held: 'open',
                  approvals,
                  raisedAt: first,
                  txRef: id,
                  ...mine,
                  ...atRaise,
                  ...(held.get(id)?.opensAt === undefined ? {} : { opensAt: held.get(id)!.opensAt! }),
                  ...(seat === undefined || held.get(id)?.raisedBy === undefined
                    ? {}
                    : { raisedHere: held.get(id)!.raisedBy!.toLowerCase() === seat.toLowerCase() })
                }
              : {
                  held: 'closed',
                  approvals: 0,
                  raisedAt: first,
                  txRef: id,
                  closedBy: closedBy(id),
                  ...mine,
                  ...atRaise
                };
        return [id, round];
      })
    );
  };
};

/** A test's chain holding open, unapproved, every proposal asked about, each raised in the block it was first asked about. */
export const everyRoundHeldOpen = async (chainIds: readonly string[]): Promise<Record<string, RoundOnChain>> =>
  Object.fromEntries(
    chainIds.map((id) => [
      id.toLowerCase(),
      { held: 'open', approvals: 0, raisedAt: 1_800_000_000_000, txRef: id.toLowerCase() }
    ])
  );

/** A test's chain that has never held any proposal asked about. */
export const noRoundHeld = async (chainIds: readonly string[]): Promise<Record<string, RoundOnChain>> =>
  Object.fromEntries(chainIds.map((id) => [id.toLowerCase(), { held: 'never', approvals: 0 }]));

/* ------------------------------------------------------------------ the service and the chain, header by header */

/** Who held a test company's account as each batch was judged, unless a test names others. */
export const HELD_IN_A_TEST: BatchHolders = { approvals: 1, signerRoot: '0a'.repeat(32), signers: ['cd'.repeat(32)] };

/** The head after each step, by the account's own functions, as a test's worker answers them. */
export const headsByTheAccount = async (steps: readonly HeadStep[]): Promise<readonly Hex[]> =>
  (await anchorFunctions.anchorHeads({ after: steps })).after as Hex[];

/** The next header from `made.before` over `made.entries`, as an honest anchoring device makes it from the tree `treeFor` answers. */
export const nextHeaderOver = async (
  treeFor: (ask: ProofsAsk) => KeptTree | Promise<KeptTree>,
  made: {
    readonly company: string;
    readonly before: CheckedHead;
    readonly entries: readonly ManifestEntry[];
    readonly secret: Hex;
    readonly at: string;
    readonly held?: BatchHolders;
  }
): Promise<ReturnType<typeof nextTreeHeader>> => {
  const records = [
    ...new Map(made.entries.map((e) => [treeKeyOf(e), { store: e.store, kind: e.kind, id: e.id }])).values()
  ];
  const ask = { root: made.before.root, records, kinds: [] };
  const tree = await treeFor(ask);
  const given = proofsOf(tree, ask);
  if (given === null) throw new Error('the tree has no header making the root anchored from');
  return nextTreeHeader(
    {
      company: made.company,
      before: made.before,
      entries: made.entries,
      current: new Map(records.map((r, i) => [treeKeyOf(r), given.records[i]!])),
      proof: given.proof,
      priorChain: (h) => tree.leaf(h),
      held: made.held ?? HELD_IN_A_TEST,
      at: made.at,
      tag: tagInATest(made.secret)
    },
    made.secret
  );
};

export const aTreeCompany = (
  company: string,
  held: BatchHolders = HELD_IN_A_TEST,
  /** The approvals a policy change needs as the test's chain stores them; none stored, the threshold stands in. */
  policyBar: number | null = null
) => {
  const headers: TreeHeader[] = [];
  const entries = new Map<Hex, ManifestEntry>();
  const landed: AnchorLanded[] = [];
  const checked: CheckedHead[] = [];
  /* What the service keeps: every header kept, with the tree's nodes as each was kept. */
  const tree = new TreeKept();
  const kept = (): TreeKept => tree;
  let head: CheckedHead = GENESIS;

  /** Keeps a header and lands it: the head the account moves to from the head before. */
  const land = async (h: TreeHeader, at = new Date('2026-10-10T00:00:00Z')): Promise<TreeHeader> => {
    const [next] = await headsByTheAccount([{ ...headStepOf(h), previous: head.head }]);
    headers.push(h);
    tree.keep(h);
    head = checkedAfter(h, next!);
    checked.push(head);
    landed.push({
      head: next!,
      seatBar: seatBarOf(held.approvals, policyBar),
      tag: h.tag,
      height: landed.length + 1,
      at: at.getTime()
    });
    return h;
  };
  /** Anchors `es` from the device holding `secret`, as an honest anchoring device does, and lands it on the chain. */
  const anchor = async (
    es: readonly ManifestEntry[],
    secret: Hex,
    at = new Date('2026-10-10T00:00:00Z')
  ): Promise<TreeHeader> => {
    for (const e of es) entries.set(entryIdOf(e), e);
    const made = await nextHeaderOver(kept, { company, before: head, entries: es, secret, at: at.toISOString(), held });
    if (made === null) throw new Error('nothing to anchor');
    return land(made.header, at);
  };

  const service: TreeService = {
    headersAfter: async (_, seq, limit) => headersPageOf(kept(), (id) => entries.get(id), seq, limit),
    fileHeader: async (_, h) => {
      const why = treeHeaderFilingRefusal(kept(), (id) => entries.get(id), h);
      if (why !== null) throw new Error(why);
    },
    proofs: async (_, ask) => proofsOf(kept(), ask),
    pending: async (_, root) => pendingAt(kept(), [...entries.values()], root)
  };
  /** The runs the account's history shows vouching for a head, as a case sets them. */
  const vouching: VouchingRun[] = [];
  const onChain = async (): Promise<AnchorsOnChain> => ({
    landed: [...landed],
    now: held,
    seatsNow: [],
    deployed: null,
    vouching: [...vouching],
    removals: {},
    lastRemoval: null
  });
  /** Keeps a header filed, as the service keeps one that follows a header it keeps; refused as the service refuses. */
  const keep = async (h: TreeHeader): Promise<void> => {
    const why = treeHeaderFilingRefusal(kept(), (id) => entries.get(id), h);
    if (why !== null) throw new Error(why);
    headers.push(h);
    tree.keep(h);
  };
  return {
    headers,
    entries,
    landed,
    service,
    onChain,
    anchor,
    land,
    keep,
    vouching,
    /** The head after the header at `seq`, as the chain moved to it. */
    checkedAt: (seq: number): CheckedHead => checked[seq]!,
    get head(): CheckedHead {
      return head;
    }
  };
};

/** A stand-in: what a device that checked these heads keeps of them, the last the latest, for a case needing heads no read reached. */
export const headsCheckedHere = (...heads: readonly Hex[]): CheckedHeads => {
  const seq = heads.length - 1;
  const latest = { seq, head: heads[seq]!.toLowerCase() as Hex, root: '00'.repeat(32), dirVersion: 0 };
  return { latest, fromZero: latest, heads: heads.map((h) => h.toLowerCase() as Hex) };
};
