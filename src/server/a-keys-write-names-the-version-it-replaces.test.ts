/*
 * A write of a person's saved keys names the version it replaces once there is one: the service cannot read the
 * sealed copy, so the version alone stops a writer that never saw the last write.
 */
import type { Server } from 'node:http';

import { bodyField } from 'vaults-core/testing/answer-body.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';
import { signInWithAWallet } from '../testing/wallet-session.js';

useOnlyTheseSettings({
  ALLOW_SIMULATED_COMPANY_ADDRESS: '1',
  DATABASE_URL: (await aDatabaseForTheWholeFile()).url,
  SERVE: '0',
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

let slot = 140;
const SEALED = (b: string) => ({ iv: '00'.repeat(12), tag: '', body: b.repeat(32) });

describe('a write of saved keys names the version it replaces', () => {
  it('the first write needs no version; every write after it must name the one it replaces', async () => {
    const { token } = await signInWithAWallet(call, { slot: ++slot, origin: ORIGIN, network: NETWORK });
    const first = await call('PUT', '/api/me/keys', { token, body: { keyBundle: SEALED('aa') } });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(bodyField(first.body, 'version')).toBe(1);
    const blind = await call('PUT', '/api/me/keys', { token, body: { keyBundle: SEALED('bb') } });
    /* RED WHEN: a write that names no version replaces saved keys it never read, so an older copy is written over a newer one. */
    expect(blind.status).toBe(409);
    expect(bodyField(blind.body, 'code')).toBe('version-required');
    expect(bodyField(blind.body, 'currentVersion')).toBe(1);
    /* RED WHEN: the refusal does not say what resolves it. */
    expect(String(bodyField(blind.body, 'error'))).toMatch(/read your saved keys again/iu);
    expect(bodyField((await call('GET', '/api/me/keys', { token })).body, 'keyBundle')).toEqual(SEALED('aa'));
    const named = await call('PUT', '/api/me/keys', { token, body: { keyBundle: SEALED('cc'), ifVersion: 1 } });
    expect(named.status).toBe(200);
    expect(bodyField(named.body, 'version')).toBe(2);
    const stale = await call('PUT', '/api/me/keys', { token, body: { keyBundle: SEALED('dd'), ifVersion: 1 } });
    expect(stale.status).toBe(409);
    expect(bodyField(stale.body, 'currentVersion')).toBe(2);
  });

  it("each person's saved keys are read and written as that person's alone", async () => {
    /* RED WHEN: saved keys are read or written for anyone but the person the sign-in admitted. */
    const ada = await signInWithAWallet(call, { slot: ++slot, origin: ORIGIN, network: NETWORK });
    const raj = await signInWithAWallet(call, { slot: ++slot, origin: ORIGIN, network: NETWORK });
    expect((await call('PUT', '/api/me/keys', { token: ada.token, body: { keyBundle: SEALED('a1') } })).status).toBe(
      200
    );
    expect((await call('PUT', '/api/me/keys', { token: raj.token, body: { keyBundle: SEALED('b2') } })).status).toBe(
      200
    );
    expect(bodyField((await call('GET', '/api/me/keys', { token: ada.token })).body, 'keyBundle')).toEqual(
      SEALED('a1')
    );
    expect(bodyField((await call('GET', '/api/me/keys', { token: raj.token })).body, 'keyBundle')).toEqual(
      SEALED('b2')
    );
  });
});
