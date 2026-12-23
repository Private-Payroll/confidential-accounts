// Each company's rows are walled off by the database itself: a scope reads and writes only what its setting names.
import postgres, { type Sql, type TransactionSql } from 'postgres';
import type { Hex } from 'vaults-core/core/crypto.js';
import { inviteKeyOf } from 'vaults-core/core/stored-keys.js';
import type { Invite, User } from 'vaults-core/core/types.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it } from 'vitest';

import { freshDatabase } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { companyTablesIn, NETWORK_TABLES } from '../testing/table-writes.js';
import type { RecordsQuery } from './durable-commits.js';
import { PostgresStore } from './postgres-store.js';

/** The tables that hold no company's or person's rows, so no scope walls them. */
const SERVICE_TABLES = [...NETWORK_TABLES, 'login_attempts', 'schema_migrations'];
/** A value each column type takes, and the few columns a check holds to a named value. */
const BY_TYPE: Readonly<Record<string, unknown>> = {
  text: 'k',
  integer: 1,
  bigint: 1,
  boolean: false,
  jsonb: {},
  bytea: Buffer.alloc(32),
  ARRAY: '{}'
};
const CHECKED: Readonly<Record<string, string>> = { kind: 'state', record: 'pool' };

/** The fewest columns `table` needs for a row of `company`, filled as its checks allow. */
const aRowOf = async (owner: Sql, table: string, company: string): Promise<Record<string, unknown>> =>
  Object.fromEntries(
    (
      await owner<{ c: string; t: string }[]>`
        SELECT column_name AS c, data_type AS t FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ${table} AND is_nullable = 'NO'
          AND column_default IS NULL AND is_identity = 'NO'`
    ).map(({ c, t }) => [c, c === 'company' ? company : (CHECKED[c] ?? BY_TYPE[t])])
  );
/** The lookups' own keys, unique across every company, made new (64 hex) for B's copy. */
const LOOKUP_KEYS: Readonly<Record<string, string>> = {
  company_addresses: 'address',
  company_labels: 'label',
  invitation_tokens: 'token'
};

const user = (id: string): User => ({
  id,
  email: null,
  name: id,
  keyBundle: null,
  walletKey: `wk-${id}`,
  createdAt: 'x'
});
const invite = (token: string): Invite => ({
  token: inviteKeyOf(token),
  accountId: 'A',
  kind: 'employee',
  createdAt: '2026-12-06T00:00:00.000Z',
  subjectId: `emp_${token}`,
  acceptanceHash: 'ab'.repeat(32)
});

/** Company A as the store writes it, and company B a copy of every row A holds; each other table gets a row of each. */
const twoCompanies = async () => {
  const db = await freshDatabase();
  const store = await PostgresStore.open(db.sql);
  await store.makePerson(user('ada'));
  await store.makePerson(user('bo'));
  const a = await aCompanyMade(
    store,
    aSealedAccount('A', ['ada'], { companyLabel: companyLabelFrom(`co_${'a1'.repeat(32)}`) })
  );
  await store.at(a).write(async (ops) => {
    await ops.putInvite(invite('one'), 0);
    await ops.putInvite(invite('two'), 0);
    const vault = 'ab'.repeat(32) as Hex;
    await ops.putCompanyVault(
      { accountId: 'A', vault, deployedAt: 'now', deployRef: 'tx', intended: { committee: [], threshold: 1 } },
      0
    );
    await ops.takeClaim('a-claim', 60_000);
  });
  const tables = (await companyTablesIn(db.owner)).filter((t) => t !== 'companies' && t !== 'users').sort();
  await db.owner`INSERT INTO companies (company) VALUES ('B')`;
  for (const t of tables) {
    const key = LOOKUP_KEYS[t];
    const another = key === undefined ? '' : ` || jsonb_build_object('${key}', md5(x.${key}) || md5(x.${key}))`;
    const made = await db.owner.unsafe(
      `INSERT INTO ${t} OVERRIDING SYSTEM VALUE
       SELECT (jsonb_populate_record(NULL::${t}, to_jsonb(x) || '{"company": "B"}'::jsonb${another})).*
       FROM ${t} x WHERE company = 'A' RETURNING 1`
    );
    if (made.count === 0)
      for (const company of ['A', 'B'])
        await db.owner`INSERT INTO ${db.owner(t)} ${db.owner(await aRowOf(db.owner, t, company))}`;
  }
  return { ...db, store, tables };
};

/** One transaction of the service login with `settings` set as the store sets them. */
const under = async <T>(
  sql: Sql,
  settings: Readonly<Record<string, string>>,
  fn: (tx: TransactionSql) => Promise<T>
): Promise<T> => {
  const box: { ran?: { readonly value: T } } = {};
  await sql.begin(async (tx) => {
    for (const [name, value] of Object.entries(settings)) await tx`SELECT set_config(${name}, ${value}, true)`;
    box.ran = { value: await fn(tx) };
  });
  if (box.ran === undefined) throw new Error('the transaction ended without its answer.');
  return box.ran.value;
};

describe('the second wall: row-level security under the service login', () => {
  it('EVERY TABLE IN THE SCHEMA HAS ROW-LEVEL SECURITY, BUT THE SERVICE TABLES THAT HOLD NO COMPANY OR PERSON', async () => {
    // RED WHEN: a table holding a company's or a person's rows is made without row-level security.
    const { owner } = await freshDatabase();
    const open = await owner<{ t: string }[]>`
      SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity ORDER BY 1`;
    expect(open.map((r) => r.t)).toStrictEqual([...SERVICE_TABLES].sort());
  });

  it("ONE COMPANY'S SCOPE READS, CHANGES AND REMOVES NONE OF ANOTHER'S ROWS, AND CANNOT WRITE ONE", async () => {
    // RED WHEN: any company table admits a row of a company other than the one its transaction's setting names.
    const { sql, owner, tables } = await twoCompanies();
    expect(tables.length).toBe(30);
    for (const t of tables) {
      const seen = await under(sql, { 'app.company': 'A' }, async (tx) => ({
        own: (await tx.unsafe(`SELECT 1 FROM ${t} WHERE company = 'A'`)).count,
        other: (await tx.unsafe(`SELECT 1 FROM ${t} WHERE company = 'B'`)).count,
        changed: (await tx.unsafe(`UPDATE ${t} SET company = company WHERE company = 'B'`)).count,
        removed: (await tx.unsafe(`DELETE FROM ${t} WHERE company = 'B'`)).count
      }));
      const held = (await owner.unsafe(`SELECT 1 FROM ${t} WHERE company = 'B'`)).count;
      expect({ t, ...seen, own: seen.own > 0, held: held > 0 }).toStrictEqual({
        t,
        own: true,
        held: true,
        other: 0,
        changed: 0,
        removed: 0
      });
      await expect(
        under(sql, { 'app.company': 'A' }, (tx) => tx.unsafe(`INSERT INTO ${t} (company) VALUES ('B')`)),
        t
      ).rejects.toMatchObject({ code: '42501' });
    }
    /* An invitation's token is never removed, even by its own company; a label and an address are. */
    const removed = await under(sql, { 'app.company': 'A' }, async (tx) => ({
      tokens: (await tx`DELETE FROM invitation_tokens WHERE company = 'A'`).count,
      labels: (await tx`DELETE FROM company_labels WHERE company = 'A'`).count
    }));
    expect(removed).toStrictEqual({ tokens: 0, labels: 1 });
  });

  it('A POOLED CONNECTION REUSED FROM ONE COMPANY TO THE NEXT NEVER RETURNS THE FIRST COMPANY’S ROWS', async () => {
    // RED WHEN: a scope's setting outlives its transaction on the connection the pool hands the next one.
    const { url } = await twoCompanies();
    const one = postgres(url, { max: 1, onnotice: () => undefined });
    try {
      const store = await PostgresStore.open(one);
      const c = await aCompanyMade(store, aSealedAccount('C', ['ada']));
      const d = await aCompanyMade(store, aSealedAccount('D', ['ada']));
      expect((await store.at(c).read((r) => r.getAccount()))?.id).toBe('C');
      expect((await store.at(d).read((r) => r.getAccount()))?.id).toBe('D');
      expect(await one`SELECT company FROM companies UNION ALL SELECT company FROM company_members`).toHaveLength(0);
    } finally {
      await one.end();
    }
  });

  it('NO SETTING AND AN EMPTIED SETTING EACH MATCH NO ROW', async () => {
    // RED WHEN: a policy reads a missing or emptied setting as anything but no company, even a membership naming nobody.
    const { sql, owner } = await twoCompanies();
    await owner`UPDATE company_members SET body = '[null]'::jsonb WHERE company = 'B'`;
    await owner`UPDATE company_pending_signers SET body = '[{"userId": null}]'::jsonb WHERE company = 'B'`;
    await owner`UPDATE company_readers SET body = '{"readers": {"userIds": [null]}}'::jsonb WHERE company = 'B'`;
    const everyScopedRead = (tx: RecordsQuery) =>
      tx`SELECT company FROM companies UNION ALL SELECT company FROM company_labels
          UNION ALL SELECT company FROM invitation_tokens UNION ALL SELECT company FROM company_addresses
          UNION ALL SELECT company FROM company_members UNION ALL SELECT company FROM company_pending_signers
          UNION ALL SELECT company FROM company_readers`;
    expect(await everyScopedRead(sql)).toHaveLength(0);
    for (const name of ['app.company', 'app.person', 'app.invitation', 'app.label', 'app.address']) {
      const rows = await under(sql, { [name]: 'A' }, async (tx) => {
        await tx`SELECT set_config(${name}, '', true)`;
        return everyScopedRead(tx);
      });
      expect({ name, rows: rows.length }).toStrictEqual({ name, rows: 0 });
    }
  });

  it("A PERSON'S SCOPE SEES THEIR OWN MEMBERSHIP ROWS AND USER ROW, AND NO COMPANY'S CONTENT", async () => {
    // RED WHEN: a person's setting admits a company they are not on, another person's row, or a company table's content.
    const { sql } = await twoCompanies();
    const as = (person: string) =>
      under(sql, { 'app.person': person }, async (tx) => ({
        companies: (await tx<{ company: string }[]>`SELECT company FROM companies ORDER BY 1`).map((r) => r.company),
        members: (await tx`SELECT company FROM company_members`).length,
        users: (await tx<{ id: string }[]>`SELECT id FROM users`).map((r) => r.id),
        vaults: (await tx`SELECT company FROM company_vaults`).length,
        invites: (await tx`SELECT company FROM invites`).length
      }));
    expect(await as('ada')).toStrictEqual({ companies: ['A', 'B'], members: 2, users: ['ada'], vaults: 0, invites: 0 });
    expect(await as('bo')).toStrictEqual({ companies: [], members: 0, users: ['bo'], vaults: 0, invites: 0 });
  });

  it('AN INVITATION READS ONLY ITS OWN ROW, ITS OWN COMPANY’S ROWS, AND NO VAULT OR RECORD', async () => {
    // RED WHEN: an invitation's token reads another invitation, another company's rows, or a vault or a record.
    const { sql, store } = await twoCompanies();
    const opened = await store.openInvitation(inviteKeyOf('one'));
    expect(opened?.invite.token).toBe(inviteKeyOf('one'));
    const seen = await under(sql, { 'app.invitation': inviteKeyOf('one') }, async (tx) => ({
      invites: (await tx<{ token: string }[]>`SELECT token FROM invites`).map((r) => r.token),
      members: (await tx<{ company: string }[]>`SELECT company FROM company_members`).map((r) => r.company),
      tokens: (await tx<{ company: string }[]>`SELECT company FROM invitation_tokens`).map((r) => r.company),
      vaults: (await tx`SELECT company FROM company_vaults`).length,
      proposals: (await tx`SELECT company FROM company_sealed_records`).length,
      removed: (await tx`DELETE FROM invites`).count
    }));
    expect(seen).toStrictEqual({
      invites: [inviteKeyOf('one')],
      members: ['A'],
      tokens: ['A'],
      vaults: 0,
      proposals: 0,
      removed: 0
    });
  });

  it('AN INVITATION WRITES, FILES AND RELEASES NONE OF ANOTHER COMPANY’S ROWS', async () => {
    // RED WHEN: a policy an invitation writes under drops its company clause, so the same token reaches company B.
    const { sql, owner } = await twoCompanies();
    const one = inviteKeyOf('one');
    await owner`INSERT INTO company_claims (company, key, position) VALUES ('B', ${`seat ${one}`}, 0)`;
    const wrote = await under(sql, { 'app.invitation': one }, async (tx) => ({
      companies: (await tx`UPDATE companies SET position = 0`).count,
      pending: (await tx`UPDATE company_pending_signers SET position = 0`).count,
      invites: (await tx`UPDATE invites SET position = 0`).count,
      claims: (await tx`DELETE FROM company_claims`).count
    }));
    expect(wrote).toStrictEqual({ companies: 1, pending: 1, invites: 1, claims: 0 });
    await expect(
      under(sql, { 'app.invitation': one }, (tx) =>
        tx.unsafe(
          `INSERT INTO invites (company, token, version, position, born, body) VALUES ('B', '${one}', 1, 0, 0, '{}')`
        )
      )
    ).rejects.toMatchObject({ code: '42501' });
  });

  it("A PERSON'S MEMBERSHIP IS READ THROUGH EACH MEMBERSHIP TABLE'S INDEX UNDER THE PERSON POLICY", async () => {
    // RED WHEN: a person policy's containment cannot use its table's index, so every sign-in reads every company.
    const { sql } = await twoCompanies();
    for (const table of ['company_members', 'company_pending_signers', 'company_readers']) {
      const plan = await under(sql, { 'app.person': 'ada' }, async (tx) => {
        await tx`SET LOCAL enable_seqscan = off`;
        return tx.unsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN SELECT company FROM ${table}`);
      });
      expect({ table, plan: plan.map((r) => r['QUERY PLAN']).join('\n') }).toMatchObject({
        table,
        plan: expect.stringMatching(/Bitmap Index Scan|Index Scan/u)
      });
    }
  });

  it('A TRANSACTION NAMING A TOKEN NOBODY ISSUED CANNOT CLAIM IT FOR ANY COMPANY', async () => {
    // RED WHEN: an invitation's transaction may claim a token for a company the token was not issued by.
    const { sql } = await twoCompanies();
    const unissued = 'cd'.repeat(32);
    await expect(
      under(sql, { 'app.invitation': unissued }, (tx) =>
        tx.unsafe(`INSERT INTO invitation_tokens (token, company) VALUES ('${unissued}', 'B')`)
      )
    ).rejects.toMatchObject({ code: '42501' });
    const one = inviteKeyOf('one');
    const reclaimed = await under(sql, { 'app.invitation': one }, async (tx) => ({
      claimed: (await tx`INSERT INTO invitation_tokens (token, company) VALUES (${one}, 'A') ON CONFLICT DO NOTHING`)
        .count,
      company: (await tx<{ company: string }[]>`SELECT company FROM invitation_tokens`).map((r) => r.company)
    }));
    expect(reclaimed).toStrictEqual({ claimed: 0, company: ['A'] });
  });

  it("AN INVITATION HOLDS ONLY ITS OWN SEAT'S CLAIM, NEVER A MEMBER'S SEND CLAIM", async () => {
    // RED WHEN: an invitation's transaction reads, takes or releases a claim other than its own seat's.
    const { owner, store } = await twoCompanies();
    const [held] = await owner<{ position: string }[]>`
      SELECT position FROM company_claims WHERE company = 'A' AND key = 'a-claim'`;
    const seat = store.invitation((await store.openInvitation(inviteKeyOf('one')))!.scope);
    await seat.releaseClaim('a-claim', Number(held!.position));
    expect(typeof (await seat.holdSeat(60_000))).toBe('number');
    const kept = await owner<{ key: string }[]>`SELECT key FROM company_claims WHERE company = 'A' ORDER BY key`;
    expect(kept.map((r) => r.key)).toStrictEqual(['a-claim', seat.seatKey]);
  });
});
