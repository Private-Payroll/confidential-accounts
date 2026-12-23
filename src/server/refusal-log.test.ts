/**
 * The report a refusal leaves: the service refuses over real HTTP and the reason is on disk with its kind beside it,
 * redacted; the test greps the report it made, so a redaction removed turns it red.
 */
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { INVITATION_REFUSAL } from 'vaults-core/core/invitation.js';
import { bodyString } from 'vaults-core/testing/answer-body.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';
import { appendRefusal, refusalLogPath, renderRefusal } from './refusal-log.js';

const DIR = mkdtempSync(join(tmpdir(), 'mn-refusals-'));
const REPORT = join(DIR, 'refused');

useOnlyTheseSettings({
  REFUSAL_LOG: REPORT,
  ALLOW_SIMULATED_COMPANY_ADDRESS: '1',
  DATABASE_URL: (await aDatabaseForTheWholeFile()).url,
  SERVE: '0',
  APP_ORIGIN: 'https://payroll.example'
});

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

/* ------------------------------------------------------------------ the secrets */

/** Real shapes of a refusal's message, the phrase with one capital letter in it. */
const PLANTED = {
  seedHex: '39aebaeb0a2f4c1d8e7b6a5940312233445566778899aabbccddeeff00112233',
  phrase:
    'abandon ability able about above Absent absorb abstract absurd abuse ' +
    'access accident account accuse achieve acid',
  viewingKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  address: 'mn_addr_stagenet1ku4g25nwe6reyqqpqxk9lz7ryd0d7lz9wq2mm4ku8x0k'
};

/** Written here, not imported: a search with the redactor's own patterns would pass by construction. */
const SHAPES: readonly (readonly [string, RegExp])[] = [
  ['thirty-two hex characters or more', /[0-9a-fA-F]{32,}/],
  ['twelve or more short words in a row, in any case', /(?:\b[a-z]{3,8} ){11,}[a-z]{3,8}\b/i],
  ['a Midnight bech32 string', /mn_[a-z0-9_-]*1[a-z0-9]{16,}/i]
];

const read = () => readFileSync(REPORT, 'utf8');

/* ------------------------------------------------------------------- cases */

describe('what the service writes down when it refuses', () => {
  it('A REAL REFUSAL, ON DISK: a real refusal, on disk, with its reason and its kind', async () => {
    // Unauthenticated: the offer route writes its own refusals down, as `wrap` does.
    const res = await fetch(`${base}/api/invites/not-a-real-token/offer`);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe(INVITATION_REFUSAL['not-found']);

    expect(existsSync(REPORT), 'nothing was written').toBe(true);
    const written = read();
    expect(written).toContain('404 GET');
    expect(written).toContain('/api/invites/not-a-real-token/offer');
    // THE HALF THE ROW IS ABOUT: which failure it was, not merely that one was.
    expect(written).toContain(`not-found: ${INVITATION_REFUSAL['not-found']}`);
    expect(written).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it('the sentence on disk is the sentence the person was given', async () => {
    // One reason in three places — the screen, this file, and the browser sink
    // — or the artefacts disagree and reading them is guesswork again.
    const res = await fetch(`${base}/api/invites/another-bad-token/offer`);
    const error = bodyString(await res.json(), 'error');
    expect(read()).toContain(`not-found: ${error}`);
  });

  it('it walks its own report and finds no seed, key or token', () => {
    /* A key can arrive in a path's query string, and the report is written before the route reads it. */
    appendRefusal(
      'GET',
      `/api/accounts/a1/people?viewingKey=${PLANTED.viewingKey}`,
      400,
      'Error',
      `this key does not open a record sealed at that epoch: ${PLANTED.seedHex}`
    );
    appendRefusal(
      'POST',
      '/api/auth/wallet',
      400,
      'WalletSignInError',
      `restore failed for: ${PLANTED.phrase} at ${PLANTED.address}`
    );

    const written = read();
    for (const [what, secret] of Object.entries(PLANTED)) {
      expect(written, `the report still contains the ${what} put in it`).not.toContain(secret);
    }
    for (const [what, shape] of SHAPES) {
      const hit = shape.exec(written);
      expect(hit?.[0], `the report contains ${what}: ${hit?.[0]}`).toBeUndefined();
    }
  });

  it('and it still says which route refused and why, so it is not merely empty', () => {
    // Without this the case above passes for a file with nothing in it, and an
    // empty report is not a redacted one.
    const written = read();
    expect(written).toContain('/api/accounts/a1/people');
    expect(written).toContain('WalletSignInError');
    expect(written).toContain('this key does not open a record sealed at that epoch');
    expect(written).toContain('<redacted');
  });

  it('the format says the status, the method and the kind on one line', () => {
    const line = renderRefusal(
      'post',
      '/api/accounts',
      400,
      'ZodError',
      'threshold must be a number',
      new Date('2026-08-24T09:00:00.000Z')
    );
    expect(line).toContain('2026-08-24T09:00:00.000Z  400 POST');
    expect(line).toContain('/api/accounts');
    expect(line).toContain('ZodError: threshold must be a number');
  });

  it('it never throws, whatever the disk is doing', () => {
    const kept = process.env.REFUSAL_LOG;
    // A path whose parent is a file, so the folder cannot be made.
    process.env.REFUSAL_LOG = join(REPORT, 'no', 'refused');
    expect(() => appendRefusal('GET', '/api/health', 400, 'Error', 'nope')).not.toThrow();
    process.env.REFUSAL_LOG = kept;
    expect(refusalLogPath()).toBe(REPORT);
  });
});
