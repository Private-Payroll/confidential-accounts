/* Two companies on one service and database: one's held write, fault or reused connection never reaches the other. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import postgres from 'postgres';

import { filesUnder, isShippingCode } from '../../packages/ui/src/rules/source-rules.test-support.js';
import type { Hex } from '../core/crypto.js';
import { aGate } from '../testing/a-gate.js';
import { bodyField, bodyString } from '../testing/answer-body.js';
import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';

const database = await aDatabaseForTheWholeFile();
useOnlyTheseSettings({
  ALLOW_SIMULATED_COMPANY_ADDRESS: '1',
  DATABASE_URL: database.url,
  SERVE: '0',
  APP_ORIGIN: 'https://payroll.example'
});

const ORIGIN = 'https://payroll.example';
/** The routes run over a simulated ledger handed in before the entry point is imported: these cases are no evidence about a chain. */
const { SimulatedLedger, SimulatedProofSystem } = await import('../core/ledger.js');
const { MidnightCommitments } = await import('../midnight/commitments.js');
const { handInWiring } = await import('../wiring/handed-in.js');
const { theNetwork } = await import('../midnight/network.js');
const { signInWithAWallet } = await import('../testing/wallet-session.js');
const { DEVICE_RAISE_VERSION } = await import('../core/device-raise.js');
const { WRITE_OVERDUE_AFTER_MS } = await import('../core/chain-write-bound.js');
const { PostgresStore } = await import('../db/postgres-store.js');
const { companyAccessIn } = await import('../db/scopes.js');
const { thePersonSignedInBy } = await import('../testing/scopes-through-their-checks.js');
const { DEFAULT_LOCK_TIMEOUT_MS } = await import('../db/company-store.js');
const { aFounder, companiesThatRaiseRuns, theRaiseOf } = await import('./companies-that-raise-runs.test-support.js');

const NETWORK = theNetwork();
const VAULT = 'b2'.repeat(32) as Hex;
const now = Math.floor(Date.now() / 1000);
const WINDOW = { opensAt: BigInt(now - 60), closesAt: BigInt(now + 3_600) };

/* The chain's door for a call a device proved: each send that reaches it is noted, and a company's waits while the test holds its gate. */
const ledger = new SimulatedLedger(MidnightCommitments);
const overdue = new Map<string, Promise<void>>();
const reached: string[] = [];
const sentFor: string[] = [];
let onReached = (): void => undefined;
Object.assign(ledger, {
  submitProvenCall: async (accountId: string) => {
    reached.push(accountId);
    onReached();
    await overdue.get(accountId);
    sentFor.push(accountId);
    return { ref: `tx_${sentFor.length}`, at: new Date().toISOString() };
  }
});
/** Answers once `n` sends of `account` have reached the chain's door. */
const theDoorReached = (account: string, n: number): Promise<void> =>
  new Promise((done) => {
    const check = (): void => {
      if (reached.filter((a) => a === account).length >= n) done();
    };
    const before = onReached;
    onReached = () => {
      before();
      check();
    };
    check();
  });

/* Two founders, each with a company of their own and a run drawn in it, kept before the service starts. */
const { store } = database;
await aFounder(store, 'usr_two_a', 81, NETWORK);
await aFounder(store, 'usr_two_b', 82, NETWORK);
const founding = companiesThatRaiseRuns(store, ledger, NETWORK);
const A = await founding.aCompany('Northwind', 'usr_two_a');
const B = await founding.aCompany('Eastgate', 'usr_two_b');
const RAISE = { A: await theRaiseOf(store, A, VAULT, WINDOW), B: await theRaiseOf(store, B, VAULT, WINDOW) };

handInWiring({
  name: 'simulated',
  commitments: MidnightCommitments,
  createLedger: () => ledger,
  createProofSystem: () => new SimulatedProofSystem(),
  directoryChain: founding.directoryChain
});

const { app } = await importTheServer();

let server: Server;
let base: string;
const tokens = { A: '', B: '' };

type Res = { status: number; body: unknown };
const call = async (method: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<Res> => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

type Which = 'A' | 'B';
const company = { A, B };
/** The company's own account, as its founder reads it. */
const readTheAccount = (w: Which) => call('GET', `/api/accounts/${company[w].account}`, { token: tokens[w] });
/** The company's proposals, as its founder reads them. */
const readTheProposals = (w: Which) =>
  call('GET', `/api/accounts/${company[w].account}/proposals`, { token: tokens[w] });
/** The company's run raised from its founder's device: written down the first time, answered as written every time after, each in one write of the company. */
const raiseTheRun = (w: Which, send = false) =>
  call('POST', `/api/accounts/${company[w].account}/proposals`, {
    token: tokens[w],
    body: {
      ...RAISE[w],
      ...(send ? { tx: Buffer.from('a proven raise').toString('base64'), version: DEVICE_RAISE_VERSION } : {})
    }
  });
const answered = async (r: Promise<Res>, why: string): Promise<Res> => {
  const got = await r;
  expect(got.status, `${why}: ${JSON.stringify(got.body)}`).toBe(200);
  return got;
};

/** The statements on the file's database waiting on a lock now, as the server reports them. */
const waitingOnALock = async (): Promise<number> => {
  const [row] = await database.sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  return row?.n ?? 0;
};
/** Waits until the server reports a statement waiting on a lock, or `r` answers first: a fact the server reports, not a time. */
const untilWaitingOrAnswered = async (r: Promise<unknown>): Promise<void> => {
  let answeredFirst = false;
  void r.finally(() => {
    answeredFirst = true;
  });
  while (!answeredFirst && (await waitingOnALock()) === 0) await new Promise((done) => setTimeout(done, 10));
};

/** Holds `w`'s head row in a write of that company, the store's own, until `release` is called. */
const holdTheHeadRow = async (w: Which) => {
  const gate = aGate();
  const locked = aGate();
  const held = store.at(company[w].scope).write(async () => {
    locked.open();
    await gate.shut;
  });
  await locked.shut;
  return {
    release: async () => {
      gate.open();
      await held;
    }
  };
};

/** Whether a request has answered yet, read without waiting for it. */
const settled = (r: Promise<unknown>): Promise<boolean> =>
  Promise.race([r.then(() => true), new Promise<boolean>((done) => setImmediate(() => done(false)))]);

beforeAll(async () => {
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const a = server.address();
  if (!a || typeof a === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${a.port}`;
  for (const [w, slot] of [
    ['A', 81],
    ['B', 82]
  ] as const) {
    const signedIn = await signInWithAWallet(call, { slot, origin: ORIGIN, network: NETWORK });
    tokens[w] = signedIn.token;
  }
  /* Each company's run is raised once from its founder's device, so every raise after it is answered as written. */
  for (const w of ['A', 'B'] as const) await answered(raiseTheRun(w), `${w}'s first raise`);
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

describe('ONE COMPANY HOLDING ITS WRITE NEVER STOPS ANOTHER: THE LOCK IS THE COMPANY HEAD ROW, NOT THE SERVICE', () => {
  it("while A's head row is held, B's reads and writes and A's reads are answered, and A's next write waits until it lets go", async () => {
    const held = await holdTheHeadRow('A');
    const aWrites = raiseTheRun('A');
    try {
      await untilWaitingOrAnswered(aWrites);
      /* RED WHEN: A's write does not wait on A's head row while another write of A holds it. */
      expect(await settled(aWrites)).toBe(false);
      expect(await waitingOnALock()).toBe(1);
      /* RED WHEN: a company's held write stops another company's reads or writes, or its own reads. */
      await answered(readTheAccount('B'), "B's read while A's head row is held");
      await answered(raiseTheRun('B'), "B's write while A's head row is held");
      await answered(readTheProposals('B'), "B's second read while A's head row is held");
      await answered(readTheAccount('A'), "A's read while A's head row is held");
      expect(await settled(aWrites)).toBe(false);
      expect(await waitingOnALock()).toBe(1);
    } finally {
      await held.release();
    }
    /* The service's store keeps the default lock timeout: A's write waits that long at most, so the requests above fit inside it. */
    await answered(aWrites, `A's write once its head row is let go, inside the ${DEFAULT_LOCK_TIMEOUT_MS} ms it waits`);
  });
});

/* The third fault, a company's held fee, is the fee case of a-deposit-a-vaults-start-and-the-fee-on-a-devices-call.test.ts
 * ('one at a time per company and per member, ...'): another company's fee is answered while one company's is held. */
describe('A FAULT OF ONE COMPANY STAYS IN THAT COMPANY', () => {
  it("A's malformed entry is refused, and B's requests beside it are answered", async () => {
    const [refused, ...others] = await Promise.all([
      call('POST', `/api/accounts/${A.account}/manifest/entries`, {
        token: tokens.A,
        body: { entries: [{ kind: 'not an entry', company: A.account }] }
      }),
      readTheAccount('B'),
      raiseTheRun('B')
    ]);
    /* RED WHEN: a malformed entry is taken, or its refusal fails another company's requests. */
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(bodyField(refused.body, 'refused')).toBe('not-an-entry');
    for (const r of others) expect(r.status, JSON.stringify(r.body)).toBe(200);
    await answered(readTheAccount('A'), "A's read after its refused entry");
  });

  it("a fault thrown inside A's own write is rolled back, its head row and connection given back, and B and A are answered", async () => {
    const one = postgres(database.url, { max: 1, onnotice: () => undefined });
    const position = async () =>
      (await database.sql<{ position: string }[]>`SELECT position FROM companies WHERE company = ${A.account}`)[0]
        ?.position;
    try {
      const onOne = await PostgresStore.open(one);
      const before = await position();
      const fault = new Error("a fault inside A's write");
      /* RED WHEN: a fault inside a company's write is not thrown back, or what the write did before it is kept. */
      await expect(
        onOne.at(A.scope).write(() => {
          throw fault;
        })
      ).rejects.toBe(fault);
      expect(await position()).toBe(before);
      /* RED WHEN: the faulted write keeps A's head row, or B is held up by it. */
      await answered(readTheAccount('B'), "B's read after A's fault");
      await answered(raiseTheRun('B'), "B's write after A's fault");
      await answered(raiseTheRun('A'), "A's write after its fault");
      /* RED WHEN: the faulted write keeps the pool's one connection. */
      expect(await onOne.at(A.scope).write(() => Promise.resolve('written'))).toBe('written');
    } finally {
      await one.end();
    }
  });

  it("while A's send to the chain is overdue and holds A's claim, a second send of it is refused as held, and B's requests and A's other writes are answered", async () => {
    const gate = aGate();
    overdue.set(A.account, gate.shut);
    const sending = raiseTheRun('A', true);
    try {
      await theDoorReached(A.account, 1);
      expect(
        await store.at(A.scope).read((reads) => reads.claimHeld(`send ${RAISE.A.proposal.id}`, WRITE_OVERDUE_AFTER_MS))
      ).toBe(true);
      const sentAgain = raiseTheRun('A', true);
      await Promise.race([sentAgain, theDoorReached(A.account, 2)]);
      /* RED WHEN: a second send of a proposal whose send holds the claim is sent beside it. */
      expect(reached.filter((a) => a === A.account)).toHaveLength(1);
      const again = await sentAgain;
      expect(again.status, JSON.stringify(again.body)).toBe(409);
      expect(bodyString(again.body, 'error')).toMatch(/is being sent from another request right now/u);
      /* RED WHEN: an overdue send holds its company's transaction open, or stops another company's requests. */
      await answered(raiseTheRun('A'), "A's write while its send is overdue");
      await answered(readTheAccount('B'), "B's read while A's send is overdue");
      await answered(raiseTheRun('B', true), "B's send while A's send is overdue");
      expect(sentFor).toEqual([B.account]);
      expect(await settled(sending)).toBe(false);
    } finally {
      gate.open();
      overdue.delete(A.account);
    }
    await answered(sending, "A's send once the chain answers");
    expect(sentFor).toEqual([B.account, A.account]);
  });
});

describe('A CONNECTION REUSED FROM ONE COMPANY TO THE NEXT NEVER CARRIES THE FIRST COMPANY', () => {
  it("over the routes, B's answers after A's carry nothing of A", async () => {
    for (const w of ['A', 'B'] as const) {
      await answered(readTheAccount(w), `${w}'s account`);
      await answered(readTheProposals(w), `${w}'s proposals`);
    }
    const account = await answered(readTheAccount('B'), "B's account after A's");
    const proposals = await answered(readTheProposals('B'), "B's proposals after A's");
    /* RED WHEN: an answer to B carries anything of A's. */
    expect(bodyString(account.body, 'id')).toBe(B.account);
    for (const r of [account, proposals]) {
      for (const of of [A.account, A.runId, RAISE.A.proposal.id]) expect(JSON.stringify(r.body)).not.toContain(of);
    }
    expect((Array.isArray(proposals.body) ? proposals.body : []).map((p) => bodyField(p, 'id'))).toEqual([
      RAISE.B.proposal.id
    ]);
  });

  it("on a pool of one connection, B's read after A's sees only B's rows, and the company is set only inside each transaction", async () => {
    const one = postgres(database.url, { max: 1, onnotice: () => undefined });
    try {
      const onOne = await PostgresStore.open(one);
      const outside = async () =>
        (
          await one<{ pid: number; company: string | null }[]>`
          SELECT pg_backend_pid() AS pid, current_setting('app.company', true) AS company`
        )[0]!;
      const first = await outside();
      expect((await onOne.at(A.scope).read((reads) => reads.listProposals())).map((p) => p.id)).toEqual([
        RAISE.A.proposal.id
      ]);
      const between = await outside();
      const ofB = await onOne.at(B.scope).read((reads) => reads.listProposals());
      const after = await outside();
      /* RED WHEN: the pool's one connection is not the one every read went over. */
      expect([between.pid, after.pid]).toEqual([first.pid, first.pid]);
      /* RED WHEN: B's read over the connection A's read used returns A's rows. */
      expect(ofB.map((p) => [p.id, p.accountId])).toEqual([[RAISE.B.proposal.id, B.account]]);
      /* RED WHEN: the company a transaction sets outlives it on the connection (set_config not local to it). */
      expect([between.company ?? '', after.company ?? '']).toEqual(['', '']);
    } finally {
      await one.end();
    }
  });
});

describe('ONE COMPANY FLOODING: THE OTHER IS ANSWERED, ITS TIMES AND THE EVENT LOOP RECORDED', () => {
  it('B is answered on every request while A sends 400 reads and writes, eight at a time; its times are recorded, not bounded', async () => {
    const FLOOD = 400;
    const AT_ONCE = 8;
    const MEASURED = 40;
    const delay = monitorEventLoopDelay({ resolution: 1 });
    delay.enable();
    let sent = 0;
    const flooding = Array.from({ length: AT_ONCE }, async () => {
      while (sent < FLOOD) {
        sent += 1;
        const r = await (sent % 2 === 0 ? raiseTheRun('A') : readTheProposals('A'));
        expect(r.status, JSON.stringify(r.body)).toBe(200);
      }
    });
    const times = { read: [] as number[], write: [] as number[] };
    try {
      for (let i = 0; i < MEASURED; i += 1) {
        const kind = i % 2 === 0 ? 'read' : 'write';
        const start = performance.now();
        /* RED WHEN: a request of B is not answered while A floods. */
        await answered(kind === 'read' ? readTheProposals('B') : raiseTheRun('B'), `B's ${kind} ${i} while A floods`);
        times[kind].push(performance.now() - start);
      }
    } catch (e) {
      /* The flood is stopped before the failure is told, so none of it outlives the test. */
      sent = FLOOD;
      await Promise.allSettled(flooding);
      throw e;
    }
    await Promise.all(flooding);
    delay.disable();
    const p95 = (xs: number[]) => [...xs].sort((x, y) => x - y)[Math.ceil(xs.length * 0.95) - 1]!;
    /* Measured, not asserted: the bound each must stay within is set with the per-company quotas. */
    console.log(
      `MEASURED, ONE COMPANY FLOODING: A sent ${FLOOD} requests ${AT_ONCE} at a time; B's p95 read ${p95(times.read).toFixed(1)} ms, p95 write ${p95(times.write).toFixed(1)} ms over ${MEASURED}; event-loop delay p50 ${(delay.percentile(50) / 1e6).toFixed(1)} ms, p95 ${(delay.percentile(95) / 1e6).toFixed(1)} ms, max ${(delay.max / 1e6).toFixed(1)} ms`
    );
  });
});

const aCompanyByWallet = async (token: string, name: string): Promise<Res> =>
  call('POST', '/api/accounts', {
    token,
    body: { companyLabel: drawCompanyLabel(), name, signers: [{ name: 'Ada', role: 'admin' }], threshold: 1 }
  });
const signedInAt = async (slot: number): Promise<string> =>
  (await signInWithAWallet(call, { slot, origin: ORIGIN, network: NETWORK })).token;

describe('POST /api/accounts refuses nothing for being a SECOND company', () => {
  it('ONE WALLET, TWO COMPANIES: THE SECOND IS NOT REFUSED', async () => {
    const token = await signedInAt(5);

    const first = await aCompanyByWallet(token, 'Northwind');
    expect(first.status, JSON.stringify(first.body)).toBe(200);

    const second = await aCompanyByWallet(token, 'Eastgate');
    /* A second company of the same wallet is made, not refused. */
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(bodyField(bodyField(second.body, 'account'), 'id')).not.toBe(
      bodyField(bodyField(first.body, 'account'), 'id')
    );

    /* And both are on the list this person is scoped to. */
    const mine = await call('GET', '/api/accounts', { token });
    expect(mine.status).toBe(200);
    expect((Array.isArray(mine.body) ? mine.body : []).map((a) => bodyField(a, 'id')).sort()).toEqual(
      [bodyField(bodyField(first.body, 'account'), 'id'), bodyField(bodyField(second.body, 'account'), 'id')].sort()
    );
  });

  it('AND A THIRD IS NOT A SPECIAL CASE EITHER, AND THE LIST IS IN THE ORDER THE COMPANIES WERE MADE', async () => {
    const token = await signedInAt(6);
    const made: unknown[] = [];
    for (const name of ['Alpha', 'Beta', 'Gamma']) {
      const one = await aCompanyByWallet(token, name);
      expect(one.status, JSON.stringify(one.body)).toBe(200);
      made.push(bodyField(bodyField(one.body, 'account'), 'id'));
    }
    const mine = await call('GET', '/api/accounts', { token });
    /* RED WHEN: the list of a person's companies is in any order but the one they were made in. */
    expect((Array.isArray(mine.body) ? mine.body : []).map((a) => bodyField(a, 'id'))).toEqual(made);
  });

  it('NOTHING ANSWERS `subwallet-already-bound`', async () => {
    const token = await signedInAt(7);
    const first = await aCompanyByWallet(token, 'Delta');
    const second = await aCompanyByWallet(token, 'Epsilon');
    for (const r of [first, second]) {
      expect(r.status).not.toBe(409);
      expect(JSON.stringify(r.body)).not.toContain('subwallet-already-bound');
      expect(JSON.stringify(r.body)).not.toContain('already used by another employer');
    }
  });
});

describe("A PERSON'S INVITATION IS TAKEN BACK ONLY UNDER THEIR OWN COMPANY", () => {
  it("another company's member is not found, and a member of the company takes it back", async () => {
    /* RED WHEN: the withdrawal is let past without the company check, or runs under another company's scope. */
    const access = companyAccessIn(await thePersonSignedInBy(store, tokens.A), A.account);
    if (access.seat !== 'member') throw new Error("A's founder is not a member of A.");
    const person = 'emp_taken_back';
    await database.records.under(access.scope).put({
      company: A.account,
      kind: 'person',
      id: person,
      version: 1,
      keyEpoch: 0,
      sealed: { iv: '0a'.repeat(12), tag: '', body: '0b' },
      wrapped: [],
      facts: { status: 'active' }
    });
    const invite = { token: 'f1'.repeat(32), accountId: A.account, kind: 'employee' as const, subjectId: person };
    await store.at(access.scope).write((ops) => ops.putInvite({ ...invite, createdAt: new Date().toISOString() }, 0));
    const path = `/api/accounts/${A.account}/employees/${person}/invite/revoke`;
    expect((await call('POST', path, { token: tokens.B, body: {} })).status).toBe(404);
    const taken = await call('POST', path, { token: tokens.A, body: {} });
    expect(taken.status, JSON.stringify(taken.body)).toBe(200);
    expect(bodyField(taken.body, 'subjectId')).toBe(person);
    expect(typeof bodyField(taken.body, 'revokedAt')).toBe('string');
  });
});

describe('A ROUTE THAT NAMED A PROPOSAL, A PERSON OR A VAULT RECORD WITHOUT ITS COMPANY IS GONE', () => {
  const NO_COMPANY = /\/api\/(?:proposals|vaults|people|employees)\b/u;

  it('every such path answers not found, to a member of the company that holds what it names', async () => {
    const proposal = RAISE.A.proposal.id;
    const records = `/api/vaults/${VAULT}/records/vault-info`;
    const old: readonly (readonly [string, string])[] = [
      ...['approve', 'retirement', 'standing', 'carry', 'charge', 'carried', 'closed', 'send', 'cancel'].map(
        (act) => ['POST', `/api/proposals/${proposal}/${act}`] as const
      ),
      ['POST', '/api/people/emp_old/status'],
      ['POST', '/api/people/emp_old/details'],
      ['POST', '/api/employees/emp_old/admit'],
      ['GET', '/api/employees/emp_old/handover'],
      ['POST', '/api/employees/emp_old/invite/revoke'],
      ['GET', records],
      ['GET', `${records}/versions`],
      ['GET', `${records}/1`],
      ['PUT', `${records}/1`]
    ];
    const heard: string[] = [];
    for (const [method, path] of old) {
      const r = await call(method, path, { token: tokens.A, ...(method === 'GET' ? {} : { body: {} }) });
      heard.push(`${method} ${path} ${r.status}`);
    }
    /* RED WHEN: any route still answers under a path that names no company. */
    expect(heard).toEqual(old.map(([method, path]) => `${method} ${path} 404`));
    /* RED WHEN: a path probed here is one the search below cannot see. */
    expect(old.filter(([, path]) => !NO_COMPANY.test(path))).toEqual([]);
  });

  it('no source file of the service, the page, the wallet or the packages names such a path', () => {
    const ROOT = fileURLToPath(new URL('../../', import.meta.url));
    const inEach = (d: string) => readdirSync(ROOT + d).flatMap((n) => [`${d}/${n}/src`, `${d}/${n}/scripts`]);
    const roots = ['src', 'scripts', ...inEach('apps'), ...inEach('packages')].filter((dir) => existsSync(ROOT + dir));
    const named = roots
      .flatMap((dir) => filesUnder(ROOT, dir, (p) => isShippingCode(p) || p.endsWith('.mjs')))
      .filter((file) => NO_COMPANY.test(readFileSync(ROOT + file, 'utf8')));
    /* RED WHEN: a source file names a path that leaves its company out again. */
    expect(named).toEqual([]);
  });
});
