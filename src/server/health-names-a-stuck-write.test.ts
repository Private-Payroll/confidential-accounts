/**
 * The health check says when the product waits on a write that has not settled, and stops answering ok once it is
 * overdue: driven over real HTTP with a chain ledger whose write the test holds open.
 */
import type { Server } from 'node:http';

import { NETWORK } from 'midnight-identity/network';
import { aLedgerUnderneath } from 'vaults-core/testing/a-ledger-underneath-answering-only-what-a-test-hands-it.js';
import { theCompiledAccount } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';
import type { WriteCapability } from '../wiring/write-capability.js';

const COMPILED = await theCompiledAccount();

/* Set BEFORE the import, as every server test does: the module wires itself up at import time. */
useOnlyTheseSettings({
  DATABASE_URL: (await aDatabaseForTheWholeFile()).url,
  SERVE: '0',
  APP_ORIGIN: 'https://payroll.example'
});

const { SimulatedProofSystem, SimulatedCommitments } = await import('vaults-core/core/ledger.js');
const { ChainLedger } = await import('../wiring/chain.js');
const { handInWiring } = await import('../wiring/handed-in.js');

const OVERDUE_MS = 150;
let letItSettle!: () => void;
const held = new Promise<void>((r) => {
  letItSettle = r;
});

const inner = aLedgerUnderneath({
  wiring: 'chain',
  open: async () => {
    await held;
    return { ref: 'tx', at: '' };
  }
});
const capability: WriteCapability = {
  maintenanceAuthority: { kind: 'unmaintainable' },
  compiled: COMPILED,
  customer: {
    coinPublicKey: () => 'x',
    encryptionPublicKey: () => 'x',
    balanceOwnLegs: async (t) => t,
    release: async () => undefined
  },
  sponsor: {
    addFeeAndFinalise: async (t) => t,
    submit: async () => ({ ref: 'tx', at: '' }),
    release: async () => undefined,
    payingFor: () => undefined,
    capacity: async () => ({ dust: 0n, night: 0n })
  },
  storagePassword: async () => 'not-a-secret: a test literal'
};
const ledger = new ChainLedger(
  inner,
  {
    network: NETWORK,
    contractAddress: 'bcb61fef',
    indexerUrl: 'https://indexer.example/api/v4/graphql',
    indexerWsUrl: 'wss://indexer.example/ws',
    nodeUrl: 'https://rpc.example',
    proverUrl: 'http://prover.invalid:1',
    sealedStateRoot: '/nowhere/.midnight/sealed',
    privateStateId: `confidential-accounts-${NETWORK}`,
    zkConfigPath: '/nowhere/contracts/managed',
    vaultZkConfigPath: '/nowhere/contracts/managed-vault'
  },
  capability,
  { now: () => Date.now(), overdueAfterMs: OVERDUE_MS }
);

handInWiring({
  name: 'chain',
  commitments: SimulatedCommitments,
  createLedger: () => ledger,
  createProofSystem: () => new SimulatedProofSystem()
});

const { app } = await importTheServer();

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
  letItSettle();
  await new Promise<void>((r) => server.close(() => r()));
});

const health = async () => {
  const r = await fetch(`${base}/api/health`);
  const body: unknown = await r.json();
  return { status: r.status, body };
};

describe('health while a write is running', () => {
  /*
   * RED WHEN: the route answers `writing` as something other than `null` while
   * nothing is running, or stops answering `ok` for an idle product.
   */
  it('an idle product is ok and names no write', async () => {
    const { status, body } = await health();
    expect(status).toBe(200);
    expect(bodyField(body, 'ok')).toBe(true);
    expect(body).toHaveProperty('writing', null);
  });

  /*
   * RED WHEN: the route stops asking the ledger what it is waiting on, names
   * the company, or calls a running write that is not yet overdue unhealthy.
   */
  it('names the running write and how long, and stays ok until it is overdue', async () => {
    const started = ledger.open('acc_the_company_nobody_may_learn', {
      signerLeaves: ['4e'.repeat(32)],
      threshold: 1,
      assetBlinding: '00'.repeat(32),
      sealedState: { keyEpoch: 0, sealed: { iv: '00'.repeat(12), tag: '00'.repeat(16), body: '' } }
    });
    /* Settled in afterAll; what it answers is not this case's. */
    started.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 10));
    const { body } = await health();
    expect(bodyField(bodyField(body, 'writing'), 'what')).toBe('opening an account');
    expect(typeof bodyField(bodyField(body, 'writing'), 'since')).toBe('string');
    expect(bodyField(bodyField(body, 'writing'), 'overdue')).toBe(false);
    expect(bodyField(body, 'ok')).toBe(true);
    expect(JSON.stringify(body), 'health named the company').not.toMatch(/acc_/);
  });

  /* RED WHEN: an overdue write leaves the route answering `ok`. */
  it('is not ok once the write is overdue, and says so', async () => {
    await new Promise((r) => setTimeout(r, OVERDUE_MS + 30));
    const { status, body } = await health();
    expect(status).toBe(200);
    expect(bodyField(bodyField(body, 'writing'), 'overdue')).toBe(true);
    expect(bodyField(bodyField(body, 'writing'), 'seconds')).toBeGreaterThanOrEqual(0);
    expect(bodyField(body, 'ok')).toBe(false);
  });
});
