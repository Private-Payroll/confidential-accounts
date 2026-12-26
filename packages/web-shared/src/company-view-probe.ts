/** The check before a view writes or sends: whether another signer changed the company since the view read it. */
import { GRANTS_RECORD } from 'vaults-core/midnight/grants-record.js';
import { type ManifestEntry, recordKeyOf } from 'vaults-core/midnight/record-manifest.js';
import type { RecordName } from 'vaults-core/midnight/record-tree.js';
import type { DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';

import { inParts } from './company-view-batch.js';
import { type RecordSource, type RecordWrite, type ServedFact, servedFactsOf } from './records-source.js';
import { LANDED_EVERY_MS, LANDED_WITHIN_MS } from './watched-on-the-chain.js';

/** What the person is told when the check finds the company changed: the step sent nothing, and is run again. */
export const ANOTHER_SIGNER_CHANGED =
  'Another signer changed the company while this ran, so nothing was written or sent. Run it again.';

/** Why a view the check found changed was ended: a step that sees its view ended for this stops, whatever caught the refusal. */
export const ENDED_BY_ANOTHER_SIGNER = 'another signer changed the company';

/** What the check says moved when a signer joined or left since the company was read. */
export const SIGNERS_MOVED = "the company's signers";

/** What the check compares of who holds the company: seats, approvals, adopted vaults, the committee and every bar. */
export interface HoldersStanding {
  readonly seats: readonly string[];
  readonly approvals: number;
  readonly adoptedVaults: readonly string[];
  readonly threshold: number;
  readonly committee: readonly { readonly tag: string; readonly value: string }[];
  readonly vaultThresholds: readonly { readonly vault: string; readonly threshold: number }[];
  readonly policyBar: number | null;
}

const asSet = (items: readonly string[]): readonly string[] => [...new Set(items.map((x) => x.toLowerCase()))].sort();

/** Who holds the company, written so two reads compare equal exactly when nothing it names moved, in any order or case. */
export const holdersStandingOf = (held: HoldersStanding): string =>
  JSON.stringify([
    asSet(held.seats),
    held.approvals,
    asSet(held.adoptedVaults),
    held.threshold,
    asSet(held.committee.map((c) => `${c.tag}:${c.value}`)),
    asSet(held.vaultThresholds.map((v) => `${v.vault}:${v.threshold}`)),
    held.policyBar
  ]);

/** The seats a standing written by `holdersStandingOf` names. */
const seatsIn = (standing: string): string => {
  const parts: unknown = JSON.parse(standing);
  return JSON.stringify(Array.isArray(parts) ? parts[0] : null);
};

/** How a send moves who holds the company: the holders it leaves, from the holders read just before it. */
export type HoldersMove = <H extends HoldersStanding>(before: H) => H;

/** A send into a vault the company's account does not adopt now; nothing was sent into it. */
export class VaultNotAdopted extends Error {
  constructor(readonly vault: string) {
    super(`the company's account no longer adopts the vault ${vault}, so nothing was sent into it.`);
    this.name = 'VaultNotAdopted';
  }
}

/** Whether `holders` adopt `vault`. */
export const adopts = (holders: Pick<HoldersStanding, 'adoptedVaults'>, vault: string): boolean =>
  holders.adoptedVaults.some((v) => v.toLowerCase() === vault.toLowerCase());

/** The company changed since the view read it; nothing of the step was written or sent. `moved` names what moved. */
export class CompanyChangedMeanwhile extends Error {
  constructor(readonly moved: readonly string[]) {
    super(ANOTHER_SIGNER_CHANGED);
  }
}

/** The view has ended (a write refused or not known, a reload, a sign-out, another company): nothing more is read from it. */
export class ViewEnded extends Error {
  constructor(readonly why: string) {
    super(`this read of the company has ended (${why}), so nothing more is read or written through it. Open it again.`);
  }
}

/** A record's name alone: the service's ask for the newest versions refuses a served entry's other fields beside it. */
const nameOnly = (name: RecordName): RecordName => ({ store: name.store, kind: name.kind, id: name.id });

/** The company's read grants, which every check asks about whether or not the view served them. */
export const GRANTS_NAME: RecordName = Object.freeze({
  store: 'company',
  kind: GRANTS_RECORD.kind,
  id: GRANTS_RECORD.id
});

/** The newest version of the directory: its newest filing's version, or 0 for none. */
export const directoryVersionOf = (filings: readonly DirectoryFiling[]): number =>
  filings.reduce((n, f) => Math.max(n, f.version), 0);

/** The entries a write puts in the company's records: its own list, or the ones that go with what it files. */
export const enteredBy = (w: RecordWrite): readonly ManifestEntry[] =>
  (w.to === 'entries' || w.to === 'header' ? w.entries : w.entering) ?? [];

/** What the view read, as the check compares it: the directory's version, who holds the company and the read grants'. */
export class Baseline {
  directory: number | null = null;
  holders: string | null = null;
  /** Who held the company before this side's own send moved it, until a fresh read shows the move. */
  lagging: string | null = null;
  private readonly records = new Map<string, { readonly name: RecordName; version: number }>();
  /** The facts of each answer with no version the view served (`servedFactsOf`), by the key the view keeps it under. */
  private readonly facts = new Map<string, string>();

  /** The same reading for a view opened again after its own send, so another signer's change meanwhile is never taken in. */
  copy(): Baseline {
    const next = new Baseline();
    next.directory = this.directory;
    next.holders = this.holders;
    next.lagging = this.lagging;
    for (const [key, r] of this.records) next.records.set(key, { name: r.name, version: r.version });
    for (const [key, f] of this.facts) next.facts.set(key, f);
    return next;
  }

  /** Moves who holds the company by this side's own send, keeping the reading before it while the indexer may lag. */
  moveHolders(to: string): void {
    if (this.holders === to) return;
    this.lagging = this.holders;
    this.holders = to;
  }

  /** The newest version entered of `name`, as the view served it. A record served twice keeps the first it served. */
  served(name: RecordName, version: number): void {
    const key = recordKeyOf(name);
    if (!this.records.has(key)) this.records.set(key, { name: nameOnly(name), version });
  }

  /**
   * A record an earlier step read at `version`: the check compares with the lower of that and what this view served, so a
   * read before can only make the check stricter.
   */
  readBefore(name: RecordName, version: number): void {
    const key = recordKeyOf(name);
    const there = this.records.get(key);
    this.records.set(key, {
      name: nameOnly(name),
      version: there === undefined ? version : Math.min(there.version, version)
    });
  }

  /** The facts of an answer with no version, as first served under `key`; a later read of it keeps the first. */
  servedAs(key: string, facts: string): void {
    if (!this.facts.has(key)) this.facts.set(key, facts);
  }

  /** Lets go of the facts this side's own write changed: the next read of them is served afresh. */
  forgetFacts(match: (key: string) => boolean): void {
    for (const key of [...this.facts.keys()]) if (match(key)) this.facts.delete(key);
  }

  /** Every answer with no version served, and its facts. */
  factsServed(): readonly (readonly [string, string])[] {
    return [...this.facts];
  }

  /** Every record whose newest version the check asks for: the read grants first, then every record served. */
  names(): readonly RecordName[] {
    const grants = recordKeyOf(GRANTS_NAME);
    return [GRANTS_NAME, ...[...this.records].filter(([k]) => k !== grants).map(([, r]) => r.name)];
  }

  versionOf(name: RecordName): number | undefined {
    return this.records.get(recordKeyOf(name))?.version;
  }

  /**
   * Moves the baseline by one of the view's own writes, only by a step it alone accounts for, each at exactly the next
   * version; any other version that jumps is not taken as the view's own, so the next check stops on it.
   */
  acknowledged(w: RecordWrite, filer: string | null = null): void {
    if (w.to === 'directory' && this.directory !== null && w.filing.version === this.directory + 1)
      this.directory = w.filing.version;
    const own = (e: ManifestEntry): boolean =>
      w.to !== 'header' || (filer !== null && e.filedBy.publicKey.toLowerCase() === filer.toLowerCase());
    for (const e of [...enteredBy(w)].filter(own).sort((a, b) => a.version - b.version)) {
      const there = this.records.get(recordKeyOf(e));
      if (there === undefined || e.version <= there.version) continue;
      const read = e.store === 'directory' && this.directory !== null && e.version <= this.directory;
      if (e.version === there.version + 1 || read) there.version = e.version;
    }
  }
}

/** What the check reads afresh: the source, and who holds the company now as the view's door reads it. */
interface ProbeReads<H extends HoldersStanding> {
  readonly source: RecordSource;
  readonly holdersNow: () => Promise<H>;
  /** How the check waits between reads of who holds the company; a test passes its own. */
  readonly pause?: (ms: number) => Promise<void>;
}

const paused = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * Who holds the company now, read again while it still shows the reading before this side's own send, for as long as a
 * call sent is waited for on the chain; still not shown after that, the read stands and the check stops on it.
 */
async function holdersCaughtUp<H extends HoldersStanding>(
  reads: ProbeReads<H>,
  base: Baseline,
  first: H
): Promise<{ readonly holders: H; readonly waited: boolean }> {
  let now = first;
  let waited = 0;
  for (
    ;
    base.lagging !== null && holdersStandingOf(now) === base.lagging && waited < LANDED_WITHIN_MS;
    waited += LANDED_EVERY_MS
  ) {
    await (reads.pause ?? paused)(LANDED_EVERY_MS);
    now = await reads.holdersNow();
  }
  if (holdersStandingOf(now) === base.holders) base.lagging = null;
  return { holders: now, waited: waited > 0 };
}

/** The key the view keeps an answer with no version under, and the facts the check compares of it, by what it is. */
export const FACT_KEY = Object.freeze({
  account: 'account',
  invites: 'list:invites',
  handover: (person: string): string => `handover:${person}`,
  vendorHandover: (vendor: string): string => `vendor-handover:${vendor}`
});

const HANDOVER = 'handover:';
const VENDOR_HANDOVER = 'vendor-handover:';

/** What the check calls an answer with no version that moved. */
const factMoved = (key: string): string =>
  key === FACT_KEY.account
    ? "the company's account"
    : key === FACT_KEY.invites
      ? "the company's invitations"
      : key.startsWith(HANDOVER)
        ? `what ${key.slice(HANDOVER.length)} handed over`
        : `what the vendor ${key.slice(VENDOR_HANDOVER.length)} handed over`;

/** The facts of every answer with no version served, read again from the source itself, never from a kept answer. */
async function factsNow(
  source: RecordSource,
  served: readonly (readonly [string, string])[]
): Promise<ReadonlyMap<string, string>> {
  const keys = served.map(([key]) => key);
  const people = keys.filter((k) => k.startsWith(HANDOVER)).map((k) => k.slice(HANDOVER.length));
  const vendors = keys.filter((k) => k.startsWith(VENDOR_HANDOVER)).map((k) => k.slice(VENDOR_HANDOVER.length));
  const ofOne = async (
    key: string,
    fact: ServedFact,
    read: () => Promise<unknown>
  ): Promise<readonly (readonly [string, string])[]> =>
    keys.includes(key) ? [[key, servedFactsOf(fact, await read())]] : [];
  const [account, invites, handed, vendorsHanded] = await Promise.all([
    ofOne(FACT_KEY.account, 'account', () => source.account()),
    ofOne(FACT_KEY.invites, 'invites', () => source.list('invites')),
    inParts(people, (part) => source.handovers(part)),
    inParts(vendors, (part) => source.vendorHandovers(part))
  ]);
  return new Map([
    ...account,
    ...invites,
    ...people.map((p, i) => [FACT_KEY.handover(p), servedFactsOf('handover', handed[i])] as const),
    ...vendors.map((v, i) => [FACT_KEY.vendorHandover(v), servedFactsOf('vendor-handover', vendorsHanded[i])] as const)
  ]);
}

/** The directory's filings, the newest version of each record named and the facts of every answer served, read now. */
const readNow = <H extends HoldersStanding>(
  reads: ProbeReads<H>,
  names: readonly RecordName[],
  served: readonly (readonly [string, string])[]
) =>
  Promise.all([
    reads.source.filings(),
    inParts(names, (part) => reads.source.newest(part)),
    factsNow(reads.source, served)
  ]);

/**
 * Reads again everything the baseline holds and refuses with `CompanyChangedMeanwhile` when any of it moved since `base`
 * was taken; otherwise answers who holds the company as it read it.
 */
export async function probe<H extends HoldersStanding>(reads: ProbeReads<H>, base: Baseline): Promise<H> {
  if (base.directory === null || base.holders === null)
    throw new Error('the company was not read before this check, so nothing is written or sent');
  const names = base.names();
  const served = base.factsServed();
  const [first, read] = await Promise.all([readNow(reads, names, served), reads.holdersNow()]);
  const { holders, waited } = await holdersCaughtUp(reads, base, read);
  const [filings, newest, facts] = waited ? await readNow(reads, names, served) : first;
  const moved: string[] = [];
  if (base.directory !== directoryVersionOf(filings)) moved.push("the company's directory");
  if (base.holders !== holdersStandingOf(holders))
    moved.push(
      seatsIn(base.holders) === seatsIn(holdersStandingOf(holders))
        ? 'who holds the company on the chain'
        : SIGNERS_MOVED
    );
  names.forEach((name, i) => {
    const was = base.versionOf(name);
    if (was !== undefined && was !== newest[i]) moved.push(`${name.kind} ${name.id}`);
  });
  for (const [key, was] of served) if (facts.get(key) !== was) moved.push(factMoved(key));
  if (moved.length > 0) throw new CompanyChangedMeanwhile(moved);
  return holders;
}
