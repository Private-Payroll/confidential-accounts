// The service's login cannot step around row-level security, and only the backup login may.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { freshDatabase } from '../testing/fresh-store.js';
import { sourcesIn } from '../testing/table-writes.js';
import { TEST_LOGINS, TEST_SERVER_USER } from '../testing/test-database.js';
import {
  assertTheServiceLogin,
  asTheServiceRuns,
  DatabaseLoginRefused,
  type LoginRefusal,
  threeRolesRefusal
} from './database-roles.js';

/** The views of non-content columns the service reads across every company. */
const SYSTEM_VIEWS = ['company_contracts', 'store_records_held', 'user_ids'] as const;

const refusalOf = (done: Promise<void>): Promise<LoginRefusal | 'admitted'> =>
  done.then(
    () => 'admitted',
    (e: unknown) => {
      if (e instanceof DatabaseLoginRefused) return e.why;
      throw e;
    }
  );

describe('the start check on the login the store is opened with', () => {
  it('ADMITS THE SERVICE LOGIN, AND REFUSES A SUPERUSER, THE BACKUP LOGIN AND A PROCESS HOLDING THE OWNER’S URL', async () => {
    // RED WHEN: the store opens on a login row-level security does not bind, or beside the schema owner's url.
    const { sql, owner } = await freshDatabase();
    expect(await refusalOf(assertTheServiceLogin(sql, {}))).toBe('admitted');
    expect(await refusalOf(assertTheServiceLogin(owner, {}))).toBe('superuser');
    const asBackup = await owner.begin(async (tx) => {
      await tx`SET LOCAL ROLE ${tx(TEST_LOGINS.backup.user)}`;
      return refusalOf(assertTheServiceLogin(tx, {}));
    });
    expect(asBackup).toBe('bypasses-row-security');
    for (const name of ['MIGRATION_DATABASE_URL', 'BACKUP_DATABASE_URL'])
      expect(await refusalOf(assertTheServiceLogin(sql, { [name]: 'postgres://another@db/x' }))).toBe(
        'holds-another-login'
      );
  });

  it("REFUSES THE TABLES' OWNER, AND A LOGIN THAT MAY ONLY SET ITSELF TO THE OWNER WITHOUT INHERITING ITS RIGHTS", async () => {
    // RED WHEN: a login that owns a table, or may become its owner by SET ROLE, is taken for the service's.
    const { owner, name } = await freshDatabase();
    const tag = name.replace(/[^a-z0-9_]/gu, '');
    const [holder, member] = [`t_owner_${tag}`, `t_member_${tag}`];
    await owner.unsafe(`CREATE ROLE ${holder} NOLOGIN; CREATE ROLE ${member} NOLOGIN`);
    try {
      await owner.unsafe(
        `ALTER TABLE store_network OWNER TO ${holder}; GRANT ${holder} TO ${member} WITH INHERIT FALSE`
      );
      const as = (role: string) =>
        owner.begin(async (tx) => {
          await tx`SET LOCAL ROLE ${tx(role)}`;
          return refusalOf(assertTheServiceLogin(tx, {}));
        });
      expect(await as(holder)).toBe('table-owner');
      expect(await as(member)).toBe('table-owner');
    } finally {
      await owner.unsafe(`ALTER TABLE store_network OWNER TO CURRENT_USER; DROP ROLE ${member}; DROP ROLE ${holder}`);
    }
  });

  it('REFUSES A LOGIN THAT MAY SET ITSELF TO A ROLE NO ROW-LEVEL SECURITY BINDS, OWNS A TABLE IN ANY SCHEMA, OR WRITES A VIEW', async () => {
    // RED WHEN: a login that may SET ROLE past the wall, owns a table elsewhere, or writes a view or its column is taken.
    const { owner, name } = await freshDatabase();
    const tag = name.replace(/[^a-z0-9_]/gu, '');
    const roleNamed = (r: string) => `t_${r}_${tag}`;
    const [climber, keeper, writer, column, inserter] = [
      roleNamed('climb'),
      roleNamed('keep'),
      roleNamed('write'),
      roleNamed('column'),
      roleNamed('insert')
    ] as const;
    await owner.unsafe([climber, keeper, writer, column, inserter].map((r) => `CREATE ROLE ${r} NOLOGIN`).join('; '));
    try {
      await owner.unsafe(
        `GRANT ${TEST_LOGINS.backup.user} TO ${climber} WITH INHERIT FALSE; CREATE SCHEMA s_${tag};
         CREATE TABLE s_${tag}.kept (id int); ALTER TABLE s_${tag}.kept OWNER TO ${keeper};
         GRANT INSERT ON company_contracts TO ${writer}; GRANT UPDATE (company) ON company_contracts TO ${column};
         GRANT INSERT (company) ON company_contracts TO ${inserter}`
      );
      const as = (role: string) =>
        owner.begin(async (tx) => {
          await tx`SET LOCAL ROLE ${tx(role)}`;
          return refusalOf(assertTheServiceLogin(tx, {}));
        });
      expect([
        await as(climber),
        await as(keeper),
        await as(writer),
        await as(column),
        await as(inserter)
      ]).toStrictEqual(['may-become-unbound', 'table-owner', 'writes-a-view', 'writes-a-view', 'writes-a-view']);
    } finally {
      await owner.unsafe(
        `DROP SCHEMA s_${tag} CASCADE; REVOKE ALL ON company_contracts FROM ${writer}, ${column}, ${inserter};
         DROP ROLE ${climber}; DROP ROLE ${keeper}; DROP ROLE ${writer}; DROP ROLE ${column}; DROP ROLE ${inserter}`
      );
    }
  });
});

describe('the door that sets a database up', () => {
  it('RUNS THE SUITE WITHOUT THE OWNER’S OR THE BACKUP’S URL, AND REFUSES TWO OF THE THREE LOGINS BEING ONE ROLE', () => {
    // RED WHEN: a child run as the service inherits a login it never holds, or one role is made both owner and service.
    expect(
      asTheServiceRuns({ MIGRATION_DATABASE_URL: 'o', BACKUP_DATABASE_URL: 'b', DATABASE_URL: 's', PATH: 'p' })
    ).toStrictEqual({ DATABASE_URL: 's', PATH: 'p' });
    const url = (role: string) => `postgres://${role}:pw@db.example/payroll`;
    expect(threeRolesRefusal({ service: url('svc'), backup: url('bak'), owner: url('own') })).toBeNull();
    for (const [service, backup, owner] of [
      ['own', 'bak', 'own'],
      ['svc', 'svc', 'own'],
      ['svc', 'bak', 'bak']
    ] as const)
      expect(threeRolesRefusal({ service: url(service), backup: url(backup), owner: url(owner) })).toMatch(
        /three different roles/u
      );
  });
});

describe('the logins the provisioning makes', () => {
  it('ONLY THE BACKUP LOGIN BYPASSES ROW-LEVEL SECURITY', async () => {
    // RED WHEN: the service login holds BYPASSRLS, or the backup login does not.
    const { owner } = await freshDatabase();
    const bypass = await owner<{ r: string }[]>`
      SELECT rolname AS r FROM pg_roles WHERE rolbypassrls AND NOT rolsuper AND rolname = ANY(${[TEST_LOGINS.service.user, TEST_LOGINS.backup.user]})`;
    expect(bypass.map((x) => x.r)).toStrictEqual([TEST_LOGINS.backup.user]);
  });

  it("THIS DATABASE'S ACL GRANTS CONNECT TO THE TWO LOGINS AND THE TABLES' OWNER ONLY, EVEN WHEN ANOTHER ROLE OWNS IT", async () => {
    // RED WHEN: PUBLIC keeps CONNECT here, or the tables' owner loses it to a database owned by another role.
    const { owner, name } = await freshDatabase();
    await owner.unsafe(`ALTER DATABASE ${name} OWNER TO ${TEST_LOGINS.backup.user}`);
    await owner`SELECT only_the_logins_connect(${TEST_LOGINS.service.user}, ${TEST_LOGINS.backup.user})`;
    const connect = await owner<{ grantee: string }[]>`
      SELECT DISTINCT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee
      FROM pg_database d, aclexplode(d.datacl) a
      WHERE d.datname = current_database() AND a.privilege_type = 'CONNECT' ORDER BY 1`;
    expect(connect.map((x) => x.grantee)).toStrictEqual(
      [TEST_LOGINS.backup.user, TEST_LOGINS.service.user, TEST_SERVER_USER].sort()
    );
  });

  it('THE BACKUP LOGIN READS EVERY SEQUENCE, THOSE MADE AFTER PROVISIONING INCLUDED', async () => {
    // RED WHEN: the backup login cannot read an identity sequence, so a dump of the store cannot restore it.
    const { owner } = await freshDatabase();
    await owner`CREATE TABLE later_numbered (n bigint GENERATED ALWAYS AS IDENTITY)`;
    const read = await owner.begin(async (tx) => {
      await tx`SET LOCAL ROLE ${tx(TEST_LOGINS.backup.user)}`;
      const sequences = await tx<{ s: string }[]>`
        SELECT c.relname AS s FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'S' ORDER BY 1`;
      for (const { s } of sequences) await tx.unsafe(`SELECT last_value FROM ${s}`);
      return sequences.map((r) => r.s);
    });
    expect(read).toContain('manifest_entries_ordinal_seq');
    expect(read).toContain('later_numbered_n_seq');
  });

  it('THE ONLY VIEWS ARE THE THREE SYSTEM VIEWS, AND NO FUNCTION RUNS WITH ITS OWNER’S RIGHTS', async () => {
    // RED WHEN: a migration adds a view or a SECURITY DEFINER function, a read of every company's rows around the wall.
    const { owner } = await freshDatabase();
    const views = await owner<{ v: string }[]>`
      SELECT c.relname AS v FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm') ORDER BY 1`;
    expect(views.map((r) => r.v)).toStrictEqual([...SYSTEM_VIEWS]);
    const definers = await owner<{ f: string }[]>`
      SELECT p.proname AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prosecdef`;
    expect(definers.map((r) => r.f)).toStrictEqual([]);
  });

  it('THE SERVICE LOGIN READS EVERY VIEW AND WRITES THROUGH NONE, AND ONLY READS THE MIGRATIONS APPLIED', async () => {
    // RED WHEN: a view of every company's rows takes a write from the service, which would write past its scope.
    const { sql } = await freshDatabase();
    const writable = await sql<{ v: string }[]>`
      SELECT c.relname AS v FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
        AND (has_any_column_privilege(c.oid, 'INSERT') OR has_any_column_privilege(c.oid, 'UPDATE')
          OR has_table_privilege(c.oid, 'DELETE') OR NOT has_table_privilege(c.oid, 'SELECT'))`;
    expect(writable.map((x) => x.v)).toStrictEqual([]);
    const [migrations] = await sql<{ write: boolean; read: boolean }[]>`
      SELECT has_table_privilege('schema_migrations', 'INSERT') AS write, has_table_privilege('schema_migrations', 'SELECT') AS read`;
    expect({ ...migrations }).toStrictEqual({ write: false, read: true });
  });

  it('HOLDS A MATERIALIZED VIEW TO A READ, AND LETS THE SERVICE CHANGE A SIGN-IN ONLY BY ITS EXPIRY AND REVOCATION', async () => {
    // RED WHEN: provisioning leaves a write on a materialized view, or any column of a sign-in but those two to the service.
    const { owner, sql } = await freshDatabase();
    await owner`CREATE MATERIALIZED VIEW every_label AS SELECT label FROM company_labels`;
    await owner`GRANT ALL ON every_label TO ${owner(TEST_LOGINS.service.user)}`;
    await owner`SELECT provision_logins(${TEST_LOGINS.service.user}, ${TEST_LOGINS.service.password},
      ${TEST_LOGINS.backup.user}, ${TEST_LOGINS.backup.password})`;
    const [rights] = await sql<{ view: boolean; whole: boolean; columns: string[] }[]>`
      SELECT has_table_privilege('every_label', 'INSERT') AS view, has_table_privilege('sessions', 'UPDATE') AS whole,
        ARRAY(SELECT attname::text FROM pg_attribute WHERE attrelid = 'sessions'::regclass AND attnum > 0
              AND has_column_privilege('sessions', attname, 'UPDATE') ORDER BY attname) AS columns`;
    expect({ ...rights }).toStrictEqual({ view: false, whole: false, columns: ['expires_at', 'revoked_at'] });
  });

  it("A DATABASE CLONED FROM THE TEMPLATE KEEPS ITS TABLES' OWNER AND THE SERVICE'S RIGHTS", async () => {
    // RED WHEN: a clone loses the template's owners or grants, so a test runs under rights the service never has.
    const { owner, sql } = await freshDatabase();
    const [kept] = await owner<
      { o: string }[]
    >`SELECT pg_get_userbyid(relowner) AS o FROM pg_class WHERE oid = 'companies'::regclass`;
    expect(kept?.o).toBe(TEST_SERVER_USER);
    const [can] = await sql<{ can: boolean }[]>`SELECT has_table_privilege('companies', 'INSERT') AS can`;
    expect({ ...can }).toStrictEqual({ can: true });
  });
});

describe('a scope lives only as long as its transaction', () => {
  it('NO SOURCE SETS A SETTING FOR THE WHOLE SESSION', () => {
    // RED WHEN: a set_config or a SET of a scope's setting outlives its transaction, so a pooled connection carries it.
    const root = new URL('../..', import.meta.url).pathname;
    const lasting = sourcesIn(root)
      .filter((f) => f.startsWith('src/'))
      .filter((f) =>
        /set_config\([^)]*,\s*false\s*\)|\bSET\s+(?:SESSION\s+)?app\./iu.test(readFileSync(root + f, 'utf8'))
      );
    expect(lasting).toStrictEqual([]);
  });
});
