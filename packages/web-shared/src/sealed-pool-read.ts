/**
 * A vault's sealed records read through the company's view, a version believed only when a seat the directory names
 * signed it. It holds no key: what files and signs is `HttpSealedPoolStore`, which the page never loads.
 */
import { vaultRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';
import { assertWireVault, fromWire, verifiedFiler, type WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { vaultRecordKey } from 'vaults-core/midnight/seat-directory.js';
import type {
  FiledPoolVersion,
  PassedOverVersion,
  SealedPool,
  SealedPoolStore
} from 'vaults-core/midnight/vault-pool.js';

import { FiledNotEntered } from './record-entered-here.js';
import { ANSWERED, fieldOf, isFields, judgedOnce, said } from './sealed-store-answers.js';
import {
  filesThrough,
  type FilingJudge,
  type FreshJudge,
  type ReadsThroughTheView,
  refusalBy,
  type ThroughTheView
} from './sealed-store-reach.js';
import { FilingNotBelieved, ReadFilesNothing, RecordWithheld } from './sealed-store-refusals.js';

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

/** One kind of a vault's records, read only: every filing is refused before anything is sent (`ReadFilesNothing`). */
export class SealedPoolRead implements SealedPoolStore, ListsBelieved {
  constructor(
    protected readonly record: WireRecord,
    /** The company's view the newest version and every version are read through. */
    protected readonly joined: ThroughTheView | ReadsThroughTheView,
    /** Who this device believes filed a version, asked afresh for each read. */
    private readonly judge: FreshJudge
  ) {}

  put(_vault: string, rec: SealedPool): Promise<void> {
    return Promise.reject(new ReadFilesNothing(this.record, rec.version));
  }

  async offTheAccount(signers: readonly string[]): Promise<readonly string[]> {
    return (await this.judge()).offTheAccount?.(signers) ?? [];
  }

  /** Whether a filing no entry names was entered on the way; a store that files nothing enters nothing. */
  protected ownEntryEntered(_rec: SealedPool, _judge: FilingJudge): Promise<boolean> {
    return Promise.resolve(false);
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
    const read = await judgedOnce(
      this.judge,
      this.asked(vault),
      this.joined,
      (judge) => {
        if (newest === null) return { found: this.absent(vault, judge) };
        if (this.pastItsBoundary(newest, judge)) return null;
        this.passedTo.delete(vault);
        return { found: this.believed(newest, judge, true) };
      },
      async (judge, refused) => {
        if (newest === null || !(await this.ownEntryEntered(newest, judge)))
          throw await this.saidOf(refused, newest, judge);
      }
    );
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
    const refused = refusalBy(
      judge,
      verifiedFiler(this.record, rec),
      this.record,
      vaultRecordKey(rec.vault, this.record),
      vaultRecordEntry(this.record, rec),
      newest
    );
    if (refused !== null) throw new FilingNotBelieved(this.record, rec.version, refused.says, refused.code);
    return rec;
  }

  /** `refused`, naming the signer whose own wallet enters the version when no entry names it. */
  private async saidOf(
    refused: FilingNotBelieved,
    rec: SealedPool | null,
    judge: FilingJudge
  ): Promise<FilingNotBelieved> {
    if (rec === null || rec.version !== refused.version) return refused;
    const why = await judge.unenteredSaid?.(
      verifiedFiler(this.record, rec),
      this.record,
      vaultRecordKey(rec.vault, this.record),
      vaultRecordEntry(this.record, rec)
    );
    return typeof why === 'string' ? new FilingNotBelieved(this.record, rec.version, why, refused.code) : refused;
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
    let judge = await this.judge(this.asked(vault));
    let judged = this.sortedBy(vault, filed, judge);
    /* A version refused as newer than the held answer is judged once more over a fresh one (`judgedOnce`). */
    if (judged.behind && this.joined.heldAgain !== undefined) {
      await this.joined.heldAgain();
      judge = await this.judge(this.asked(vault));
      judged = this.sortedBy(vault, filed, judge);
    }
    const { behind: _asked, ...sorted } = judged;
    const newest = filed.at(-1)?.sealed;
    const refused = sorted.refused.at(-1);
    if (newest === undefined || refused?.version !== newest.version) return sorted;
    let why: string;
    try {
      if (await this.ownEntryEntered(newest, judge)) {
        const { versions, refused: still } = this.sortedBy(vault, filed, await this.judge(this.asked(vault)));
        return { versions, refused: still };
      }
      why = (await this.saidOf(new FilingNotBelieved(this.record, refused.version, refused.why), newest, judge)).why;
    } catch (e) {
      if (!(e instanceof FiledNotEntered)) throw e;
      why = e.message;
    }
    return { ...sorted, refused: [...sorted.refused.slice(0, -1), { ...refused, why }] };
  }

  /** `versionsBelieved`'s list, judged by `judge`, and whether a fresh held read could answer a refusal in it otherwise. */
  private sortedBy(
    vault: string,
    filed: Awaited<ReturnType<SealedPoolRead['listed']>>,
    judge: FilingJudge
  ): Awaited<ReturnType<ListsBelieved['versionsBelieved']>> & { readonly behind: boolean } {
    /* No version given, where the company's records name one, is a list withheld, not an empty one. */
    if (filed.length === 0) return { versions: this.absent(vault, judge) ?? [], refused: [], behind: false };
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
    let behind = false;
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
        behind ||= judge.heldBehind?.({ code: e.code, says: e.why }) === true;
      }
    });
    return { versions, refused, behind };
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
}
