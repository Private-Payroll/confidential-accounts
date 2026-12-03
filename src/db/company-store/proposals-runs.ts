/** Proposals and runs: each signed filing kept as it was sent, with the columns a guard reads and the service's fields. */
import { createHash } from 'node:crypto';

import type { Sql } from 'postgres';
import { z } from 'zod';

import { canonical } from '../../core/crypto.js';
import type { SealedProposal, SealedRun } from '../../core/types.js';
import type { CompanyScope, CompanyWrite } from '../company-store.js';
import { bodyOf, stamped, VersionMoved, writeVersioned } from './versioned.js';

type ProposalFiling = Pick<
  SealedProposal,
  'id' | 'createdAt' | 'digest' | 'chainId' | 'keyEpoch' | 'sealed' | 'pays' | 'filedBy'
>;
type ProposalService = Omit<SealedProposal, keyof ProposalFiling | 'accountId'>;
type RunFiling = Omit<SealedRun, 'wiring' | 'accountId'>;
type RunService = Pick<SealedRun, 'wiring'>;
type Filings = 'proposal_filings' | 'run_filings';

const proposalFiling = bodyOf<ProposalFiling>(
  'proposal filing',
  z.object({ id: z.string(), createdAt: z.string(), digest: z.string(), chainId: z.string(), sealed: z.object({}) })
);
const runFiling = bodyOf<RunFiling>(
  'run filing',
  z.object({
    id: z.string(),
    period: z.string(),
    status: z.string(),
    payslips: z.array(z.unknown()),
    sealed: z.object({})
  })
);
const proposalService = bodyOf<ProposalService & { readonly record: string }>(
  'proposal',
  z.object({ status: z.string(), approvalCount: z.number(), record: z.string() })
);
const runService = bodyOf<RunService & { readonly record: string }>('run', z.object({ record: z.string() }));
const versions = z.array(z.object({ version: z.number().int().positive() }));
const filed = z.array(z.object({ version: z.number().int().positive(), body: z.string() }));

const proposalParts = (p: SealedProposal): { readonly filing: ProposalFiling; readonly service: ProposalService } => {
  const { id, createdAt, digest, chainId, keyEpoch, sealed, pays, filedBy, accountId: _company, ...service } = p;
  return { filing: { id, createdAt, digest, chainId, keyEpoch, sealed, pays, filedBy }, service };
};

const runParts = (r: SealedRun): { readonly filing: RunFiling; readonly service: RunService } => {
  const { wiring, accountId: _company, ...filing } = r;
  return { filing, service: { wiring } };
};

const digestOf = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

const newestFiling = async (s: CompanyScope, table: Filings, id: string) =>
  filed.parse(
    await s.sql`
    SELECT version, body FROM ${s.sql(table)} WHERE company = ${s.company} AND id = ${id} ORDER BY version DESC LIMIT 1`
  )[0];

const file = async (s: CompanyWrite, table: Filings, id: string, version: number, text: string): Promise<void> => {
  await s.sql`
    INSERT INTO ${s.sql(table)} (company, id, version, position, body)
    VALUES (${s.company}, ${id}, ${version}, ${s.position}, ${text})`;
};

/**
 * Writes a proposal on the version read (0 for a new one); its signed filing is kept once and never changes.
 * @throws VersionMoved when the proposal moved; RowTaken when another proposal holds its id or its live change.
 */
export const putProposal = async (s: CompanyWrite, p: SealedProposal, builtOn: number): Promise<number> => {
  const { filing, service } = proposalParts(p);
  const text = canonical(filing);
  const held = await newestFiling(s, 'proposal_filings', p.id);
  if (held !== undefined && held.body !== text)
    throw new Error(`proposal ${p.id} was filed signed, and its filing never changes. Nothing was written.`);
  const written = await writeVersioned(
    s,
    { table: 'proposals', keys: { id: p.id }, columns: { status: p.status, digest: p.digest }, born: true },
    { ...service, record: digestOf(text) },
    builtOn
  );
  if (held === undefined) await file(s, 'proposal_filings', p.id, 1, text);
  return written;
};

/**
 * Writes a run on the version read (0 for a new one); a changed filing is kept as the filing's next version.
 * @throws VersionMoved when the run moved; RowTaken when another company holds its id.
 */
export const putRun = async (s: CompanyWrite, r: SealedRun, builtOn: number): Promise<number> => {
  const { filing, service } = runParts(r);
  const text = canonical(filing);
  const held = await newestFiling(s, 'run_filings', r.id);
  const filingVersion = held === undefined ? 1 : held.body === text ? held.version : held.version + 1;
  const written = await writeVersioned(
    s,
    {
      table: 'runs',
      keys: { id: r.id },
      born: true,
      columns: { period: r.period, status: r.status, proposal_ids: r.proposalIds ?? [], filing_version: filingVersion }
    },
    { ...service, record: digestOf(text) },
    builtOn
  );
  if (held === undefined || held.body !== text) await file(s, 'run_filings', r.id, filingVersion, text);
  return written;
};

/**
 * Writes a raised run and its new proposal together, only if the run is still at `runBuiltOn`; false when it moved.
 * A retry of the same raise answers true again.
 * @throws RowTaken when the proposal is refused by another of its table's rules; the run is then left as it was.
 */
export const putRaisedRunAndProposal = async (
  s: CompanyWrite,
  r: SealedRun,
  runBuiltOn: number,
  p: SealedProposal
): Promise<boolean> => {
  const [run] = versions.parse(await s.sql`SELECT version FROM runs WHERE company = ${s.company} AND id = ${r.id}`);
  const [proposal] = versions.parse(
    await s.sql`SELECT version FROM proposals WHERE company = ${s.company} AND id = ${p.id}`
  );
  if (run === undefined || (run.version === runBuiltOn ? proposal !== undefined : run.version !== runBuiltOn + 1))
    return false;
  try {
    // Only the savepoint undoes the run when the proposal is refused after it, and keeps the caller's transaction usable.
    await s.sql.savepoint(async (sp) => {
      const inner = { ...s, sql: sp };
      await putRun(inner, r, runBuiltOn);
      await putProposal(inner, p, 0);
    });
  } catch (e) {
    if (e instanceof VersionMoved) return false;
    throw e;
  }
  return true;
};

const joined = <T>(body: z.ZodType<T>) =>
  z.array(z.object({ id: z.string(), version: z.number().int().positive(), body, filing: z.string() }));

/** The company's proposals in the order they were filed; with an id, only that one. */
export const listProposals = async (s: CompanyScope, id: string | null = null): Promise<SealedProposal[]> =>
  joined(proposalService)
    .parse(
      await s.sql`
      SELECT p.id, p.version, p.body, f.body AS filing FROM proposals p
      JOIN proposal_filings f ON f.company = p.company AND f.id = p.id AND f.version = 1
      WHERE p.company = ${s.company} ${id === null ? s.sql`` : s.sql`AND p.id = ${id}`}
      ORDER BY p.born, p.id`
    )
    .map((row) => {
      const { record: _digest, ...service } = row.body;
      const filing = proposalFiling.parse(JSON.parse(row.filing));
      return stamped({ ...filing, ...service, id: row.id, accountId: s.company }, row.version);
    });

/** One proposal of the company, or null. */
export const getProposal = async (s: CompanyScope, id: string): Promise<SealedProposal | null> =>
  (await listProposals(s, id))[0] ?? null;

/** The id of the company's open or approved proposal for a change, or null; one probe of the live-change index. */
export const liveProposalForChange = async (s: CompanyScope, digest: string): Promise<string | null> =>
  z.array(z.object({ id: z.string() })).parse(
    await s.sql`
      SELECT id FROM proposals
      WHERE company = ${s.company} AND lower(digest) = lower(${digest}) AND status IN ('open', 'approved')`
  )[0]?.id ?? null;

const runsWhere = async (s: CompanyScope, id: string | null, period: string | null): Promise<SealedRun[]> =>
  joined(runService)
    .parse(
      await s.sql`
      SELECT u.id, u.version, u.body, f.body AS filing FROM runs u
      JOIN run_filings f ON f.company = u.company AND f.id = u.id AND f.version = u.filing_version
      WHERE u.company = ${s.company}
        ${id === null ? s.sql`` : s.sql`AND u.id = ${id}`} ${period === null ? s.sql`` : s.sql`AND u.period = ${period}`}
      ORDER BY u.born, u.id`
    )
    .map((row) => {
      const { record: _digest, ...service } = row.body;
      const filing = runFiling.parse(JSON.parse(row.filing));
      return stamped({ ...filing, ...service, id: row.id, accountId: s.company }, row.version);
    });

/** One run of the company, or null. */
export const getRun = async (s: CompanyScope, id: string): Promise<SealedRun | null> =>
  (await runsWhere(s, id, null))[0] ?? null;

/** The company's runs in the order they were filed. */
export const listRuns = (s: CompanyScope): Promise<SealedRun[]> => runsWhere(s, null, null);

/** The company's runs of one period. */
export const runsOfPeriod = (s: CompanyScope, period: string): Promise<SealedRun[]> => runsWhere(s, null, period);

/** The company a proposal or run id belongs to, while a bare id is unique. */
export const companyOfId = async (sql: Sql, table: 'proposals' | 'runs', id: string): Promise<string | null> =>
  z.array(z.object({ company: z.string() })).parse(await sql`SELECT company FROM ${sql(table)} WHERE id = ${id}`)[0]
    ?.company ?? null;
