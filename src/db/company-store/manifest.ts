/** A company's manifest: the rule that admits entries, over five indexed questions, and the statements that enter them. */
import { z } from 'zod';

import type { ManifestEntry } from '../../midnight/record-manifest.js';
import { entryIdOf, recordKeyOf } from '../../midnight/record-manifest.js';
import { treeKeyOf } from '../../midnight/record-tree.js';
import { FOUNDING_RECORDS } from '../../midnight/records-held.js';
import type { CompanyScope, CompanyWrite } from '../company-store.js';
import { asJson, insertRows } from './versioned.js';

const newestRow = z.array(z.object({ v: z.number().nullable() }));

/** What the rule asks of a company's manifest as it stands. */
export interface ManifestReads {
  /** The newest version of a record entered, or 0 when none is. */
  newest(key: string): Promise<number>;
  /** Whether this exact entry (record, version, digest) is entered. */
  held(key: string, version: number, digest: string): Promise<boolean>;
  /** Whether any version of this record is entered with this digest. */
  named(key: string, digest: string): Promise<boolean>;
  /** Whether this version of this record is entered. */
  versionHeld(key: string, version: number): Promise<boolean>;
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
 */
export const admitted = async (
  entries: readonly ManifestEntry[],
  kept: ManifestReads
): Promise<{ readonly fresh: ManifestEntry[] } | { readonly refused: ManifestRefusal }> => {
  const beforeTheFirstHeader = !(await kept.anyHeader());
  const newest = new Map<string, number>();
  const named = new Set<string>();
  const fresh: ManifestEntry[] = [];
  for (const e of entries) {
    const key = recordKeyOf(e);
    if (await kept.held(key, e.version, e.digest)) continue;
    const above = newest.get(key) ?? (await kept.newest(key));
    const foundingLate =
      beforeTheFirstHeader &&
      e.version === 1 &&
      FOUNDING_KEYS.has(key) &&
      !named.has(`${key}@1`) &&
      !(await kept.versionHeld(key, 1));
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

/** The five questions, each one indexed query in the company's scope. */
export const manifestReadsOf = (s: CompanyScope): ManifestReads => ({
  newest: async (key) => {
    const [row] = newestRow.parse(
      await s.sql`SELECT max(version) AS v FROM manifest_entries WHERE company = ${s.company} AND record_key = ${key}`
    );
    return row?.v ?? 0;
  },
  held: async (key, version, digest) =>
    (
      await s.sql`
      SELECT 1 FROM manifest_entries
      WHERE company = ${s.company} AND record_key = ${key} AND version = ${version} AND digest = ${digest}`
    ).length > 0,
  named: async (key, digest) =>
    (
      await s.sql`
      SELECT 1 FROM manifest_entries WHERE company = ${s.company} AND record_key = ${key} AND digest = ${digest} LIMIT 1`
    ).length > 0,
  versionHeld: async (key, version) =>
    (
      await s.sql`
      SELECT 1 FROM manifest_entries WHERE company = ${s.company} AND record_key = ${key} AND version = ${version}`
    ).length > 0,
  anyHeader: async () => (await s.sql`SELECT 1 FROM tree_headers WHERE company = ${s.company} LIMIT 1`).length > 0
});

/** Enters entries the rule did not check (a tree header's own), in order, in one statement. */
export const enterEntries = (s: CompanyWrite, entries: readonly ManifestEntry[]): Promise<void> =>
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

/** Admits entries by the rule and enters the ones it admits; the first refusal, or null. */
export const enterInManifest = async (
  s: CompanyWrite,
  entries: readonly ManifestEntry[]
): Promise<ManifestRefusal | null> => {
  const ruled = await admitted(entries, manifestReadsOf(s));
  if ('refused' in ruled) return ruled.refused;
  await enterEntries(s, ruled.fresh);
  return null;
};
