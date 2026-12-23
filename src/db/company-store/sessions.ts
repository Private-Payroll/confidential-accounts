/** The statements that read and write a sign-in's row, each keyed on its token's hash or on its own person. */
import type { TransactionSql } from 'postgres';
import { toHex } from 'vaults-core/core/crypto.js';

import { tokenHash, type WhyNotLive } from '../../core/sessions.js';
import type { CompanyStore, LookupScope, PersonScope } from '../company-store.js';

/** The hash a sign-in's row is keyed on; the token itself is never kept. */
export const sessionHashOf = (token: string): Buffer => Buffer.from(tokenHash(token));

/** Runs `fn` with the token's hash in the lookup of the sign-in `token` names, keyed as the sessions policy decodes it. */
export const bySession = <T>(
  store: Pick<CompanyStore, 'lookupBy'>,
  token: string,
  fn: (s: LookupScope, hash: Buffer) => Promise<T>
): Promise<T> => {
  const hash = sessionHashOf(token);
  return store.lookupBy('app.session', toHex(hash), (s) => fn(s, hash));
};

/** A row of the sessions table as a list of a person's sign-ins reads it. */
export interface SessionRow {
  readonly token_hash: Uint8Array;
  readonly issued_at: Date;
  readonly expires_at: Date;
  readonly user_agent: string | null;
}

/** The person a live session's token hash names, or null. */
export const liveSessionIn = async (sql: TransactionSql, hash: Buffer, now: Date): Promise<string | null> => {
  // The conditions live in the WHERE, not in code after the read: every signed-in request rests on this one check.
  const rows = await sql<{ user_id: string }[]>`
    SELECT user_id FROM sessions
    WHERE token_hash = ${hash}
      AND revoked_at IS NULL
      AND expires_at > ${now}
  `;
  return rows[0]?.user_id ?? null;
};

/** Why a token's session is not live, read from its own row's `revoked_at`. */
export const whyNotIn = async (sql: TransactionSql, hash: Buffer): Promise<WhyNotLive> => {
  const rows = await sql<{ revoked_at: Date | null }[]>`
    SELECT revoked_at FROM sessions
    WHERE token_hash = ${hash}
  `;
  return rows[0]?.revoked_at ? 'revoked' : 'unknown-or-expired';
};

/** When a live session was issued and when it runs out. */
export const liveTimesIn = async (
  sql: TransactionSql,
  hash: Buffer,
  now: Date
): Promise<{ readonly issuedAt: Date; readonly expiresAt: Date } | null> => {
  const [row] = await sql<{ issued_at: Date; expires_at: Date }[]>`
    SELECT issued_at, expires_at FROM sessions
    WHERE token_hash = ${hash} AND revoked_at IS NULL AND expires_at > ${now}
  `;
  return row === undefined ? null : { issuedAt: new Date(row.issued_at), expiresAt: new Date(row.expires_at) };
};

/** Moves a live session's expiry out to `to`, never shortening it; whether it moved. */
export const extendIn = async (sql: TransactionSql, hash: Buffer, now: Date, to: Date): Promise<boolean> =>
  (
    await sql`
      UPDATE sessions SET expires_at = ${to}
      WHERE token_hash = ${hash} AND revoked_at IS NULL AND expires_at > ${now} AND expires_at < ${to}
      RETURNING expires_at
    `
  ).length === 1;

/** Ends the sign-in of one token hash. */
export const revokeIn = async (sql: TransactionSql, hash: Buffer, now: Date): Promise<void> => {
  await sql`UPDATE sessions SET revoked_at = ${now} WHERE token_hash = ${hash} AND revoked_at IS NULL`;
};

/** Keeps a new session for the scope's person, by its token's hash. */
export const issueIn = async (
  s: PersonScope,
  row: { readonly hash: Buffer; readonly now: Date; readonly expiresAt: Date; readonly userAgent: string | null }
): Promise<void> => {
  await s.sql`
    INSERT INTO sessions (token_hash, user_id, issued_at, expires_at, user_agent)
    VALUES (${row.hash}, ${s.person}, ${row.now}, ${row.expiresAt}, ${row.userAgent})
  `;
};

/** Ends the person's own sign-in whose hash starts with `id`; whether one was ended. */
export const revokeByHandleIn = async (s: PersonScope, id: string, chars: number, now: Date): Promise<boolean> => {
  // The `user_id` clause is the security property; the handle only picks a row.
  const rows = await s.sql<{ n: string }[]>`
    WITH gone AS (
      UPDATE sessions SET revoked_at = ${now}
      WHERE user_id = ${s.person}
        AND left(encode(token_hash, 'hex'), ${chars}) = ${id}
        AND revoked_at IS NULL
      RETURNING 1
    ) SELECT count(*)::text AS n FROM gone
  `;
  return Number(rows[0]?.n ?? 0) > 0;
};

/** Ends every live sign-in of the person but the one whose hash is `except`; how many were ended. */
export const revokeAllIn = async (s: PersonScope, except: Buffer, now: Date): Promise<number> => {
  const rows = await s.sql<{ count: string }[]>`
    WITH gone AS (
      UPDATE sessions SET revoked_at = ${now}
      WHERE user_id = ${s.person} AND revoked_at IS NULL AND token_hash <> ${except}
      RETURNING 1
    ) SELECT count(*)::text AS count FROM gone
  `;
  return Number(rows[0]?.count ?? 0);
};

/** The person's live sign-ins, oldest first. */
export const liveSessionsIn = (s: PersonScope, now: Date): Promise<SessionRow[]> =>
  s.sql<SessionRow[]>`
    SELECT token_hash, issued_at, expires_at, user_agent FROM sessions
    WHERE user_id = ${s.person} AND revoked_at IS NULL AND expires_at > ${now}
    ORDER BY issued_at
  `;
