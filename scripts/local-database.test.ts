/** The local database: made once in its folder, kept across starts, and refused a port or a folder something else holds. */
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

import postgres from 'postgres';
import { HEX64 } from 'vaults-core/core/crypto.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { afterAll, describe, expect, it } from 'vitest';

import { stampedFor, storeStamp } from '../src/db/store-network.js';
import { processSeen, serverLeftIn, stopTheServerLeftIn } from './embedded-server.js';
import { NoLocalDatabase, startTheLocalDatabase, withTheLocalDatabase } from './local-database.js';
import {
  type Holder,
  launcherFileFor,
  launcherNamed,
  launcherText,
  LOCAL_DATABASE_PORT_SETTING,
  LOCAL_LOGINS,
  passwordFileFor
} from './local-database-rules.js';

const made: string[] = [];
afterAll(async () => {
  for (const dir of made) {
    await stopTheServerLeftIn(dir);
    rmSync(dirname(dir), { recursive: true, force: true });
  }
});

const listening = (port: number): Promise<Server> =>
  new Promise((resolve) => {
    const s = createServer();
    s.listen(port, '127.0.0.1', () => resolve(s));
  });

const aFreePort = async (): Promise<number> => {
  const s = await listening(0);
  const port = portOf(s);
  await new Promise((r) => s.close(r));
  return port;
};

const started = async (
  dir: string,
  port: number,
  holder: Holder = 'RUN-WEB'
): Promise<{ url: string; said: string[]; stop: () => Promise<void> }> => {
  const said: string[] = [];
  const { url, stop } = await startTheLocalDatabase(dir, holder, { [LOCAL_DATABASE_PORT_SETTING]: String(port) }, (l) =>
    said.push(l)
  );
  return { url, said, stop };
};

/** The server's own superuser's url to the folder's database, for what only it may read or change. */
const asTheServer = (dir: string, port: number): string =>
  `postgres://postgres:${readFileSync(passwordFileFor(dir), 'utf8')}@127.0.0.1:${port}/postgres`;

const listensOn = async (url: string): Promise<string> => {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    const [row] = await sql<{ listen_addresses: string }[]>`SHOW listen_addresses`;
    return row?.listen_addresses ?? '';
  } finally {
    await sql.end();
  }
};

const signInMethods = async (url: string): Promise<string[]> => {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    const rows = await sql<{ auth_method: string }[]>`SELECT DISTINCT auth_method FROM pg_hba_file_rules`;
    return rows.map((r) => r.auth_method);
  } finally {
    await sql.end();
  }
};

/** A live process whose command line names `script`, and its end. */
const aProcessNaming = (script: string) => {
  const p = spawn(process.execPath, ['-e', 'setTimeout(() => undefined, 60_000)', script], { stdio: 'ignore' });
  return { pid: p.pid!, script, end: () => p.kill() };
};

/** The taker a launcher file names for live process `pid`, with its real start time. */
const takerOf = (pid: number, holder: Holder, script: string) => {
  const seen = processSeen(pid);
  if (seen === null) throw new Error(`process ${pid} is not running`);
  return { pid, holder, script, startedAt: seen.startedAt };
};

const STARTS = new URL('./local-database.ts', import.meta.url).href;

/**
 * A process that says ready, starts the local database as `holder` when sent a line and says took or refused, then stops it
 * when sent another and says stopped. Its script is named by its name, as a door's is.
 */
const aRacer = (dir: string, port: number, holder: Holder, name: string) => {
  const code = `
    const { startTheLocalDatabase } = await import(${JSON.stringify(STARTS)});
    const lines = process.stdin.setEncoding('utf8');
    const line = () => new Promise((r) => lines.once('data', r));
    console.log('ready');
    await line();
    try {
      const db = await startTheLocalDatabase(${JSON.stringify(dir)}, ${JSON.stringify(holder)}, { ${LOCAL_DATABASE_PORT_SETTING}: '${port}' }, () => undefined);
      console.log('took');
      await line();
      await db.stop();
      console.log('stopped');
    } catch (e) {
      console.log('refused ' + String(e instanceof Error ? e.message : e).split('\\n')[0]);
    }
    process.exit(0);`;
  const p = spawn(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', code, join(dirname(dir), `${name}.ts`)],
    {
      stdio: ['pipe', 'pipe', 'inherit']
    }
  );
  const said: string[] = [];
  const waiting: ((line: string) => void)[] = [];
  createInterface({ input: p.stdout! }).on('line', (l) => {
    const w = waiting.shift();
    if (w === undefined) said.push(l);
    else w(l);
  });
  return {
    pid: p.pid,
    next: (): Promise<string> => {
      const l = said.shift();
      return l === undefined ? new Promise((r) => waiting.push(r)) : Promise.resolve(l);
    },
    send: () => p.stdin!.write('go\n'),
    end: () => p.kill()
  };
};

const withTheDatabase = async <T>(url: string, use: (sql: postgres.Sql) => Promise<T>): Promise<T> => {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    return await use(sql);
  } finally {
    await sql.end();
  }
};

const stampOf = async (url: string, stamp?: string): Promise<string | null> => {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    return stamp === undefined ? await storeStamp(sql) : (await stampedFor(sql, stamp)).stamped;
  } finally {
    await sql.end();
  }
};

describe('the local database', () => {
  // RED WHEN the folder is made again on a later start, or what the first start kept is gone.
  it('is made the first time, says its folder first, and keeps what it holds across a stop and a start', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'run-web-db-')), 'preprod');
    made.push(dir);
    const port = await aFreePort();
    const first = await started(dir, port);
    expect(first.said[0]).toBe(`the companies are kept in the local database in ${dir}`);
    expect(first.said).toContain('making the local database, the first time only');
    expect(await stampOf(first.url, 'preprod')).toBe('preprod');
    /* RED WHEN the server listens beyond this machine's loopback. */
    expect(await listensOn(first.url)).toBe('127.0.0.1');
    /* RED WHEN a new folder signs in by anything weaker than SCRAM, such as a password sent in the clear. */
    expect(await signInMethods(asTheServer(dir, port))).toEqual(['scram-sha-256']);
    await stopTheServerLeftIn(dir);
    const again = await started(dir, port);
    expect(again.said).not.toContain('making the local database, the first time only');
    expect(await stampOf(again.url)).toBe('preprod');
    /* RED WHEN the password is fixed, kept where others may read it, or made again on a later start. */
    const password = readFileSync(passwordFileFor(dir), 'utf8');
    expect(password).toMatch(HEX64);
    /* RED WHEN the service is handed the server's own superuser in place of the service login made for it. */
    expect(new URL(first.url).username).toBe(LOCAL_LOGINS.service);
    expect(new URL(first.url).password).toBe(readFileSync(passwordFileFor(dir, 'service'), 'utf8'));
    expect(again.url).toBe(first.url);
    for (const file of [passwordFileFor(dir), passwordFileFor(dir, 'service'), passwordFileFor(dir, 'backup')])
      expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  }, 120_000);

  // RED WHEN a password file others may read is used, or a made folder without its file is opened or changed.
  it('refuses a password file others may read, and a made folder whose password file is gone', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'run-web-db-')), 'preprod');
    made.push(dir);
    const port = await aFreePort();
    const first = await started(dir, port);
    await stopTheServerLeftIn(dir);
    chmodSync(passwordFileFor(dir), 0o644);
    await expect(started(dir, port)).rejects.toThrow(/can be read by other users/u);
    rmSync(passwordFileFor(dir));
    await expect(started(dir, port)).rejects.toThrow(/has no password file beside it/u);
    /* Another folder gets a password of its own: none is fixed. */
    const other = join(mkdtempSync(join(tmpdir(), 'run-web-db-')), 'preprod');
    made.push(other);
    const second = await started(other, await aFreePort());
    expect(new URL(second.url).password).not.toBe(new URL(first.url).password);
  }, 120_000);

  // RED WHEN a server an earlier run left in the folder is not stopped first, or its data is not kept.
  it('stops a server an earlier run left in its folder and starts it again, its data kept', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'run-web-db-')), 'preprod');
    made.push(dir);
    const port = await aFreePort();
    const first = await started(dir, port);
    expect(await stampOf(first.url, 'preprod')).toBe('preprod');
    const again = await started(dir, port);
    expect(again.said).toContain('stopping the local database an earlier run left running; its data is kept');
    expect(await stampOf(again.url)).toBe('preprod');
  }, 120_000);

  // RED WHEN a port something else answers on is taken over, or the folder, its password or its launcher file is left made.
  it('refuses a port something else answers on, and makes nothing', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'run-web-db-')), 'preprod');
    made.push(dir);
    const port = await aFreePort();
    const other = await listening(port);
    try {
      await expect(started(dir, port)).rejects.toThrow(new RegExp(`already answers on port ${port}`, 'u'));
    } finally {
      await new Promise((r) => other.close(r));
    }
    expect(readdirSync(dirname(dir))).toEqual([]);
  });

  // RED WHEN a holder that reads or empties applies a pending migration, opens the database anyway, or keeps the folder.
  it('refuses a holder that reads or empties while a migration is pending, applying nothing and letting the folder go', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'run-web-db-')), 'preprod');
    made.push(dir);
    const port = await aFreePort();
    const first = await started(dir, port);
    const latest = await withTheDatabase(asTheServer(dir, port), async (sql) => {
      /* The newest migration made unrecorded, as on a folder an older build migrated. */
      const [row] = await sql<{ version: string; name: string }[]>`
        DELETE FROM schema_migrations WHERE version = (SELECT max(version) FROM schema_migrations) RETURNING version, name`;
      return row;
    });
    await first.stop();
    expect(latest, 'no migration was recorded to unrecord').toBeDefined();
    /* The second reader still finds it pending, so the first applied nothing. */
    for (const holder of ['READ-THE-CHAIN', 'CREATE-MY-COMPANY', 'RESET-DATA'] as const) {
      const refused = await started(dir, port, holder).then(
        () => 'started',
        (e: unknown) => (e instanceof Error ? e.message : String(e))
      );
      expect(refused).toMatch(/^THE DATABASE IS OUT OF DATE\./u);
      expect(refused).toContain(`    ${latest?.name}`);
      /* RED WHEN a reader of the local database is sent to the service's setup or its .env. */
      expect(refused.split('\n').at(-1)).toBe(
        '  Run npx tsx --conditions=midnight-accounts-source scripts/serve-with-wallets.ts once on this network, which applies them, then start again.'
      );
      expect(refused).not.toMatch(/database setup|\.env/u);
      expect(existsSync(launcherFileFor(dir)), `${holder} kept the folder`).toBe(false);
      expect(serverLeftIn(dir, port), `${holder} left its server running`).toBeNull();
    }
  }, 120_000);

  // RED WHEN a folder a live taker has is taken, or its server stopped; a stale or reused-id file refuses; or a stop keeps the folder.
  it('refuses a folder a live taker has, naming it and stopping nothing, and lets the folder go when it stops', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'run-web-db-')), 'preprod');
    made.push(dir);
    const port = await aFreePort();
    const first = await started(dir, port);
    const reset = aProcessNaming('/repo/.maintainer/reset-test-store.ts');
    const runWeb = aProcessNaming('/repo/scripts/serve-with-wallets.ts');
    try {
      writeFileSync(launcherFileFor(dir), launcherText(takerOf(reset.pid, 'RESET-DATA', reset.script)));
      await expect(started(dir, port, 'RUN-WEB')).rejects.toThrow(/^reset-test-store\.ts is already emptying /u);
      expect(await stampOf(first.url)).toBeNull();
      const runWebFile = launcherText(takerOf(runWeb.pid, 'RUN-WEB', runWeb.script));
      writeFileSync(launcherFileFor(dir), runWebFile);
      await expect(started(dir, port, 'RESET-DATA')).rejects.toThrow(
        /^serve-with-wallets\.ts is already serving from /u
      );
      expect(await stampOf(first.url)).toBeNull();
      expect(readFileSync(launcherFileFor(dir), 'utf8')).toBe(runWebFile);
      /* A file naming a live process that runs another script is stale. */
      writeFileSync(launcherFileFor(dir), launcherText(takerOf(runWeb.pid, 'RUN-WEB', '/repo/scripts/another.ts')));
      const again = await started(dir, port, 'CREATE-COMPANY');
      expect(again.said).toContain('stopping the local database an earlier run left running; its data is kept');
      expect(launcherNamed(readFileSync(launcherFileFor(dir), 'utf8'))).toMatchObject({
        pid: process.pid,
        holder: 'CREATE-COMPANY',
        script: process.argv[1]
      });
      await again.stop();
      expect(existsSync(launcherFileFor(dir))).toBe(false);
    } finally {
      reset.end();
      runWeb.end();
    }
  }, 120_000);

  // RED WHEN two holders that start together can both take the folder, or the one refused stops the other's server.
  it('lets exactly one of two holders starting at the same moment take the folder, and the other stops nothing', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'run-web-db-')), 'preprod');
    made.push(dir);
    const port = await aFreePort();
    const racers = [aRacer(dir, port, 'RUN-WEB', 'a'), aRacer(dir, port, 'CREATE-COMPANY', 'b')];
    try {
      await Promise.all(racers.map((r) => r.next()));
      for (const r of racers) r.send();
      const said = await Promise.all(racers.map((r) => r.next()));
      expect(
        said.filter((l) => l === 'took'),
        said.join(' | ')
      ).toHaveLength(1);
      expect(said.find((l) => l !== 'took')).toMatch(
        /^refused (\S+ is already (?:serving from|founding a company in)|another process took) /u
      );
      const winner = racers[said.indexOf('took')];
      expect(winner, said.join(' | ')).toBeDefined();
      expect(serverLeftIn(dir, port), 'the refused holder stopped the server').not.toBeNull();
      expect(launcherNamed(readFileSync(launcherFileFor(dir), 'utf8'))?.pid).toBe(winner?.pid);
      winner?.send();
      expect(await winner?.next()).toBe('stopped');
      expect(existsSync(launcherFileFor(dir))).toBe(false);
    } finally {
      for (const r of racers) r.end();
    }
  }, 120_000);

  // RED WHEN work runs on a store of another network, a reader makes the folder or stamps the store, or a failure leaves the server up.
  it("runs work only on this network's store, makes and stamps it only for a holder that writes, and always stops it", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'run-web-db-')), 'preprod');
    made.push(dir);
    const at = { dir, env: { [LOCAL_DATABASE_PORT_SETTING]: String(await aFreePort()) } };
    const say = (): undefined => undefined;
    const stamp = (sql: postgres.Sql) => storeStamp(sql);
    await expect(withTheLocalDatabase('preprod', 'READ-THE-CHAIN', say, stamp, at)).rejects.toBeInstanceOf(
      NoLocalDatabase
    );
    expect(readdirSync(dirname(dir))).toEqual([]);
    await (await startTheLocalDatabase(dir, 'RUN-WEB', at.env, say)).stop();
    expect(await withTheLocalDatabase('preprod', 'READ-THE-CHAIN', say, stamp, at)).toEqual({
      answer: null,
      notStopped: null
    });
    expect(await withTheLocalDatabase('preprod', 'CREATE-COMPANY', say, stamp, at)).toEqual({
      answer: 'preprod',
      notStopped: null
    });
    expect(serverLeftIn(dir), 'the server was left running').toBeNull();
    expect(existsSync(launcherFileFor(dir)), 'the folder was kept').toBe(false);
    await expect(withTheLocalDatabase('preview', 'READ-THE-CHAIN', say, stamp, at)).rejects.toThrow(
      /^THE DATABASE HOLDS ANOTHER NETWORK'S STORE\./u
    );
    await expect(
      withTheLocalDatabase('preprod', 'RESET-DATA', say, async () => Promise.reject(new Error('the work failed')), at)
    ).rejects.toThrow('the work failed');
    expect(serverLeftIn(dir), 'a failure left the server running').toBeNull();
    expect(existsSync(launcherFileFor(dir)), 'a failure kept the folder').toBe(false);
  }, 120_000);
});
