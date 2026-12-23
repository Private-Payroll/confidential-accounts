/** Sign-ins kept in the database, where each outlives a restart of the service. */
import type { Sql } from 'postgres';
import { toHex } from 'vaults-core/core/crypto.js';

import {
  DEFAULT_TTL_HOURS,
  HANDLE_CHARS,
  handleOf,
  newToken,
  renewedExpiry,
  type SessionStore
} from '../core/sessions.js';
import { CompanyStore, type LookupScope, type PersonScope } from './company-store.js';
import {
  bySession,
  extendIn,
  issueIn,
  liveSessionsIn,
  liveTimesIn,
  revokeAllIn,
  revokeByHandleIn,
  revokeIn,
  sessionHashOf
} from './company-store/sessions.js';
import type { PersonScopeOf } from './scopes.js';

/** Sign-ins kept in the database: a token is read only through the check that signs a request in. */
export class PostgresSessionStore implements SessionStore {
  constructor(private readonly sql: Sql) {}

  private store(): Promise<CompanyStore> {
    return CompanyStore.open(this.sql);
  }

  private async bySession<T>(token: string, fn: (s: LookupScope, hash: Buffer) => Promise<T>): Promise<T> {
    return bySession(await this.store(), token, fn);
  }

  private async as<T>(person: PersonScopeOf, fn: (s: PersonScope) => Promise<T>): Promise<T> {
    return (await this.store()).asPersonIn(person, fn);
  }

  async issue(person: PersonScopeOf, opts: { ttlHours?: number; userAgent?: string | null; now?: Date } = {}) {
    const now = opts.now ?? new Date();
    const token = newToken();
    const expiresAt = new Date(now.getTime() + (opts.ttlHours ?? DEFAULT_TTL_HOURS) * 3600_000);
    const row = { hash: sessionHashOf(token), now, expiresAt, userAgent: opts.userAgent ?? null };
    await this.as(person, (s) => issueIn(s, row));
    return { token, expiresAt: expiresAt.toISOString() };
  }

  renew(token: string, now = new Date()): Promise<string | null> {
    return this.bySession(token, async ({ sql }, hash) => {
      const live = await liveTimesIn(sql, hash, now);
      const to = live === null ? null : renewedExpiry(live.issuedAt, live.expiresAt, now);
      return to !== null && (await extendIn(sql, hash, now, to)) ? to.toISOString() : null;
    });
  }

  async revoke(token: string, now = new Date()): Promise<void> {
    await this.bySession(token, ({ sql }, hash) => revokeIn(sql, hash, now));
  }

  revokeSession(person: PersonScopeOf, id: string, now = new Date()): Promise<boolean> {
    return this.as(person, (s) => revokeByHandleIn(s, id, HANDLE_CHARS, now));
  }

  revokeAll(person: PersonScopeOf, opts: { except?: string; now?: Date } = {}): Promise<number> {
    const except = opts.except ? sessionHashOf(opts.except) : Buffer.alloc(0);
    return this.as(person, (s) => revokeAllIn(s, except, opts.now ?? new Date()));
  }

  async list(person: PersonScopeOf, opts: { current?: string; now?: Date } = {}) {
    const rows = await this.as(person, (s) => liveSessionsIn(s, opts.now ?? new Date()));
    const currentKey = opts.current ? toHex(sessionHashOf(opts.current)) : null;
    return rows.map((r) => ({
      id: handleOf(new Uint8Array(r.token_hash)),
      issuedAt: new Date(r.issued_at).toISOString(),
      expiresAt: new Date(r.expires_at).toISOString(),
      userAgent: r.user_agent ?? null,
      current: toHex(new Uint8Array(r.token_hash)) === currentKey
    }));
  }
}
