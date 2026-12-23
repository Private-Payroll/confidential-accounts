/**
 * Starting the server: the real entry point spawned as a process in a directory of its own, with its own .env and an
 * environment built from scratch, and what it prints read; each start that should listen is given this file's database.
 */
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { describeDb } from '../db/connect.js';
import { theNetwork } from '../network-setting.js';
import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { deploymentRecordPath, storeDir } from '../wiring/deployment.js';
import {
  aProjectTokenSettingForTheNetwork,
  startInItsOwnGroup,
  stopEverythingStarted,
  stopTheWholeGroup
} from './a-started-server.test-support.js';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const TSX = join(REPO, 'node_modules', '.bin', 'tsx');
const ENTRY = join(REPO, 'src', 'server', 'index.ts');

/** A well-formed connection string to a closed port on loopback: it reaches nothing. */
const NOWHERE = 'postgres://u:p@127.0.0.1:1/nowhere'; // not-a-secret: a port nothing listens on

/** The address of the database every case but two gives the server: this file's own, from the test server. */
const database = (await aDatabaseForTheWholeFile()).url;

/** A database two ledgers have written to: a company each ledger opened. */
const twoLedgers = await aDatabaseForTheWholeFile();
for (const wiring of ['simulated', 'chain'] as const) {
  await aCompanyMade(twoLedgers.store, {
    id: `acc_${wiring}`,
    createdAt: '2026-11-01T00:00:00.000Z',
    keyEpoch: 0,
    signerCount: 1,
    memberUserIds: ['usr_a'],
    pendingSigners: [],
    wrappedKeys: [],
    inboxPublicKey: 'aa',
    sealedPolicy: { iv: '00', tag: '11', body: '22' },
    wiring,
    companyLabel: null
  });
}

/** The network this pair is compiled for, read rather than spelled out. */
const NETWORK = theNetwork({});

/** A proof server address that is well formed and reaches nothing, like `NOWHERE`. */
const NO_PROVER = 'http://127.0.0.1:1'; // not-a-secret: a port nothing listens on

/** A deployment for each case that expects a listen: nothing is dialled at start, and both addresses reach nothing. */
function withADeployment(dir: string): void {
  mkdirSync(storeDir(dir, NETWORK), { recursive: true });
  writeFileSync(deploymentRecordPath(dir, NETWORK), JSON.stringify({ network: NETWORK, contractAddress: '0200aabb' }));
}

/** The line the server prints once it is listening. */
const LISTENING = 'api        http://localhost:';

type Started = { out: string; code: number | null; listened: boolean };

/** What a case's start left running after it was stopped, read by the check after every case. */
const leftRunning: number[] = [];

/** Starts the entry point in its own directory; answers what it printed at the listening banner, its exit, or the deadline. */
async function start(
  envFile: string | null,
  overrides: Record<string, string | undefined>,
  deployment: 'configured' | 'none' = 'configured'
): Promise<Started> {
  const dir = mkdtempSync(join(tmpdir(), 'mn-start-'));
  if (envFile !== null) writeFileSync(join(dir, '.env'), envFile);
  if (deployment === 'configured') withADeployment(dir);
  /* The folder of migrations is read from the directory the server is started in, which is this one. */
  mkdirSync(join(dir, 'db'));
  symlinkSync(join(REPO, 'db', 'migrations'), join(dir, 'db', 'migrations'));

  /* Built, not inherited: a case about a name being absent is worthless if the name arrives from outside. */
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    NODE_ENV: 'development',
    PORT: '0', // ephemeral: never seizes 8787
    ...(await aProjectTokenSettingForTheNetwork())
  };
  if (deployment === 'configured') env.MIDNIGHT_PROVER_URL = NO_PROVER;
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }

  const child = startInItsOwnGroup(TSX, [ENTRY], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });

  return await new Promise<Started>((resolveStarted) => {
    let out = '';
    let done = false;
    const timer = setTimeout(() => finish(null, out.includes(LISTENING)), 25_000);
    function finish(code: number | null, listened: boolean): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void stopTheWholeGroup(child).then((left) => {
        leftRunning.push(...left);
        resolveStarted({ out, code, listened });
      });
    }
    const read = (b: Buffer) => {
      out += b.toString();
      if (out.includes(LISTENING)) finish(null, true);
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('exit', (code) => finish(code, out.includes(LISTENING)));
  });
}

describe('starting the payroll server', () => {
  /* The service runs under tsx as a process of its own: the whole group is stopped. */
  afterEach(async () => {
    /* And whatever a case started and did not stop - one that ran out of time - is stopped here and checked the same way. */
    const left = [...leftRunning.splice(0), ...(await stopEverythingStarted())];
    expect(left, `still running after this case was stopped: ${left.join(', ')}`).toEqual([]);
  }, 30_000);

  it('THE ONE THAT WOULD HAVE CAUGHT IT: DATABASE_URL only in .env, and the server starts', async () => {
    const r = await start(`DATABASE_URL=${database}\n`, { DATABASE_URL: undefined });
    expect(r.out).not.toContain('DATABASE_URL is not set');
    expect(r.listened, r.out).toBe(true);
    // RED WHEN: the start line names the database by its whole address, user and password with it.
    expect(r.out).toContain(`data       ${describeDb(database)}`);
    expect(r.out).not.toContain(new URL(database).password);
  });

  it('says so plainly when there is no .env and nothing in the environment', async () => {
    // The other half of the same claim. Without this, the case above could pass
    // for a reason that has nothing to do with reading a file.
    const r = await start(null, { DATABASE_URL: undefined });
    expect(r.out).toContain('DATABASE_URL is not set');
    expect(r.listened).toBe(false);
    expect(r.code).toBe(1);
  });

  it('names every setting it needs and was not given, in one refusal', async () => {
    // RED WHEN: the start stops at the first missing setting, so each is found by starting again.
    const r = await start(null, { DATABASE_URL: undefined, MIDNIGHT_PROVER_URL: undefined });
    expect(r.out).toContain('DATABASE_URL is not set');
    expect(r.out).toContain('MIDNIGHT_PROVER_URL is not set');
    expect(r.code).toBe(1);

    // RED WHEN: with the database named, the rest go unsaid until a later check, which finds them one at a time.
    const token = Object.keys(await aProjectTokenSettingForTheNetwork());
    const rest = ['MIDNIGHT_PROVER_URL', ...token];
    const later = await start(null, {
      DATABASE_URL: NOWHERE,
      ...Object.fromEntries(rest.map((name) => [name, undefined]))
    });
    for (const name of rest) expect(later.out).toContain(`${name} is not set`);
    expect(later.out).not.toContain('DATABASE_URL is not set');
    expect(later.code).toBe(1);
  });

  it('refuses a `.env` it could misread, and a port that is not one, by name and without a stack', async () => {
    // RED WHEN: either is thrown past the start's own refusal, or the server starts on what it read.
    const cut = await start(`DATABASE_URL=${database}\nMIDNIGHT_FEE_PAYER_SECRET=abc#def\n`, {
      DATABASE_URL: undefined
    });
    expect(cut.out).toContain('MIDNIGHT_FEE_PAYER_SECRET holds a # outside quotes');
    const port = await start(`DATABASE_URL=${database}\n`, { DATABASE_URL: undefined, PORT: '99999' });
    expect(port.out).toContain('PORT must be a port');
    for (const r of [cut, port]) {
      expect(r.code).toBe(1);
      expect(r.out).not.toMatch(/\n\s+at |abc#def/u);
    }
  });

  it('THE ONE npm run dev DEPENDS ON: the command line beats the file, at a real boot', async () => {
    /* A .env may not overwrite the command line's development settings. */
    const r = await start(`DATABASE_URL=${database}\nALLOW_SIMULATED_COMPANY_ADDRESS=0\n`, {
      DATABASE_URL: undefined,
      ALLOW_SIMULATED_COMPANY_ADDRESS: '1'
    });
    expect(r.listened, r.out).toBe(true);
    expect(r.out).toContain('ALLOW_SIMULATED_COMPANY_ADDRESS=1');
  });

  it('and the file is still read for a name the command line did not set', async () => {
    const r = await start(`DATABASE_URL=${database}\nALLOW_SIMULATED_COMPANY_ADDRESS=1\n`, {
      DATABASE_URL: undefined,
      ALLOW_SIMULATED_COMPANY_ADDRESS: undefined
    });
    expect(r.listened, r.out).toBe(true);
    expect(r.out).toContain('ALLOW_SIMULATED_COMPANY_ADDRESS=1');
  });

  /** No deployment: it says what is missing and exits, without a stack, without listening and without falling back. */
  it('THE CASE THIS FILE EXISTS FOR: no deployment, so it says what is missing and exits', async () => {
    const r = await start(`DATABASE_URL=${database}\n`, { DATABASE_URL: undefined }, 'none');

    expect(r.listened, r.out).toBe(false);
    expect(r.code).toBe(1);

    /*
     * What is wrong. A chain whose companies are founded from their signers' browsers has no deployment record on
     * this machine, so the first fact missing is the proof server, which has no default.
     */
    expect(r.out).toContain('cannot start');
    expect(r.out).toContain('nothing has been served');
    expect(r.out).toContain('proof server');

    /* No stack, and no internals. */
    expect(r.out).not.toMatch(/\n\s+at /);
    expect(r.out).not.toContain('node_modules');

    /* And no quiet fallback to the rehearsal that used to be here. */
    expect(r.out.toLowerCase()).not.toContain('simulated');
  });

  /** The positive control: only the record and the prover differ from the case above. */
  it('and the same start with the deployment in place does listen', async () => {
    const r = await start(`DATABASE_URL=${database}\n`, { DATABASE_URL: undefined }, 'configured');
    expect(r.listened, r.out).toBe(true);
    expect(r.out).not.toContain('cannot start');
  });

  /** A record without a proof server is refused by name: a refusal wired to the first missing fact only is caught here. */
  it('a deployment record without a proof server is still refused, by name', async () => {
    const r = await start(
      `DATABASE_URL=${database}\n`,
      { DATABASE_URL: undefined, MIDNIGHT_PROVER_URL: undefined },
      'configured'
    );
    expect(r.listened, r.out).toBe(false);
    expect(r.code).toBe(1);
    expect(r.out).toContain('proof server');
    expect(r.out, 'the refusal is still talking about the deployment record, which is present').not.toContain(
      'nothing for the product to talk to'
    );
  });

  /** A database that cannot be asked about its migrations is a server that does not start. */
  it('a database that cannot be asked about its migrations is refused, and does not listen', async () => {
    const r = await start(`DATABASE_URL=${NOWHERE}\n`, { DATABASE_URL: undefined }, 'configured');
    expect(r.listened, r.out).toBe(false);
    expect(r.code).toBe(1);
    expect(r.out).toContain('THE DATABASE DID NOT ANSWER');
    expect(r.out).toContain('check DATABASE_URL');
    expect(r.out).not.toContain('npm run migrate');
  });

  it('A STORE TWO LEDGERS HAVE WRITTEN TO IS REFUSED AT THE START, AND NOTHING LISTENS', async () => {
    // RED WHEN: the start stops reading what has written the store before it serves.
    const r = await start(`DATABASE_URL=${twoLedgers.url}\n`, { DATABASE_URL: undefined }, 'configured');
    expect(r.listened, r.out).toBe(false);
    expect(r.code).toBe(1);
    expect(r.out).toContain('this store has been written by more than one ledger - simulated and then chain');
  });
});
