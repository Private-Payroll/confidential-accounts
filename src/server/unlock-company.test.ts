/**
 * The company comes from the sign-in, never from the request: a caller sends a valid company address of its own
 * choosing and is answered with its own company, over real HTTP.
 */
import type { Server } from 'node:http';

import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { CREATION_STEPS } from 'vaults-core/midnight/deferral.js';
import { bodyField, bodyString } from 'vaults-core/testing/answer-body.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';
import { signInWithAWallet } from '../testing/wallet-session.js';

/* Every company here is opened by a simulation that mints its own address, which only this setting allows. */
useOnlyTheseSettings({
  ALLOW_SIMULATED_COMPANY_ADDRESS: '1',
  DATABASE_URL: (await aDatabaseForTheWholeFile()).url,
  SERVE: '0',
  /* Signing in is done with a wallet, and a wallet signature names the
   * origin it was minted for — so this suite has to declare one. */
  APP_ORIGIN: 'https://payroll.example'
});

const ORIGIN = 'https://payroll.example';
/** The routes run over a simulated ledger handed in before the entry point is imported: these cases are no evidence about a chain. */
const { SimulatedLedger, SimulatedProofSystem, SimulatedCommitments } = await import('vaults-core/core/ledger.js');
const { handInWiring } = await import('../wiring/handed-in.js');
handInWiring({
  name: 'simulated',
  commitments: SimulatedCommitments,
  createLedger: () => new SimulatedLedger(SimulatedCommitments),
  createProofSystem: () => new SimulatedProofSystem()
});

const { app } = await importTheServer();
const { theNetwork } = await import('../network-setting.js');
const NETWORK = theNetwork();

let server: Server;
let base: string;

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
});

type Res = { status: number; body: unknown };

const call = async (method: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<Res> => {
  const r = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {})
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

let n = 10;
/** A person with a company of their own, signed in on the next wallet slot. */
const withACompany = async () => {
  const { token } = await signInWithAWallet(call, { slot: ++n, origin: ORIGIN, network: NETWORK });
  const label = drawCompanyLabel();
  const made = await call('POST', '/api/accounts', {
    token,
    body: { companyLabel: label, name: 'Acme', signers: [{ name: 'Ada', role: 'admin' }], threshold: 1 }
  });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  return {
    token,
    accountId: bodyString(bodyField(made.body, 'account'), 'id'),
    label,
    account: String(bodyField(bodyField(made.body, 'account'), 'contractAddress')).toLowerCase()
  };
};

/** A complete, well-formed address that belongs to somebody else. */
const NOT_THEIRS = 'f0'.repeat(32);

describe('POST /api/accounts/:id/unlock', () => {
  it("answers with the company's label, and the account on the chain that carries it", async () => {
    const { token, accountId, label, account } = await withACompany();
    const r = await call('POST', `/api/accounts/${accountId}/unlock`, { token });

    expect(r.status, JSON.stringify(r.body)).toBe(200);
    /* RED WHEN the account's address, or any label but the one the wallet drew, is answered as the company. */
    expect(bodyField(r.body, 'company')).toBe(label);
    /* RED WHEN the account answered is not the one the company was created with. */
    expect(bodyField(r.body, 'account')).toBe(account);
    /* Nothing else comes back. Not a key, not a member list, not an id. */
    expect(typeof r.body === 'object' && r.body !== null ? Object.keys(r.body) : null).toEqual(['company', 'account']);
  });

  it('A CALLER THAT NAMES ITS OWN COMPANY IS NOT SERVED — the sign-in decides', async () => {
    const { token, accountId } = await withACompany();
    const honest = await call('POST', `/api/accounts/${accountId}/unlock`, { token });

    /* A body carrying a valid company address: believed, it would send the page to a wallet for another company's key. */
    for (const body of [
      { company: NOT_THEIRS },
      { contractAddress: NOT_THEIRS },
      { company: NOT_THEIRS, accountId: 'acc_somebody_else' },
      /* And in the shape a company is named in now: another label, and another account. */
      { company: drawCompanyLabel(), account: NOT_THEIRS },
      { companyLabel: drawCompanyLabel(), account: NOT_THEIRS }
    ]) {
      const r = await call('POST', `/api/accounts/${accountId}/unlock`, { token, body });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(bodyField(r.body, 'company')).toBe(bodyField(honest.body, 'company'));
      expect(bodyField(r.body, 'company')).not.toBe(NOT_THEIRS);
      expect(bodyField(r.body, 'account')).toBe(bodyField(honest.body, 'account'));
    }
  });

  it('and it is not served from a query string either', async () => {
    const { token, accountId } = await withACompany();
    const honest = await call('POST', `/api/accounts/${accountId}/unlock`, { token });
    const r = await call('POST', `/api/accounts/${accountId}/unlock?company=${NOT_THEIRS}`, { token });

    expect(r.status).toBe(200);
    expect(bodyField(r.body, 'company')).toBe(bodyField(honest.body, 'company'));
  });

  it("SOMEBODY ELSE'S COMPANY IS 404, AND THE ANSWER SAYS NOTHING ABOUT IT", async () => {
    const mine = await withACompany();
    const theirs = await withACompany();

    const r = await call('POST', `/api/accounts/${theirs.accountId}/unlock`, { token: mine.token });
    expect(r.status).toBe(404);
    /* The same 404 a missing account gets. Anything else enumerates ids. */
    expect((await call('POST', '/api/accounts/acc_nope/unlock', { token: mine.token })).status).toBe(404);
    expect(JSON.stringify(r.body)).not.toMatch(/[0-9a-f]{64}/);
  });

  it('each member is answered with their own company, and as their own sign-in', async () => {
    /* RED WHEN a company or a person is read from anything but the scope the request's own checks made. */
    for (const c of [await withACompany(), await withACompany()]) {
      const unlocked = await call('POST', `/api/accounts/${c.accountId}/unlock`, { token: c.token });
      expect(bodyField(unlocked.body, 'company')).toBe(c.label);
      expect(bodyField((await call('GET', `/api/accounts/${c.accountId}`, { token: c.token })).body, 'id')).toBe(
        c.accountId
      );
      expect(bodyField((await call('GET', '/api/me', { token: c.token })).body, 'accounts')).toMatchObject([
        { id: c.accountId }
      ]);
    }
  });

  it('no session, no company', async () => {
    const { accountId } = await withACompany();
    expect((await call('POST', `/api/accounts/${accountId}/unlock`)).status).toBe(401);
  });
});

describe("POST /api/accounts takes the label the founding signer's wallet drew, once", () => {
  const create = async (token: string, companyLabel: unknown) =>
    call('POST', '/api/accounts', {
      token,
      body: { companyLabel, name: 'Acme', signers: [{ name: 'Ada', role: 'admin' }], threshold: 1 }
    });

  it('REFUSES A CREATION WITH NO LABEL, OR WITH ANYTHING ELSE WHERE THE LABEL BELONGS, AND CREATES NOTHING', async () => {
    const { token } = await signInWithAWallet(call, { slot: ++n, origin: ORIGIN, network: NETWORK });
    /* RED WHEN the service makes up a label, or takes an address or another spelling for one. */
    expect((await create(token, undefined)).status).toBe(400);
    for (const notOne of ['ab'.repeat(32), drawCompanyLabel().toUpperCase(), 'co_' + '00'.repeat(32)]) {
      const r = await create(token, notOne);
      expect(r.status, notOne).toBe(400);
      expect(bodyField(r.body, 'code')).toBe('not-a-company-label');
    }
    expect((await call('GET', '/api/accounts', { token })).body).toEqual([]);
  });

  it("KEEPS THE FOUNDING KEY GIVEN AS WHAT THE COMPANY'S ACCOUNT IS READ AGAINST", async () => {
    const { token } = await signInWithAWallet(call, { slot: ++n, origin: ORIGIN, network: NETWORK });
    const made = await call('POST', '/api/accounts', {
      token,
      body: {
        companyLabel: drawCompanyLabel(),
        name: 'Acme',
        signers: [{ name: 'Ada', role: 'admin' }],
        threshold: 1,
        foundingKey: { tag: 'schnorr', value: 'ab'.repeat(32) },
        start: { payKeyCommitment: 'c2'.repeat(32) }
      }
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const id = bodyString(bodyField(made.body, 'account'), 'id');
    const sent = await call('POST', `/api/accounts/${id}/creation`, {
      token,
      body: { deploy: 'AA==', inserts: CREATION_STEPS.slice(1).map(() => 'AA==') }
    });
    /* RED WHEN: the founding key is not kept for the company, so its account has nothing to be read against. */
    expect([sent.status, bodyField(sent.body, 'error')]).toEqual([422, expect.any(String)]);
  });

  it('REFUSES A LABEL ANOTHER COMPANY ALREADY HAS, BY NAME', async () => {
    const first = await withACompany();
    const { token } = await signInWithAWallet(call, { slot: ++n, origin: ORIGIN, network: NETWORK });
    const r = await create(token, first.label);
    /* RED WHEN the refusal is not caught: the answer is then a 500 with no code. */
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(bodyField(r.body, 'code')).toBe('company-label-taken');
    expect((await call('GET', '/api/accounts', { token })).body).toEqual([]);
  });
});
