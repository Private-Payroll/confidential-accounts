/**
 * Where the company's payments are proved, as this device reads it: by a service only while the newest recorded choice,
 * never an older one, names it and meets every condition below; otherwise by this device, which says why.
 */
import { canonical, type Hex } from 'vaults-core/core/crypto.js';
import {
  COMPANY_PROVER_RECORD,
  type CompanyProver,
  ON_THIS_DEVICE,
  openCompanyProver,
  type ProverChoice,
  type ProvingService
} from 'vaults-core/midnight/company-prover-record.js';
import { mayFileTheRecord } from 'vaults-core/midnight/filing-refusal.js';
import { companyRecordEntry, recordKeyOf } from 'vaults-core/midnight/record-manifest.js';
import type { HeldVersion } from 'vaults-core/midnight/records-held.js';
import {
  fromCompanyWire,
  type SealedCompanyRecord,
  verifiedCompanyFiler
} from 'vaults-core/midnight/sealed-record-wire.js';
import { companyRecordKey, notOnTheChainNow } from 'vaults-core/midnight/seat-directory.js';

import type { ServiceReach } from './company-service-here.js';
import { versionsWithheldIn } from './signed-record-here.js';
import { saidWithoutStop } from './vault-info-here.js';
import { type DirectoryHere, judgeIn } from './vault-page-doors.js';

/** How long after an admin signs a service its choice may be recorded: one shown later was given up. */
const RECORDED_WITHIN_MS = 24 * 60 * 60 * 1000;

/** Where the choice stands once an admin filed it, as the wallet's act tells the page. */
export const PROVER_STATE = { inForce: 'in-force', notRecorded: 'not-recorded', unread: 'unread' } as const;

/** A choice, and the seat whose admin made it. */
interface ChosenBy<C extends CompanyProver = CompanyProver> {
  readonly choice: C;
  readonly seat: string;
}

/** Why the newest recorded choice, a service, is not used: an admin chooses again to use it. */
type ServiceNotUsed = 'recorded-too-late' | 'before-a-recovery' | 'before-a-removal' | 'over-another-choice';

/** What the next version is filed with: its number, the digest it is chosen over, and the directory it was read in. */
export interface NextProverVersion {
  readonly version: number;
  readonly over: Hex | null;
  readonly here: DirectoryHere;
}

/** Where payments are proved, and all a screen says of it. */
interface ProverHere {
  /** The choice in force, or null where none is and payments are proved on this device. */
  readonly inForce: ChosenBy | null;
  /** The digest of the newest recorded version, or null when none is recorded. */
  readonly recorded: Hex | null;
  /** Why the choice could not be read, so payments are proved on this device; null when it was. */
  readonly unread: string | null;
  /** The newest recorded choice where it is a service that is not used, and no newer choice waits over it. */
  readonly notUsed: (ChosenBy<ProvingService> & { readonly why: ServiceNotUsed }) | null;
  /**
   * The newest choice not recorded yet. `until` is the last moment a service may still be recorded; it is null for the
   * device, which is used as soon as that choice is seen.
   */
  readonly waiting: (ChosenBy & { readonly digest: Hex; readonly until: number | null }) | null;
  /** Null while no next version may be filed: the company was not read, or a named version was held back. */
  readonly next: NextProverVersion | null;
}

const NONE: ProverHere = Object.freeze({
  inForce: null,
  recorded: null,
  unread: null,
  notUsed: null,
  waiting: null,
  next: null
});

const RECORD = { store: 'company' as const, ...COMPANY_PROVER_RECORD };
const KEY = recordKeyOf(RECORD);
const FILED_UNDER = companyRecordKey(RECORD.kind, RECORD.id);

const MISSING = (version: number): string =>
  `the company's records name version ${version} of where payments are proved and the service did not give it. ` +
  'Reload, and if it happens again the service is withholding it';
const OTHER_BYTES = (version: number): string =>
  `version ${version} of where payments are proved was not given as the company's records name it`;
const NOT_AN_ADMINS = (version: number): string =>
  `version ${version} of where payments are proved was not filed by a seat that was an admin's when it was recorded`;
const NOT_LANDED = (version: number): string =>
  `when version ${version} of where payments are proved was recorded could not be read`;

const isService = (c: CompanyProver): c is ProvingService => c.prover !== 'device';

/** One version read whole: what it says, and which seat's admin filed it. */
interface Read {
  readonly said: ProverChoice;
  readonly seat: string;
}

/** Reads one version the company's records name, as they name it: `at` is null for one still to be recorded. */
const readerOf =
  (served: readonly SealedCompanyRecord[], here: DirectoryHere, opener: ServiceReach['opener']) =>
  (named: { readonly version: number; readonly digest: Hex }, at: HeldVersion | null): Read => {
    const { version } = named;
    const rec = served.find((r) => r.version === version && companyRecordEntry(r).digest === named.digest);
    if (rec === undefined) throw new Error(OTHER_BYTES(version));
    const filer = verifiedCompanyFiler(rec);
    const refused = judgeIn(here).refusal(
      filer,
      RECORD.kind,
      FILED_UNDER,
      companyRecordEntry(rec),
      false,
      rec.keyEpoch
    );
    if (refused !== null) throw new Error(refused.says);
    /* Who may file is asked of the seats as they were then; whether that seat is still held is asked of the newest choice. */
    const dir = at === null ? here.dir : here.at(at.dirVersion, here.records.held)?.dir;
    const seat = dir?.seats.find((x) => x.signingKey === filer?.toLowerCase());
    if (seat === undefined || !mayFileTheRecord(seat, RECORD.kind, FILED_UNDER))
      throw new Error(NOT_AN_ADMINS(version));
    return { said: openCompanyProver(rec, opener), seat: seat.seat };
  };

/**
 * Whether a seat of the company signed a version. An honest service may keep such a version at its number even though
 * no record names it.
 */
const signedByASeat = (here: DirectoryHere, rec: SealedCompanyRecord): boolean => {
  const filer = verifiedCompanyFiler(rec)?.toLowerCase();
  return filer !== undefined && here.dir.seats.some((x) => x.signingKey === filer);
};

/**
 * The next free number after `newest`, skipping each following number that a seat signed. A number that leaves a gap
 * was made up by the service and is ignored.
 */
const numberAfter = (here: DirectoryHere, served: readonly SealedCompanyRecord[], newest: number): number => {
  const held = new Set(served.filter((r) => signedByASeat(here, r)).map((r) => r.version));
  let next = newest + 1;
  while (held.has(next)) next += 1;
  return next;
};

/**
 * Why a recorded service does not count, or null when it does: it must be recorded soon after it was signed, and
 * directly over the version it names.
 */
const lapsedWhy = async (
  here: DirectoryHere,
  said: ProverChoice,
  at: HeldVersion,
  before: HeldVersion | undefined
): Promise<{
  readonly why: ServiceNotUsed | null;
  readonly recoveredSince: boolean;
  readonly landedAt: number | null;
}> => {
  if (said.over !== (before?.digest ?? null))
    return { why: 'over-another-choice', recoveredSince: false, landedAt: null };
  /* A choice signed at the recovery's own block was made by a wallet that had seen the recovery. */
  const signedBefore = said.signedAt < (here.records.lastRecovery ?? 0);
  const landed = (await here.records.landedOf?.(at.batch)) ?? null;
  if (landed === null) throw new Error(NOT_LANDED(at.version));
  const near = Math.abs(landed.at - said.signedAt) <= RECORDED_WITHIN_MS;
  return {
    why: near ? null : 'recorded-too-late',
    recoveredSince: landed.recoveredSince || signedBefore,
    landedAt: landed.at
  };
};

const REMOVALS_UNREAD =
  'when a signer was last removed from the company could not be read, so the service chosen for its proofs is not used';

/**
 * Whether a removal undid the choice of a service: the seat that chose it is held no more, or it is the company's own
 * address, which somebody who left may run, and it was not both signed and recorded after the last removal.
 */
const undoneByARemoval = (
  here: DirectoryHere,
  { choice, signedAt }: { readonly choice: ProvingService; readonly signedAt: number },
  seat: string,
  landedAt: number | null
): boolean => {
  const chooser = here.dir.seats.find((x) => x.seat === seat);
  if (chooser === undefined || notOnTheChainNow(chooser, here.holders) !== null) return true;
  if (choice.prover !== 'own') return false;
  const { lastRemoval } = here.records;
  if (lastRemoval === undefined) throw new Error(REMOVALS_UNREAD);
  /* A choice in the removal's own block is taken as made before it, since the order within a block is not read. */
  return lastRemoval !== null && (landedAt === null || landedAt <= lastRemoval || signedAt < lastRemoval);
};

/** The newest recorded choice, judged: in force, or a service that is not used. */
async function recordedIn(
  here: DirectoryHere,
  history: readonly HeldVersion[],
  read: ReturnType<typeof readerOf>
): Promise<Pick<ProverHere, 'inForce' | 'notUsed'>> {
  const top = history.at(-1);
  if (top === undefined) return { inForce: null, notUsed: null };
  const { said, seat } = read(top, top);
  const { choice } = said;
  if (!isService(choice)) return { inForce: { choice, seat }, notUsed: null };
  const { why, recoveredSince, landedAt } = await lapsedWhy(here, said, top, history.at(-2));
  const notUsedWhy = (): ServiceNotUsed | null => {
    if (why !== null) return why;
    if (recoveredSince) return 'before-a-recovery';
    return undoneByARemoval(here, { choice, signedAt: said.signedAt }, seat, landedAt) ? 'before-a-removal' : null;
  };
  const not = notUsedWhy();
  return not === null
    ? { inForce: { choice, seat }, notUsed: null }
    : { inForce: null, notUsed: { choice, seat, why: not } };
}

/** Everything the versions served say, by the company's records as `here` holds them. */
async function proverFrom(
  served: readonly SealedCompanyRecord[],
  here: DirectoryHere,
  opener: ServiceReach['opener']
): Promise<ProverHere> {
  const withheld = versionsWithheldIn(here, served, COMPANY_PROVER_RECORD, MISSING, judgeIn(here).withheld);
  if (withheld !== null) return { ...NONE, unread: withheld };
  const history = here.records.history.get(KEY) ?? [];
  const recorded = history.at(-1)?.digest ?? null;
  const toCome = here.records.notYetAnchored
    .filter((e) => recordKeyOf(e) === KEY)
    .sort((a, b) => a.version - b.version);
  const newest = toCome.at(-1) ?? history.at(-1);
  const next: NextProverVersion = {
    version: numberAfter(here, served, newest?.version ?? 0),
    over: newest?.digest ?? null,
    here
  };
  const read = readerOf(served, here, opener);
  try {
    const now = await recordedIn(here, history, read);
    const come = toCome.map((e) => read(e, null));
    const last = come.at(-1);
    const waiting =
      last === undefined
        ? null
        : {
            choice: last.said.choice,
            seat: last.seat,
            digest: toCome.at(-1)!.digest,
            until: isService(last.said.choice) ? last.said.signedAt + RECORDED_WITHIN_MS : null
          };
    /* Turning a service off is obeyed before it is recorded; turning one on never is. */
    const off = [...come].reverse().find((x) => !isService(x.said.choice));
    const inForce = off === undefined ? now.inForce : { choice: ON_THIS_DEVICE, seat: off.seat };
    return { inForce, notUsed: waiting === null ? now.notUsed : null, recorded, waiting, unread: null, next };
  } catch (e) {
    return { ...NONE, recorded, unread: saidWithoutStop(e), next };
  }
}

/** Every version of the choice the service gives, unchecked but for its shape. */
async function versionsServed(r: ServiceReach): Promise<readonly SealedCompanyRecord[]> {
  const { kind, id } = COMPANY_PROVER_RECORD;
  const [given] = await r.records([{ kind, id, every: true }]);
  const versions = typeof given === 'object' && given !== null && 'versions' in given ? given.versions : undefined;
  return Array.isArray(versions)
    ? versions.map((m) => fromCompanyWire(m, { company: r.accountId, kind, id }).sealed)
    : [];
}

const directoryWithTheChoice = (r: ServiceReach): Promise<DirectoryHere> =>
  r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster)({ records: [RECORD] });

const namesAChoice = ({ records }: DirectoryHere): boolean =>
  (records.history.get(KEY) ?? []).length > 0 || records.notYetAnchored.some((e) => recordKeyOf(e) === KEY);

/**
 * Reads where the company's payments are proved. When the records name no choice, the service is asked nothing more,
 * unless `toFile` is set: a version that a seat signed and no record names still uses up its number.
 */
export async function companyProverHere(r: ServiceReach, o: { readonly toFile?: boolean } = {}): Promise<ProverHere> {
  try {
    const here = await directoryWithTheChoice(r);
    if (!namesAChoice(here) && o.toFile !== true) return NONE;
    return await proverFrom(await versionsServed(r), here, r.opener);
  } catch (e) {
    return { ...NONE, unread: saidWithoutStop(e) };
  }
}

/** The services a company used in the past, for a screen that says what each may still read. */
interface ProversBefore {
  /** Newest first, without the one in force: each may keep what it was given. */
  readonly servedBefore: readonly ProvingService[];
  /** Whether a version did not open here, so `servedBefore` may leave a service out. */
  readonly earlierUnread: boolean;
}

/** The services a recovery gave up: signed before it by a seat, and named by the records no more. */
const servicesGivenUp = (
  here: DirectoryHere,
  served: readonly SealedCompanyRecord[],
  opener: ServiceReach['opener']
): readonly ProvingService[] => {
  const { history, notYetAnchored, lastRecovery } = here.records;
  const named = new Set([...(history.get(KEY) ?? []), ...notYetAnchored].map((v) => v.digest));
  return served.flatMap((rec) => {
    if (named.has(companyRecordEntry(rec).digest) || !signedByASeat(here, rec)) return [];
    try {
      const { choice, signedAt } = openCompanyProver(rec, opener);
      return isService(choice) && signedAt < (lastRecovery ?? 0) ? [choice] : [];
    } catch {
      return []; /* a version that does not open here names no service to say */
    }
  });
};

/** The services among the recorded versions, and those a recovery `gaveUp`, that were in force once, each once. */
async function servicesUsed(
  here: DirectoryHere,
  gaveUp: readonly ProvingService[],
  history: readonly HeldVersion[],
  read: ReturnType<typeof readerOf>,
  inForce: CompanyProver | null
): Promise<ProversBefore> {
  const used = new Map<string, ProvingService>();
  let earlierUnread = false;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const at = history[i]!;
    try {
      const { said } = read(at, at);
      const { choice } = said;
      if (!isService(choice) || (await lapsedWhy(here, said, at, history[i - 1])).why !== null) continue;
      const name = canonical(choice);
      if (inForce === null || canonical(inForce) !== name) used.set(name, used.get(name) ?? choice);
    } catch {
      /* One version that does not open here hides no other: it is said as such. */
      earlierUnread = true;
    }
  }
  for (const choice of gaveUp)
    if (inForce === null || canonical(inForce) !== canonical(choice)) used.set(canonical(choice), choice);
  return { servedBefore: [...used.values()], earlierUnread };
}

/**
 * The services that proved the company's payments before the choice in force now (`inForce`). It reads every version
 * ever recorded, so it is asked only where the past is shown, never to pay.
 */
export async function companyProversBefore(r: ServiceReach, inForce: CompanyProver | null): Promise<ProversBefore> {
  try {
    const here = await directoryWithTheChoice(r);
    if (!namesAChoice(here) && (here.records.lastRecovery ?? null) === null)
      return { servedBefore: [], earlierUnread: false };
    const served = await versionsServed(r);
    const history = here.records.history.get(KEY) ?? [];
    return await servicesUsed(
      here,
      servicesGivenUp(here, served, r.opener),
      history,
      readerOf(served, here, r.opener),
      inForce
    );
  } catch {
    return { servedBefore: [], earlierUnread: true }; /* what was not read is said as such, never as no service */
  }
}
