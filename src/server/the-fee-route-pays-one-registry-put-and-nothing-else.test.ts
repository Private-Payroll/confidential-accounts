import type { Server } from 'node:http';

import express from 'express';
import REGISTRY_INFO from 'vaults-contracts/registry/contract-info.json' with { type: 'json' };
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import {
  aPersonsCoinSpent,
  aPublicCoinSpent,
  type Call,
  callsIn,
  noIntent,
  type Unproven
} from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { REGISTRY_PUT } from 'vaults-core/wiring/registry-call-checks.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PostgresStore } from '../db/postgres-store.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { type CompanyVaultDeps, companyVaultRoutes } from './company-vaults.js';
import { companyCheck } from './readers-route.js';

/**
 * **THE FEE ROUTE PAYS FOR ONE CALL TO A REGISTRY'S `put` AS IT PAYS FOR A CALL TO THE COMPANY'S OWN ACCOUNT**: only
 * to a registry its network lists, only that one call, moving nothing, and the call handed back with its fee alone.
 */
const hex = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const REGISTRY = hex(0x5e);
const ACCOUNT = hex(0xc0);
const CALL = Buffer.from([0xee]).toString('base64');

let server: Server;
let base: string;
let shape: Unproven;
let paid: string[];
let registries: readonly string[] | undefined;
let seats: number;
let clock: Date;
let store: PostgresStore;

const put = (address = REGISTRY, circuit = REGISTRY_PUT): Call => [address, circuit];

beforeEach(async () => {
  const { sql } = await freshDatabase();
  store = await PostgresStore.open(sql);
  seats = 1;
  clock = new Date('2026-11-25T10:00:00Z');
  await aCompanyMade(store, aSealedAccount('acc_1', ['ada']));
  shape = noIntent();
  paid = [];
  registries = [REGISTRY];
  const app = express();
  const deps: CompanyVaultDeps = {
    signedIn: signedInByTheTestHeader(() => sql),
    member: companyCheck,
    store,
    company: async () => ({
      address: ACCOUNT,
      threshold: 1,
      seats,
      vaultThresholds: [],
      retiredVaults: [],
      openProposals: []
    }),
    now: () => clock,
    ledger: {
      feeAddedTo: async (_a, what) => {
        paid.push(what);
        return { tx: new Uint8Array([7]), submitBy: clock.getTime() + 60_000 };
      }
    },
    chain: {
      contractState: async () => null,
      startingLedgerOf: () => {
        throw new Error('no vault is read here');
      },
      landed: async () => false
    },
    verifierKeys: async () => new Map(),
    account: { circuits: [], verifierKeys: async () => new Map() },
    readers: { proven: async () => shape, finished: async () => shape },
    get registries() {
      return registries;
    }
  };
  app.use(companyVaultRoutes(deps));
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${portOf(server)}`;
});
afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

const fee = async () => {
  const r = await fetch(`${base}/api/accounts/acc_1/fee`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-person': 'ada' },
    body: JSON.stringify({ tx: CALL, kind: 'registry-put' })
  });
  const answered: unknown = await r.json().catch(() => ({}));
  return { status: r.status, body: answered };
};

describe('THE FEE ROUTE AND A REGISTRY WRITE', () => {
  it("the circuit it pays for is the registry's one proving circuit, as compiled", () => {
    /* RED WHEN: the route's name for the registry's write drifts from the compiled contract. */
    expect(REGISTRY_INFO.circuits.filter((c) => c.proof).map((c) => c.name)).toEqual([REGISTRY_PUT]);
  });

  it('one put to a registry the network lists gets only its fee, handed back unsent', async () => {
    /* RED WHEN: the route refuses the registry's write, or pays for it as anything but a call moving nothing. */
    shape = callsIn([put()]);
    expect(await fee()).toMatchObject({
      status: 200,
      body: { tx: Buffer.from([7]).toString('base64'), submitBy: clock.getTime() + 60_000 }
    });
    expect(paid).toEqual(['a transaction whose fee alone is paid here']);
  });

  it('a put to an address the network does not list as a registry is refused before any fee', async () => {
    /* RED WHEN: any contract named as a registry is paid for. */
    shape = callsIn([put(hex(0x77))]);
    expect(await fee()).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    /* RED WHEN: the company's own account passes as a registry. */
    shape = callsIn([put(ACCOUNT)]);
    expect(await fee()).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    /* RED WHEN: a network with no registries pays for one. */
    registries = undefined;
    shape = callsIn([put()]);
    expect(await fee()).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    expect(paid).toEqual([]);
  });

  it('another circuit of the registry is refused before any fee', async () => {
    /* RED WHEN: a call to another circuit is paid for as a put. */
    shape = callsIn([put(REGISTRY, 'other')]);
    expect(await fee()).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    expect(paid).toEqual([]);
  });

  it('a second call in the transaction, to the registry or to another contract, is refused before any fee', async () => {
    /* RED WHEN: a put carrying a second put is paid for. */
    shape = callsIn([put(), put()]);
    expect(await fee()).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    /* RED WHEN: a put carrying a call to the company's account is paid for. */
    shape = callsIn([put(), put(ACCOUNT, 'approve')]);
    expect(await fee()).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    expect(paid).toEqual([]);
  });

  it('a put that moves any coin or DUST is refused before any fee', async () => {
    /* RED WHEN: a put that also pays out public money is paid for. */
    shape = callsIn([put()], { guaranteedUnshieldedOffer: aPublicCoinSpent() });
    expect(await fee()).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    /* RED WHEN: a put that spends a shielded coin is paid for. */
    shape = callsIn([put()], { guaranteedOffer: aPersonsCoinSpent(1n) });
    expect(await fee()).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    /* RED WHEN: a put that already registers DUST, so pays a fee of its own, is paid for. */
    shape = callsIn([put()], { dustRegistered: true });
    expect(await fee()).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    expect(paid).toEqual([]);
  });
});

describe('OUR SPONSORSHIP PAYS FOR A BOUNDED NUMBER OF REGISTRY WRITES', () => {
  it('twice the seats the chain holds, each day, and a payment refusal past it', async () => {
    shape = callsIn([put()]);
    seats = 2;
    for (let i = 0; i < 4; i += 1) {
      const ok = await fee();
      expect(ok.status, String(i)).toBe(200);
      clock = new Date(clock.getTime() + 61_000);
    }
    const over = await fee();
    /* RED WHEN: our sponsorship pays for more registry writes in a day than the company's seats need. */
    expect(over).toMatchObject({ status: 429, body: { nothingWasSent: true } });
    /* RED WHEN: a write refused for the day holds its person's one open fee. */
    expect((await fee()).status).toBe(429);
    clock = new Date('2026-11-26T00:00:01Z');
    /* RED WHEN: the bound does not start again the next day. */
    expect((await fee()).status).toBe(200);
  });
});
