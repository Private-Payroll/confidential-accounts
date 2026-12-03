/** Counts attempts per door and caller in one database statement, so a METERED door that answers a stranger bounds every attempt. */
import type { Sql } from 'postgres';

/** What a caller needs to know: may this attempt proceed, and if not, for how long. */
export interface LimitDecision {
  allowed: boolean;
  /** Attempts recorded in the current window, including this one. */
  attempts: number;
  /** Seconds until the caller may try again. Zero when allowed. */
  retryAfterSeconds: number;
}

export interface LimitPolicy {
  /** Attempts permitted per window, per key. */
  max: number;
  /** Window length in seconds. */
  windowSeconds: number;
}

/**
 * What a scope the policy does not name is counted under, so a mistyped scope is metered, not waved through.
 * Warning: named rather than borrowed from a scope, so changing a scope's numbers never moves this one.
 */
export const FALLBACK_POLICY: LimitPolicy = { max: 10, windowSeconds: 15 * 60 };

/** Each door's own limit, so a person retrying is not taken for a script and a script is not hidden across doors. */
export const DEFAULT_POLICY: Record<string, LimitPolicy> = {
  /* Every wallet challenge and sign-in: above one person's need, since an office shares an address. */
  ip: { max: 60, windowSeconds: 15 * 60 },
  /* The invitation offer and filed-to doors answer a link's holder; keyed on the caller, never the token, or each guess
   * would be a bucket of its own. */
  'invite-offer': { max: 30, windowSeconds: 15 * 60 },
  /* A payee's own payslips: three requests per company opened, counted by where the request comes from. */
  payslips: { max: 60, windowSeconds: 15 * 60 }
};

export interface RateLimiter {
  /**
   * Records an attempt and says whether it may proceed.
   * Warning: counted before deciding, so a guess that turns out right is still counted.
   */
  record(scope: string, key: string, now?: Date): Promise<LimitDecision>;
}

/** Floors `now` to the start of its window, so a bucket is a primary key. */
export const windowStart = (now: Date, windowSeconds: number): Date =>
  new Date(Math.floor(now.getTime() / (windowSeconds * 1000)) * windowSeconds * 1000);

const decide = (attempts: number, policy: LimitPolicy, start: Date, now: Date): LimitDecision => {
  const allowed = attempts <= policy.max;
  const endsAt = start.getTime() + policy.windowSeconds * 1000;
  return {
    allowed,
    attempts,
    retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((endsAt - now.getTime()) / 1000))
  };
};

/**
 * The limiter on the database: the count is raised in one INSERT ... ON CONFLICT statement under the row's lock.
 * Warning: a read, add and write here would let a hundred attempts at once count as one.
 */
export class PostgresRateLimiter implements RateLimiter {
  constructor(
    private readonly sql: Sql,
    private readonly policy: Record<string, LimitPolicy> = DEFAULT_POLICY
  ) {}

  async record(scope: string, key: string, now = new Date()): Promise<LimitDecision> {
    const p = this.policy[scope] ?? FALLBACK_POLICY;
    const start = windowStart(now, p.windowSeconds);

    const rows = await this.sql<{ attempts: number }[]>`
      INSERT INTO login_attempts (scope, key, window_start, attempts)
      VALUES (${scope}, ${key}, ${start}, 1)
      ON CONFLICT (scope, key, window_start)
      DO UPDATE SET attempts = login_attempts.attempts + 1
      RETURNING attempts
    `;
    const counted = rows[0];
    if (counted === undefined)
      throw new Error('the attempt was not counted, so it is not allowed. Try again in a moment.');
    return decide(Number(counted.attempts), p, start, now);
  }

  /** Drops buckets whose window has passed; housekeeping only, since an old bucket is never read again. */
  async sweep(olderThan: Date): Promise<number> {
    const rows = await this.sql<{ count: string }[]>`
      WITH gone AS (DELETE FROM login_attempts WHERE window_start < ${olderThan} RETURNING 1)
      SELECT count(*)::text AS count FROM gone
    `;
    return Number(rows[0]?.count ?? 0);
  }
}
