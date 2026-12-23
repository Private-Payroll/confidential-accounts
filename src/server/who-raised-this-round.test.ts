/**
 * Who raised a proposal comes from the signed-in caller, never from the request: a proposal is judged against the ceiling
 * of the role that raised it, so a caller free to name a seat would choose which ceiling applies.
 */
import type { Server } from 'node:http';

import { signatureVerifyingKey } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { addressOfVerifyingKey, mint } from 'midnight-identity/profile/disclosure';
import { bodyField, bodyList, bodyString } from 'vaults-core/testing/answer-body.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';

useOnlyTheseSettings({
  ALLOW_SIMULATED_COMPANY_ADDRESS: '1',
  DATABASE_URL: (await aDatabaseForTheWholeFile()).url,
  SERVE: '0',
  APP_ORIGIN: 'https://payroll.example'
});

const ORIGIN = 'https://payroll.example';

/* Driven over a test double, not evidence about a chain: what is tested is which seat the route hands down, before any ledger. */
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

const identity = identityFromWords(TEST_MNEMONIC);
const addressOf = (slot: number): string =>
  addressOfVerifyingKey(
    signatureVerifyingKey({
      tag: 'schnorr',
      value: Buffer.from(identity.moneyAt(slot).night).toString('hex')
    }).value,
    NETWORK
  );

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

const signedIn = async (slot: number): Promise<string> => {
  const asked = await call('POST', '/api/auth/wallet/challenge');
  expect(asked.status, JSON.stringify(asked.body)).toBe(200);
  const response = mint(identity, slot, {
    origin: ORIGIN,
    nonce: bodyString(asked.body, 'nonce'),
    address: addressOf(slot),
    at: Date.now(),
    disclosed: [],
    declined: [],
    requesterSaidItWas: { name: 'Payroll', rdns: 'example.payroll' }
  }).response;
  const inHere = await call('POST', '/api/auth/wallet', {
    body: { handle: bodyField(asked.body, 'handle'), nonce: bodyField(asked.body, 'nonce'), response }
  });
  expect(inHere.status, JSON.stringify(inHere.body)).toBe(200);
  return bodyString(bodyField(inHere.body, 'session'), 'token');
};

/** A company whose creator holds the admin seat and whose second seat, a viewer, belongs to nobody: the ceilings differ most. */
const aCompany = async (token: string) => {
  const made = await call('POST', '/api/accounts', {
    token,
    body: {
      companyLabel: drawCompanyLabel(),
      name: 'Northwind',
      signers: [
        { name: 'Ada', role: 'admin' },
        { name: 'Bo', role: 'limited' }
      ],
      threshold: 1
    }
  });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const signers = bodyList(bodyField(made.body, 'account'), 'signers');
  const named = (name: string) => {
    const signer = signers.find((s) => bodyField(s, 'name') === name);
    return { id: bodyString(signer, 'id'), name, role: bodyString(signer, 'role') };
  };
  const mine = named('Ada');
  const notMine = named('Bo');
  expect(mine.id).not.toBe(notMine.id);
  return {
    accountId: bodyString(bodyField(made.body, 'account'), 'id'),
    viewingKey: bodyString(made.body, 'viewingKey'),
    mine,
    notMine
  };
};

describe('a caller cannot choose which seat raises a round, or which ceiling judges it', () => {
  /* A vault's threshold is raised from a seat's own device, signed by that seat's key, so there is no seat to name.
   * RED WHEN: the route that took a named seat beside the viewing key is served again. */
  it('the vault-threshold round that took a named seat is gone', async () => {
    const token = await signedIn(13);
    const { accountId, viewingKey, notMine } = await aCompany(token);
    const naming = await call('POST', `/api/accounts/${accountId}/vault-threshold/propose`, {
      token,
      body: { viewingKey, vault: 'a'.repeat(64), newThreshold: 1, proposedBy: notMine.id }
    });
    expect(naming.status, JSON.stringify(naming.body)).toBe(404);
  });
});

/**
 * No route answer carries the seat it was raised under, so a behavioural case cannot see a `proposedBy` field put back:
 * the absence is pinned in the source instead, which shows only that no wrong seat can arrive.
 */
describe("no door on the server has anywhere to put somebody else's seat", () => {
  /* The server's routes, and the files of routes it mounts that relay or file what a seat's device made, each with code it must still hold. */
  const MARKS: Record<string, string> = {
    'src/server/index.ts': 'mountRecordsAndChainRoutes(',
    'src/server/records-and-chain-routes.ts': 'proposalRelayRoutes(',
    'src/server/sign-in-routes.ts': 'walletService',
    'src/server/account-routes.ts': 'aCompanyCreatedOnTheLedger',
    'src/server/proposal-relay-steps.ts': 'actingSeat',
    'src/server/proposal-approval-routes.ts': 'refuseSigningSecret',
    'src/server/proposal-withdrawal-routes.ts': 'noRaiseCanLand',
    'src/server/proposal-raise-routes.ts': 'runRaisedWith',
    'src/server/proposal-chain-call-routes.ts': 'seatInvited',
    'src/server/proposal-closed-routes.ts': 'closedOnChain',
    'src/server/signer-routes.ts': 'fileRoster'
  };
  const SURFACES = Object.keys(MARKS);
  /* Who is acting. Every one of these selects a ceiling, not just a name. */
  const CLAIMS = ['proposedBy'];

  /** Comments only describe; what runs is what is left when they are gone. */
  const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

  for (const surface of SURFACES) {
    for (const claim of CLAIMS) {
      /* RED WHEN: the field reappears in a schema or is read off a body, in any form: required, optional, defaulted or spread in. */
      it(`${surface} gives a caller nowhere to put ${claim}`, async () => {
        const { readFileSync } = await import('node:fs');
        const text = code(readFileSync(surface, 'utf8'));
        /* The two shapes it can arrive in; the identifier alone is neither, since it is still passed to a service under that name. */
        const declared = new RegExp(`${claim}\\s*:\\s*z\\.`);
        const readOff = new RegExp(`\\b(?:b|body|args|req\\.body)\\.${claim}\\b`);
        const hits = text
          .split('\n')
          .map((line, i) => [i + 1, line] as const)
          .filter(([, line]) => declared.test(line) || readOff.test(line));
        expect(hits.map(([n, line]) => `${surface}:${n} ${line.trim()}`)).toEqual([]);
      });
    }
  }

  /* A spread carries every field the caller sent and names none, so the field checks above cannot see it.
   * RED WHEN: the server goes back to spreading a request into a call. */
  it('the server hands no whole request body to a service', async () => {
    const { readFileSync } = await import('node:fs');
    for (const surface of SURFACES) {
      const text = code(readFileSync(surface, 'utf8'));
      const hits = text
        .split('\n')
        .map((line, i) => [i + 1, line] as const)
        .filter(([, line]) => /\.\.\.\s*(?:body|req\.body)\b/.test(line));
      expect(hits.map(([n, line]) => `${surface}:${n} ${line.trim()}`)).toEqual([]);
    }
  });

  /* The positive control: without it the cases above also pass if the stripper eats the whole file. */
  it('the walk is looking at code that is still there', async () => {
    const { readFileSync } = await import('node:fs');
    for (const surface of SURFACES) {
      const text = code(readFileSync(surface, 'utf8'));
      expect(text, surface).toContain(MARKS[surface]);
      expect(text.length, surface).toBeGreaterThan(2_000);
    }
  });
});
