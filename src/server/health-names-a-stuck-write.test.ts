/**
 * The health check says when the product waits on a write that has not settled, and stops answering ok once it is
 * overdue: driven over real HTTP with a chain ledger whose write the test holds open.
 */
import type { Server } from 'node:http';

import { aLedgerUnderneath } from 'vaults-core/testing/a-ledger-underneath-answering-only-what-a-test-hands-it.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';
import { finishedUntil, inAnHour } from '../wiring/a-finished-transaction.test-support.js';
import type { WriteCapability } from '../wiring/write-capability.js';

/* Set BEFORE the import, as every server test does: the module wires itself up at import time. */
useOnlyTheseSettings({
  DATABASE_URL: (await aDatabaseForTheWholeFile()).url,
  SERVE: '0',
  APP_ORIGIN: 'https://payroll.example'
});

const { SimulatedCommitments } = await import('vaults-core/core/ledger.js');
const { ChainLedger } = await import('../wiring/chain.js');
const { A_DEPLOYMENT } = await import('./company-vaults.test-support.js');
const { handInWiring } = await import('../wiring/handed-in.js');

const OVERDUE_MS = 150;
let letItSettle!: () => void;
const held = new Promise<void>((r) => {
  letItSettle = r;
});

const capability: WriteCapability = {
  sponsor: {
    oneAtATime: true,
    addFeeToHandBack: async (tx) => {
      await held;
      return { finalised: tx };
    }
  }
};
const ledger = new ChainLedger(aLedgerUnderneath({ wiring: 'chain' }), A_DEPLOYMENT, capability, {
  now: () => Date.now(),
  overdueAfterMs: OVERDUE_MS
});

handInWiring({
  name: 'chain',
  commitments: SimulatedCommitments,
  createLedger: () => ledger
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
    const started = ledger.feeAddedTo('acc_the_company_nobody_may_learn', 'a call', finishedUntil(inAnHour()));
    /* Settled in afterAll; what it answers is not this case's. */
    started.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 10));
    const { body } = await health();
    expect(bodyField(bodyField(body, 'writing'), 'what')).toBe('a call');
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
