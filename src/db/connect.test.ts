/** Reading `.env` and never printing a password: the parser decides which database gets migrated, and `redact` is
 * all that stands between a Neon password and a report that gets pasted somewhere. */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { describeDb, loadEnvFile, redact, sameDatabase } from './connect.js';

const NEON =
  'postgres://neondb_owner:npg_A_REAL_LOOKING_SECRET@ep-cool-frost-a1b2c3.eu-central-1.aws.neon.tech/neondb?sslmode=require'; // not-a-secret: a made-up example, kept so the scanner is strict by default

const write = (body: string) => {
  const p = join(mkdtempSync(join(tmpdir(), 'env-')), '.env');
  writeFileSync(p, body);
  return p;
};

const touched: string[] = [];
const set = (k: string, v: string | undefined) => {
  touched.push(k);
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
};
afterEach(() => {
  for (const k of touched) delete process.env[k];
  touched.length = 0;
});

describe('reading .env', () => {
  it('reads a plain assignment, and strips quotes', () => {
    set('T_PLAIN', undefined);
    set('T_DQ', undefined);
    set('T_SQ', undefined);
    loadEnvFile(write('T_PLAIN=one\nT_DQ="two"\nT_SQ=\'three\'\n'));
    expect(process.env.T_PLAIN).toBe('one');
    expect(process.env.T_DQ).toBe('two');
    expect(process.env.T_SQ).toBe('three');
  });

  it('keeps everything after the FIRST equals sign', () => {
    // A connection string is full of `=`: splitting on all of them truncates it, and it fails as if the network did.
    set('T_URL', undefined);
    loadEnvFile(write(`T_URL=${NEON}\n`));
    expect(process.env.T_URL).toBe(NEON);
  });

  it('skips comments and blank lines rather than making variables out of them', () => {
    set('T_REAL', undefined);
    loadEnvFile(write('# DATABASE_URL=postgres://commented/out\n\n   \nT_REAL=yes\n'));
    expect(process.env.T_REAL).toBe('yes');
    expect(process.env['# DATABASE_URL']).toBeUndefined();
  });

  it('THE ONE THAT DECIDES WHICH DATABASE: the real environment beats the file', () => {
    // A one-off override on the command line must win, or it silently goes to the database in .env.
    set('T_WHO', 'from-the-environment');
    loadEnvFile(write('T_WHO=from-the-file\n'));
    expect(process.env.T_WHO).toBe('from-the-environment');
  });

  it('does nothing at all when there is no .env', () => {
    expect(() => loadEnvFile(join(tmpdir(), 'definitely-not-here', '.env'))).not.toThrow();
  });
});

describe('never printing a password', () => {
  it('THE ONE THAT KEEPS A NEON PASSWORD OUT OF A REPORT: redact removes it', () => {
    // A connection string in a report is a credential in a text file, with the whole database behind it.
    const out = redact(NEON);
    expect(out).not.toContain('npg_A_REAL_LOOKING_SECRET');
    // Still recognisable as the right database, or it is useless in a log.
    expect(out).toContain('ep-cool-frost-a1b2c3.eu-central-1.aws.neon.tech');
    expect(out).toContain('neondb');
  });

  it('describeDb is host, port and database only, with no user and no password', () => {
    const out = describeDb(NEON);
    expect(out).not.toContain('npg_A_REAL_LOOKING_SECRET');
    expect(out).not.toContain('neondb_owner');
    expect(out).toBe('ep-cool-frost-a1b2c3.eu-central-1.aws.neon.tech/neondb');
    // RED WHEN: the port is dropped, so two servers on one host read as one database.
    expect(describeDb('postgres://u:p@127.0.0.1:54330/postgres')).toBe('127.0.0.1:54330/postgres'); // not-a-secret: a made-up example
  });

  it('a string it cannot parse is not passed through in the hope that it is safe', () => {
    // "Unparseable, so print it raw" is wrong exactly when the string is malformed with a password in it.
    const junk = 'postgres//user:hunter2@host/db';
    expect(redact(junk)).not.toContain('hunter2');
    expect(describeDb(junk)).not.toContain('hunter2');
  });
});

describe('the guard between the tests and live data', () => {
  // The setup refuses a test database that is the live one by this check: a false for one database runs the tests on live data.
  const A = 'postgres://owner:pw@ep-cool-frost.neon.tech/neondb?sslmode=require'; // not-a-secret: a made-up example, kept so the scanner is strict by default

  it('the same string is the same database', () => {
    expect(sameDatabase(A, A)).toBe(true);
  });

  it('THE ONE STRING EQUALITY WOULD MISS: same database, different spelling', () => {
    for (const other of [
      'postgres://owner:pw@ep-cool-frost.neon.tech/neondb' /* no sslmode; not-a-secret: a made-up example */,
      'postgres://owner:pw@ep-cool-frost.neon.tech/neondb/' /* trailing slash; not-a-secret: a made-up example */,
      'postgres://someone_else:other@ep-cool-frost.neon.tech/neondb' /* different user; not-a-secret: a made-up example */,
      '  postgres://owner:pw@ep-cool-frost.neon.tech/neondb?sslmode=require  ' /* whitespace; not-a-secret: a made-up example */,
      'postgres://owner:pw@EP-COOL-FROST.neon.tech/neondb' /* case; not-a-secret: a made-up example */,
      'postgres://owner:pw@ep-cool-frost.neon.tech/neondb?connect_timeout=10' /* not-a-secret: a made-up example */
    ]) {
      expect(sameDatabase(A, other), other).toBe(true);
    }
  });

  it('a real Neon branch is a different database and is allowed', () => {
    // Branches differ in the HOST, which is the whole point of using one.
    expect(sameDatabase(A, 'postgres://owner:pw@ep-shy-dawn.neon.tech/neondb?sslmode=require')) // not-a-secret: a made-up example, kept so the scanner is strict by default
      .toBe(false);
    // And so is a different database name on the same host.
    expect(sameDatabase(A, 'postgres://owner:pw@ep-cool-frost.neon.tech/neondb_test')) // not-a-secret: a made-up example, kept so the scanner is strict by default
      .toBe(false);
  });

  it('when it cannot tell, it says they are the same and stops the run', () => {
    expect(sameDatabase('not a url', 'also not a url')).toBe(true);
    expect(sameDatabase(A, 'nonsense')).toBe(true);
  });
});
