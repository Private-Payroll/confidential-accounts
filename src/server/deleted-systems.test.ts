/**
 * Deleted systems stay gone: their routes answer 404 over real HTTP, and removing a device still revokes its session.
 */
import type { Server } from 'node:http';

import { bodyList, bodyString } from 'vaults-core/testing/answer-body.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';
import { signInWithAWallet } from '../testing/wallet-session.js';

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

let n = 30;
/** A person signed in with a wallet. */
const signedIn = async () => {
  const { token } = await signInWithAWallet(call, { slot: ++n, origin: ORIGIN, network: NETWORK });
  return token;
};

/* ======================================================================== */

describe('§1 — THE ACCOUNT RECOVERY FLOW IS GONE', () => {
  it('THE THREE RECOVERY ROUTES ANSWER 404 — they are deleted, not disabled', async () => {
    for (const path of ['/api/auth/recover/challenge', '/api/auth/recover', '/api/auth/recover/password']) {
      const r = await call('POST', path, { body: { email: 'ada@acme.co' } });
      expect(r.status, path).toBe(404);
    }
  });
});

describe('§2 — THE DEVICE-ENVELOPE SYSTEM IS GONE', () => {
  it('EVERY DEVICE ROUTE ANSWERS 404, INCLUDING THE UPGRADE THAT BUILT THE ENVELOPE', async () => {
    const token = await signedIn();
    const gone: [string, string][] = [
      ['GET', '/api/me/devices'],
      ['POST', '/api/me/devices'],
      ['POST', '/api/me/devices/dev_1/approve'],
      ['POST', '/api/me/devices/dev_1/rename'],
      ['POST', '/api/me/devices/dev_1/remove'],
      ['POST', '/api/me/keys/upgrade']
    ];
    for (const [method, path] of gone) {
      /* No body on a GET — `fetch` refuses one, and a refusal thrown inside
       * the helper would look exactly like the route being gone. */
      const r = await call(method, path, method === 'GET' ? { token } : { token, body: {} });
      expect(r.status, `${method} ${path}`).toBe(404);
    }
  });

  it('AND THE KEY ROUTE HANDS BACK NO BUNDLE KEY — there is no second half now', async () => {
    /* The exact key set, so a field creeping back in fails here. */
    const token = await signedIn();
    const r = await call('GET', '/api/me/keys', { token });

    expect(r.status).toBe(200);
    const keys = typeof r.body === 'object' && r.body !== null ? Object.keys(r.body) : null;
    expect(keys?.sort()).toEqual(['keyBundle', 'version']);
  });
});

describe('§2b — THE SERVICE NO LONGER DRAWS A RUN ITSELF', () => {
  it('THE AD HOC DRAW, WHICH MADE A PAYSLIP KEY ON THE SERVER AND HANDED ITS SECRET BACK, ANSWERS 404', async () => {
    /* A run is drawn, sealed and signed on a signer's device and only kept here (`run-routes.ts`); nothing here mints a key. */
    const token = await signedIn();
    const r = await call('POST', '/api/accounts/acc_any/payroll', {
      token,
      body: { period: '2026-07', viewingKey: 'ab'.repeat(32), employees: [] }
    });
    expect(r.status).toBe(404);
  });
});

describe('§3 — AND WHAT NOW DOES THE JOB THE ENVELOPE DID', () => {
  it('REMOVING A DEVICE IS REVOKING ITS SESSION, AND THAT STILL WORKS', async () => {
    /* With no device holding a copy of any key, revoking its sign-in is what removing a device takes away. */
    const token = await signedIn();

    const mine = await call('GET', '/api/me/sessions', { token });
    expect(mine.status).toBe(200);
    const id = bodyString(bodyList(mine.body, 'sessions')[0], 'id');

    const revoked = await call('POST', `/api/me/sessions/${id}/revoke`, { token });
    expect(revoked.status).toBe(200);

    /* And the token really is dead, which is the whole claim. */
    const after = await call('GET', '/api/me/sessions', { token });
    expect(after.status).toBe(401);
  });
});
