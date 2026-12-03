import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

import { aGate } from '../testing/a-gate.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { CompanyNotKept, CompanyStore, refuseInACompanyTransaction } from './company-store.js';
import { PostgresCompanyRecords } from './vault-records.js';

const opened = async (opts: { lockTimeoutMs?: number } = {}) => {
  const db = await freshDatabase();
  const store = await CompanyStore.open(db.sql, opts);
  await db.sql`INSERT INTO companies (company) VALUES ('c1'), ('c2')`;
  return { ...db, store };
};

describe('the company store opens only on a server whose commits are durable', () => {
  it('asks the server at open, and refuses one that does not flush', async () => {
    const { sql } = await freshDatabase();
    const lax = new Proxy(sql, {
      apply: (target, self, args: unknown[]) =>
        Array.isArray(args[0]) && args[0].join('?').includes("current_setting('fsync')")
          ? Promise.resolve([{ fsync: 'off', neon: null }])
          : (Reflect.apply(target, self, args) as unknown)
    });
    await expect(CompanyStore.open(lax)).rejects.toThrow(/fsync off/);
    await expect(CompanyStore.open(sql)).resolves.toBeInstanceOf(CompanyStore);
  });
});

describe('a company scope is one transaction, ordered on its head row', () => {
  it('opens one store per pool, and refuses a call on any store of the pool inside a scope', async () => {
    // RED WHEN: a pool gets a second store, or a records call inside a company transaction opens its own.
    const { sql } = await freshDatabase();
    const store = await CompanyStore.open(sql);
    expect(await CompanyStore.open(sql)).toBe(store);
    const records = await PostgresCompanyRecords.open(sql);
    await sql`INSERT INTO companies (company) VALUES ('c1')`;
    await expect(store.inCompany('c1', () => records.get('c1', 'roster', 'signers'))).rejects.toThrow(
      /from inside company c1's transaction/
    );
  });

  it('sets the company as its own first statement, commits durably and bounds its wait for the head row', async () => {
    const db = await freshDatabase();
    const said: string[] = [];
    const watched = postgres(db.url, {
      max: 1,
      onnotice: () => undefined,
      debug: (_c, q) => {
        said.push(q.trim());
      }
    });
    try {
      const store = await CompanyStore.open(watched, { lockTimeoutMs: 1234 });
      await db.sql`INSERT INTO companies (company) VALUES ('c1')`;
      said.length = 0;
      const seen = await store.inCompany(
        'c1',
        async (s) =>
          (
            await s.sql<{ company: string; commit: string; wait: string }[]>`
        SELECT current_setting('app.company') AS company, current_setting('synchronous_commit') AS commit, current_setting('lock_timeout') AS wait`
          )[0]
      );
      expect(seen).toEqual({ company: 'c1', commit: 'on', wait: '1234ms' });
      expect(said[0]).toMatch(/^begin/i);
      expect(said[1]).toMatch(
        /^SELECT set_config\(\$1, \$2, true\), set_config\('synchronous_commit', 'on', true\),\s+set_config\('lock_timeout', \$3, true\)$/
      );
      expect(said[2]).toMatch(/^UPDATE companies SET position = position \+ 1/);
    } finally {
      await watched.end();
    }
  });

  it('takes the next position for every write and stamps it, and refuses a company it does not keep', async () => {
    const { store } = await opened();
    expect(await store.inCompany('c1', async (s) => s.position)).toBe(1);
    expect(await store.inCompany('c1', async (s) => s.position)).toBe(2);
    expect(await store.inCompany('c2', async (s) => s.position)).toBe(1);
    await expect(store.inCompany('nobody', async () => 'written')).rejects.toBeInstanceOf(CompanyNotKept);
  });

  it('rolls the head row back with the write when the callback throws', async () => {
    const { store, sql } = await opened();
    await expect(
      store.inCompany('c1', async () => {
        throw new Error('refused');
      })
    ).rejects.toThrow('refused');
    const [row] = await sql<{ position: string }[]>`SELECT position FROM companies WHERE company = 'c1'`;
    expect(Number(row?.position)).toBe(0);
  });

  it('lets two companies write at once, and makes a second write to one company wait', async () => {
    const { store } = await opened({ lockTimeoutMs: 300 });
    const held = aGate();
    let entered = (): void => undefined;
    const inside = new Promise<void>((r) => {
      entered = r;
    });
    const first = store.inCompany('c1', async () => {
      entered();
      await held.shut;
      return 'first';
    });
    await inside;
    await expect(store.inCompany('c2', async (s) => s.position)).resolves.toBe(1);
    await expect(store.inCompany('c1', async () => 'second')).rejects.toThrow(/lock timeout/);
    held.open();
    await expect(first).resolves.toBe('first');
  });

  it('reads in a read-only transaction that sees one moment', async () => {
    const { store } = await opened();
    const seen = await store.readCompany(
      'c1',
      async (s) =>
        (
          await s.sql<{ iso: string; ro: string; company: string }[]>`
      SELECT current_setting('transaction_isolation') AS iso, current_setting('transaction_read_only') AS ro, current_setting('app.company') AS company`
        )[0]
    );
    expect(seen).toEqual({ iso: 'repeatable read', ro: 'on', company: 'c1' });
    await expect(store.readCompany('c1', async (s) => s.sql`UPDATE companies SET position = 9`)).rejects.toThrow(
      /read-only/
    );
  });

  it("opens a person's scope with the person set, and and finds the company an invitation token belongs to", async () => {
    const { store, sql } = await opened();
    expect(
      await store.asPerson(
        'u1',
        async (s) => (await s.sql<{ p: string }[]>`SELECT current_setting('app.person') AS p`)[0]?.p
      )
    ).toBe('u1');
    const token = 'ab'.repeat(32);
    await sql`INSERT INTO invitation_tokens (token, company) VALUES (${token}, 'c2')`;
    expect(await store.companyOfInvitation(token)).toBe('c2');
    expect(await store.companyOfInvitation('cd'.repeat(32))).toBeNull();
  });
});

describe('a company scope refuses its two misuses', () => {
  it('a chain, indexer or fee call made while a company transaction is open throws', async () => {
    const { store } = await opened();
    expect(() => refuseInACompanyTransaction('the indexer')).not.toThrow();
    await expect(
      store.inCompany('c1', async () => {
        refuseInACompanyTransaction('the indexer');
      })
    ).rejects.toThrow(/the indexer was called while company c1's transaction is open/);
    await expect(
      store.readCompany('c1', async () => {
        refuseInACompanyTransaction('the chain');
      })
    ).rejects.toThrow(/transaction is open/);
  });

  it("a call on the store from inside a scope's callback throws, and the outer write is rolled back", async () => {
    const { store, sql } = await opened();
    await expect(store.inCompany('c1', async () => store.readCompany('c1', async () => 'read'))).rejects.toThrow(
      /called on the store from inside company c1's transaction/
    );
    await expect(store.inCompany('c1', async () => store.inCompany('c2', async () => 'nested'))).rejects.toThrow(
      /from inside/
    );
    await expect(
      store.readCompany('c1', async () => store.inNewCompany('c3', () => Promise.resolve()))
    ).rejects.toThrow(/from inside/);
    const [row] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM companies WHERE company = 'c3'`;
    expect(row?.n).toBe(0);
    await expect(store.inCompany('c1', async (s) => s.position)).resolves.toBe(1);
  });
});
