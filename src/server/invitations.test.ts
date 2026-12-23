/**
 * The invitation doors only the whole server has, over real HTTP: the offer door answers without a sign-in and is
 * metered by the sign-in limiter, keyed on who asks.
 */
import type { Server } from 'node:http';

import { randomBytes, toHex } from 'vaults-core/core/crypto.js';
import { bodyField, bodyString } from 'vaults-core/testing/answer-body.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';

useOnlyTheseSettings({
  ALLOW_SIMULATED_COMPANY_ADDRESS: '1',
  DATABASE_URL: (await aDatabaseForTheWholeFile()).url,
  SERVE: '0',
  APP_ORIGIN: 'https://payroll.example'
});

const { SimulatedLedger, SimulatedProofSystem, SimulatedCommitments } = await import('vaults-core/core/ledger.js');
const { handInWiring } = await import('../wiring/handed-in.js');
handInWiring({
  name: 'simulated',
  commitments: SimulatedCommitments,
  createLedger: () => new SimulatedLedger(SimulatedCommitments),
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
  await new Promise<void>((r) => server.close(() => r()));
});

describe('§6 — the offer endpoint is metered', () => {
  it('REFUSES A CALLER WHO ASKS TOO MANY TIMES, WITH A `Retry-After`', async () => {
    /* Every request asks a different lookup id, so only a limit keyed on the caller ever refuses one. */
    let refused: { status: number; body: unknown; headers: Headers } | null = null;
    let notFound = 0;
    for (let i = 0; i < 60 && !refused; i += 1) {
      const r = await fetch(`${base}/api/invites/${toHex(randomBytes(32))}/offer`);
      const answer = { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
      if (r.status === 429) refused = answer;
      else if (r.status === 404 && bodyField(answer.body, 'refused') === 'not-found') notFound += 1;
    }
    /* RED WHEN: a guess is answered by anything but not found before the meter refuses. */
    expect(notFound).toBeGreaterThan(0);
    /* RED WHEN: a guesser walking the lookup ids is never refused. */
    expect(refused, 'a guesser walking the lookup ids was never refused').not.toBeNull();
    expect(refused!.headers.get('retry-after')).toMatch(/^\d+$/u);
    expect(bodyField(refused!.body, 'retryAfterSeconds')).toBeGreaterThan(0);
    expect(bodyString(refused!.body, 'error')).toMatch(/metered/u);
  });
});
