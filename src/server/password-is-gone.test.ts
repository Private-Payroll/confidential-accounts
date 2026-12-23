/**
 * The password stays gone: the routes that took one answer 404 by name, no sign-in row carries what a password left,
 * and a wallet signs in, and the sign-in works.
 */
import type { Server } from 'node:http';

import { HEX64 } from 'vaults-core/core/crypto.js';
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

let slot = 90;

/* ======================================================================== */

describe('§1 — NO ROUTE ACCEPTS A PASSWORD, NAMED ONE BY ONE', () => {
  it('THE TWO ROUTES THAT TOOK ONE ANSWER 404 — they are deleted, not disabled', async () => {
    /* Each written out with the body a real client sent, so either fails here if it comes back under its own address. */
    const gone: [string, string, unknown][] = [
      [
        'POST',
        '/api/auth/register',
        {
          email: 'ada@acme.co',
          name: 'Ada',
          authKey: 'aa'.repeat(32),
          keyBundle: { iv: '00', tag: '11', body: '22' }
        }
      ],
      ['POST', '/api/auth/login', { email: 'ada@acme.co', authKey: 'aa'.repeat(32) }]
    ];
    for (const [method, path, body] of gone) {
      const r = await call(method, path, { body });
      expect(r.status, `${method} ${path}`).toBe(404);
    }
  });

  it('AND THE THREE RECOVERY ROUTES THE PASSWORD LEFT BEHIND ARE STILL 404', async () => {
    /* Repeated from deleted-systems.test.ts for the last route, whose path names a password. */
    for (const path of ['/api/auth/recover/challenge', '/api/auth/recover', '/api/auth/recover/password']) {
      const r = await call('POST', path, { body: { email: 'ada@acme.co' } });
      expect(r.status, path).toBe(404);
    }
  });
});

describe('§2 — AND NOTHING A PASSWORD LEFT BEHIND IS ON A PERSON', () => {
  it('THE ROW A SIGN-IN LEAVES CARRIES NO HASH, NO SALT AND NO KEY MATERIAL', async () => {
    /* Asked of what the server hands out, since that is what a stolen response contains. */
    const { token } = await signInWithAWallet(call, { slot: ++slot, origin: ORIGIN, network: NETWORK });

    for (const path of ['/api/me', '/api/me/keys', '/api/me/sessions']) {
      const r = await call('GET', path, { token });
      expect(r.status, path).toBe(200);
      expect(JSON.stringify(r.body), path).not.toMatch(/authHash|authSalt|authKey|password|argon/i);
    }
  });

  it('AND THE KEY ROUTE HANDS BACK EXACTLY TWO THINGS', async () => {
    /* The exact key set, so a field creeping back in fails here. */
    const { token } = await signInWithAWallet(call, { slot: ++slot, origin: ORIGIN, network: NETWORK });
    const r = await call('GET', '/api/me/keys', { token });

    expect(r.status).toBe(200);
    const keys = typeof r.body === 'object' && r.body !== null ? Object.keys(r.body) : null;
    expect(keys?.sort()).toEqual(['keyBundle', 'version']);
  });
});

describe('§3 — AND WHAT NOW DOES THE JOB THE PASSWORD DID', () => {
  it('A WALLET SIGNS IN AND ITS SIGN-IN WORKS — what replaced the password', async () => {
    /* What still needs a password's one job: somebody signs in with a wallet and the sign-in works. */
    const who = await signInWithAWallet(call, { slot: ++slot, origin: ORIGIN, network: NETWORK });
    expect(who.token).toMatch(HEX64);

    const me = await call('GET', '/api/me', { token: who.token });
    expect(me.status).toBe(200);
    expect(bodyField(bodyField(me.body, 'user'), 'id')).toBe(who.userId);
    /* And they arrive with no email at all, which is `§10 step 1` working
     * rather than a gap: nothing asked them for one. */
    expect(bodyField(bodyField(me.body, 'user'), 'email')).toBeNull();
  });
});
