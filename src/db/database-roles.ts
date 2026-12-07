// The logins the service and its backups connect as, and the check that the service's own cannot step around row-level security.
import type { Sql } from 'postgres';
import { z } from 'zod';

import type { RecordsQuery } from './durable-commits.js';

/** The two logins the provisioning makes, each with its password. */
export interface Logins {
  readonly service: { readonly user: string; readonly password: string };
  readonly backup: { readonly user: string; readonly password: string };
}

/** The settings that name a login the service never holds: the schema owner's and the backup's. */
export const URLS_THE_SERVICE_NEVER_HOLDS = ['MIGRATION_DATABASE_URL', 'BACKUP_DATABASE_URL'] as const;

/** `env` without the settings that name a login the service never holds, for a process that runs as the service does. */
export const asTheServiceRuns = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(env).filter(([name]) => !(URLS_THE_SERVICE_NEVER_HOLDS as readonly string[]).includes(name))
  );

/** The role a connection url signs in as. */
const roleOf = (url: string): string => decodeURIComponent(new URL(url).username);

/** Null when the service's, the backup's and the schema owner's urls name three different roles; otherwise why not. */
export const threeRolesRefusal = (urls: {
  readonly service: string;
  readonly backup: string;
  readonly owner: string;
}): string | null =>
  new Set([roleOf(urls.service), roleOf(urls.backup), roleOf(urls.owner)]).size === 3
    ? null
    : "DATABASE_URL, BACKUP_DATABASE_URL and MIGRATION_DATABASE_URL must name three different roles: the service's, the backup's and the schema owner's.";

/** Why a login was refused as the service's. */
export type LoginRefusal =
  | 'superuser'
  | 'bypasses-row-security'
  | 'may-become-unbound'
  | 'table-owner'
  | 'writes-a-view'
  | 'holds-another-login';

const RESOLVES: Readonly<Record<LoginRefusal, string>> = {
  superuser: 'it is a superuser, which no row-level security binds',
  'bypasses-row-security': 'it has BYPASSRLS, which only the backup login may hold',
  'may-become-unbound': 'it may become a superuser or a role with BYPASSRLS by SET ROLE',
  'table-owner': "it owns, or may become, a table's owner, whom row-level security does not bind",
  'writes-a-view': "it may write through a view, which reads every company's rows as the view's owner",
  'holds-another-login': `this process holds ${URLS_THE_SERVICE_NEVER_HOLDS.join(' or ')}, a login the service never holds`
};

/** The service was handed a login, or a setting, that could read or write past its scope. */
export class DatabaseLoginRefused extends Error {
  constructor(
    readonly why: LoginRefusal,
    readonly login: string
  ) {
    super(
      `the database login ${login} was refused as the service's: ${RESOLVES[why]}. Nothing was read or written. ` +
        "What resolves it: point DATABASE_URL at the service login the database setup made, and keep the owner's and the backup's URLs out of the service."
    );
    this.name = 'DatabaseLoginRefused';
  }
}

const loginRow = z.array(
  z.object({
    login: z.string(),
    rolsuper: z.boolean(),
    rolbypassrls: z.boolean(),
    climbs: z.boolean(),
    owns: z.boolean(),
    writes: z.boolean()
  })
);

/**
 * Refuses a login that row-level security would not bind, and a process that holds a login the service never holds.
 * @throws DatabaseLoginRefused
 */
export async function assertTheServiceLogin(sql: RecordsQuery, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const [row] = loginRow.parse(
    await sql`
    WITH kept AS (
      SELECT c.oid, c.relkind, c.relowner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname <> 'information_schema' AND left(n.nspname, 3) <> 'pg_' AND c.relkind IN ('r', 'p', 'v', 'm'))
    SELECT r.rolname AS login, r.rolsuper, r.rolbypassrls,
      EXISTS (SELECT 1 FROM pg_roles u WHERE u.oid <> r.oid AND (u.rolsuper OR u.rolbypassrls)
              AND pg_has_role(r.oid, u.oid, 'MEMBER')) AS climbs,
      EXISTS (SELECT 1 FROM kept k WHERE pg_has_role(r.oid, k.relowner, 'MEMBER')) AS owns,
      EXISTS (SELECT 1 FROM kept k WHERE k.relkind IN ('v', 'm') AND (has_any_column_privilege(r.oid, k.oid, 'INSERT')
              OR has_any_column_privilege(r.oid, k.oid, 'UPDATE') OR has_table_privilege(r.oid, k.oid, 'DELETE')
              OR has_table_privilege(r.oid, k.oid, 'TRUNCATE'))) AS writes
    FROM pg_roles r WHERE r.rolname = current_user`
  );
  if (row === undefined)
    throw new Error('the database did not say which login this is, so nothing was read or written.');
  if (row.rolsuper) throw new DatabaseLoginRefused('superuser', row.login);
  if (row.rolbypassrls) throw new DatabaseLoginRefused('bypasses-row-security', row.login);
  if (row.climbs) throw new DatabaseLoginRefused('may-become-unbound', row.login);
  if (row.owns) throw new DatabaseLoginRefused('table-owner', row.login);
  if (row.writes) throw new DatabaseLoginRefused('writes-a-view', row.login);
  if (URLS_THE_SERVICE_NEVER_HOLDS.some((name) => (env[name] ?? '') !== ''))
    throw new DatabaseLoginRefused('holds-another-login', row.login);
}

/** Makes or updates the service and backup logins and their rights on this database; run as a superuser after migrating. */
export async function provisionLogins(owner: Sql, logins: Logins): Promise<void> {
  await owner`SELECT provision_logins(${logins.service.user}, ${logins.service.password},
    ${logins.backup.user}, ${logins.backup.password})`;
}
