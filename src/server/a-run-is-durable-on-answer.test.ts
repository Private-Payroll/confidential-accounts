/* A run raised from a device is on disk once the service answers: the database's processes crash (the machine does not), restart and read it back. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { execFileSync } from 'node:child_process';
import type { Server } from 'node:http';

import postgres from 'postgres';
import type { Hex } from 'vaults-core/core/crypto.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { z } from 'zod';

import { migrate } from '../db/migrate.js';
import { PostgresStore } from '../db/postgres-store.js';
import { theMembersScope } from '../testing/scopes-through-their-checks.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';
import { aServerOfItsOwn } from '../testing/test-database.js';

/** The pinned build's own pg_ctl, from the platform package embedded-postgres runs. */
const { pg_ctl: PG_CTL } = z
  .object({ pg_ctl: z.string() })
  .parse(await import(`@embedded-postgres/${process.platform}-${process.arch}`));

/* Never the server every other test shares: this one is crashed. */
const crashed = await aServerOfItsOwn('crash');
{
  const admin = postgres(crashed.url('postgres'), { max: 1, onnotice: () => undefined });
  /* Commits are not flushed unless the store's own transaction asks, and the WAL writer is slowed, so an unasked one is lost. */
  await admin`ALTER SYSTEM SET synchronous_commit = 'off'`;
  await admin`ALTER SYSTEM SET wal_writer_delay = '10s'`;
  await admin`SELECT pg_reload_conf()`;
  await admin`CREATE DATABASE payroll`;
  await admin.end();
}
const migrating = postgres(crashed.url('payroll'), { max: 1, onnotice: () => undefined });
await migrate(migrating);
await migrating.end();
const SERVICE_URL = await crashed.provisioned('payroll');
const seeding = postgres(SERVICE_URL, { onnotice: () => undefined });

useOnlyTheseSettings({
  ALLOW_SIMULATED_COMPANY_ADDRESS: '1',
  DATABASE_URL: SERVICE_URL,
  SERVE: '0',
  APP_ORIGIN: 'https://payroll.example'
});
const ORIGIN = 'https://payroll.example';
/** The routes run over a simulated ledger handed in before the entry point is imported: these cases are no evidence about a chain. */
const { SimulatedLedger, SimulatedProofSystem } = await import('vaults-core/core/ledger.js');
const { MidnightCommitments } = await import('vaults-core/midnight/commitments.js');
const { handInWiring } = await import('../wiring/handed-in.js');
const { theNetwork } = await import('../network-setting.js');
const { signInWithAWallet } = await import('../testing/wallet-session.js');
const { aFounder, companiesThatRaiseRuns, theRaiseOf } = await import('./companies-that-raise-runs.test-support.js');
const { stampedFor } = await import('../db/store-network.js');

const NETWORK = theNetwork();
const now = Math.floor(Date.now() / 1000);
const ledger = new SimulatedLedger(MidnightCommitments);
await stampedFor(seeding, NETWORK);
const store = await PostgresStore.open(seeding);
await aFounder(store, 'usr_durable', 83, NETWORK);
const founding = companiesThatRaiseRuns(store, ledger, NETWORK);
const company = await founding.aCompany('Durable', 'usr_durable');
const raise = await theRaiseOf(store, company, 'b3'.repeat(32) as Hex, {
  opensAt: BigInt(now - 60),
  closesAt: BigInt(now + 3_600)
});
await seeding.end();

handInWiring({
  name: 'simulated',
  commitments: MidnightCommitments,
  createLedger: () => ledger,
  createProofSystem: () => new SimulatedProofSystem(),
  directoryChain: founding.directoryChain
});
const { app } = await importTheServer();

let server: Server;
let base = '';
type Res = { status: number; body: unknown };
const call = async (method: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<Res> => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

beforeAll(async () => {
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const a = server.address();
  if (!a || typeof a === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${a.port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await crashed.stop();
});

describe('A RUN RAISED FROM A DEVICE IS ON DISK ONCE THE SERVICE ANSWERS', () => {
  it('the run and its proposal are read back as answered after the server is stopped as a crash stops it', async () => {
    const { token } = await signInWithAWallet(call, { slot: 83, origin: ORIGIN, network: NETWORK });
    const raised = await call('POST', `/api/accounts/${company.account}/proposals`, { token, body: raise });
    expect(raised.status, JSON.stringify(raised.body)).toBe(200);
    expect(bodyField(raised.body, 'status')).toBe('open');
    /* Immediate mode: every server process quits at once, with no shutdown checkpoint, as a crash leaves the folder. */
    execFileSync(PG_CTL, ['stop', '-D', crashed.dir, '-m', 'immediate'], { stdio: 'ignore' });
    await crashed.startAgain();
    const after = postgres(SERVICE_URL, { onnotice: () => undefined });
    try {
      const read = await PostgresStore.open(after);
      const kept = read.at(await theMembersScope(after, 'usr_durable', company.account));
      const run = await kept.read((r) => r.getRun(company.runId));
      const proposal = await kept.read((r) => r.getProposal(raise.proposal.id));
      /* RED WHEN: a raise the service answered is not on disk when it answers, so a crash loses the run or its proposal. */
      expect(run?.status).toBe('proposed');
      expect(run?.proposalIds).toEqual([raise.proposal.id]);
      expect(proposal?.status).toBe('open');
      expect(proposal?.chainId).toBe(raise.proposal.chainId);
    } finally {
      await after.end();
    }
  });
});
