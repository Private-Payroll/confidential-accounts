/** The run's database setup and a server of its own each take a new folder, and remove that folder and no other at their end. */
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as EmbeddedServer from '../../scripts/embedded-server.js';
import { type EmbeddedServerSettings } from '../../scripts/embedded-server.js';
import { localDatabaseDir } from '../wiring/deployment.js';
import setup from './test-database.globalSetup.js';
import { aFreePort, aServerOfItsOwn, removedAtItsEnd, type TestDatabaseServer } from './test-database.js';

const { started } = vi.hoisted(() => ({ started: [] as { dir: string; keeps: boolean }[] }));
vi.mock('../../scripts/embedded-server.js', async (real) => {
  const server = await real<typeof EmbeddedServer>();
  return {
    ...server,
    startedServer: (s: EmbeddedServerSettings, initialise: boolean) => {
      started.push({ dir: s.dir, keeps: s.keepsItsFolder });
      return server.startedServer(s, initialise);
    }
  };
});

afterEach(() => {
  started.length = 0;
  vi.unstubAllEnvs();
});

/** Runs the run's setup once on the settings in force and stops it; answers what it provided. */
const aRun = async (): Promise<TestDatabaseServer> => {
  const given: TestDatabaseServer[] = [];
  const stop = await setup({
    provide: (_key, value) => {
      given.push(value);
    }
  });
  await stop();
  const [one] = given;
  if (one === undefined || given.length !== 1) throw new Error(`the setup provided ${given.length} servers, not one`);
  return one;
};

describe('A TEST RUN REMOVES ITS OWN FOLDER, AND NO OTHER', () => {
  it("the run's server and a server of its own each remove the folder made for them, and leave what sits beside it", async () => {
    const base = join(mkdtempSync(join(tmpdir(), 'removes-its-own-')), 'pg');
    vi.stubEnv('TEST_POSTGRES_DIR', base);
    vi.stubEnv('TEST_POSTGRES_PORT', String(await aFreePort()));
    const beside = join(dirname(base), 'beside-the-run');
    writeFileSync(beside, 'not the run');
    expect((await aRun()).template).toMatch(/^payroll_template_/u);
    const own = await aServerOfItsOwn('removes-its-own');
    await own.stop();
    /* RED WHEN: a server keeps the folder made for it, so every run leaves a database folder behind. */
    expect(started.map((s) => s.keeps)).toEqual([false, false]);
    for (const { dir } of started) expect(existsSync(dir), dir).toBe(false);
    /* RED WHEN: anything beside the run's own folders goes with them. */
    expect(existsSync(beside)).toBe(true);
  }, 120_000);

  it('refuses to have a server remove a folder this run did not make', () => {
    const other = mkdtempSync(join(tmpdir(), 'not-the-runs-'));
    /* RED WHEN: a server can be started to remove a folder another run or a person made. */
    expect(() => removedAtItsEnd(other)).toThrow(/is not a folder this run made/u);
    expect(existsSync(other)).toBe(true);
  });

  it("refuses a run whose folder would sit under the local databases' folder, and starts nothing there", async () => {
    vi.stubEnv('TEST_POSTGRES_DIR', localDatabaseDir('preprod'));
    vi.stubEnv('TEST_POSTGRES_PORT', String(await aFreePort()));
    /* RED WHEN: a test run takes, and at its end removes, a folder of a local database. */
    await expect(aRun()).rejects.toThrow(/a local database's/u);
    expect(started).toEqual([]);
  });
});
