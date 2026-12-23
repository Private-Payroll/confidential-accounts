/**
 * The HTTP layer over a real listening server: what a response body carries and the status of every refusal, which
 * neither the types nor a mock request object can show.
 */
import type { Server } from 'node:http';

import { HEX64 } from 'vaults-core/core/crypto.js';
import { bodyField, bodyList, bodyString } from 'vaults-core/testing/answer-body.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { PostgresStore } from '../db/postgres-store.js';
import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';
import { signInWithAWallet } from '../testing/wallet-session.js';

/* This file's own database, set before the import: the server wires itself up when it is imported. */
useOnlyTheseSettings({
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

type Res = { status: number; headers: Headers; body: unknown };

const call = async (method: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<Res> => {
  const r = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {})
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) };
};

/** A distinct wallet slot per person; the sign-in limiter's address ceiling is far above what this file signs in. */
let slot = 40;
const signedIn = async () => {
  const who = await signInWithAWallet(call, { slot: ++slot, origin: ORIGIN, network: NETWORK });
  return { token: who.token, user: { id: who.userId! }, address: who.address };
};

/** Another session for the SAME person — what two devices look like. */
const againAs = async (theirSlot: number) =>
  (await signInWithAWallet(call, { slot: theirSlot, origin: ORIGIN, network: NETWORK })).token;

describe('the HTTP layer', () => {
  it('a wallet sign-in returns a working session', async () => {
    const { token, user } = await signedIn();
    expect(token).toMatch(HEX64);

    const me = await call('GET', '/api/me', { token });
    expect(me.status).toBe(200);
    expect(bodyField(bodyField(me.body, 'user'), 'id')).toBe(user.id);
  });

  it('THE ONE THE 401 STORY DEPENDS ON: no token, a wrong one, and a dead one all get 401', async () => {
    const { token } = await signedIn();
    expect((await call('GET', '/api/me')).status).toBe(401);
    expect((await call('GET', '/api/me', { token: 'garbage' })).status).toBe(401);
    expect((await call('GET', '/api/me', { token: 'ab'.repeat(32) })).status).toBe(401);

    await call('POST', '/api/auth/logout', { token });
    expect((await call('GET', '/api/me', { token })).status).toBe(401);
  });

  it('over HTTP: logging out ends the sign-in for real', async () => {
    const { token } = await signedIn();
    expect((await call('GET', '/api/me', { token })).status).toBe(200);

    const out = await call('POST', '/api/auth/logout', { token });
    expect(out.status).toBe(200);

    // The client dropping the token is not what makes this true. Sending the
    // same token again is.
    expect((await call('GET', '/api/me', { token })).status).toBe(401);
  });

  /* Sign-in limits over HTTP are held in invitations.test.ts and wallet-sign-in.test.ts. */

  it('lists sessions without a token in the body, and ends one by id', async () => {
    /* Two sessions for ONE person: the same subwallet signing in twice, which
     * `wallet-sign-in.test.ts` pins as one person and not two. */
    const mine = ++slot;
    const here = await againAs(mine);
    const other = await againAs(mine);

    const list = await call('GET', '/api/me/sessions', { token: here });
    expect(list.status).toBe(200);
    expect(bodyField(bodyField(list.body, 'sessions'), 'length')).toBeGreaterThanOrEqual(2);
    // A list of sign-ins that contained tokens would be a way to steal every
    // session by reading one response.
    expect(JSON.stringify(list.body)).not.toContain(here);
    expect(JSON.stringify(list.body)).not.toContain(other);

    const target = bodyList(list.body, 'sessions').find((s) => !bodyField(s, 'current'));
    expect(target).toBeTruthy();
    expect((await call('POST', `/api/me/sessions/${bodyString(target, 'id')}/revoke`, { token: here })).status).toBe(
      200
    );
    expect((await call('GET', '/api/me', { token: here })).status).toBe(200);
  });

  it('each sign-in route reads the sign-in once, through the check in front of it', async () => {
    const mine = ++slot;
    const here = await againAs(mine);
    const other = await againAs(mine);
    const id = bodyString(
      bodyList((await call('GET', '/api/me/sessions', { token: here })).body, 'sessions').find(
        (s) => !bodyField(s, 'current')
      ),
      'id'
    );
    const reads = vi.spyOn(PostgresStore.prototype, 'signedIn');
    const counted = async (method: string, path: string): Promise<[number, number]> => {
      reads.mockClear();
      return [(await call(method, path, { token: here })).status, reads.mock.calls.length];
    };
    // RED WHEN: a route signs the token in again after the sign-in check, reading the token and every membership twice.
    expect(await counted('GET', '/api/me/sessions')).toEqual([200, 1]);
    expect(await counted('POST', `/api/me/sessions/${id}/revoke`)).toEqual([200, 1]);
    expect(await counted('POST', '/api/me/sessions/others/revoke')).toEqual([200, 1]);
    reads.mockRestore();
    expect((await call('GET', '/api/me', { token: other })).status).toBe(401);
  });

  it("over HTTP: one user cannot end another user's sign-in by id", async () => {
    const victim = await signedIn();
    const attacker = await signedIn();

    const theirs = bodyList((await call('GET', '/api/me/sessions', { token: victim.token })).body, 'sessions')[0];

    const attempt = await call('POST', `/api/me/sessions/${bodyString(theirs, 'id')}/revoke`, {
      token: attacker.token
    });
    // 404, not 403: telling an attacker the id was real but not theirs is a
    // membership oracle, and every other ownership gate here answers the same.
    expect(attempt.status).toBe(404);
    expect((await call('GET', '/api/me', { token: victim.token })).status).toBe(200);

    /* The victim's user id supplied in the request: the only user id these routes use is the signed-in one. */
    for (const path of [`/api/me/sessions/${bodyString(theirs, 'id')}/revoke`, '/api/me/sessions/others/revoke']) {
      await call('POST', path, {
        token: attacker.token,
        body: { userId: victim.user.id, user_id: victim.user.id, id: victim.user.id }
      });
    }
    expect((await call('GET', '/api/me', { token: victim.token })).status).toBe(200);
  });

  it('signs out the other devices and keeps the one that asked', async () => {
    const mine = ++slot;
    const keep = await againAs(mine);
    const gone = await againAs(mine);

    const r = await call('POST', '/api/me/sessions/others/revoke', { token: keep });
    expect(r.status).toBe(200);
    expect(bodyField(r.body, 'ended')).toBeGreaterThanOrEqual(1);
    expect((await call('GET', '/api/me', { token: keep })).status).toBe(200);
    expect((await call('GET', '/api/me', { token: gone })).status).toBe(401);
  });

  it('NO AUTH RESPONSE CARRIES A KEY, AND NONE CARRIES WHAT A PASSWORD LEFT BEHIND', async () => {
    /* Nothing that opens anything, and nothing a password left behind, comes back from these three. */
    const { token } = await signedIn();

    const seen = [
      (await call('GET', '/api/me', { token })).body,
      (await call('GET', '/api/me/keys', { token })).body,
      (await call('GET', '/api/me/sessions', { token })).body
    ];
    for (const body of seen) {
      expect(JSON.stringify(body)).not.toMatch(/authHash|authSalt|authKey|password|argon/i);
    }

    /* The sealed bundle is ciphertext and is null before any is written; the exact key set, so a field creeping in fails here. */
    const keys = await call('GET', '/api/me/keys', { token });
    expect(keys.status).toBe(200);
    const named = typeof keys.body === 'object' && keys.body !== null ? Object.keys(keys.body) : null;
    expect(named?.sort()).toEqual(['keyBundle', 'version']);

    /* And a list of sign-ins that contained tokens would be a way to steal every
     * session by reading one response. */
    expect(JSON.stringify(seen[2])).not.toContain(token);
  });

  it('health is public and says nothing about anybody', async () => {
    const r = await call('GET', '/api/health');
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(/@|usr_/);
    /*
     * RED WHEN: a ledger that does not track its writes is reported as having
     * none in flight - `writing: null` is a claim, and this ledger cannot make it.
     */
    expect(r.body).not.toHaveProperty('writing');
    expect(bodyField(r.body, 'ok')).toBe(true);
  });
});
