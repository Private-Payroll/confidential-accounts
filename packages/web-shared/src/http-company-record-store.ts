/**
 * The wallet's sealed store of a company's own records: read as `CompanyRecordRead` reads them, and filed through the
 * company's view, every filing signed here with this seat's key.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { type ManifestEntry, signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import { fromCompanyWire, type SealedCompanyRecord, toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { VaultPoolVersionAlreadyFiled } from 'vaults-core/midnight/vault-pool.js';

import { CompanyRecordRead } from './company-record-read.js';
import { enteredThrough, filedWithItsEntries, type RecordsEntered } from './record-entered-here.js';
import type { RecordRouteKind, RecordWrite } from './records-source.js';
import {
  fieldOf,
  filingFailureOf,
  refusalOf,
  stoppedBeforeSending,
  takenVersionHolds
} from './sealed-store-answers.js';
import { filesThrough, type FreshJudge, type ReadsThroughTheView, type ThroughTheView } from './sealed-store-reach.js';
import { ReadFilesNothing } from './sealed-store-refusals.js';
import { notSentInTheBatch, type RecordFiling } from './vault-records-filed-together.js';

/** A record signed by this seat for the company records route, with the entry it carries and the view it is filed through. */
interface SignedToFile {
  readonly joined: ThroughTheView;
  readonly entered: RecordsEntered;
  readonly onRoute: SealedCompanyRecord & { readonly kind: RecordRouteKind };
  readonly wire: ReturnType<typeof toCompanyWire>;
  readonly entry: ManifestEntry;
}

/** The write of a signed company record through the records route. */
const writeOfRecord = ({ onRoute: rec, wire, entry }: SignedToFile): RecordWrite => ({
  to: 'record',
  kind: rec.kind,
  id: rec.id,
  version: rec.version,
  body: wire,
  entering: [entry]
});

/** Whether a record is one the company records route files (`RecordRouteKind`). */
const onTheRecordRoute = (rec: SealedCompanyRecord): rec is SealedCompanyRecord & { readonly kind: RecordRouteKind } =>
  rec.kind !== 'person' && rec.kind !== 'roster';

/** A company's own records, filed signed by this device's seat; given no signing key it only reads. */
export class HttpCompanyRecordStore extends CompanyRecordRead {
  /* A store given a view it cannot file through is given no signing secret either: it only reads. */
  constructor(company: string, joined: ThroughTheView, signWith: Hex | null, judge: FreshJudge);
  constructor(company: string, joined: ReadsThroughTheView, signWith: null, judge: FreshJudge);
  constructor(
    company: string,
    joined: ThroughTheView | ReadsThroughTheView,
    private readonly signWith: Hex | null,
    judge: FreshJudge
  ) {
    super(company, joined, judge);
    if (signWith !== null && (typeof signWith !== 'string' || !/^[0-9a-f]{64}$/u.test(signWith))) {
      throw new Error('a company record is filed signed, and this device was given no signing key to sign it with.');
    }
  }

  override async put(rec: SealedCompanyRecord): Promise<void> {
    const made = this.signedToFile(rec);
    const { joined, entered, onRoute, wire, entry } = made;
    await filedWithItsEntries(entered, [entry], async () => {
      let b: unknown;
      try {
        b = await joined.file(writeOfRecord(made));
      } catch (cause) {
        return this.refusedAs(joined, onRoute, wire, cause);
      }
      this.answeredAs(onRoute, wire, b);
    });
  }

  /**
   * `rec` signed as a filing of a batch sent through the company's view (`filedTogether`). Its answer and a refusal of
   * it are taken as `put` takes them.
   */
  async filingOf(rec: SealedCompanyRecord): Promise<RecordFiling> {
    const made = this.signedToFile(rec);
    const { joined, entered, onRoute, wire } = made;
    const [entry] = await entered.signed([made.entry]);
    return {
      write: writeOfRecord(made),
      entry: entry!,
      entered,
      answered: (answer) => this.answeredAs(onRoute, wire, answer),
      refused: (cause) => this.refusedAs(joined, onRoute, wire, cause),
      notSent: () => new Error(notSentInTheBatch(`version ${rec.version} of this company's ${rec.kind} record`))
    };
  }

  /* `rec` signed with this seat's key for the company records route, and the view it is filed through; refused when it cannot be. */
  private signedToFile(rec: SealedCompanyRecord): SignedToFile {
    if (rec.company !== this.company) throw new Error("that record is another company's, so nothing is filed.");
    const joined = this.joined;
    if (this.signWith === null || !filesThrough(joined)) throw new ReadFilesNothing(rec.kind, rec.version);
    /* The record route refuses a person and the roster, which are filed by their own routes: nothing is sent for either. */
    if (!onTheRecordRoute(rec))
      throw new Error(
        `a company's ${rec.kind} record is filed by its own route, never as a company record, so nothing is filed.`
      );
    const signed = signedWithItsEntry(rec, this.signWith);
    const entered = enteredThrough(joined, this.signWith);
    return { joined, entered, onRoute: rec, wire: toCompanyWire(signed), entry: signed.entry };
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
