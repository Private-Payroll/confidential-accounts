/** One read of a company kept for one step or one opening of a screen: every answer read once, every write checked first. */
import type { Hex } from '../../../src/core/crypto.js';
import type { HeadersPage, KindAsked, ProofsAsk, ProofsGiven, RecordName } from '../../../src/midnight/record-tree.js';
import type { RecordsAsked } from '../../../src/midnight/records-held.js';
import type { JoinedAsks } from './company-view-batch.js';
import type { RolesRead, ViewCounts, ViewDoors } from './company-view-doors.js';
import { type Baseline, FACT_KEY, type HoldersStanding, ViewEnded } from './company-view-probe.js';
import {
  endOn,
  filingsOf,
  guarded,
  heldAskedOf,
  listServed,
  rolesKept,
  servedFromHeld,
  servedNow,
  stateOf,
  type ViewEndedAs,
  type ViewState
} from './company-view-state.js';
import { chainReadLayer, checked, refiled, STALE_AFTER, written } from './company-view-written.js';
import type { AnchorsOnChain } from './governed-call-builder.js';
import type { ManifestService, TreeService } from './record-entered-here.js';
import type { ReadHere } from './records-anchored-here.js';
import {
  manifestServiceOf,
  type RecordSource,
  type RecordWrite,
  servedFactsOf,
  treeServiceOf
} from './records-source.js';
import { type TreeKept, treeKeptInMemory } from './tree-kept-here.js';
import type { DirectoryBelieved } from './vault-page-doors.js';

/** What a step or screen will read, named before it reads: records by name, whole kinds, and every entry not yet anchored. */
export interface Declared {
  readonly records?: readonly RecordName[];
  readonly kinds?: readonly KindAsked[];
  /** The record of every entry not yet anchored, as an anchor reads them: declared before the directory is read, one held read serves both. */
  readonly everyPending?: true;
}

/** A record named with the newest version a read of it found. */
export interface RecordReadAt {
  readonly name: RecordName;
  readonly version: number;
}

/** How the view reads held: the read of the records the company anchored and has not anchored yet (`recordsHeldHere`). */
export type HeldReader = (view: CompanyView<unknown>, asked: RecordsAsked) => Promise<ReadHere>;

/** The source's reads a view answers, each read once until a write that can change it (`STALE_AFTER`). */
type ReadsOnce = Pick<
  RecordSource,
  | 'account'
  | 'filings'
  | 'records'
  | 'vaultRecords'
  | 'handovers'
  | 'vendorHandovers'
  | 'list'
  | 'standing'
  | 'callState'
  | 'vaultChain'
  | 'payoutState'
  | 'authority'
  | 'committeeChange'
>;

/** One company, read once. `H` is how this device reads who holds it. */
export interface CompanyView<H> extends ReadsOnce {
  readonly company: string;
  /** Names what will be read, so the next held read proves it together with everything declared before. */
  declare(asks: Declared): void;
  /** The newest version entered of each record named; each record answered is one the check before a write asks about again. */
  newest(names: readonly RecordName[]): Promise<readonly number[]>;
  /** The account's roles asked, as the chain holds them: each key read once, and the keys not yet read asked together. */
  roles(asked: readonly string[]): Promise<RolesRead>;
  holders(): Promise<H>;
  /** Every declared record and kind, proven in one held read; a read declaring nothing new answers from the last. */
  held(more?: RecordsAsked): Promise<ReadHere>;
  /** Once a view, lets go of the held answer and what it was built from, for a body read after it; false when already done. */
  heldAgain(): Promise<boolean>;
  /**
   * What is built once per view, by `build`, under `name`: forgotten with the filings, or, under a `chain-read:` name,
   * kept until a proposal's write, a call sent to the chain or `heldAgain` (`chainReadLayer`).
   */
  layer<T>(name: string, build: (view: CompanyView<H>) => Promise<T>): Promise<T>;
  /** The record tree and the manifest, as the code that anchors and files asks them, through this view. */
  readonly tree: TreeService;
  readonly manifest: ManifestService;
  /** A new round of reading again for one press of the person's, counted by the view from 1; no write drops the count. */
  nextRound(): number;
  readonly doors: Pick<ViewDoors<H>, 'onChain'> & {
    /** The builder's reads through the view; the vaults on the chain refuse when the opener gave no way to read them. */
    readonly builder: Required<ViewDoors<H>['builder']>;
    /** The account's anchors read again now, counted, never from a kept answer: what a send is watched and a race judged by. */
    readonly onChainNow: () => Promise<AnchorsOnChain>;
    /**
     * The account, as the view reads it once: what a door needs before the view's first read (where the company is on
     * the chain), so it does not wait for that read. The same answer `account()` gives.
     */
    readonly account: () => Promise<unknown>;
  };
  /** The device's own stores every read and anchor through this view shares (`ViewDoors.kept`). */
  readonly stores: Partial<TreeKept>;
  /** The company's directory with its records, believed over this view (`ViewDoors.directory`), once until a write drops it. */
  directory(): Promise<DirectoryBelieved>;
  /** Checks nothing moved, then sends each write in order; the service's answer to each. */
  write(batch: readonly RecordWrite[]): Promise<readonly unknown[]>;
  /**
   * Records a step before this one read, each at the newest version it read: the check before this view's next write
   * asks for each again and stops when any moved since (`Baseline.readBefore`).
   */
  readBefore(read: readonly RecordReadAt[]): void;
  /**
   * The check alone, for a send that leaves the device straight for the chain, read through `through` when given (the
   * same company's records by another way to its service); who holds the company, as the check read it.
   */
  stillAsRead(through?: RecordSource): Promise<H>;
  /** Ends the view; `as` says why, so whoever holds it knows whether to open it again. */
  end(why: string, as?: ViewEndedAs): void;
  readonly ended: string | null;
  readonly endedAs: ViewEndedAs | null;
  /** What the view read, as its check compares it, for a view opened again after this side's own send. */
  carried(): Baseline;
  counts(): ViewCounts;
}

/** Handovers asked together, each served with its facts. */
const handedOver = async <H>(
  st: ViewState<H>,
  ids: readonly string[],
  asks: JoinedAsks<string, unknown>,
  keyOf: (id: string) => string,
  fact: 'handover' | 'vendor-handover'
): Promise<unknown[]> => {
  const answers = await asks.many(ids);
  ids.forEach((id, i) => st.base.servedAs(keyOf(id), servedFactsOf(fact, answers[i])));
  return answers;
};

/** The record tree and the manifest through the view: kept answers, its newest versions, and writes through its one write. */
const servicesOf = <H extends HoldersStanding>(
  st: ViewState<H>,
  newest: CompanyView<H>['newest']
): Pick<CompanyView<H>, 'tree' | 'manifest'> => {
  const one = (w: RecordWrite) => written(st, [w]).then((a) => a[0]);
  return {
    tree: {
      ...treeServiceOf({
        ...st.src,
        write: one,
        headers: (after: number, limit: number): Promise<HeadersPage> =>
          guarded(st, () => st.kept.get(`headers:${after}:${limit}`, () => st.src.headers(after, limit))),
        proofs: (ask: ProofsAsk): Promise<ProofsGiven | null> =>
          guarded(st, () => st.kept.get(`proofs:${JSON.stringify(ask)}`, () => st.src.proofs(ask))),
        pending: (root: Hex) => guarded(st, () => st.kept.get(`pending:${root}`, () => st.src.pending(root)))
      }),
      refileHeader: async (accountId, header, entries) => {
        let kept = false;
        await treeServiceOf({
          ...st.src,
          write: async (w) => {
            kept = await refiled(st, w);
          }
        }).fileHeader(accountId, header, entries);
        return kept;
      }
    },
    manifest: manifestServiceOf({ ...st.src, newest, write: one })
  };
};

/** Opens a view of `source`'s company, reading outside the service through `doors`, and reading held through `held`. */
export function companyViewFor<H extends HoldersStanding>(
  source: RecordSource,
  doors: ViewDoors<H>,
  held: HeldReader,
  from?: Baseline
): CompanyView<H> {
  const st = stateOf(source, doors, from);
  /* The one read of the account a view makes, until a write changes it: its own readers and its doors share it. */
  const accountRead = (): Promise<unknown> =>
    st.kept.get(FACT_KEY.account, () =>
      st.src.account().then((answer) => {
        st.base.servedAs(FACT_KEY.account, servedFactsOf('account', answer));
        return answer;
      })
    );
  const newest: CompanyView<H>['newest'] = (names) =>
    guarded(st, async () => {
      const versions = await st.newest.many(names);
      names.forEach((n, i) => st.base.served(n, versions[i]!));
      return versions;
    });
  const view: CompanyView<H> = {
    company: source.company,
    get ended() {
      return st.ended;
    },
    get endedAs() {
      return st.endedAs;
    },
    carried: () => st.base.copy(),
    declare: (asks) => {
      heldAskedOf(st, asks);
    },
    account: () => guarded(st, accountRead),
    filings: () => guarded(st, () => filingsOf(st)),
    newest,
    records: (asked) =>
      guarded(
        st,
        async () =>
          (
            await Promise.all([
              st.records.many(asked),
              servedNow(
                st,
                asked.map((r) => ({ store: 'company' as const, kind: r.kind, id: r.id }))
              )
            ])
          )[0]
      ),
    vaultRecords: (asked) =>
      guarded(
        st,
        async () =>
          (
            await Promise.all([
              st.vaultRecords.many(asked),
              servedNow(
                st,
                asked.map((r) => ({ store: 'vault' as const, kind: r.record, id: r.vault }))
              )
            ])
          )[0]
      ),
    handovers: (people) => guarded(st, () => handedOver(st, people, st.handovers, FACT_KEY.handover, 'handover')),
    vendorHandovers: (vendors) =>
      guarded(st, () => handedOver(st, vendors, st.vendorHandovers, FACT_KEY.vendorHandover, 'vendor-handover')),
    list: (kind) =>
      guarded(st, () =>
        st.kept.get(`list:${kind}`, () => st.src.list(kind).then((answer) => listServed(st, kind, answer)))
      ),
    standing: (proposal) => guarded(st, () => st.kept.get(`standing:${proposal}`, () => st.src.standing(proposal))),
    callState: () => guarded(st, () => st.kept.get('callState', () => st.src.callState())),
    vaultChain: (vault) => guarded(st, () => st.kept.get(`vault:${vault}:chain`, () => st.src.vaultChain(vault))),
    payoutState: (vault) => guarded(st, () => st.kept.get(`vault:${vault}:payout`, () => st.src.payoutState(vault))),
    authority: () => guarded(st, () => st.kept.get('authority', () => st.src.authority())),
    committeeChange: () => guarded(st, () => st.kept.get('committee-change', () => st.src.committeeChange())),
    roles: (asked) => guarded(st, () => rolesKept(st, asked)),
    holders: () => guarded(st, () => st.holdersRead()),
    held: (more) =>
      guarded(st, async () => {
        const { asked, key, ofKinds } = heldAskedOf(st, more);
        if (key !== st.heldAsked) {
          st.kept.drop((k) => k === 'held');
          st.heldAsked = key;
        }
        const read = await st.kept.get(
          'held',
          async () =>
            (await Promise.all([held(view as CompanyView<unknown>, asked), servedNow(st, asked.records ?? [])]))[0]
        );
        servedFromHeld(st, read, ofKinds);
        return read;
      }),
    heldAgain: () =>
      guarded(st, async () => {
        if (st.heldReadAgain) return false;
        st.heldReadAgain = true;
        /*
         * What an entries write lets go of, every answer read of the chain, and the newest versions the held read is
         * judged with.
         */
        st.kept.drop((k) => STALE_AFTER.entries(k) || k === 'onChain' || chainReadLayer(k));
        st.newest.drop(() => true);
        return true;
      }),
    layer: (name, build) => guarded(st, () => st.kept.get(`layer:${name}`, () => build(view))),
    nextRound: () => {
      st.rounds += 1;
      return st.rounds;
    },
    ...servicesOf(st, newest),
    doors: {
      onChain: () => guarded(st, () => st.kept.get('onChain', st.door.onChain)),
      onChainNow: () => (st.ended !== null ? Promise.reject(new ViewEnded(st.ended)) : st.door.onChain()),
      account: () => (st.ended !== null ? Promise.reject(new ViewEnded(st.ended)) : accountRead()),
      builder: {
        anchorHeads: (ask) => guarded(st, () => st.door.builder.anchorHeads(ask)),
        vaultsOnChain: (ask) =>
          guarded(st, () =>
            st.door.builder.vaultsOnChain === undefined
              ? Promise.reject(
                  new Error(
                    "this read of the company was given no way to read its vaults on the chain (the builder's vaultsOnChain door)."
                  )
                )
              : st.door.builder.vaultsOnChain(ask)
          ),
        retiredSeatKeys: (seats) =>
          guarded(st, () =>
            st.door.builder.retiredSeatKeys === undefined
              ? Promise.reject(
                  new Error(
                    "this read of the company was given no way to work out where its account records a retirement (the builder's retiredSeatKeys door)."
                  )
                )
              : st.door.builder.retiredSeatKeys(seats)
          )
      }
    },
    stores: doors.kept?.() ?? treeKeptInMemory(),
    directory: () =>
      guarded(st, () =>
        st.kept.get('layer:directory-believed', () =>
          doors.directory === undefined
            ? Promise.reject(
                new Error('this read of the company was given no way to believe its directory, so it believes none.')
              )
            : doors.directory(view)
        )
      ),
    stillAsRead: (through) => checked(st, through),
    write: (batch) => written(st, batch),
    readBefore: (read) => {
      for (const r of read) st.base.readBefore(r.name, r.version);
    },
    end: (why, as) => endOn(st, why, as),
    counts: () => st.tally.counts
  };
  return view;
}

/** A step's one view at a time: `current` reads and writes through it, `again` ends it and opens a fresh one after a race. */
export interface ViewHeld<H> {
  current(): CompanyView<H>;
  again(why: string): CompanyView<H>;
}

/**
 * The step's view, held one at a time: one ended by this side's own send or a write refused or not known is opened again
 * on its next use from what it read (`carried`), so the next check still compares against that reading.
 */
export const viewHeldOver = <H>(open: (from?: Baseline) => CompanyView<H>): ViewHeld<H> => {
  let view = open();
  return Object.freeze<ViewHeld<H>>({
    current: () => {
      if (view.endedAs === 'sent' || view.endedAs === 'refused') view = open(view.carried());
      return view;
    },
    again: (why) => {
      view.end(why);
      view = open();
      return view;
    }
  });
};
