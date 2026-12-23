/** A reader the signers granted runs and proposals lists them through the account routes: its own company's, and no other's. */
import express from 'express';
import { SimulatedCommitments, SimulatedLedger } from 'vaults-core/core/ledger.js';
import type { SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AccountService } from '../core/account-service.js';
import { IdentityService } from '../core/identity.js';
import { PostgresSessionStore } from '../db/postgres-sessions.js';
import { partVersionsOf } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { aDatabaseForThisFile } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { accountRoutes } from './account-routes.js';
import { companyCheck } from './readers-route.js';

const CO = 'acc_readerlists';
const OTHER = 'acc_readerother';
const SEALED = { iv: '', tag: '', body: '' };

const aRun = (accountId: string, id: string): SealedRun => ({
  id,
  accountId,
  period: '2026-11',
  status: 'draft',
  payslips: [],
  keyEpoch: 0,
  sealed: SEALED,
  wiring: 'simulated'
});
const aProposal = (accountId: string, id: string): SealedProposal => ({
  id,
  accountId,
  status: 'open',
  createdAt: '2026-11-20T10:00:00.000Z',
  digest: '11'.repeat(32),
  chainId: '22'.repeat(32),
  approvalCount: 0,
  keyEpoch: 0,
  sealed: SEALED,
  wiring: 'simulated'
});

const db = aDatabaseForThisFile();
let base = '';
let server: ReturnType<express.Express['listen']>;

beforeAll(async () => {
  const h = db();
  const ledger = new SimulatedLedger(SimulatedCommitments);
  const seed = async (scope: CompanyWriteScopeOf, run: string, proposal: string) =>
    h.store.at(scope).write(async (ops) => {
      await ops.putRun(aRun(scope.company, run), 0);
      await ops.putProposal(aProposal(scope.company, proposal), 0);
    });
  const co = await aCompanyMade(h.store, aSealedAccount(CO, ['ada']));
  await seed(co, 'run_ours', 'prp_ours');
  await seed(await aCompanyMade(h.store, aSealedAccount(OTHER, ['bob'])), 'run_theirs', 'prp_theirs');
  await h.store.at(co).write(async (ops) => {
    const kept = await ops.getAccount();
    await ops.writeReaders(
      { sequence: 1, userIds: ['rita', 'ron'], kinds: { rita: ['run', 'proposal'], ron: ['run'] } },
      partVersionsOf(kept!).readers
    );
  });
  const app = express();
  accountRoutes(app, {
    store: h.store,
    accounts: new AccountService(h.store, ledger, SimulatedCommitments),
    identity: new IdentityService(h.store, new PostgresSessionStore(h.sql)),
    ledger,
    chosen: { name: 'simulated' },
    companyRecordStore: h.records,
    authed: signedInByTheTestHeader(() => h.sql),
    member: companyCheck,
    wrap: (fn) => fn
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${portOf(server)}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const listed = async (person: string, what: 'runs' | 'proposals', company = CO) => {
  const r = await fetch(`${base}/api/accounts/${company}/${what}`, { headers: { 'x-test-person': person } });
  const answered: unknown = await r.json();
  return { status: r.status, ids: Array.isArray(answered) ? answered.map((x: { id?: unknown }) => x.id) : answered };
};

describe('a reader lists the runs and proposals its grant reads', () => {
  it("RED WHEN: a reader is listed another company's runs or proposals, or a kind its grant does not read", async () => {
    expect(await listed('rita', 'runs')).toEqual({ status: 200, ids: ['run_ours'] });
    expect(await listed('rita', 'proposals')).toEqual({ status: 200, ids: ['prp_ours'] });
    expect(await listed('ada', 'proposals')).toEqual({ status: 200, ids: ['prp_ours'] });
    expect((await listed('ron', 'proposals')).status).toBe(404);
    expect((await listed('rita', 'runs', OTHER)).status).toBe(404);
  });
});
