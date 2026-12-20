/** One view's state: what it keeps once, when it has ended, and the reads every door goes through first. */
import type { AccountRoleEntry } from 'midnight-identity/profile/records-key';

import { recordKeyOf } from '../../../src/midnight/record-manifest.js';
import type { KindAsked, RecordName } from '../../../src/midnight/record-tree.js';
import type { RecordsAsked } from '../../../src/midnight/records-held.js';
import type { DirectoryFiling } from '../../../src/midnight/seat-directory.js';
import { JoinedAsks } from './company-view-batch.js';
import { countedDoors, once, type RolesRead, Tally, type ViewDoors } from './company-view-doors.js';
import {
  Baseline,
  directoryVersionOf,
  GRANTS_NAME,
  type HoldersStanding,
  holdersStandingOf,
  ViewEnded
} from './company-view-probe.js';
import type { ReadHere } from './records-anchored-here.js';
import {
  type CompanyRecordAsked,
  LIST_FACT,
  listedRecords,
  type ListKind,
  type RecordSource,
  servedFactsOf,
  type VaultRecordAsked
} from './records-source.js';

/** Why a view ended: this side's own send, another signer's change found, a write refused or not known, or any other end. */
export type ViewEndedAs = 'sent' | 'changed' | 'refused' | 'not-adopted' | 'ended';

const kindKey = (k: KindAsked): string => `${k.store}:${k.kind}`;

/** The source with every ask counted in `tally`. */
export const countedSource = (source: RecordSource, tally: Tally): RecordSource => {
  const counted =
    <A extends unknown[], R>(name: string, f: (...a: A) => Promise<R>) =>
    (...a: A): Promise<R> => {
      tally.add(name);
      return f(...a);
    };
  return Object.freeze({
    company: source.company,
    account: counted('account', source.account),
    filings: counted('filings', source.filings),
    newest: counted('newest', source.newest),
    pending: counted('pending', source.pending),
    proofs: counted('proofs', source.proofs),
    headers: counted('headers', source.headers),
    records: counted('records', source.records),
    vaultRecords: counted('vaultRecords', source.vaultRecords),
    handovers: counted('handovers', source.handovers),
    vendorHandovers: counted('vendorHandovers', source.vendorHandovers),
    list: counted('list', source.list),
    standing: counted('standing', source.standing),
    callState: counted('callState', source.callState),
    vaultChain: counted('vaultChain', source.vaultChain),
    payoutState: counted('payoutState', source.payoutState),
    write: counted('write', source.write),
    authority: counted('authority', source.authority),
    committeeChange: counted('committeeChange', source.committeeChange),
    ...(source.movesOf === undefined ? {} : { movesOf: source.movesOf })
  });
};

/** The answers a view keeps, in one place, so a write knows what to forget. */
class Kept {
  readonly answers = new Map<string, Promise<unknown>>();
  get<T>(key: string, read: () => Promise<T>): Promise<T> {
    const there = this.answers.get(key);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a key is always read as the one type it was first read as
    if (there !== undefined) return there as Promise<T>;
    const answer = read();
    this.answers.set(key, answer);
    answer.catch(() => {
      if (this.answers.get(key) === answer) this.answers.delete(key);
    });
    return answer;
  }
  drop(match: (key: string) => boolean): void {
    for (const key of [...this.answers.keys()]) if (match(key)) this.answers.delete(key);
  }
}

/** An answer from the chain that did not name a key it was asked about. */
class RoleNotNamed extends Error {}

/**
 * The account's roles asked, each key's answer kept on its own and the keys not kept asked in one read; an answer not
 * naming every key asked, in order, keeps none and is given back with no roles, so the caller refuses it.
 */
export const rolesKept = async <H>(st: ViewState<H>, asked: readonly string[]): Promise<RolesRead> => {
  const keyOf = (k: string): string => `roles:${k}`;
  const missing = [...new Set(asked)].filter((k) => !st.kept.answers.has(keyOf(k)));
  if (missing.length > 0) {
    const read = st.door.roles(missing);
    missing.forEach(
      (k, i) =>
        void st.kept
          .get(keyOf(k), async () => {
            const entry = (await read).roles;
            if (entry === undefined || entry.length !== missing.length || entry[i]?.key !== k) throw new RoleNotNamed();
            return entry[i]!;
          })
          .catch(() => {
            /* Seen below, through the same kept answer, where the ask is answered. */
          })
    );
  }
  const settled = await Promise.allSettled(
    asked.map((k) => st.kept.get<AccountRoleEntry>(keyOf(k), () => Promise.reject(new RoleNotNamed())))
  );
  const failed = settled.find(
    (r): r is PromiseRejectedResult => r.status === 'rejected' && !(r.reason instanceof RoleNotNamed)
  );
  if (failed !== undefined) throw failed.reason;
  const answered = settled.filter((r): r is PromiseFulfilledResult<AccountRoleEntry> => r.status === 'fulfilled');
  return answered.length === settled.length ? { roles: answered.map((r) => r.value) } : {};
};

/** Everything one view holds: its counted source and doors, what it read, what it was asked to read, whether it ended. */
export interface ViewState<H> {
  readonly src: RecordSource;
  readonly door: ReturnType<typeof countedDoors<H>>;
  readonly doors: ViewDoors<H>;
  readonly tally: Tally;
  readonly base: Baseline;
  readonly kept: Kept;
  readonly declared: {
    readonly records: Map<string, RecordName>;
    readonly kinds: Map<string, KindAsked>;
    founding: boolean;
    everyPending: boolean;
  };
  heldAsked: string;
  /** Whether the held answer was let go once already for a body newer than it (`heldAgain`). */
  heldReadAgain: boolean;
  /** How many rounds of reading again the view has handed out (`nextRound`). */
  rounds: number;
  ended: string | null;
  endedAs: ViewEndedAs | null;
  /** The view's first read of what the check compares (the directory, who holds the company, the read grants), once. */
  started: Promise<void> | null;
  readonly holdersRead: () => Promise<H>;
  readonly newest: JoinedAsks<RecordName, number>;
  readonly records: JoinedAsks<CompanyRecordAsked, unknown>;
  readonly vaultRecords: JoinedAsks<VaultRecordAsked, unknown>;
  readonly handovers: JoinedAsks<string, unknown>;
  readonly vendorHandovers: JoinedAsks<string, unknown>;
}

export const stateOf = <H extends HoldersStanding>(
  source: RecordSource,
  doors: ViewDoors<H>,
  from?: Baseline
): ViewState<H> => {
  const tally = new Tally();
  const src = countedSource(doors.chain === undefined ? source : { ...source, ...doors.chain }, tally);
  const door = countedDoors(doors, tally);
  const base = from?.copy() ?? new Baseline();
  return {
    src,
    door,
    doors,
    tally,
    base,
    kept: new Kept(),
    declared: { records: new Map(), kinds: new Map(), founding: false, everyPending: false },
    heldAsked: '',
    heldReadAgain: false,
    rounds: 0,
    ended: null,
    endedAs: null,
    started: null,
    holdersRead: once(async () => {
      const h = await door.holders();
      base.holders ??= holdersStandingOf(h);
      return h;
    }),
    newest: new JoinedAsks<RecordName, number>(recordKeyOf, (part) => src.newest(part)),
    records: new JoinedAsks<CompanyRecordAsked, unknown>(
      (r) => `${r.kind}:${r.id}:${r.every === true}`,
      (part) => src.records(part)
    ),
    vaultRecords: new JoinedAsks<VaultRecordAsked, unknown>(
      (r) => `${r.vault}:${r.record}:${r.every === true}`,
      (part) => src.vaultRecords(part)
    ),
    handovers: new JoinedAsks<string, unknown>(
      (p) => p,
      (part) => src.handovers(part)
    ),
    vendorHandovers: new JoinedAsks<string, unknown>(
      (v) => v,
      (part) => src.vendorHandovers(part)
    )
  };
};

export const live = <H>(st: ViewState<H>): void => {
  if (st.ended !== null) throw new ViewEnded(st.ended);
};

export const filingsOf = <H>(st: ViewState<H>, src: RecordSource = st.src): Promise<readonly DirectoryFiling[]> =>
  st.kept.get('filings', async () => {
    const f = await src.filings();
    st.base.directory ??= directoryVersionOf(f);
    return f;
  });

/**
 * The view's first read: the directory, who holds the company and the read grants' newest version, taken before any
 * answer is given, so the check before a write compares every one of them with what was true when the view began.
 */
export const started = <H>(st: ViewState<H>, src: RecordSource = st.src): Promise<void> => {
  if (st.started !== null) return st.started;
  const grants = src === st.src ? st.newest.get(GRANTS_NAME) : src.newest([GRANTS_NAME]).then((v) => v[0]!);
  const first = Promise.all([filingsOf(st, src), st.holdersRead(), grants]).then(([, , version]) => {
    st.base.served(GRANTS_NAME, version);
  });
  st.started = first;
  first.catch(() => {
    if (st.started === first) st.started = null;
  });
  return first;
};

/** `read` once the view has begun, or a refusal when it has ended: a read of an ended view never reaches the source. */
export const guarded = <H, T>(st: ViewState<H>, read: () => Promise<T>): Promise<T> =>
  st.ended !== null
    ? Promise.reject(new ViewEnded(st.ended))
    : started(st).then(() => {
        live(st);
        return read();
      });

/**
 * The newest version entered of each record named, read with the records themselves and kept as what the view served,
 * so the check before a write stops when any of them moved.
 */
export const servedNow = <H>(st: ViewState<H>, names: readonly RecordName[]): Promise<void> =>
  st.newest.many(names).then((versions) => names.forEach((n, i) => st.base.served(n, versions[i]!)));

/**
 * A list as answered, its facts kept where they are compared (`LIST_FACT`) and each record it names kept as served at the
 * older of its listed and newest entered version, so another signer's newer entry stops the next write.
 */
export const listServed = async <H>(st: ViewState<H>, kind: ListKind, answer: unknown): Promise<unknown> => {
  const fact = LIST_FACT[kind];
  if (fact !== undefined) st.base.servedAs(`list:${kind}`, servedFactsOf(fact, answer));
  const listed = listedRecords(kind, answer);
  if (listed.length === 0) return answer;
  const entered = await st.newest.many(listed.map((l) => l.name));
  listed.forEach((l, i) => st.base.served(l.name, Math.min(l.version, entered[i]!)));
  return answer;
};

/**
 * Adds `more` to what is declared and gives what a held read is asked for, with its key; a record of a kind already
 * declared is given back (`ofKinds`) to be kept as served from the kind's read instead.
 */
export const heldAskedOf = <H>(
  st: ViewState<H>,
  more: RecordsAsked | undefined
): {
  readonly asked: RecordsAsked;
  readonly key: string;
  readonly ofKinds: readonly RecordName[];
} => {
  const d = st.declared;
  for (const k of more?.kinds ?? []) d.kinds.set(kindKey(k), k);
  const ofKinds: RecordName[] = [];
  for (const r of more?.records ?? []) {
    if (d.kinds.has(kindKey(r))) ofKinds.push(r);
    else d.records.set(recordKeyOf(r), r);
  }
  d.founding ||= more?.founding === true;
  d.everyPending ||= more?.everyPending === true;
  return {
    asked: {
      records: [...d.records.values()],
      kinds: [...d.kinds.values()],
      ...(d.founding ? { founding: true } : {}),
      ...(d.everyPending ? { everyPending: true } : {})
    },
    key: JSON.stringify([[...d.records.keys()], [...d.kinds.keys()], d.founding, d.everyPending]),
    ofKinds
  };
};

/**
 * Keeps as served each record `names` holds at the newest version the held read saw of it, anchored or waiting, so an
 * entry made after the read stops the next write; a held answer carrying no records is refused.
 */
export const servedFromHeld = <H>(st: ViewState<H>, read: ReadHere, names: readonly RecordName[]): void => {
  if (names.length === 0) return;
  const records = (read as Partial<ReadHere>).records;
  if (records === undefined)
    throw new Error('the held read answered no records, so a record it was asked to prove is not checked against it.');
  for (const name of names) {
    const key = recordKeyOf(name);
    st.base.served(
      name,
      Math.max(
        0,
        ...(records.history.get(key) ?? []).map((v) => v.version),
        ...records.notYetAnchored.filter((e) => recordKeyOf(e) === key).map((e) => e.version),
        records.seenWaiting?.get(key) ?? 0
      )
    );
  }
};

export const endOn = <H>(st: ViewState<H>, why: string, as: ViewEndedAs = 'ended'): void => {
  if (st.ended !== null) return;
  st.ended = why;
  st.endedAs = as;
  /* Nothing more is read through it, so it lets go of every answer it kept, the keys its layers opened among them. */
  st.kept.drop(() => true);
  for (const asks of [st.newest, st.records, st.vaultRecords, st.handovers, st.vendorHandovers]) asks.drop(() => true);
};
