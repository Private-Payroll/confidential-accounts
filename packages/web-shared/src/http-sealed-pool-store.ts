/**
 * The wallet's sealed store for a vault's records: read as `SealedPoolRead` reads them, and filed through the company's
 * view, every filing signed here with this seat's key.
 */
import { type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { type ManifestEntry, vaultRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  assertWireVault,
  fromWire,
  signFiling,
  toWire,
  verifiedFiler,
  type WireRecord
} from 'vaults-core/midnight/sealed-record-wire.js';
import { vaultRecordKey } from 'vaults-core/midnight/seat-directory.js';
import {
  type SealedPool,
  VaultPoolVersionAlreadyFiled,
  VaultRecordRefused,
  whyThisIsNotASealedPool
} from 'vaults-core/midnight/vault-pool.js';

import { enteredThrough } from './record-entered-here.js';
import { SealedPoolRead } from './sealed-pool-read.js';
import {
  fieldOf,
  filingFailureOf,
  messageOf,
  refusalOf,
  stoppedBeforeSending,
  takenVersionHolds
} from './sealed-store-answers.js';
import {
  filesThrough,
  type FilingJudge,
  type FreshJudge,
  type ReadsThroughTheView,
  type ThroughTheView
} from './sealed-store-reach.js';
import { ReadFilesNothing } from './sealed-store-refusals.js';
import { filedTogether, type VaultFiling, vaultFilingNotSent } from './vault-records-filed-together.js';

export class HttpSealedPoolStore extends SealedPoolRead {
  /* A store given a view it cannot file through is given no signing secret either: it only reads. */
  constructor(record: WireRecord, joined: ThroughTheView, signWith: Hex | null, judge: FreshJudge);
  constructor(record: WireRecord, joined: ReadsThroughTheView, signWith: null, judge: FreshJudge);
  constructor(
    record: WireRecord,
    joined: ThroughTheView | ReadsThroughTheView,
    /** The signing secret of the signer this device files as, used here and sent nowhere; null only reads. */
    private readonly signWith: Hex | null,
    judge: FreshJudge
  ) {
    super(record, joined, judge);
    if (signWith !== null && (typeof signWith !== 'string' || !/^[0-9a-f]{64}$/u.test(signWith))) {
      throw new Error('a sealed record is filed signed, and this device was given no signing key to sign it with.');
    }
  }

  /**
   * Enters `rec` when it is this seat's own filing and the company's records never named it, so the read can go on.
   * False for any other filing. A seat that is leaving enters nothing (`FiledNotEntered`).
   */
  protected override async ownEntryEntered(rec: SealedPool, judge: FilingJudge): Promise<boolean> {
    const { joined, signWith } = this;
    if (signWith === null || !filesThrough(joined)) return false;
    const entry = vaultRecordEntry(this.record, rec);
    const filer = verifiedFiler(this.record, rec);
    const own = signingPublicKeyOf(signWith);
    if (judge.ownUnentered?.(own, filer, this.record, vaultRecordKey(rec.vault, this.record), entry) !== true)
      return false;
    await enteredThrough(joined, signWith).enter([entry]);
    return true;
  }

  /**
   * Files `rec` together with its entry through the company's view, after the check that nothing moved: both are kept,
   * or neither. Where the view is holding this step's filings back, it is sent with the rest of the batch.
   */
  override async put(vault: string, rec: SealedPool): Promise<void> {
    assertWireVault(vault);
    const unusable = whyThisIsNotASealedPool(rec, vault);
    if (unusable !== null)
      throw new Error(`this is not a sealed record for this vault (${unusable}), so nothing is filed.`);
    const joined = this.joined;
    if (this.signWith === null || !filesThrough(joined)) throw new ReadFilesNothing(this.record, rec.version);
    const signed = signFiling(this.record, rec, this.signWith);
    const [entry] = await enteredThrough(joined, this.signWith).signed([vaultRecordEntry(this.record, signed)]);
    const filing = this.filingOf(joined, vault, signed, entry!, this.signWith);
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
  private filingOf(
    joined: ThroughTheView,
    vault: string,
    signed: SealedPool,
    entry: ManifestEntry,
    signWith: Hex
  ): VaultFiling {
    const { version } = signed;
    const wire = toWire(this.record, signed);
    return {
      record: this.record,
      vault,
      sealed: signed,
      entered: enteredThrough(joined, signWith),
      entry,
      write: { to: 'vault-record', vault, record: this.record, version, body: wire, entering: [entry] },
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
