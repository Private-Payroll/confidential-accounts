/**
 * A vault's note pool and attempt journals as rows filed once per version, each checked against its digest on read.
 * Never make the vault's address a column (rows are keyed by its hash: an error prints its key); Node only.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import postgres, { type Sql } from 'postgres';
import { HEX64 } from 'vaults-core/core/crypto.js';
import { ROSTER_ID } from 'vaults-core/core/roster-record.js';
import { messageOf, nameOf } from 'vaults-core/core/what-was-thrown.js';
import type { ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  type CompanyRecordAsked,
  type CompanyRecordKind,
  type CompanyRecordsUnder,
  type SealedCompanyRecord,
  type VaultRecordsUnder,
  whyThisIsNotACompanyRecord
} from 'vaults-core/midnight/sealed-record-wire.js';
import {
  type FiledPoolVersion,
  type SealedPool,
  type SealedPoolStore,
  VaultRecordRefused,
  whyThisIsNotASealedPool
} from 'vaults-core/midnight/vault-pool.js';
import { namesRecordedFor, parseVaultRegistry } from 'vaults-core/midnight/vault-record.js';

import { CompanyNotKept, type CompanyScope, CompanyStore, type CompanyWrite } from './company-store.js';
import { getAccount, partVersionsOf, profileOf, writePart } from './company-store/account-parts.js';
import { enterWithItsFiling, NotEntered } from './company-store/manifest.js';
import { type CompanyOps, opsIn } from './company-store/operations.js';
import { RowTaken } from './company-store/row-taken.js';
import {
  companyRows,
  companyRowsAsked,
  fileCompanyRecord,
  type FiledRow,
  fileVaultRecord,
  OwnRefusal,
  peopleRows,
  vaultRows,
  vaultRowsAsked,
  type Which
} from './company-store/sealed-records.js';
import { getCompanyVault } from './company-store/vaults-and-deploys.js';
import { VersionMoved } from './company-store/versioned.js';
import { aReaderMay, type CompanyWriteScopeOf, isReaderScope, type ReaderScopeOf } from './scopes.js';

/** The sealed records a vault has. */
export type VaultRecord = 'pool' | 'deposit-journal' | 'payment-journal' | 'nonce-secret';

/** The driver the stores are opened on. */
export type RecordsSql = Sql;

/**
 * The one spelling of a vault's address here, 64 lower-case hex; any other is refused, not normalised, because a
 * second spelling would key a second, empty series and still disagree with the address sealed in the record.
 */
const theOneSpelling = (vault: string): string => {
  if (!HEX64.test(vault)) {
    throw new Error(
      "a vault's sealed records are filed under its address written as 64 lower-case hex " +
        'characters, and the address given is not written that way. Nothing is read or written. ' +
        'What resolves it: pass the address exactly as the vault registry holds it. (The address ' +
        'is not printed: it is the one value that destroys money when it is pasted into a wallet.)'
    );
  }
  return vault;
};

/** The key a vault's rows are filed under: a labelled hash of its address, never the address. */
export const vaultKeyOf = (vault: string): Buffer =>
  createHash('sha256').update('vault-sealed-records\0', 'utf8').update(theOneSpelling(vault), 'utf8').digest();

const digestOf = (body: string): Buffer => createHash('sha256').update(body, 'utf8').digest();

/** Thrown for a row that is present and cannot be used - never for an absent one. */
export class VaultRecordUnreadable extends Error {
  constructor(
    readonly record: VaultRecord,
    readonly version: number,
    why: string
  ) {
    super(
      `version ${version} of this vault's ${record} is filed and could not be read: ${why}. **This is ` +
        'not an empty record.** A pool that reads as empty is a claim that the vault has no money, and ' +
        'a row that will not open is our ignorance. Nothing is changed. Every other version is still ' +
        'filed, but a rebuild reads every version and stops at this one too, and nothing can be filed ' +
        'after it. What resolves it is not built yet: a filed version can be neither changed nor ' +
        "removed, so setting this one aside needs the database's owner, and a written record of why, " +
        'before anything else is filed for this vault.' +
        ' (the vault is not named here: its address is the one value that destroys money when ' +
        'somebody pastes it into a wallet.)'
    );
    this.name = 'VaultRecordUnreadable';
  }
}

/**
 * Refuses a vault's first version when the operator tools on this machine already keep that vault in files. With two
 * records, each could spend a note the other believes unspent. The vault's address is compared, never printed.
 */
export const refuseVaultsTheOperatorToolsKeep =
  (stateDir: string) =>
  (vault: string): string | null => {
    if (!existsSync(stateDir)) return null;
    for (const file of readdirSync(stateDir)) {
      const m = /^(.+)-vaults\.json$/.exec(file);
      if (!m) continue;
      /*
       * A registry that will not parse is not an empty one: it may name this
       * vault. So it refuses, rather than letting the first version through.
       */
      let names: string[];
      try {
        names = namesRecordedFor(
          parseVaultRegistry(JSON.parse(readFileSync(join(stateDir, file), 'utf8')), m[1]!),
          vault
        );
      } catch {
        return (
          `the operator tools' vault registry ${file} could not be read, so whether they already ` +
          "keep this vault's records in files cannot be told. Nothing is filed here. What resolves " +
          'it: repair or restore that registry file.'
        );
      }
      if (names.length > 0) {
        return (
          `the operator tools on this machine keep this vault's records in files (it is "${names[0]}" ` +
          `in ${file}), so filing a first version here would give one vault's notes two records. ` +
          'Nothing is filed. What resolves it: keep using the operator tools for that vault, or give ' +
          'the product a vault the operator tools do not keep.'
        );
      }
    }
    return null;
  };

/** Whether a parsed body is a sealed pool for this vault, by the pool's own check. */
const isASealedPool = (parsed: unknown, vault: string): parsed is SealedPool =>
  whyThisIsNotASealedPool(parsed, vault) === null;

/**
 * Files `body`. If the version is taken, it also succeeds when the newest filed version already holds exactly `body`,
 * which means the same filing was sent again.
 */
const filedOrThere = async (
  body: string,
  file: () => Promise<void>,
  newest: () => Promise<FiledRow[]>
): Promise<void> => {
  try {
    await file();
  } catch (e) {
    if (!(e instanceof OwnRefusal && nameOf(e.error) === 'VaultPoolVersionAlreadyFiled')) throw e;
    if ((await newest())[0]?.body !== body) throw e;
  }
};

/** One of a vault's three records, as a `SealedPoolStore`, kept under the company of `scope`. */
class RecordInTheDatabase implements SealedPoolStore {
  constructor(
    private readonly store: CompanyStore,
    private readonly scope: CompanyWriteScopeOf,
    private readonly record: VaultRecord,
    private readonly refuseToCreate: RefuseToCreate
  ) {}

  /** A filed row of this record of `vault`, checked against its digest, its vault and its version. */
  validated(vault: string, row: { version: number; body: string; digest: Uint8Array }): SealedPool {
    const version = Number(row.version);
    if (!Buffer.from(row.digest).equals(digestOf(row.body))) {
      throw new VaultRecordUnreadable(this.record, version, 'its body does not match the digest filed with it');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.body);
    } catch {
      throw new VaultRecordUnreadable(this.record, version, 'its body is not JSON');
    }
    if (!isASealedPool(parsed, vault)) {
      throw new VaultRecordUnreadable(
        this.record,
        version,
        whyThisIsNotASealedPool(parsed, vault) ?? 'it is not a pool'
      );
    }
    if (parsed.version !== version) {
      throw new VaultRecordUnreadable(
        this.record,
        version,
        `it is filed as version ${version} and the record inside it says version ` +
          `${JSON.stringify(parsed.version)}, and a version is one fact`
      );
    }
    return parsed;
  }

  /** The vault's rows of this record, read in the company's scope; none when the company has filed none. */
  private rows(vault: string, which: Which): Promise<FiledRow[]> {
    const key = vaultKeyOf(theOneSpelling(vault));
    return this.store.readIn(this.scope, (s) => vaultRows(s, key, this.record, which));
  }

  async get(vault: string): Promise<SealedPool | null> {
    const rows = await this.rows(vault, 'newest');
    return rows.length === 0 ? null : this.validated(vault, rows[0]!);
  }

  async at(vault: string, version: number): Promise<SealedPool | null> {
    const rows = await this.rows(vault, version);
    return rows.length === 0 ? null : this.validated(vault, rows[0]!);
  }

  async versions(vault: string): Promise<readonly FiledPoolVersion[]> {
    const rows = await this.rows(vault, 'all');
    return rows.map((row) => ({ version: Number(row.version), sealed: this.validated(vault, row) }));
  }

  put(vault: string, rec: SealedPool): Promise<void> {
    return this.filed(vault, rec, (_s, _key, _body, file) => file());
  }

  /**
   * Files `rec` and enters `entries` in one write, or does neither. Sending the newest version again unchanged files no
   * second version.
   */
  putEntered(vault: string, rec: SealedPool, entries: readonly ManifestEntry[]): Promise<void> {
    return this.filed(vault, rec, async (s, key, body, file) => {
      await filedOrThere(body, file, () => vaultRows(s, key, this.record, 'newest'));
      await enterWithItsFiling(s, entries);
    });
  }

  private async filed(
    vault: string,
    rec: SealedPool,
    write: (s: CompanyWrite, key: Buffer, body: string, file: () => Promise<void>) => Promise<void>
  ): Promise<void> {
    const unusable = whyThisIsNotASealedPool(rec, vault);
    if (unusable !== null) {
      throw new VaultRecordRefused(`this is not a sealed record for this vault (${unusable}), so nothing is filed.`);
    }
    theOneSpelling(vault);
    if (rec.version === 1) {
      const refused = this.refuseToCreate(vault);
      if (refused !== null) throw new VaultRecordRefused(refused);
    }
    const key = vaultKeyOf(vault);
    const body = JSON.stringify(rec);
    try {
      await this.store.writeIn(this.scope, async (s) => {
        if ((await getCompanyVault(s, vault)) === null) {
          throw new OwnRefusal(
            new VaultRecordRefused(
              'this vault is not one this company keeps, so nothing is filed. What resolves it: record the vault for its company first.'
            )
          );
        }
        await write(s, key, body, () => fileVaultRecord(s, vault, key, this.record, rec.version, body, digestOf(body)));
      });
    } catch (cause) {
      if (cause instanceof OwnRefusal) throw cause.error;
      if (cause instanceof NotEntered) throw cause;
      if (cause instanceof CompanyNotKept) throw new VaultRecordRefused(cause.message);
      if (cause instanceof postgres.PostgresError && cause.code === '23514') {
        /* A check on the table refused the row, and will refuse it every time. */
        throw new VaultRecordRefused(
          `this database does not keep a vault's ${this.record} (${cause.message}). ` +
            "Nothing was filed. What resolves it: apply the database's pending migrations."
        );
      }
      throw new Error(
        `version ${rec.version} of this vault's ${this.record} was not confirmed filed ` +
          `(${messageOf(cause)}). If the database was reached and refused, ` +
          'nothing was written. If the connection failed while the write was committing, it may have ' +
          'been filed: read the record again before deciding anything, and do not file the same change ' +
          'again on the assumption that it was not.',
        { cause }
      );
    }
  }
}

/** What the store asks before a record's first version is filed: a sentence refuses it, null allows it. */
export type RefuseToCreate = (vault: string) => string | null;
export const NOTHING_IS_KEPT_ELSEWHERE: RefuseToCreate = () => null;

/** Every vault's three sealed records, each a `SealedPoolStore`, over the pool's one company store. */
export class PostgresVaultRecords {
  private constructor(
    private readonly store: CompanyStore,
    private readonly refuseToCreate: RefuseToCreate
  ) {}

  /** Opens the store after the server says its commits are durable, so a store whose writes can vanish is never used. */
  static async open(sql: RecordsSql, opts: { readonly refuseToCreate: RefuseToCreate }): Promise<PostgresVaultRecords> {
    return new PostgresVaultRecords(await CompanyStore.open(sql), opts.refuseToCreate);
  }

  /** The company of `scope`'s vault records: the store for one of them, and a list read of many. */
  under(scope: CompanyWriteScopeOf): VaultRecordsUnder {
    const of = (record: VaultRecord) => new RecordInTheDatabase(this.store, scope, record, this.refuseToCreate);
    return {
      of,
      file: (record, vault, rec, entries) => of(record).putEntered(vault, rec, entries),
      readEach: async (asked) => {
        const keyed = asked.map((a) => ({ ...a, key: vaultKeyOf(theOneSpelling(a.vault)) }));
        const rows = await this.store.readIn(scope, (s) => vaultRowsAsked(s, keyed));
        return keyed.map(({ vault, record, every, key }) =>
          (every ? rows.every : rows.newest)
            .filter((r) => r.record === record && key.equals(r.vault_key))
            .map((r) => ({ version: Number(r.version), sealed: of(record).validated(vault, r) }))
        );
      }
    };
  }
}

/** `PostgresVaultRecords.open`, as a function. */
export const openVaultRecords = (
  sql: RecordsSql,
  opts: { readonly refuseToCreate: RefuseToCreate }
): Promise<PostgresVaultRecords> => PostgresVaultRecords.open(sql, opts);

/* ------------------------------------------------------------------ a company's own records */

/** Whether a parsed body is a sealed record of this company, kind and id, by the record's own check. */
const isACompanyRecord = (
  parsed: unknown,
  expect: { company: string; kind: CompanyRecordKind; id: string }
): parsed is SealedCompanyRecord => whyThisIsNotACompanyRecord(parsed, expect) === null;

const companyRecordOf = (
  expect: { company: string; kind: CompanyRecordKind; id: string },
  row: FiledRow
): SealedCompanyRecord => {
  const version = Number(row.version);
  const refuse = (why: string) =>
    new Error(
      `version ${version} of this company's ${expect.kind} record is filed and could not be read: ${why}. This is not an empty record, and nothing is changed.`
    );
  if (!Buffer.from(row.digest).equals(digestOf(row.body)))
    throw refuse('its body does not match the digest filed with it');
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.body);
  } catch {
    throw refuse('its body is not JSON');
  }
  if (!isACompanyRecord(parsed, expect))
    throw refuse(whyThisIsNotACompanyRecord(parsed, expect) ?? 'it is not a record');
  if (parsed.version !== version) throw refuse('the version it is filed as is not the one inside it');
  return parsed;
};

/** A company's record of one kind and id, read in its scope: the newest version, one version, or every version. */
export const companyRecordsIn = async (
  s: CompanyScope,
  kind: CompanyRecordKind,
  id: string,
  which: Which
): Promise<SealedCompanyRecord[]> =>
  (await companyRows(s, kind, id, which)).map((row) => companyRecordOf({ company: s.company, kind, id }, row));

/**
 * Once the roster is a filed record, the copy the account was founded with is removed, so that no stale roster can be
 * read.
 */
const dropTheAccountsRosterCopy = async (s: CompanyWrite): Promise<void> => {
  const kept = await getAccount(s);
  if (kept?.sealedRoster === undefined) return;
  const { sealedRoster: _filed, ...rest } = kept;
  await writePart(s, 'profile', profileOf(rest), partVersionsOf(kept).profile);
};

const fileInScope = async (s: CompanyWrite, rec: SealedCompanyRecord, sentAgain = false): Promise<void> => {
  const unusable = whyThisIsNotACompanyRecord(rec, rec);
  if (unusable !== null)
    throw new OwnRefusal(
      new VaultRecordRefused(`this is not a company's sealed record (${unusable}), so nothing is filed.`)
    );
  if (rec.company !== s.company)
    throw new OwnRefusal(
      new VaultRecordRefused(`this record is company ${rec.company}'s, not ${s.company}'s, so nothing is filed.`)
    );
  const body = JSON.stringify(rec);
  const file = () => fileCompanyRecord(s, rec, body, digestOf(body));
  await (sentAgain ? filedOrThere(body, file, () => companyRows(s, rec.kind, rec.id, 'newest')) : file());
  if (rec.kind === 'roster' && rec.id === ROSTER_ID) await dropTheAccountsRosterCopy(s);
};

/**
 * Files the next version of a company's record in its own open write.
 * @throws VaultRecordRefused when it is not a record of this company; the version refusals when it is not the next one.
 */
export const fileCompanyRecordIn = async (s: CompanyWrite, rec: SealedCompanyRecord): Promise<void> => {
  try {
    await fileInScope(s, rec);
  } catch (cause) {
    throw cause instanceof OwnRefusal ? cause.error : cause;
  }
};

/**
 * The error to give for a refused filing of a company record, named as the store names it. A write that may still have
 * happened says so.
 */
const filingRefused = (rec: SealedCompanyRecord, cause: unknown): unknown => {
  if (cause instanceof VersionMoved || cause instanceof RowTaken || cause instanceof NotEntered) return cause;
  if (cause instanceof OwnRefusal) return cause.error;
  if (cause instanceof CompanyNotKept) return new VaultRecordRefused(cause.message);
  return new Error(
    `version ${rec.version} of this company's ${rec.kind} record was not confirmed filed (${messageOf(cause)}). ` +
      'It may have been filed: read the record again before deciding anything.',
    { cause }
  );
};

/**
 * Files the next version of a company's record with what `also` writes, in one write; with `sentAgain`, the newest version
 * sent again as it is stays one version. @throws the record's refusals by name, and what `also` throws as it was thrown.
 */
const fileCompanyRecordWith = async (
  rec: SealedCompanyRecord,
  also: (s: CompanyWrite) => Promise<void>,
  inScope: (fn: (s: CompanyWrite) => Promise<void>) => Promise<void>,
  sentAgain = false
): Promise<void> => {
  try {
    await inScope(async (s) => {
      await fileInScope(s, rec, sentAgain);
      await also(s);
    });
  } catch (cause) {
    throw filingRefused(rec, cause);
  }
};

/** Each asked record of the company `s` reads: its newest version, or every version when asked for every one. */
export const eachAskedIn = async (
  s: CompanyScope,
  asked: readonly CompanyRecordAsked[]
): Promise<SealedCompanyRecord[][]> => {
  const rows = await companyRowsAsked(s, asked);
  return asked.map(({ kind, id, every }) =>
    (every ? rows.every : rows.newest)
      .filter((r) => r.kind === kind && r.record_id === id)
      .map((r) => companyRecordOf({ company: s.company, kind, id }, r))
  );
};

/** The newest record of every person of the company `s` reads. */
const peopleIn = async (s: CompanyScope): Promise<readonly SealedCompanyRecord[]> =>
  (await peopleRows(s)).map((row) => companyRecordOf({ company: s.company, kind: 'person', id: row.record_id }, row));

/** A company's records as they can be read: by a member under the company's scope, or by a reader under their grant. */
export type CompanyRecordsRead = Pick<CompanyRecordsUnder, 'get' | 'versions' | 'at' | 'readEach'>;

/**
 * A company's records under a checked scope. Each filing and whatever `also` writes beside it go in one transaction.
 */
export interface CompanyRecordsFiledUnder extends CompanyRecordsUnder {
  put(rec: SealedCompanyRecord): Promise<void>;
  /**
   * Files the next version with its filer's `entries` and what `also` writes, all or none; the newest version sent
   * again as it is answers as filed. @throws NotEntered when an entry is refused, and nothing is then kept.
   */
  file(
    rec: SealedCompanyRecord,
    entries: readonly ManifestEntry[],
    also?: (ops: CompanyOps) => Promise<void>
  ): Promise<void>;
}

/** A company's own sealed records, kept as a vault's are, over the pool's one company store. */
export class PostgresCompanyRecords {
  private constructor(private readonly store: CompanyStore) {}

  static async open(sql: RecordsSql): Promise<PostgresCompanyRecords> {
    return new PostgresCompanyRecords(await CompanyStore.open(sql));
  }

  /** The records of the company a check made `scope` for, each read and filing one transaction in it. */
  under(scope: CompanyWriteScopeOf): CompanyRecordsFiledUnder {
    const read = <T>(fn: (s: CompanyScope) => Promise<T>): Promise<T> => this.store.readIn(scope, fn);
    const write = (fn: (s: CompanyWrite) => Promise<void>): Promise<void> => this.store.writeIn(scope, fn);
    return {
      get: async (kind, id) => (await read((s) => companyRecordsIn(s, kind, id, 'newest')))[0] ?? null,
      at: async (kind, id, version) => (await read((s) => companyRecordsIn(s, kind, id, version)))[0] ?? null,
      versions: (kind, id) => read((s) => companyRecordsIn(s, kind, id, 'all')),
      readEach: (asked) => read((s) => eachAskedIn(s, asked)),
      peopleOf: () => read(peopleIn),
      put: (rec) => fileCompanyRecordWith(rec, async () => undefined, write),
      file: (rec, entries, also) =>
        fileCompanyRecordWith(
          rec,
          async (s) => {
            await enterWithItsFiling(s, entries);
            if (also !== undefined) await also(opsIn(s));
          },
          write,
          true
        )
    };
  }

  /**
   * The records either kind of caller reads: a member's under the company's scope, and a reader's, each refused when
   * their grant does not name its kind.
   */
  readsUnder(scope: CompanyWriteScopeOf | ReaderScopeOf): CompanyRecordsRead {
    if (!isReaderScope(scope)) return this.under(scope);
    const granted = (kind: CompanyRecordKind, id: string): void => {
      if (!aReaderMay(scope.kinds, { store: 'company', kind, id }, 'body'))
        throw new Error(`a reader of this company is not granted its ${kind} records, so nothing was read.`);
    };
    const read = <T>(fn: (s: CompanyScope) => Promise<T>): Promise<T> => this.store.readIn(scope, fn);
    return {
      get: async (kind, id) => {
        granted(kind, id);
        return (await read((s) => companyRecordsIn(s, kind, id, 'newest')))[0] ?? null;
      },
      at: async (kind, id, version) => {
        granted(kind, id);
        return (await read((s) => companyRecordsIn(s, kind, id, version)))[0] ?? null;
      },
      versions: async (kind, id) => {
        granted(kind, id);
        return read((s) => companyRecordsIn(s, kind, id, 'all'));
      },
      readEach: async (asked) => {
        for (const a of asked) granted(a.kind, a.id);
        return read((s) => eachAskedIn(s, asked));
      }
    };
  }
}

/** `PostgresCompanyRecords.open`, as a function. */
export const openCompanyRecords = (sql: RecordsSql): Promise<PostgresCompanyRecords> =>
  PostgresCompanyRecords.open(sql);
