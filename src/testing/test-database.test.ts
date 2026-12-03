import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

import { alive, serverLeftIn, startedServer } from '../../scripts/embedded-server.js';
import { localDatabaseDir } from '../wiring/deployment.js';
import { aFreePort, aServerOfItsOwn, clearAnEarlierRun, testDatabaseSettings } from './test-database.js';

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

  // RED WHEN a server an earlier run left in the folder is not stopped, or its folder is not cleared.
  it('stops a server an earlier run left running and clears its folder before starting', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'left-server-')), 'pg');
    const port = await aFreePort();
    await startedServer(
      { dir, port, user: 'postgres', password: 'left', keepsItsFolder: true, portSetting: 'P' },
      true
    );
    const pid = Number(readFileSync(join(dir, 'postmaster.pid'), 'utf8').split('\n')[0]);
    expect(serverLeftIn(dir)).toBe(pid);
    await clearAnEarlierRun(dir);
    expect(alive(pid)).toBe(false);
    expect(existsSync(dir)).toBe(false);
    rmSync(dirname(dir), { recursive: true, force: true });
  }, 60_000);

  // RED WHEN a pid file naming this folder is believed though its process is not a postgres given this folder.
  it("never signals a process a stale pid file of this folder names when it is not that folder's server", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'left-server-'));
    const other = spawn('sleep', ['30'], { stdio: 'ignore' });
    writeFileSync(join(dir, 'PG_VERSION'), '17\n');
    writeFileSync(join(dir, 'postmaster.pid'), `${other.pid}\n${dir}\n`);
    expect(serverLeftIn(dir)).toBeNull();
    await clearAnEarlierRun(dir);
    expect(other.exitCode === null && other.signalCode === null).toBe(true);
    expect(existsSync(dir)).toBe(false);
    other.kill();
  });

  // RED WHEN a pid file that names another folder is taken as this folder's server and its process signalled.
  it('never signals a process a stale pid file names for another folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'left-server-'));
    const other = spawn('sleep', ['30'], { stdio: 'ignore' });
    writeFileSync(join(dir, 'PG_VERSION'), '17\n');
    writeFileSync(join(dir, 'postmaster.pid'), `${other.pid}\n/another/folder\n`);
    expect(serverLeftIn(dir)).toBeNull();
    await clearAnEarlierRun(dir);
    expect(other.exitCode === null && other.signalCode === null).toBe(true);
    other.kill();
  });

  it('clears a folder whose server has already gone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'left-folder-'));
    writeFileSync(join(dir, 'PG_VERSION'), '17\n');
    writeFileSync(join(dir, 'postmaster.pid'), '2147483646\n');
    expect(serverLeftIn(dir)).toBeNull();
    await clearAnEarlierRun(dir);
    expect(existsSync(dir)).toBe(false);
  });

  // RED WHEN a server of its own starts beside one an earlier run left in its folder, or its folder outlives it.
  it('starts a server of its own after stopping one an earlier run left in its folder, and removes the folder', async () => {
    const left = await aServerOfItsOwn('left-behind');
    const pid = serverLeftIn(left.dir);
    if (pid === null) throw new Error('the first server is not running in its folder');
    const again = await aServerOfItsOwn('left-behind');
    expect(alive(pid)).toBe(false);
    const sql = postgres(again.url('postgres'), { max: 1, onnotice: () => undefined });
    expect(await sql`SELECT 1 AS one`).toEqual([{ one: 1 }]);
    await sql.end();
    await again.stop();
    expect(existsSync(again.dir)).toBe(false);
  }, 60_000);

  // RED WHEN a folder that is not a test server's is cleared: one with no PG_VERSION, or a local database's.
  it("refuses to clear a folder that holds no database server, or a local database's folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'not-a-server-'));
    writeFileSync(join(dir, 'kept'), 'a file of someone else');
    await expect(clearAnEarlierRun(dir)).rejects.toThrow(/holds no database server/);
    expect(existsSync(join(dir, 'kept'))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
    await expect(clearAnEarlierRun(localDatabaseDir('preprod'))).rejects.toThrow(/a local database's/);
  });
});
