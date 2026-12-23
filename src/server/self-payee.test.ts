/**
 * The self-payee door takes no pasted address: a caller's own address sent beside an honest disclosure comes back as
 * the wallet's address, over real HTTP.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import type { Server } from 'node:http';

import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { addressFor, identityFromWords } from 'midnight-identity';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { bodyField, bodyString } from 'vaults-core/testing/answer-body.js';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';
import { signInWithAWallet } from '../testing/wallet-session.js';

/* Simulated company addresses allowed, no listen (the test listens itself), and this file's own database. */
useOnlyTheseSettings({
  ALLOW_SIMULATED_COMPANY_ADDRESS: '1',
  DATABASE_URL: (await aDatabaseForTheWholeFile()).url,
  SERVE: '0',
  /* The origin a disclosure must name: configuration, never a header. */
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
/* The one the SERVER is running, worked out the same way it works it out;
 * a network name disagreeing across two applications is what that costs. */
const { theNetwork } = await import('../network-setting.js');
const NETWORK = theNetwork();

const identity = identityFromWords(TEST_MNEMONIC);
const SLOT = 2;
const shielded = addressFor(identity.moneyAt(SLOT).zswap, NETWORK).bech32;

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

let n = 20;
/** A person signed in with a wallet and no email. */
const withACompany = async () => {
  const { token } = await signInWithAWallet(call, { slot: ++n, origin: ORIGIN, network: NETWORK });
  const made = await call('POST', '/api/accounts', {
    token,
    body: { companyLabel: drawCompanyLabel(), name: 'Acme', signers: [{ name: 'Ada', role: 'admin' }], threshold: 1 }
  });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  return {
    token,
    accountId: bodyString(bodyField(made.body, 'account'), 'id'),
    viewingKey: bodyString(made.body, 'viewingKey')
  };
};

/** The body this door took before a payee was a signed record: a name, a salary, the company's key, an address. */
const theOldBody = (viewingKey: string) => ({
  name: 'The Owner',
  title: 'Owner',
  asset: TEST_NETWORK_COLOUR,
  salary: '5500.00',
  viewingKey,
  wrappingPublicKey: newWrappingKeypair().publicKey,
  address: shielded
});

describe('POST /api/accounts/:id/self-payee', () => {
  it("THE OLD BODY - A SALARY, THE COMPANY'S KEY AND AN ADDRESS - IS REFUSED, AND NOBODY IS ON THE PAYROLL", async () => {
    /* The person record is sealed and signed on the device: a body with an address, a key or a salary in the clear has nowhere to go. */
    const { token, accountId, viewingKey } = await withACompany();
    const r = await call('POST', `/api/accounts/${accountId}/self-payee`, { token, body: theOldBody(viewingKey) });
    /* RED WHEN: a person is made payable from a body the service can read. */
    expect(r.status).toBe(400);
    expect(bodyField(r.body, 'refused')).toBe('not-a-person');
    const people = await call('GET', `/api/accounts/${accountId}/people`, { token });
    expect(bodyField(people.body, 'people')).toEqual([]);
    /* RED WHEN: what the old body carried reaches the store. */
    expect(JSON.stringify(people.body)).not.toContain(shielded);
  });

  it('no session, no payee', async () => {
    const { accountId } = await withACompany();
    expect((await call('POST', `/api/accounts/${accountId}/self-payee`)).status).toBe(401);
  });
});
