/** Reading `.env` and never printing a password: the parser decides which database gets migrated, and `redact` is
 * all that stands between a Neon password and a report that gets pasted somewhere. */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { describeDb, envFileRefusal, loadEnvFile, redact } from './connect.js';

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

describe('a file that could be read as something else', () => {
  const refused = (body: string): string => {
    try {
      loadEnvFile(write(body));
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    throw new Error('the file was read');
  };

  it('refuses a name given twice, and sets nothing', () => {
    // RED WHEN: two lines with one name are read, and the one that wins decides the database or the key.
    set('T_TWICE', undefined);
    expect(refused('T_TWICE=postgres://old\nT_OTHER=1\nexport T_TWICE = postgres://new\n')).toContain(
      'T_TWICE is set more than once'
    );
    expect(process.env.T_TWICE).toBeUndefined();
  });

  it('refuses a # outside quotes', () => {
    // RED WHEN: a password with a # in it is cut there, and what is left is used as the whole of it.
    for (const line of ['T_KEY=Long-enough-2026#and-the-rest', 'T_KEY=value # a note'])
      expect(refused(`${line}\n`), line).toMatch(/T_KEY holds a # outside quotes/u);
  });

  it('refuses a quote that is not closed on its line, or that closes before the value ends', () => {
    // RED WHEN: an open quote takes in the settings on the lines after it, or text after a closing quote is dropped.
    expect(refused('T_OPEN="abc\nT_NEXT=1\nT_LAST=2"\n')).toMatch(/T_OPEN opens with a quote and does not close it/u);
    expect(refused('T_PAST="abc"def\n')).toMatch(/T_PAST goes on after its closing quote/u);
    expect(refused('T_LINES="a\\nb"\n')).toMatch(/T_LINES holds .n inside double quotes/u);
  });

  it('names every setting and no value', () => {
    // RED WHEN: a refusal prints what a line holds, which can be a password, or stops at the first.
    const said = refused('T_A=secretA#1\nT_B="secretB\nT_A=secretC\n');
    expect(said).toContain('T_A');
    expect(said).toContain('T_B');
    expect(said).not.toMatch(/secret[ABC]/u);
  });

  it('reads what is written plainly: a comment, a quoted #, and a note after a closed quote', () => {
    // RED WHEN: an ordinary file is refused, so the service stops on one it read before.
    expect(
      envFileRefusal('# T=a#b\n\nA=1\nB="a#b"\nC=\'x\' # note\nexport D=postgres://u:p%23@h/d\nE=\n', '.env')
    ).toBeNull();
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
