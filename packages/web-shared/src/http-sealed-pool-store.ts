/**
 * The page's sealed stores for a vault's records and the company's own, read and filed through the company's view;
 * every filing is signed here, and a version read is believed only when a seat the directory names signed it.
 */
import type { Hex } from '../../../src/core/crypto.js';
import { companyRecordEntry, signedWithItsEntry, vaultRecordEntry } from '../../../src/midnight/record-manifest.js';
import type { RecordsAsked } from '../../../src/midnight/records-held.js';
import {
  assertWireVault,
  fromWire,
  signFiling,
  toWire,
  verifiedFiler,
  type WireRecord
} from '../../../src/midnight/sealed-record-wire.js';
import {
  type CompanyRecordKind,
  fromCompanyWire,
  SEALED_UNDER_PURPOSE,
  type SealedCompanyRecord,
  toCompanyWire,
  verifiedCompanyFiler
} from '../../../src/midnight/sealed-record-wire.js';
import { companyRecordKey, vaultRecordKey } from '../../../src/midnight/seat-directory.js';
import {
  type FiledPoolVersion,
  type PassedOverVersion,
  type SealedPool,
  type SealedPoolStore,
  VaultPoolVersionAlreadyFiled,
  VaultRecordRefused,
  whyThisIsNotASealedPool
} from '../../../src/midnight/vault-pool.js';
import { CompanyChangedMeanwhile, ViewEnded } from './company-view-probe.js';
import { type RecordsEntered, recordsEnteredFor } from './record-entered-here.js';
import type { CompanyRecordAsked, RecordRouteKind, RecordWrite } from './records-source.js';
import {
  filesThrough,
  type FilingJudge,
  type FreshJudge,
  type ReadsThroughTheView,
  type ThroughTheView
} from './sealed-store-reach.js';
import { FilingNotBelieved, ReadFilesNothing, RecordWithheld } from './sealed-store-refusals.js';
import {
  filedTogether,
  notSentInTheBatch,
  type RecordFiling,
  type VaultFiling,
  vaultFilingNotSent
} from './vault-records-filed-together.js';

export {
  filesThrough,
  type FilingJudge,
  type FreshJudge,
  readsJoinedIn,
  type ReadsThroughTheView,
  type ThroughTheView
} from './sealed-store-reach.js';
export { FilingNotBelieved, ReadFilesNothing, RecordWithheld } from './sealed-store-refusals.js';

/** Whether a value read off an answer is an object whose fields can be read. */
const isFields = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === 'object' && v !== null;

/** One field of a value read off an answer, or undefined where the value is not an object. */
const fieldOf = (v: unknown, field: string): unknown => (isFields(v) ? v[field] : undefined);

/** The message a thrown value carries, or the value itself as text. */
const messageOf = (cause: unknown): string => {
  const message = fieldOf(cause, 'message');
  return message === undefined || message === null ? String(cause) : String(message);
};

/** What the service said when it refused a filing sent through the view, when the refusal carries its answer. */
const refusalOf = (cause: unknown): Readonly<Record<string, unknown>> | null => {
  const body = fieldOf(cause, 'body');
  return isFields(body) ? body : null;
};

/** Whether a filing through the view was stopped before anything was sent: the company changed, or the view had ended. */
const stoppedBeforeSending = (cause: unknown): boolean =>
  cause instanceof CompanyChangedMeanwhile || cause instanceof ViewEnded;

/** The status a read through the view stands for: the record's own read, answered. */
const ANSWERED = 200;

/** The reason a refusal's answer gives, or that it gave none. */
const said = (body: unknown): string => {
  const e = fieldOf(body, 'error');
  return typeof e === 'string' ? e : 'no reason given';
};

/**
 * How a filing sent through the view failed: refused and not filed when nothing was sent or the service answered 4xx;
 * otherwise (a 5xx, no status or no answer) not confirmed, since it may have been filed.
 */
const filingFailureOf = (
  cause: unknown
): { readonly refused: true; readonly status: number | null; readonly why: string } | { readonly refused: false } => {
  const told = fieldOf(cause, 'status');
  const status = typeof told === 'number' ? told : null;
  if (fieldOf(cause, 'thisSendNotSent') !== true && !(status !== null && status >= 400 && status < 500))
    return { refused: false };
  const body = refusalOf(cause);
  return {
    refused: true,
    status,
    why: body === null ? String(fieldOf(cause, 'message') ?? 'no reason given') : said(body)
  };
};

/**
 * Whether the version the service told taken holds these bytes, read back through the view: undefined when it could not
 * be read; `takenIn` finds the version in the answer, and `digestOf` digests it.
 */
const takenVersionHolds = async (
  every: () => Promise<unknown>,
  takenIn: (answer: unknown) => unknown,
  digestOf: (taken: unknown) => string,
  digest: string
): Promise<boolean | undefined> => {
  try {
    const taken = takenIn(await every());
    return taken === undefined ? undefined : digestOf(taken) === digest;
  } catch {
    /* A read that failed, or a view the refused filing ended, is no reading: whose version it is stays unknown. */
    return undefined;
  }
};

/**
 * A store that can list the versions of a vault's record the company's records believe, and name each one they refuse,
 * with why (`HttpSealedPoolStore.versionsBelieved`).
 */
interface ListsBelieved {
  versionsBelieved(vault: string): Promise<{
    readonly versions: readonly (FiledPoolVersion | PassedOverVersion)[];
    readonly refused: readonly { readonly version: number; readonly why: string }[];
  }>;
}

/**
 * Every version of a vault's record the company's records believe, each refused one named, from a store that can say
 * so; any other store holds only what was filed through it, so all its versions are taken.
 */
export async function versionsBelievedOf(
  store: SealedPoolStore & Partial<ListsBelieved>,
  vault: string
): ReturnType<ListsBelieved['versionsBelieved']> {
  return typeof store.versionsBelieved === 'function'
    ? store.versionsBelieved(vault)
    : { versions: await store.versions(vault), refused: [] };
}

/**
 * Every version of a vault's record as filed, not checked for who filed it, for a reader that uses nothing in it before
 * the chain vouches for it; any other store gives its every version.
 */
export async function versionsAsFiledOf(
  store: SealedPoolStore & { versionsAsFiled?(vault: string): Promise<readonly FiledPoolVersion[]> },
  vault: string
): Promise<readonly (FiledPoolVersion | PassedOverVersion)[]> {
  return typeof store.versionsAsFiled === 'function' ? store.versionsAsFiled(vault) : store.versions(vault);
}

/**
 * A read judged, and judged once more over a fresh held answer when the judge says it may be behind
 * (`FilingJudge.heldBehind`); a second refusal refuses, as does any other.
 */
const judgedOnce = async <T>(
  judge: FreshJudge,
  asked: RecordsAsked | undefined,
  reach: Pick<ThroughTheView, 'heldAgain'>,
  use: (judge: FilingJudge) => T | Promise<T>
): Promise<T> => {
  const first = await judge(asked);
  try {
    return await use(first);
  } catch (e) {
    if (!(e instanceof FilingNotBelieved) || first.heldBehind?.(e.why) !== true || reach.heldAgain === undefined)
      throw e;
    await reach.heldAgain();
    return use(await judge(asked));
  }
};

export class HttpSealedPoolStore implements SealedPoolStore, ListsBelieved {
  /* A store given a view it cannot file through is given no signing secret either: it only reads. */
  constructor(record: WireRecord, joined: ThroughTheView, signWith: Hex | null, judge: FreshJudge);
  constructor(record: WireRecord, joined: ReadsThroughTheView, signWith: null, judge: FreshJudge);
  constructor(
    private readonly record: WireRecord,
    /** The company's view the newest version and every version are read through, and every filing is sent through. */
    private readonly joined: ThroughTheView | ReadsThroughTheView,
    /**
     * The signing secret of the signer this device files as. It is used here and sent nowhere. Null makes a store that
     * only reads (`recordsReadHere`): every read is the same, and `put` refuses before anything is sent.
     */
    private readonly signWith: Hex | null,
    /** Who this device believes filed a version, asked afresh for each read. */
    private readonly judge: FreshJudge
  ) {
    if (signWith !== null && (typeof signWith !== 'string' || !/^[0-9a-f]{64}$/u.test(signWith))) {
      throw new Error('a sealed record is filed signed, and this device was given no signing key to sign it with.');
    }
  }

  private refuse(what: string, status: number, body: unknown): never {
    throw new Error(
      `this vault's ${this.record} could not be ${what} (the server answered ${status}: ${said(body)}). ` +
        'That is not a record holding nothing. Nothing has been changed on this device; try again once ' +
        'the server answers.'
    );
  }

  async get(vault: string): Promise<SealedPool | null> {
    assertWireVault(vault);
    /* A version this step holds back to file with the rest of its batch is the newest it builds on. */
    const held = filesThrough(this.joined) ? this.joined.held?.newestHeld(this.record, vault) : undefined;
    if (held !== undefined) return held;
    const b = await this.read(vault, false);
    if (fieldOf(b, 'record') !== this.record || !isFields(b) || !('filed' in b))
      this.refuse('read', ANSWERED, { error: 'the answer is not about this record' });
    const newest = b['filed'] === null ? null : fromWire(b['filed'], { vault, record: this.record }).sealed;
    const read = await judgedOnce(this.judge, this.asked(vault), this.joined, (judge) => {
      if (newest === null) return { found: this.absent(vault, judge) };
      if (this.pastItsBoundary(newest, judge)) return null;
      this.passedTo.delete(vault);
      return { found: this.believed(newest, judge, true) };
    });
    if (read !== null) return read.found;
    /* The newest version filed is one no device believes: the newest below it that stands is this record's newest. */
    const all = await this.versions(vault);
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const v = all[i]!;
      if (v.neverEntered !== true) return v.sealed;
    }
    return null;
  }

  /**
   * For each vault whose last read passed over versions no device believes, the newest version filed: no write is
   * built on that read until the record is filed again from what the chain vouches for (`passedOverAbove`).
   */
  private readonly passedTo = new Map<string, number>();

  filedPast(vault: string): number | undefined {
    return this.passedTo.get(vault);
  }

  /** Whether `rec` was filed by a seat past the boundary its leaving keeps (`FilingJudge.pastItsBoundary`). */
  private pastItsBoundary(rec: SealedPool, judge: FilingJudge): boolean {
    return (
      judge.pastItsBoundary?.(verifiedFiler(this.record, rec), vaultRecordKey(rec.vault, this.record), rec.version) ===
      true
    );
  }

  /** What a read of one vault's record asks to have proven: that record. */
  private asked(vault: string): RecordsAsked {
    return { records: [{ store: 'vault', kind: this.record, id: vault }] };
  }

  /** Nothing, when the service gave no version and the company's records name none; refused as withheld when they do. */
  private absent(vault: string, judge: FilingJudge): null {
    const why = judge.withheld?.({ store: 'vault', kind: this.record, id: vault }) ?? null;
    if (why !== null) throw new RecordWithheld(this.record, why);
    return null;
  }

  // The record, if a seat this device believes filed it and it is what the head on chain holds, as the newest when it
  // is read as the newest; refused otherwise.
  private believed(rec: SealedPool, judge: FilingJudge, newest: boolean): SealedPool {
    const why = judge(
      verifiedFiler(this.record, rec),
      this.record,
      vaultRecordKey(rec.vault, this.record),
      vaultRecordEntry(this.record, rec),
      newest
    );
    if (why !== null) throw new FilingNotBelieved(this.record, rec.version, why);
    return rec;
  }

  /**
   * Every version as filed, not checked for who filed it: only for finding content the chain itself vouches for, such
   * as a nonce secret whose commitment is the vault's, so a seated signer can file it again under its own seat.
   */
  async versionsAsFiled(vault: string): Promise<readonly FiledPoolVersion[]> {
    return (await this.listed(vault)).map((f) => ({ version: f.wire.version, sealed: f.sealed }));
  }

  /**
   * As `versions`, except that a version the company's records do not believe is left out and named in `refused`, so a
   * rebuild of the vault's notes keeps every other version; every other reader takes `versions`, which refuses.
   */
  async versionsBelieved(vault: string): ReturnType<ListsBelieved['versionsBelieved']> {
    const filed = await this.listed(vault);
    const first = await this.judge(this.asked(vault));
    const sorted = this.sortedBy(vault, filed, first);
    /* A version refused as newer than the held answer is judged once more over a fresh one (`judgedOnce`). */
    if (!sorted.refused.some((r) => first.heldBehind?.(r.why) === true) || this.joined.heldAgain === undefined)
      return sorted;
    await this.joined.heldAgain();
    return this.sortedBy(vault, filed, await this.judge(this.asked(vault)));
  }

  /** `versionsBelieved`'s list, judged by `judge`. */
  private sortedBy(
    vault: string,
    filed: Awaited<ReturnType<HttpSealedPoolStore['listed']>>,
    judge: FilingJudge
  ): Awaited<ReturnType<ListsBelieved['versionsBelieved']>> {
    /* No version given, where the company's records name one, is a list withheld, not an empty one. */
    if (filed.length === 0) return { versions: this.absent(vault, judge) ?? [], refused: [] };
    // A list cut short is refused; a version passed over, or past its leaving seat's boundary, is said without its bytes
    // and is never the newest.
    const passed = filed.map(
      (f, i) =>
        (i < filed.length - 1 &&
          judge.neverEntered?.({ store: 'vault', kind: this.record, id: vault, version: f.wire.version }) === true) ||
        this.pastItsBoundary(f.sealed, judge)
    );
    const newest = passed.lastIndexOf(false);
    if (newest < filed.length - 1) this.passedTo.set(vault, filed[filed.length - 1]!.wire.version);
    else this.passedTo.delete(vault);
    const versions: (FiledPoolVersion | PassedOverVersion)[] = [];
    const refused: { version: number; why: string }[] = [];
    filed.forEach((f, i) => {
      if (passed[i]) {
        versions.push({ version: f.wire.version, neverEntered: true as const });
        return;
      }
      try {
        versions.push({ version: f.wire.version, sealed: this.believed(f.sealed, judge, i === newest) });
      } catch (e) {
        if (!(e instanceof FilingNotBelieved)) throw e;
        refused.push({ version: e.version, why: e.why });
      }
    });
    return { versions, refused };
  }

  /** Every version of this vault's record, as `versionsBelieved` reads them; refused whole when any one is not believed. */
  async versions(vault: string): Promise<readonly (FiledPoolVersion | PassedOverVersion)[]> {
    const { versions, refused } = await this.versionsBelieved(vault);
    if (refused.length > 0) throw new FilingNotBelieved(this.record, refused[0]!.version, refused[0]!.why);
    return versions;
  }

  /** One read of this record, its newest version or every version: joined with the company's other reads, or sent alone. */
  private read(vault: string, every: boolean): Promise<unknown> {
    return this.joined.vaultRecord(every ? { vault, record: this.record, every } : { vault, record: this.record });
  }

  private async listed(vault: string) {
    assertWireVault(vault);
    const b = await this.read(vault, true);
    const listedVersions: unknown = fieldOf(b, 'versions');
    if (fieldOf(b, 'record') !== this.record || !Array.isArray(listedVersions)) {
      this.refuse('listed', ANSWERED, { error: "the answer is not a list of this record's versions" });
    }
    const filed = listedVersions.map((m: unknown) => fromWire(m, { vault, record: this.record }));
    filed.forEach((f, i) => {
      if (f.wire.version !== i + 1) {
        this.refuse('listed', ANSWERED, {
          error: `the list names version ${f.wire.version} where version ${i + 1} belongs, so it is not every version, in order`
        });
      }
    });
    return filed;
  }

  /**
   * Files `rec` through the company's view, after its check that nothing moved, and enters it over the view's manifest;
   * where the view holds this step's filings back, it is sent with the rest of the batch.
   */
  async put(vault: string, rec: SealedPool): Promise<void> {
    assertWireVault(vault);
    const unusable = whyThisIsNotASealedPool(rec, vault);
    if (unusable !== null)
      throw new Error(`this is not a sealed record for this vault (${unusable}), so nothing is filed.`);
    const joined = this.joined;
    if (this.signWith === null || !filesThrough(joined)) throw new ReadFilesNothing(this.record, rec.version);
    const signed = signFiling(this.record, rec, this.signWith);
    const filing = this.filingOf(
      joined,
      vault,
      signed,
      recordsEnteredFor(joined.manifest, joined.company, this.signWith, joined.stops)
    );
    if (joined.held !== undefined) {
      joined.held.hold(filing);
      return;
    }
    const [alone] = await filedTogether(async ([w]) => [await joined.file(w!)], [filing]);
    if (alone!.status === 'rejected') throw alone!.reason;
  }

  /**
   * `signed` as a filing through the company's view; told the version is taken, it is read back, and another writer's
   * is a lost race (`VaultPoolVersionAlreadyFiled`); any failure that may have filed it is said so.
   */
  private filingOf(joined: ThroughTheView, vault: string, signed: SealedPool, entered: RecordsEntered): VaultFiling {
    const { version } = signed;
    const wire = toWire(this.record, signed);
    return {
      record: this.record,
      vault,
      sealed: signed,
      entered,
      entry: vaultRecordEntry(this.record, signed),
      write: { to: 'vault-record', vault, record: this.record, version, body: wire },
      answered: (answer) => {
        if (
          fieldOf(answer, 'filed') !== true ||
          fieldOf(answer, 'record') !== this.record ||
          fieldOf(answer, 'version') !== version ||
          fieldOf(answer, 'digest') !== wire.digest
        ) {
          throw this.notConfirmed(
            version,
            "the server's answer names a different record, version or body than the one sent"
          );
        }
      },
      refused: (cause) => this.refusedAs(joined, vault, wire, version, cause),
      notSent: () => vaultFilingNotSent(this.record, version)
    };
  }

  /** What a refusal of a version sent means; resolves only when the version the service holds is this one. */
  private async refusedAs(
    joined: ThroughTheView,
    vault: string,
    wire: ReturnType<typeof toWire>,
    version: number,
    cause: unknown
  ): Promise<void> {
    if (stoppedBeforeSending(cause)) throw cause;
    const refused = refusalOf(cause);
    if (refused?.['refused'] === 'not-the-next-version' && refused['version'] === version) {
      throw new Error(`version ${version} of this vault's ${this.record} was not filed: ${String(refused['why'])}`);
    }
    if (refused?.['refused'] === 'not-filed' && refused['version'] === version) {
      throw new VaultRecordRefused(
        `version ${version} of this vault's ${this.record} was refused and not filed: ${String(refused['why'])}`
      );
    }
    if (refused?.['refused'] === 'version-already-filed' && refused['version'] === version) {
      /* Whose version it is, read back through the step's view as it is opened again after the refusal, rather than assumed. */
      const mine = await takenVersionHolds(
        () => joined.vaultRecord({ vault, record: this.record, every: true }),
        (every) => {
          const versions: unknown = fieldOf(every, 'versions');
          return fieldOf(every, 'record') === this.record && Array.isArray(versions)
            ? versions[version - 1]
            : undefined;
        },
        (taken) => fromWire(taken, { vault, record: this.record, version }).wire.digest,
        wire.digest
      );
      if (mine === false) throw new VaultPoolVersionAlreadyFiled(vault, version);
      if (mine === true) return;
      throw this.notConfirmed(version, messageOf(cause), cause);
    }
    const failure = filingFailureOf(cause);
    if (!failure.refused) throw this.notConfirmed(version, messageOf(cause), cause);
    throw Object.assign(
      new VaultRecordRefused(
        `version ${version} of this vault's ${this.record} was refused and not filed (${failure.status ?? 'nothing sent'}: ${failure.why}).`
      ),
      { cause }
    );
  }

  private notConfirmed(version: number, why: string, cause?: unknown): Error {
    return new Error(
      `version ${version} of this vault's ${this.record} was not confirmed filed (${why}). It may have been ` +
        'filed: read the record again before deciding anything, and do not file the same change again on ' +
        'the assumption that it was not.',
      cause === undefined ? undefined : { cause }
    );
  }
}

/** The write of a signed company record through the records route. */
const writeOfRecord = (
  rec: SealedCompanyRecord & { readonly kind: RecordRouteKind },
  wire: ReturnType<typeof toCompanyWire>
): RecordWrite => ({ to: 'record', kind: rec.kind, id: rec.id, version: rec.version, body: wire });

/** Whether a record is one the company records route files (`RecordRouteKind`). */
const onTheRecordRoute = (rec: SealedCompanyRecord): rec is SealedCompanyRecord & { readonly kind: RecordRouteKind } =>
  rec.kind !== 'person' && rec.kind !== 'roster';

/** A version of a company record the company's records passed over, listed without its bytes so nothing opens it. */
interface CompanyVersionPassedOver {
  readonly company: string;
  readonly kind: CompanyRecordKind;
  readonly id: string;
  readonly version: number;
  readonly neverEntered: true;
}

/**
 * A company's own records, filed signed by this device's seat and believed only when a seat the directory names filed
 * them; given no signing key it only reads, and refuses to file (`ReadFilesNothing`).
 */
export class HttpCompanyRecordStore {
  /* A store given a view it cannot file through is given no signing secret either: it only reads. */
  constructor(company: string, joined: ThroughTheView, signWith: Hex | null, judge: FreshJudge);
  constructor(company: string, joined: ReadsThroughTheView, signWith: null, judge: FreshJudge);
  constructor(
    private readonly company: string,
    /** The company's view every read goes through, and every filing is sent through. */
    private readonly joined: ThroughTheView | ReadsThroughTheView,
    private readonly signWith: Hex | null,
    private readonly judge: FreshJudge
  ) {
    if (signWith !== null && (typeof signWith !== 'string' || !/^[0-9a-f]{64}$/u.test(signWith))) {
      throw new Error('a company record is filed signed, and this device was given no signing key to sign it with.');
    }
  }

  /** One read of a record, its newest version or every version, joined with the company's other reads. */
  private read(asked: CompanyRecordAsked): Promise<unknown> {
    return this.joined.companyRecord(asked);
  }

  private believed(rec: SealedCompanyRecord, judge: FilingJudge, newest: boolean): SealedCompanyRecord {
    /* Only a record sealed under the company's key is held to the key in force at its batch; others name no such key. */
    const sealedAt = SEALED_UNDER_PURPOSE[rec.kind] === undefined ? undefined : rec.keyEpoch;
    const why = judge(
      verifiedCompanyFiler(rec),
      rec.kind,
      companyRecordKey(rec.kind, rec.id),
      companyRecordEntry(rec),
      newest,
      sealedAt
    );
    if (why !== null) throw new FilingNotBelieved(`company's ${rec.kind} record`, rec.version, why);
    return rec;
  }

  /** Nothing, when the service gave no version and the company's records name none; refused as withheld when they do. */
  private absent(kind: CompanyRecordKind, id: string, judge: FilingJudge): null {
    const why = judge.withheld?.({ store: 'company', kind, id }) ?? null;
    if (why !== null) throw new RecordWithheld(`company's ${kind} record`, why);
    return null;
  }

  async get(kind: CompanyRecordKind, id: string): Promise<SealedCompanyRecord | null> {
    const b = await this.read({ kind, id });
    if (fieldOf(b, 'kind') !== kind || fieldOf(b, 'id') !== id || !isFields(b) || !('filed' in b)) {
      throw new Error(
        `this company's ${kind} record could not be read (the server answered ${ANSWERED}: ${said(b)}). That is not a record holding nothing.`
      );
    }
    return judgedOnce(this.judge, { records: [{ store: 'company', kind, id }] }, this.joined, (judge) =>
      b['filed'] === null
        ? this.absent(kind, id, judge)
        : this.believed(fromCompanyWire(b['filed'], { company: this.company, kind, id }).sealed, judge, true)
    );
  }

  /**
   * One version of a record, as the service holds it under that number, judged as that version and not as the newest:
   * what is read of a record filed once (a one-off), whatever later version anyone put over it.
   */
  async at(kind: CompanyRecordKind, id: string, version: number): Promise<SealedCompanyRecord | null> {
    const filed = await this.oneOfEvery(kind, id, version);
    const rec = filed === null ? null : fromCompanyWire(filed, { company: this.company, kind, id }).sealed;
    if (rec !== null && rec.version !== version)
      throw new Error(
        `the service gave version ${rec.version} of this company's ${kind} record where version ${version} was asked.`
      );
    return judgedOnce(this.judge, { records: [{ store: 'company', kind, id }] }, this.joined, (judge) =>
      rec === null ? this.absent(kind, id, judge) : this.believed(rec, judge, false)
    );
  }

  /**
   * One version of a record, found among every version the company's view read of it with the company's other reads:
   * what was filed at it, or null when none was. Which record and version it is, is checked where it is opened.
   */
  private async oneOfEvery(kind: CompanyRecordKind, id: string, version: number): Promise<unknown> {
    const every: unknown = fieldOf(await this.read({ kind, id, every: true }), 'versions');
    if (!Array.isArray(every)) {
      throw new Error(
        `version ${version} of this company's ${kind} record could not be read (the service did not answer with its versions). That is not a record holding nothing.`
      );
    }
    return every.find((w: unknown) => fieldOf(w, 'version') === version) ?? null;
  }

  async versions(
    kind: CompanyRecordKind,
    id: string
  ): Promise<readonly (SealedCompanyRecord | CompanyVersionPassedOver)[]> {
    const b = await this.read({ kind, id, every: true });
    const listedVersions: unknown = fieldOf(b, 'versions');
    if (!Array.isArray(listedVersions)) {
      throw new Error(
        `this company's ${kind} record could not be listed (the server answered ${ANSWERED}: ${said(b)}).`
      );
    }
    const filed = listedVersions.map((m: unknown) => fromCompanyWire(m, { company: this.company, kind, id }).sealed);
    filed.forEach((f, i) => {
      if (f.version !== i + 1)
        throw new Error(
          `the list names version ${f.version} where version ${i + 1} belongs, so it is not every version, in order.`
        );
    });
    return judgedOnce(this.judge, { records: [{ store: 'company', kind, id }] }, this.joined, (judge) => {
      if (filed.length === 0) return this.absent(kind, id, judge) ?? [];
      /* A version the company's records passed over is said as such, without its bytes; never the newest. */
      return filed.map((f, i) =>
        i < filed.length - 1 && judge.neverEntered?.({ store: 'company', kind, id, version: f.version }) === true
          ? { company: this.company, kind, id, version: f.version, neverEntered: true as const }
          : this.believed(f, judge, i === filed.length - 1)
      );
    });
  }

  async put(rec: SealedCompanyRecord): Promise<void> {
    const { joined, onRoute, wire } = this.signedToFile(rec);
    let b: unknown;
    try {
      b = await joined.file(writeOfRecord(onRoute, wire));
    } catch (cause) {
      return this.refusedAs(joined, onRoute, wire, cause);
    }
    this.answeredAs(onRoute, wire, b);
  }

  /**
   * `rec` signed as a filing of a batch sent through the company's view (`filedTogether`), entered with `entered` once
   * it is filed. Its answer and a refusal of it are taken as `put` takes them.
   */
  filingOf(rec: SealedCompanyRecord, entered: RecordsEntered): RecordFiling {
    const { joined, onRoute, wire } = this.signedToFile(rec);
    return {
      write: writeOfRecord(onRoute, wire),
      entry: companyRecordEntry(rec),
      entered,
      answered: (answer) => this.answeredAs(onRoute, wire, answer),
      refused: (cause) => this.refusedAs(joined, onRoute, wire, cause),
      notSent: () => new Error(notSentInTheBatch(`version ${rec.version} of this company's ${rec.kind} record`))
    };
  }

  /* `rec` signed with this seat's key for the company records route, and the view it is filed through; refused when it cannot be. */
  private signedToFile(rec: SealedCompanyRecord): {
    readonly joined: ThroughTheView;
    readonly onRoute: SealedCompanyRecord & { readonly kind: RecordRouteKind };
    readonly wire: ReturnType<typeof toCompanyWire>;
  } {
    if (rec.company !== this.company) throw new Error("that record is another company's, so nothing is filed.");
    const joined = this.joined;
    if (this.signWith === null || !filesThrough(joined)) throw new ReadFilesNothing(rec.kind, rec.version);
    /* The record route refuses a person and the roster, which are filed by their own routes: nothing is sent for either. */
    if (!onTheRecordRoute(rec))
      throw new Error(
        `a company's ${rec.kind} record is filed by its own route, never as a company record, so nothing is filed.`
      );
    return { joined, onRoute: rec, wire: toCompanyWire(signedWithItsEntry(rec, this.signWith)) };
  }

  /* Returns when the service's answer names this version and body as filed; otherwise it is not confirmed. */
  private answeredAs(rec: SealedCompanyRecord, wire: ReturnType<typeof toCompanyWire>, answer: unknown): void {
    if (
      fieldOf(answer, 'filed') === true &&
      fieldOf(answer, 'version') === rec.version &&
      fieldOf(answer, 'digest') === wire.digest
    )
      return;
    throw new Error(
      `version ${rec.version} of this company's ${rec.kind} record was not confirmed filed. It may have been filed: read it again before deciding anything.`
    );
  }

  /**
   * What a refusal of `wire` means: told taken, it resolves when the version read back holds these bytes and is a lost
   * race when it holds another writer's; otherwise refused and not filed, or not confirmed as `filingFailureOf` says.
   */
  private async refusedAs(
    joined: ThroughTheView,
    rec: SealedCompanyRecord & { readonly kind: RecordRouteKind },
    wire: ReturnType<typeof toCompanyWire>,
    cause: unknown
  ): Promise<void> {
    if (stoppedBeforeSending(cause)) throw cause;
    if (refusalOf(cause)?.['refused'] === 'version-already-filed') {
      /* Whose version it is, read back through the view as it is opened again after the refusal, rather than assumed. */
      const mine = await takenVersionHolds(
        () => joined.companyRecord({ kind: rec.kind, id: rec.id, every: true }),
        (every) => {
          const versions: unknown = fieldOf(every, 'versions');
          return Array.isArray(versions)
            ? versions.find((w: unknown) => fieldOf(w, 'version') === rec.version)
            : undefined;
        },
        (taken) =>
          fromCompanyWire(taken, { company: this.company, kind: rec.kind, id: rec.id, version: rec.version }).wire
            .digest,
        wire.digest
      );
      if (mine === true) return;
      if (mine === false) throw new VaultPoolVersionAlreadyFiled(rec.id, rec.version);
      throw new Error(
        `version ${rec.version} of this company's ${rec.kind} record was told taken, and whose it is could not be read. It may have been filed: read it again before deciding anything.`,
        { cause }
      );
    }
    const failure = filingFailureOf(cause);
    if (failure.refused) {
      throw new Error(
        `version ${rec.version} of this company's ${rec.kind} record was refused and not filed (${failure.status ?? 'nothing sent'}: ${failure.why}).`,
        { cause }
      );
    }
    throw new Error(
      `version ${rec.version} of this company's ${rec.kind} record was not confirmed filed. It may have been filed: read it again before deciding anything.`,
      { cause }
    );
  }
}
