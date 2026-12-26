/**
 * A company's own sealed records read through the company's view, a version believed only when a seat the directory
 * names signed it. It holds no key: what files and signs is `HttpCompanyRecordStore`, which the page never loads.
 */
import { companyRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  type CompanyRecordKind,
  fromCompanyWire,
  SEALED_UNDER_PURPOSE,
  type SealedCompanyRecord,
  verifiedCompanyFiler
} from 'vaults-core/midnight/sealed-record-wire.js';
import { companyRecordKey } from 'vaults-core/midnight/seat-directory.js';

import type { CompanyRecordAsked } from './records-source.js';
import { ANSWERED, fieldOf, isFields, judgedOnce, said } from './sealed-store-answers.js';
import {
  type FilingJudge,
  type FreshJudge,
  type ReadsThroughTheView,
  refusalBy,
  type ThroughTheView
} from './sealed-store-reach.js';
import { FilingNotBelieved, ReadFilesNothing, RecordWithheld } from './sealed-store-refusals.js';

/** A version of a company record the company's records passed over, listed without its bytes so nothing opens it. */
interface CompanyVersionPassedOver {
  readonly company: string;
  readonly kind: CompanyRecordKind;
  readonly id: string;
  readonly version: number;
  readonly neverEntered: true;
}

/** A company's own records, read only: every filing is refused before anything is sent (`ReadFilesNothing`). */
export class CompanyRecordRead {
  constructor(
    protected readonly company: string,
    /** The company's view every read goes through. */
    protected readonly joined: ThroughTheView | ReadsThroughTheView,
    private readonly judge: FreshJudge
  ) {}

  put(rec: SealedCompanyRecord): Promise<void> {
    return Promise.reject(new ReadFilesNothing(rec.kind, rec.version));
  }

  /** One read of a record, its newest version or every version, joined with the company's other reads. */
  private read(asked: CompanyRecordAsked): Promise<unknown> {
    return this.joined.companyRecord(asked);
  }

  private believed(rec: SealedCompanyRecord, judge: FilingJudge, newest: boolean): SealedCompanyRecord {
    /* Only a record sealed under the company's key is held to the key in force at its batch; others name no such key. */
    const sealedAt = SEALED_UNDER_PURPOSE[rec.kind] === undefined ? undefined : rec.keyEpoch;
    const refused = refusalBy(
      judge,
      verifiedCompanyFiler(rec),
      rec.kind,
      companyRecordKey(rec.kind, rec.id),
      companyRecordEntry(rec),
      newest,
      sealedAt
    );
    if (refused !== null)
      throw new FilingNotBelieved(`company's ${rec.kind} record`, rec.version, refused.says, refused.code);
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
}
