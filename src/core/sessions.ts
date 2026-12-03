/** Sign-ins that can be revoked: a random token handed out once, and a row keyed by its sha256 that decides whether it is live. */
import { sha256 } from '@noble/hashes/sha2.js';
import type { Sql } from 'postgres';

import { randomBytes, toHex } from './crypto.js';

export interface IssuedSession {
  /** Returned to the client ONCE. Never stored, never logged, never recoverable. */
  token: string;
  expiresAt: string;
}

/** What a sign-in looks like to the person who owns it. Never includes the token. */
export interface SessionSummary {
  id: string;
  issuedAt: string;
  expiresAt: string;
  userAgent: string | null;
  current: boolean;
}

export type WhyNotLive = 'revoked' | 'unknown-or-expired';

export interface SessionStore {
  issue(userId: string, opts?: { ttlHours?: number; userAgent?: string | null; now?: Date }): Promise<IssuedSession>;

  /** The user id, or null for unknown, expired and revoked alike, so no caller can tell them apart; `whyNot` tells the log. */
  resolve(token: string, now?: Date): Promise<string | null>;

  /** Why `resolve` said null, read from the row's own `revoked_at`: for the service's log of a 401, never sent to the caller. */
  whyNot(token: string): Promise<WhyNotLive>;

  /** Ends one session. Idempotent: revoking a dead session is not an error. */
  revoke(token: string, now?: Date): Promise<void>;

  /**
   * Ends one sign-in by the id `list` hands out (a device not in hand), answering whether a live one was ended.
   * Warning: an id is a shown handle, not a credential; `userId` is what keeps it from ending a stranger's sign-in.
   */
  revokeSession(userId: string, id: string, now?: Date): Promise<boolean>;

  /** Ends every session for a user except, optionally, the one making the request. */
  revokeAll(userId: string, opts?: { except?: string; now?: Date }): Promise<number>;

  list(userId: string, opts?: { current?: string; now?: Date }): Promise<SessionSummary[]>;

  /** Housekeeping. Nothing depends on it: an expired row is refused on read. */
  sweep(now?: Date): Promise<number>;

  /**
   * Gives a live sign-in a fresh lifetime when less than `RENEW_WHEN_LEFT_HOURS` is left, never past `MAX_LIFETIME_HOURS`.
   * @returns the new expiry, or null when nothing was extended.
   */
  renew(token: string, now?: Date): Promise<string | null>;
}

const TOKEN_BYTES = 32;
export const DEFAULT_TTL_HOURS = 12;
export const RENEW_WHEN_LEFT_HOURS = 6;
export const MAX_LIFETIME_HOURS = 24 * 7;

const renewedExpiry = (issuedAt: Date, expiresAt: Date, now: Date): Date | null => {
  if (expiresAt.getTime() - now.getTime() >= RENEW_WHEN_LEFT_HOURS * 3600_000) return null;
  const to = Math.min(now.getTime() + DEFAULT_TTL_HOURS * 3600_000, issuedAt.getTime() + MAX_LIFETIME_HOURS * 3600_000);
  return to > expiresAt.getTime() ? new Date(to) : null;
};

/**
 * The lookup key: a hash, so a leaked table holds no working token.
 * No salt: the token is 32 random bytes, and a salt per row would make every lookup read every row.
 */
export const tokenHash = (token: string): Uint8Array => sha256(Buffer.from(token, 'utf8'));

/** A short handle shown to the owner in place of the token: 48 bits of the hash, never a credential (`revokeSession`). */
const HANDLE_CHARS = 12;
const handleOf = (hash: Uint8Array) => toHex(hash).slice(0, HANDLE_CHARS);

export const newToken = (): string => toHex(randomBytes(TOKEN_BYTES));

/** A row of the sessions table as `list` reads it. */
interface SessionRow {
  readonly token_hash: Uint8Array;
  readonly issued_at: Date;
  readonly expires_at: Date;
  readonly user_agent: string | null;
}

/** Sign-ins kept in the database, where each outlives a restart of the service. */
export class PostgresSessionStore implements SessionStore {
  constructor(private readonly sql: Sql) {}

  async issue(userId: string, opts: { ttlHours?: number; userAgent?: string | null; now?: Date } = {}) {
    const now = opts.now ?? new Date();
    const token = newToken();
    const expiresAt = new Date(now.getTime() + (opts.ttlHours ?? DEFAULT_TTL_HOURS) * 3600_000);
    await this.sql`
      INSERT INTO sessions (token_hash, user_id, issued_at, expires_at, user_agent)
      VALUES (${Buffer.from(tokenHash(token))}, ${userId}, ${now}, ${expiresAt},
              ${opts.userAgent ?? null})
    `;
    return { token, expiresAt: expiresAt.toISOString() };
  }

  async resolve(token: string, now = new Date()) {
    // The conditions live in the WHERE, not in code after the read: every signed-in request rests on this one check.
    const rows = await this.sql<{ user_id: string }[]>`
      SELECT user_id FROM sessions
      WHERE token_hash = ${Buffer.from(tokenHash(token))}
        AND revoked_at IS NULL
        AND expires_at > ${now}
    `;
    return rows[0]?.user_id ?? null;
  }

  async whyNot(token: string): Promise<WhyNotLive> {
    const rows = await this.sql<{ revoked_at: Date | null }[]>`
      SELECT revoked_at FROM sessions
      WHERE token_hash = ${Buffer.from(tokenHash(token))}
    `;
    return rows[0]?.revoked_at ? 'revoked' : 'unknown-or-expired';
  }

  async renew(token: string, now = new Date()) {
    const hash = Buffer.from(tokenHash(token));
    const rows = await this.sql<{ issued_at: Date; expires_at: Date }[]>`
      SELECT issued_at, expires_at FROM sessions
      WHERE token_hash = ${hash} AND revoked_at IS NULL AND expires_at > ${now}
    `;
    if (!rows[0]) return null;
    const to = renewedExpiry(new Date(rows[0].issued_at), new Date(rows[0].expires_at), now);
    if (to === null) return null;
    const done = await this.sql<{ expires_at: Date }[]>`
      UPDATE sessions SET expires_at = ${to}
      WHERE token_hash = ${hash} AND revoked_at IS NULL AND expires_at > ${now} AND expires_at < ${to}
      RETURNING expires_at
    `;
    return done[0] ? to.toISOString() : null;
  }

  async revoke(token: string, now = new Date()) {
    await this.sql`
      UPDATE sessions SET revoked_at = ${now}
      WHERE token_hash = ${Buffer.from(tokenHash(token))} AND revoked_at IS NULL
    `;
  }

  async revokeSession(userId: string, id: string, now = new Date()) {
    // The `user_id` clause is the security property; the handle only picks a row.
    const rows = await this.sql<{ n: string }[]>`
      WITH gone AS (
        UPDATE sessions SET revoked_at = ${now}
        WHERE user_id = ${userId}
          AND left(encode(token_hash, 'hex'), ${HANDLE_CHARS}) = ${id}
          AND revoked_at IS NULL
        RETURNING 1
      ) SELECT count(*)::text AS n FROM gone
    `;
    return Number(rows[0]?.n ?? 0) > 0;
  }

  async revokeAll(userId: string, opts: { except?: string; now?: Date } = {}) {
    const now = opts.now ?? new Date();
    const except = opts.except ? Buffer.from(tokenHash(opts.except)) : Buffer.alloc(0);
    const rows = await this.sql<{ count: string }[]>`
      WITH gone AS (
        UPDATE sessions SET revoked_at = ${now}
        WHERE user_id = ${userId} AND revoked_at IS NULL AND token_hash <> ${except}
        RETURNING 1
      ) SELECT count(*)::text AS count FROM gone
    `;
    return Number(rows[0]?.count ?? 0);
  }

  async list(userId: string, opts: { current?: string; now?: Date } = {}) {
    const now = opts.now ?? new Date();
    const rows = await this.sql<SessionRow[]>`
      SELECT token_hash, issued_at, expires_at, user_agent FROM sessions
      WHERE user_id = ${userId} AND revoked_at IS NULL AND expires_at > ${now}
      ORDER BY issued_at
    `;
    const currentKey = opts.current ? toHex(tokenHash(opts.current)) : null;
    return rows.map((r) => {
      const key = toHex(new Uint8Array(r.token_hash));
      return {
        id: handleOf(new Uint8Array(r.token_hash)),
        issuedAt: new Date(r.issued_at).toISOString(),
        expiresAt: new Date(r.expires_at).toISOString(),
        userAgent: r.user_agent ?? null,
        current: key === currentKey
      };
    });
  }

  async sweep(now = new Date()) {
    const rows = await this.sql<{ count: string }[]>`
      WITH gone AS (DELETE FROM sessions WHERE expires_at <= ${now} RETURNING 1)
      SELECT count(*)::text AS count FROM gone
    `;
    return Number(rows[0]?.count ?? 0);
  }
}
