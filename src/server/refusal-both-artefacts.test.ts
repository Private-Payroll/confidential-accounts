/**
 * One refusal says the same reason in both artefacts: a real HTTP refusal is driven through the service's report and
 * the page's real error sink (node's fetch, nothing stubbed between), and each must carry the same sentence.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { INVITATION_REFUSAL } from 'vaults-core/core/invitation.js';
import { bodyString } from 'vaults-core/testing/answer-body.js';
import { installErrorSink, type SinkPost, type SinkWindow } from 'vaults-web-shared/error-sink.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { importTheServer, useOnlyTheseSettings } from '../testing/server-under-test.js';

const DIR = mkdtempSync(join(tmpdir(), 'mn-both-'));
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

/** A window with node's real `fetch` in it, and nothing else pretended. */
const aBrowser = () => {
  const posted: SinkPost[] = [];
  const w: SinkWindow = {
    /* Nothing here is dispatched: only the fetch wrapper is under test, and the page's own console is not read. */
    addEventListener: () => undefined,
    fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
    console: { error: () => undefined, warn: () => undefined },
    location: { href: 'http://localhost:5173/' },
    // Synchronous: the debounce is not what is under test.
    setTimeout: (fn: () => void) => {
      fn();
      return 0;
    }
  };
  installErrorSink(w, (body) => {
    posted.push(body);
  });
  return { w, posted };
};

/** What the page's own call for `path` is handed back: the response itself. */
const answeredBy = async (w: SinkWindow, path: string): Promise<Response> => {
  const answer = await w.fetch(`${base}${path}`);
  if (!(answer instanceof Response)) throw new Error('the page was handed something other than the response');
  return answer;
};

/* A macrotask boundary so the clone's already-resolved body read lands. Not a
 * poll: there is no condition being watched for. */
const settled = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

describe('a refusal, read the way a walk reads one', () => {
  it('ONE EVENT IN BOTH: the log and the sink give the same reason for one refusal', async () => {
    const { w, posted } = aBrowser();

    const response = await answeredBy(w, '/api/invites/nothing-here/offer');
    expect(response.status).toBe(404);
    await settled();

    /* 1. WHAT THE PERSON WAS GIVEN. */
    const shown = bodyString(await response.json(), 'error');
    expect(shown).toBe(INVITATION_REFUSAL['not-found']);

    /* 2. WHAT THE SINK KEPT — the status, the path AND the reason. Before
     *    here it was the first two, and nothing else. */
    const kept = posted[0]!.entries[0]!.message;
    expect(kept).toContain('404 ');
    expect(kept).toContain('/api/invites/nothing-here/offer');
    expect(kept).toContain(`— ${shown}`);

    /* 3. AND WHAT THE SERVICE WROTE DOWN. */
    const written = readFileSync(REPORT, 'utf8');
    expect(written).toContain('/api/invites/nothing-here/offer');
    expect(written).toContain(`not-found: ${shown}`);

    /* A person holding both artefacts holds one event: two refusals of one route from different causes differ here. */
    expect(kept.slice(-shown.length)).toBe(shown);
    expect(written).toContain(shown);
  });

  it('THE TWO ARTEFACTS ARE NOT ONE STRING: the browser keeps the secret, the disk does not ', async () => {
    /* The browser is handed the reason raw and the report is written redacted: each boundary redacts its own copy. */
    /* The path is 64 hex characters, which the redactor's long-hex rule masks. */
    const { w, posted } = aBrowser();
    const secret = 'ab'.repeat(32);

    const response = await answeredBy(w, `/api/invites/${secret}/offer`);
    expect(response.status).toBe(404);
    await settled();

    const shown = bodyString(await response.json(), 'error');
    const written = readFileSync(REPORT, 'utf8');

    /* The browser's copy carries the reason alone; the disk line carries the path, redacted. */
    expect(shown).toBe(INVITATION_REFUSAL['not-found']);
    expect(shown).not.toContain(secret);
    expect(shown).not.toContain('<redacted:hex>');
    expect(shown).not.toContain('/api/invites');

    /* And the disk's own boundary did its own redaction, on its own copy. */
    expect(written).toContain('<redacted:hex>');
    expect(written).not.toContain(secret);

    /* The reason is common to every copy, so they are still one refusal. */
    const kept = posted[0]!.entries[0]!.message;
    expect(kept).toContain(`— ${shown}`);
    expect(written).toContain(`not-found: ${shown}`);
    /* The page redacted its own copy, so the sink shows the disk's placeholder without reading the disk. */
    expect(kept).not.toContain(secret);
  });

  it('and two different refusals are two different lines, which is the whole point', async () => {
    const { w, posted } = aBrowser();
    await w.fetch(`${base}/api/invites/one-bad-token/offer`);
    await w.fetch(`${base}/api/accounts/a1/people`);
    await settled();

    const [first, second] = posted.map((p) => p.entries[0]!.message);
    // A policy refusal and a key failure on the same path differ only by their reasons.
    expect(first).not.toBe(second);
    expect(first).toContain(INVITATION_REFUSAL['not-found']);
    /* The 401 is answered above the wrapper, as for missing and not-yours alike; the sink reads its body all the same. */
    expect(second).toContain('401');
    expect(second).toContain('not signed in');
    expect(readFileSync(REPORT, 'utf8')).toMatch(
      /401 GET\s+\/api\/accounts\/a1\/people\n\s+no-credential: not signed in/
    );
  });
});
