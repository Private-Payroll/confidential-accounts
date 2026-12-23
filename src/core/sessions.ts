/** Sign-ins that can be revoked: a random token handed out once, and a row keyed by its sha256 that decides whether it is live. */
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes, toHex } from 'vaults-core/core/crypto.js';

import type { PersonScopeOf } from '../db/scopes.js';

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
  /** Issues a sign-in to the person a check made `person` for. */
  issue(
    person: PersonScopeOf,
    opts?: { ttlHours?: number; userAgent?: string | null; now?: Date }
  ): Promise<IssuedSession>;

  /** Ends one session. Idempotent: revoking a dead session is not an error. */
  revoke(token: string, now?: Date): Promise<void>;

  /**
   * Ends one sign-in by the id `list` hands out (a device not in hand), answering whether a live one was ended.
   * Warning: an id is a shown handle, not a credential; the person's scope is what keeps it from ending a stranger's sign-in.
   */
  revokeSession(person: PersonScopeOf, id: string, now?: Date): Promise<boolean>;

  /** Ends every session for a user except, optionally, the one making the request. */
  revokeAll(person: PersonScopeOf, opts?: { except?: string; now?: Date }): Promise<number>;

  list(person: PersonScopeOf, opts?: { current?: string; now?: Date }): Promise<SessionSummary[]>;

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

/** The expiry a sign-in in use is renewed to, or null when it is not renewed. */
export const renewedExpiry = (issuedAt: Date, expiresAt: Date, now: Date): Date | null => {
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
export const HANDLE_CHARS = 12;

/** The handle a sign-in is shown by. */
export const handleOf = (hash: Uint8Array) => toHex(hash).slice(0, HANDLE_CHARS);

export const newToken = (): string => toHex(randomBytes(TOKEN_BYTES));
