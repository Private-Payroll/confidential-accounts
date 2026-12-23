/** The local database's decisions: its port, the process holding it, its folder, a left server and a port already taken. */
import { describe, expect, it } from 'vitest';

import {
  type Holder,
  HOLDERS,
  isTheServerOf,
  launcherFileFor,
  launcherNamed,
  launcherStep,
  launcherText,
  leftIn,
  LOCAL_DATABASE_PORT,
  LOCAL_DATABASE_PORT_SETTING,
  localDatabasePortFrom,
  passwordFileFor,
  passwordStep,
  portFrom,
  refuseAPasswordOthersCanRead,
  refuseATakenDatabasePort,
  stepsForTheFolder
} from './local-database-rules.js';

describe('the local database', () => {
  // RED WHEN the default is the test run's port, or a setting that is not a port is taken as one.
  it('takes its port from one setting, defaults to a port of its own, and refuses one that is not a port', () => {
    expect(LOCAL_DATABASE_PORT).not.toBe(54329);
    expect(localDatabasePortFrom({})).toEqual({ port: LOCAL_DATABASE_PORT });
    expect(localDatabasePortFrom({ [LOCAL_DATABASE_PORT_SETTING]: '55001' })).toEqual({ port: 55001 });
    for (const bad of ['five', '80', '70000', '5.5']) {
      expect(localDatabasePortFrom({ [LOCAL_DATABASE_PORT_SETTING]: bad })).toEqual({
        refusal: expect.stringContaining(`${LOCAL_DATABASE_PORT_SETTING} is "${bad}"`)
      });
    }
  });

  // RED WHEN the test run's port and the local database's are read by two rules.
  it('reads every port setting by one rule: the default when unset, a refusal naming the setting otherwise', () => {
    expect(portFrom({}, 'P', 54329)).toEqual({ port: 54329 });
    expect(portFrom({ P: ' ' }, 'P', 54329)).toEqual({ port: 54329 });
    expect(portFrom({ P: '55002' }, 'P', 54329)).toEqual({ port: 55002 });
    expect(portFrom({ P: '1023' }, 'P', 54329)).toEqual({
      refusal: 'P is "1023", which is not a port from 1024 to 65535'
    });
  });

  // RED WHEN a holder that reads, clears or copies may make or migrate the database, or one that writes the companies may not.
  it('lets only the holders that write the companies make and migrate it', () => {
    const opensTo = (to: string) =>
      Object.entries(HOLDERS).flatMap(([holder, h]) => (h.opensTo === to ? [holder] : []));
    expect(opensTo('write')).toEqual(['RUN-WEB', 'CREATE-COMPANY']);
    expect(opensTo('read')).toEqual(['CREATE-MY-COMPANY', 'READ-THE-CHAIN']);
    expect(opensTo('clear')).toEqual(['RESET-DATA']);
    expect(opensTo('copy')).toEqual(['BACKUP-KEYS']);
  });

  // RED WHEN a process takes a folder a live taker has, a refusal names another holder, or a stale or reused-id file refuses.
  it('refuses while a live taker has the folder, naming it, and takes it from anything else', () => {
    const dir = '/home/someone/postgres/preprod';
    expect(launcherFileFor(dir)).toBe('/home/someone/postgres/preprod.launcher');
    const holders: readonly Holder[] = [
      'RUN-WEB',
      'RESET-DATA',
      'CREATE-COMPANY',
      'CREATE-MY-COMPANY',
      'READ-THE-CHAIN',
      'BACKUP-KEYS'
    ];
    expect(Object.keys(HOLDERS).sort()).toEqual([...holders].sort());
    for (const holder of holders) {
      const named = { pid: 41, holder, script: '/repo/scripts/a-door.ts', startedAt: 1_700_000_000_000 };
      expect(launcherNamed(launcherText(named))).toEqual(named);
      const found = {
        dir,
        named,
        self: 7,
        seen: { command: 'node --import tsx scripts/a-door.ts', startedAt: named.startedAt }
      };
      expect(launcherStep(found), holder).toEqual({
        refusal: expect.stringMatching(
          new RegExp(`^a-door\\.ts is already ${HOLDERS[holder].doing} ${dir} \\(process 41\\)`, 'u')
        )
      });
      expect(launcherStep({ ...found, seen: { ...found.seen, startedAt: named.startedAt - 1000 } }), holder).not.toBe(
        'take'
      );
      expect(launcherStep({ ...found, named: null }), holder).toBe('take');
      expect(launcherStep({ ...found, self: 41 }), holder).toBe('take');
      expect(launcherStep({ ...found, seen: null }), holder).toBe('take');
      expect(launcherStep({ ...found, seen: { ...found.seen, command: 'node scripts/another-door.ts' } }), holder).toBe(
        'take'
      );
      /* The id reused by a process that started after the file was written: never its writer. */
      expect(launcherStep({ ...found, seen: { ...found.seen, startedAt: named.startedAt + 1000 } }), holder).toBe(
        'take'
      );
    }
    expect(launcherNamed('41\nRUN-WEB\n')).toBeNull();
    expect(launcherNamed('41\nSOMETHING-ELSE\n/s.ts\n5\n')).toBeNull();
    expect(launcherNamed('x\nRUN-WEB\n/s.ts\n5\n')).toBeNull();
    expect(launcherNamed('41\nRUN-WEB\n/s.ts\nlater\n')).toBeNull();
    expect(launcherNamed('')).toBeNull();
  });

  // RED WHEN a process that is not a postgres given exactly this folder is taken as the folder's server.
  it("takes a process as the folder's server only when it runs postgres with exactly that folder", () => {
    const dir = '/Users/a/Library/Application Support/x/postgres/preprod';
    const server = `/repo/node_modules/@embedded-postgres/darwin-arm64/native/bin/postgres -D ${dir} -p 54330 -c fsync=on`;
    expect(isTheServerOf(server, dir)).toBe(true);
    expect(isTheServerOf(`/bin/postgres -D ${dir}`, dir)).toBe(true);
    expect(isTheServerOf(server, `${dir}-old`)).toBe(false);
    expect(isTheServerOf(server.replace(`${dir} `, `${dir}-old `), dir)).toBe(false);
    expect(isTheServerOf(`sleep 30 -D ${dir}`, dir)).toBe(false);
    expect(isTheServerOf(`/bin/postgresql -D ${dir}`, dir)).toBe(false);
    expect(isTheServerOf('sleep 30', dir)).toBe(false);
  });

  // RED WHEN a pid file naming another folder or another port is taken as this folder's server.
  it("names a left server only when its pid file's folder line is this folder and its port line this port", () => {
    const file = (dir: string, port: number) => `4242\n${dir}\n1700000000\n${port}\n\n127.0.0.1\n`;
    expect(leftIn(file('/a/preprod', 54330), '/a/preprod', 54330)).toBe(4242);
    expect(leftIn(file('/a/preprod', 54330), '/a/preprod')).toBe(4242);
    expect(leftIn(file('/b/preprod', 54330), '/a/preprod', 54330)).toBeNull();
    expect(leftIn(file('/a/preprod', 54331), '/a/preprod', 54330)).toBeNull();
    expect(leftIn('garbage', '/a/preprod')).toBeNull();
  });

  // RED WHEN a folder that holds a database is made again, or a server left in it is not stopped first.
  it('makes the folder only the first time, never clears it, and stops a server left in it first', () => {
    expect(stepsForTheFolder({ initialised: false, leftRunning: false })).toEqual({
      stopFirst: false,
      initialise: true
    });
    expect(stepsForTheFolder({ initialised: true, leftRunning: false })).toEqual({
      stopFirst: false,
      initialise: false
    });
    expect(stepsForTheFolder({ initialised: true, leftRunning: true })).toEqual({ stopFirst: true, initialise: false });
  });

  // RED WHEN the password is made again for a folder that holds a database, or a made folder without its file is opened.
  it('makes the password with the folder, reads it on every later start, and refuses a made folder that has none', () => {
    const dir = '/home/someone/postgres/preprod';
    expect(passwordFileFor(dir)).toBe('/home/someone/postgres/preprod.password');
    expect(passwordStep({ dir, initialised: false, kept: false })).toBe('make');
    expect(passwordStep({ dir, initialised: false, kept: true })).toBe('make');
    expect(passwordStep({ dir, initialised: true, kept: true })).toBe('read');
    expect(passwordStep({ dir, initialised: true, kept: false })).toEqual({
      refusal: expect.stringContaining(`no password file beside it (${passwordFileFor(dir)})`)
    });
  });

  // RED WHEN a password file that group or others may read is taken.
  it('refuses a password file anyone but its owner may read', () => {
    expect(refuseAPasswordOthersCanRead('/p', 0o100600)).toBeNull();
    expect(refuseAPasswordOthersCanRead('/p', 0o100400)).toBeNull();
    for (const open of [0o100640, 0o100604, 0o100660, 0o100644]) {
      expect(refuseAPasswordOthersCanRead('/p', open)).toMatch(/can be read by other users.*chmod 600/su);
    }
  });

  // RED WHEN a port something else answers on is taken, or the refusal does not name the setting that moves it.
  it('refuses a port something else answers on, naming the setting that moves it', () => {
    expect(refuseATakenDatabasePort(55001, false)).toBeNull();
    expect(refuseATakenDatabasePort(55001, true)).toMatch(
      new RegExp(`port 55001.*${LOCAL_DATABASE_PORT_SETTING}`, 'su')
    );
  });
});
