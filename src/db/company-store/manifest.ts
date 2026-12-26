/** A company's manifest: the rule that admits entries, over a few indexed reads, and the statements that enter them. */
import type { ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { entryIdOf, recordKeyOf } from 'vaults-core/midnight/record-manifest.js';
import { treeKeyOf } from 'vaults-core/midnight/record-tree.js';
import { FOUNDING_RECORDS } from 'vaults-core/midnight/records-held.js';
import { z } from 'zod';

import type { CompanyScope, CompanyWrite } from '../company-store.js';
import { asJson, insertRows } from './versioned.js';

/** What the rule asks of a company's manifest as it stands. */
export interface ManifestReads {
  /** The newest version of a record entered, or 0 when none is. */
  newest(key: string): Promise<number>;
  /** Whether this exact entry (record, version, digest) is entered. */
  held(key: string, version: number, digest: string): Promise<boolean>;
  /** Whether any version of this record is entered with this digest. */
  named(key: string, digest: string): Promise<boolean>;
  /** Whether the first version of this record is entered. */
  firstHeld(key: string): Promise<boolean>;
  /** Whether the company has filed any tree header. */
  anyHeader(): Promise<boolean>;
}

export interface ManifestRefusal {
  readonly entry: ManifestEntry;
  readonly why: 'not-newer' | 'superseded' | 'rolled-back';
  readonly newest: number;
}

const FOUNDING_KEYS: ReadonlySet<string> = new Set(FOUNDING_RECORDS.map(recordKeyOf));

/**
 * Which of `entries` are new, or the first refused; an exact repeat is skipped, so a retried filing changes nothing.
 * A founding record's first version may arrive after a later one until the company files its first tree header.
 * @param aRepeatIsRefused refuse a version already held, for entries that must be entered under their own id.
 */
export const admitted = async (
  entries: readonly ManifestEntry[],
  kept: ManifestReads,
  aRepeatIsRefused = false
): Promise<{ readonly fresh: ManifestEntry[] } | { readonly refused: ManifestRefusal }> => {
  const beforeTheFirstHeader = !(await kept.anyHeader());
  const newest = new Map<string, number>();
  const named = new Set<string>();
  const fresh: ManifestEntry[] = [];
  for (const e of entries) {
    const key = recordKeyOf(e);
    if (!aRepeatIsRefused && (await kept.held(key, e.version, e.digest))) continue;
    const above = newest.get(key) ?? (await kept.newest(key));
    const foundingLate =
      beforeTheFirstHeader &&
      e.version === 1 &&
      FOUNDING_KEYS.has(key) &&
      !named.has(`${key}@1`) &&
      !(await kept.firstHeld(key));
    if (e.version < above && !foundingLate) return { refused: { entry: e, why: 'superseded', newest: above } };
    if (e.version === above) return { refused: { entry: e, why: 'not-newer', newest: above } };
    if (named.has(`${key}@${e.digest}`) || (await kept.named(key, e.digest)))
      return { refused: { entry: e, why: 'rolled-back', newest: above } };
    if (foundingLate) named.add(`${key}@1`);
    newest.set(key, Math.max(above, e.version));
    named.add(`${key}@${e.digest}`);
    fresh.push(e);
  }
  return { fresh };
};

const keptRows = z.array(z.object({ record_key: z.string(), version: z.number(), digest: z.string() }));
const newestRows = z.array(z.object({ record_key: z.string(), version: z.number() }));
const firstRows = z.array(z.object({ record_key: z.string() }));

/** The rule's questions about `entries`, read in four indexed statements however many entries there are. */
export const manifestReadsAbout = async (
  s: CompanyScope,
  entries: readonly ManifestEntry[]
): Promise<ManifestReads> => {
  const keys = [...new Set(entries.map(recordKeyOf))];
  const newest = newestRows.parse(
    await s.sql`
      SELECT DISTINCT ON (record_key) record_key, version FROM manifest_entries
      WHERE company = ${s.company} AND record_key = ANY(${keys}) ORDER BY record_key, version DESC`
  );
  const named = keptRows.parse(
    await s.sql`
      SELECT record_key, version, digest FROM manifest_entries
      WHERE company = ${s.company} AND (record_key, digest) IN (
        SELECT * FROM unnest(${entries.map(recordKeyOf)}::text[], ${entries.map((e) => e.digest)}::text[]))`
  );
  const first = new Set(
    firstRows
      .parse(
        await s.sql`
        SELECT record_key FROM manifest_entries WHERE company = ${s.company} AND version = 1 AND record_key = ANY(${keys})`
      )
      .map((r) => r.record_key)
  );
  const anyHeader = (await s.sql`SELECT 1 FROM tree_headers WHERE company = ${s.company} LIMIT 1`).length > 0;
  const asked = (key: string): string => {
    if (!keys.includes(key)) throw new Error(`the manifest was not read for ${key}, so nothing is answered of it.`);
    return key;
  };
  const namedAs = (key: string, digest: string) =>
    named.filter((r) => r.record_key === asked(key) && r.digest === digest);
  return {
    newest: async (key) => newest.find((r) => r.record_key === asked(key))?.version ?? 0,
    held: async (key, version, digest) => namedAs(key, digest).some((r) => r.version === version),
    named: async (key, digest) => namedAs(key, digest).length > 0,
    firstHeld: async (key) => first.has(asked(key)),
    anyHeader: async () => anyHeader
  };
};

/** Enters entries the rule did not check (a tree header's own), in order, in one statement. */
const enterEntries = (s: CompanyWrite, entries: readonly ManifestEntry[]): Promise<void> =>
  insertRows(
    s,
    'manifest_entries',
    ['company', 'record_key', 'version', 'digest', 'entry_id', 'tree_key', 'position', 'body'],
    entries.map((e) => ({
      company: s.company,
      record_key: recordKeyOf(e),
      version: e.version,
      digest: e.digest,
      entry_id: entryIdOf(e),
      tree_key: treeKeyOf(e),
      position: s.position,
      body: s.sql.json(asJson(e))
    })),
    'refuse'
  );

/** Thrown for an entry refused in the write that files its record, so the write is undone and neither is kept. */
export class NotEntered extends Error {
  constructor(readonly refusal: ManifestRefusal) {
    super(`version ${refusal.entry.version} of ${refusal.entry.store} record ${refusal.entry.id} was not entered`);
    this.name = 'NotEntered';
  }
}

/**
 * Admits entries by the rule and enters the ones it admits; the first refusal, or null.
 * @param aRepeatIsRefused refuse a version already held, as a tree header's own entries must be entered under their id.
 */
export const enterInManifest = async (
  s: CompanyWrite,
  entries: readonly ManifestEntry[],
  aRepeatIsRefused = false
): Promise<ManifestRefusal | null> => {
  const ruled = await admitted(entries, await manifestReadsAbout(s, entries), aRepeatIsRefused);
  if ('refused' in ruled) return ruled.refused;
  await enterEntries(s, ruled.fresh);
  return null;
};

/** Enters a filing's entries in the write that files it. @throws NotEntered for the first refused, which undoes the write. */
export const enterWithItsFiling = async (s: CompanyWrite, entries: readonly ManifestEntry[]): Promise<void> => {
  const refused = await enterInManifest(s, entries);
  if (refused !== null) throw new NotEntered(refused);
};
