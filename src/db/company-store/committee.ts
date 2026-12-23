/** The committee signatures a company collects, and the super admin changes it keeps. */
import type { CollectedCommitteeSignatures, KeptSuperAdminChange } from 'vaults-core/core/committee-kept.js';
import { canonical } from 'vaults-core/core/crypto.js';
import { z } from 'zod';

import type { CompanyScope, CompanyWrite } from '../company-store.js';
import { bodyOf, readAll, readVersioned, VersionMoved, writeVersioned } from './versioned.js';

const signatures = bodyOf<CollectedCommitteeSignatures>(
  'committee signatures',
  z.object({ accountId: z.string(), address: z.string(), counter: z.string(), proposed: z.array(z.unknown()) })
);
const superAdminChange = bodyOf<KeptSuperAdminChange>(
  'super admin change',
  z.object({ accountId: z.string(), chainId: z.string() })
);
const changeRows = z.array(
  z.object({
    chain_id: z.string(),
    version: z.number().int().positive(),
    withdrawn: z.boolean(),
    body: superAdminChange
  })
);

/**
 * Writes the signatures collected for a contract on the version read (0 for new ones).
 * @throws VersionMoved when they moved.
 */
export const putCommitteeSignatures = (
  s: CompanyWrite,
  c: CollectedCommitteeSignatures,
  builtOn: number
): Promise<number> =>
  writeVersioned(
    s,
    { table: 'committee_signatures', keys: { address: c.address.toLowerCase() }, born: true },
    c,
    builtOn
  );

/** The signatures collected for one contract, or null. */
export const getCommitteeSignatures = (
  s: CompanyScope,
  address: string
): Promise<CollectedCommitteeSignatures | null> =>
  readVersioned(s, 'committee_signatures', { address: address.toLowerCase() }, signatures);

/** Every contract's collected signatures, in the order first collected. */
export const listCommitteeSignatures = (s: CompanyScope): Promise<CollectedCommitteeSignatures[]> =>
  readAll(s, 'committee_signatures', ['born', 'address'], signatures);

/** The super admin changes the company keeps, each stamped with its version. */
export const listSuperAdminChanges = (s: CompanyScope): Promise<KeptSuperAdminChange[]> =>
  readAll(s, 'super_admin_changes', ['born', 'chain_id'], superAdminChange, s.sql`NOT withdrawn`);

const byChainId = (all: readonly KeptSuperAdminChange[]): string =>
  canonical([...all].sort((a, b) => (a.chainId < b.chainId ? -1 : a.chainId > b.chainId ? 1 : 0)));

/** Writes one change, withdrawn or not, built on the version read of it. */
const write = (s: CompanyWrite, c: KeptSuperAdminChange, withdrawn: boolean, builtOn: number): Promise<number> =>
  writeVersioned(
    s,
    { table: 'super_admin_changes', keys: { chain_id: c.chainId }, columns: { withdrawn }, born: true },
    c,
    builtOn
  );

/**
 * Makes `changes` the company's super admin changes, built on `read`: the version read of every change kept then.
 * A change that goes is withdrawn, never removed, so its version never starts again.
 * @throws VersionMoved when any change kept moved, came or went since it was read.
 */
export const setSuperAdminChanges = async (
  s: CompanyWrite,
  changes: readonly KeptSuperAdminChange[],
  read: ReadonlyMap<string, number>
): Promise<void> => {
  const rows = changeRows.parse(
    await s.sql`SELECT chain_id, version, withdrawn, body FROM super_admin_changes WHERE company = ${s.company}`
  );
  const live = rows.filter((r) => !r.withdrawn);
  if (byChainId(live.map((r) => r.body)) === byChainId(changes)) return;
  for (const r of live)
    if (read.get(r.chain_id) !== r.version)
      throw new VersionMoved('super_admin_changes', read.get(r.chain_id) ?? 0, r.version);
  if (live.length !== read.size) throw new VersionMoved('super_admin_changes', Math.max(0, ...read.values()), null);
  const wanted = new Map(changes.map((c) => [c.chainId, c] as const));
  for (const r of rows) {
    const c = wanted.get(r.chain_id);
    const body = c ?? r.body;
    if (c === undefined && r.withdrawn) continue;
    if (c !== undefined && !r.withdrawn && canonical(c) === canonical(r.body)) continue;
    await write(s, body, c === undefined, r.version);
  }
  for (const c of changes) if (!rows.some((r) => r.chain_id === c.chainId)) await write(s, c, false, 0);
};
