/** The versioned write rule on the real database, and the head row that orders one company's writes only. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { freshDatabase } from '../../testing/fresh-store.js';
import { CompanyStore } from '../company-store.js';
import { makeCompany } from '../scopes.js';
import { bodyOf, readVersioned, stamped, VersionMoved, versionOf, writeVersioned } from './versioned.js';

const ANY = bodyOf<object>('row', z.object({}));

const AT = { table: 'vault_key_index', keys: {} } as const;
const index = (n: number) => ({ accountId: 'c1', signerCount: n, readers: [], filers: [] });

const opened = async (lockTimeoutMs = 5_000) => {
  const { sql } = await freshDatabase();
  const store = await CompanyStore.open(sql, { lockTimeoutMs });
  const c1 = (await makeCompany(store, 'c1', async () => undefined)).scope;
  const c2 = (await makeCompany(store, 'c2', async () => undefined)).scope;
  return { store, c1, c2 };
};

describe('a write names the version it read', () => {
  it('KEEPS A WRITE ON THE VERSION READ AND REFUSES ONE ON A VERSION THAT MOVED, NAMING THE NEWEST', async () => {
    // RED WHEN: a write on a version that has moved overwrites what is there.
    const { store, c1 } = await opened();
    expect(await store.writeIn(c1, (s) => writeVersioned(s, AT, index(1), 0))).toBe(1);
    expect(await store.writeIn(c1, (s) => writeVersioned(s, AT, index(2), 1))).toBe(2);
    const refused = await store.writeIn(c1, (s) => writeVersioned(s, AT, index(3), 1)).catch((e: unknown) => e);
    if (!(refused instanceof VersionMoved)) throw new Error('a write on a version that moved was not refused as moved');
    expect(refused.newest).toBe(2);
    expect(await store.readIn(c1, (s) => readVersioned(s, 'vault_key_index', {}, ANY))).toEqual(index(2));
  });

  it('ANSWERS A RETRY OF THE SAME BODY ON THE SAME VERSION AS THE FIRST TIME, AND REFUSES ANOTHER BODY', async () => {
    // RED WHEN: a retry applies twice, or a different body on a used version is taken as a retry.
    const { store, c1 } = await opened();
    await store.writeIn(c1, (s) => writeVersioned(s, AT, index(1), 0));
    expect(await store.writeIn(c1, (s) => writeVersioned(s, AT, index(1), 0))).toBe(1);
    await expect(store.writeIn(c1, (s) => writeVersioned(s, AT, index(9), 0))).rejects.toBeInstanceOf(VersionMoved);
    await store.writeIn(c1, (s) =>
      writeVersioned(s, AT, { readers: [], filers: [], signerCount: 2, accountId: 'c1' }, 1)
    );
    expect(await store.writeIn(c1, (s) => writeVersioned(s, AT, index(2), 1))).toBe(2);
    await expect(store.writeIn(c1, (s) => writeVersioned(s, AT, index(5), 1))).rejects.toBeInstanceOf(VersionMoved);
  });

  it('CARRIES THE VERSION A ROW WAS READ AT, AND REFUSES A ROW THAT WAS NOT READ', async () => {
    // RED WHEN: a read row does not carry its version, or a copy made by spreading it does.
    const { store, c1 } = await opened();
    await store.writeIn(c1, (s) => writeVersioned(s, AT, index(1), 0));
    const read = await store.readIn(c1, (s) => readVersioned(s, 'vault_key_index', {}, ANY));
    expect(versionOf(read!)).toBe(1);
    expect(() => versionOf({ ...read! })).toThrow(/not read from the store/);
    expect(versionOf(stamped({}, 4))).toBe(4);
  });
});

describe('the head row', () => {
  it('LETS TWO COMPANIES WRITE AT ONCE, AND MAKES A SECOND WRITE OF ONE COMPANY WAIT', async () => {
    // RED WHEN: a write of one company waits on a write of another, or two writes of one company run at once.
    const { store, c1, c2 } = await opened(300);
    let release = (): void => undefined;
    const held = new Promise<void>((r) => {
      release = r;
    });
    let entered = (): void => undefined;
    const inside = new Promise<void>((r) => {
      entered = r;
    });
    const first = store.writeIn(c1, async (s) => {
      entered();
      await held;
      return writeVersioned(s, AT, index(1), 0);
    });
    await inside;
    const other = await store.writeIn(c2, (s) => writeVersioned(s, AT, { ...index(1), accountId: 'c2' }, 0));
    const same = await store.writeIn(c1, () => Promise.resolve('ran')).catch((e: { code?: string }) => e.code);
    release();
    expect(await first).toBe(1);
    expect(other).toBe(1);
    expect(same).toBe('55P03');
  });
});
