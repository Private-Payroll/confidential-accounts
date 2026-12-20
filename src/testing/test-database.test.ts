import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

import { alive, serverLeftIn, startedServer } from '../../scripts/embedded-server.js';
import { localDatabaseDir } from '../wiring/deployment.js';
import { aFreePort, aFreshFolder, aServerOfItsOwn, stopEarlierRuns, testDatabaseSettings } from './test-database.js';

/** A base path in a new folder of its own, so no other run's folders sit beside it. */
const aBase = (): string => join(mkdtempSync(join(tmpdir(), 'left-server-')), 'pg');

describe("the run's database server settings and an earlier run's leftovers", () => {
  it('takes its folder and port from the two settings, with defaults outside the repository', () => {
    expect(testDatabaseSettings({ TEST_POSTGRES_DIR: '/x/pg', TEST_POSTGRES_PORT: '55433' })).toEqual({
      dir: '/x/pg',
      port: 55433
    });
    const fallback = testDatabaseSettings({});
    expect(fallback.dir.startsWith(tmpdir())).toBe(true);
    expect(fallback.port).toBe(54329);
    expect(() => testDatabaseSettings({ TEST_POSTGRES_PORT: 'five' })).toThrow(/not a port/);
  });

  // RED WHEN a fresh folder is one an earlier run left, is not empty, or the earlier one is gone.
  it('gives each server a new, empty folder and leaves the earlier one where it was', () => {
    const base = aBase();
    const first = aFreshFolder(base);
    writeFileSync(join(first, 'PG_VERSION'), '17\n');
    const second = aFreshFolder(base);
    expect(second).not.toBe(first);
    expect(readdirSync(second)).toEqual([]);
    expect(existsSync(join(first, 'PG_VERSION'))).toBe(true);
  });

  // RED WHEN a server an earlier run left beside the base is not stopped, or its folder does not outlive it.
  it('stops a server an earlier run left running and keeps its folder', async () => {
    const base = aBase();
    const dir = aFreshFolder(base);
    const port = await aFreePort();
    await startedServer(
      { dir, port, user: 'postgres', password: 'left', keepsItsFolder: true, portSetting: 'P' },
      true
    );
    const pid = Number(readFileSync(join(dir, 'postmaster.pid'), 'utf8').split('\n')[0]);
    expect(serverLeftIn(dir)).toBe(pid);
    await stopEarlierRuns(base);
    expect(alive(pid)).toBe(false);
    expect(existsSync(join(dir, 'PG_VERSION'))).toBe(true);
  }, 60_000);

  // RED WHEN a pid file naming this folder is believed though its process is not a postgres given this folder.
  it("never signals a process a stale pid file of this folder names when it is not that folder's server", async () => {
    const base = aBase();
    const dir = aFreshFolder(base);
    const other = spawn('sleep', ['30'], { stdio: 'ignore' });
    writeFileSync(join(dir, 'PG_VERSION'), '17\n');
    writeFileSync(join(dir, 'postmaster.pid'), `${other.pid}\n${dir}\n`);
    expect(serverLeftIn(dir)).toBeNull();
    await stopEarlierRuns(base);
    expect(other.exitCode === null && other.signalCode === null).toBe(true);
    other.kill();
  });

  // RED WHEN a pid file that names another folder is taken as this folder's server and its process signalled.
  it('never signals a process a stale pid file names for another folder', async () => {
    const base = aBase();
    const dir = aFreshFolder(base);
    const other = spawn('sleep', ['30'], { stdio: 'ignore' });
    writeFileSync(join(dir, 'PG_VERSION'), '17\n');
    writeFileSync(join(dir, 'postmaster.pid'), `${other.pid}\n/another/folder\n`);
    expect(serverLeftIn(dir)).toBeNull();
    await stopEarlierRuns(base);
    expect(other.exitCode === null && other.signalCode === null).toBe(true);
    other.kill();
  });

  // RED WHEN a server of its own starts beside one an earlier run left running, reuses a folder, or removes one not its own.
  it('starts a server of its own in a new folder after stopping one an earlier run left, and removes only its own at its end', async () => {
    const left = await aServerOfItsOwn('left-behind');
    const pid = serverLeftIn(left.dir);
    if (pid === null) throw new Error('the first server is not running in its folder');
    const again = await aServerOfItsOwn('left-behind');
    expect(alive(pid)).toBe(false);
    expect(again.dir).not.toBe(left.dir);
    const sql = postgres(again.url('postgres'), { max: 1, onnotice: () => undefined });
    expect(await sql`SELECT 1 AS one`).toEqual([{ one: 1 }]);
    await sql.end();
    await again.stop();
    expect(existsSync(again.dir)).toBe(false);
    expect(existsSync(join(left.dir, 'PG_VERSION'))).toBe(true);
  }, 60_000);

  // RED WHEN a server's folder may be taken under the local databases' folder.
  it("never takes a folder under the local databases' folder", () => {
    expect(() => aFreshFolder(localDatabaseDir('preprod'))).toThrow(/a local database's/);
  });
});
