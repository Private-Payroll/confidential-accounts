/** Sign-in sessions and the sealed key bundle a person keeps here, which this service cannot open. */
import type { Sealed } from 'vaults-core/core/crypto.js';

import { VersionMoved, versionOf } from '../db/company-store/versioned.js';
import type { PostgresStore } from '../db/postgres-store.js';
import type { NotSignedIn as NotSignedInRead, PersonScopeOf, SignedIn } from '../db/scopes.js';
import type { SessionStore, SessionSummary } from './sessions.js';

export interface SessionToken {
  token: string;
  expiresAt: string;
}

/** Where the request came from; `ip` is required and nullable, so a call site with no address must say so. */
export interface RequestContext {
  ip: string | null;
  userAgent?: string | null;
}

/** A key bundle write that did not see the current one; carries the version to read again and merge on. */
export class StaleKeyBundle extends Error {
  constructor(public currentVersion: number) {
    super(
      'your keys were changed somewhere else since this device last read them. Reload and try ' +
        'again — writing now would erase that change.'
    );
    this.name = 'StaleKeyBundle';
  }
}

/** An unversioned key bundle write over a bundle already kept; carries the version to read and write over. */
export class KeyBundleVersionRequired extends Error {
  constructor(public currentVersion: number) {
    super(
      'your saved keys were not written: saved keys are already kept for you, and this write did not say which ' +
        'version it replaces. Read your saved keys again and write over the version you read.'
    );
    this.name = 'KeyBundleVersionRequired';
  }
}

/** The wallet sign-in's limiter refused; carries the wait for the route to send. */
export class TooManyAttempts extends Error {
  constructor(public retryAfterSeconds: number) {
    super(`too many attempts. try again in ${retryAfterSeconds} seconds`);
    this.name = 'TooManyAttempts';
  }
}

/**
 * Whether this sign-in is live could not be found out: not an answer about the person, so never a 401,
 * which would sign the person out.
 */
export class CouldNotCheck extends Error {
  readonly code = 'could-not-check';
  constructor(readonly reason: unknown) {
    super('the service could not check your sign-in');
    this.name = 'CouldNotCheck';
  }
}

/** A live sign-in of a person this service does not hold: answered as not signed in, told apart so the cookie is cleared. */
export class NoSuchUser extends Error {
  readonly code = 'no-such-user';
  constructor(readonly userId?: string) {
    super('not signed in');
    this.name = 'NoSuchUser';
  }
}

/**
 * No live sign-in for the credential sent. `code` names the cause for the refusal log only and is never sent,
 * so whoever holds a token cannot learn whether it was revoked, expired or never issued.
 */
export class NotSignedIn extends Error {
  constructor(readonly code: 'session-revoked' | 'session-unknown-or-expired') {
    super('not signed in');
    this.name = 'NotSignedIn';
  }
}

/** How long a look-up of a sign-in may take before it is a failure to check, not an answer. */
export const CHECK_BOUND_MS = 10_000;

const withinTheCheckBound = <T>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((answer, refuse) => {
    const timer = setTimeout(() => refuse(new Error(`no answer within ${ms} ms`)), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        answer(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        refuse(e);
      }
    );
  });

/** A sign-in is asked to renew itself at most once a minute: renewal is a write, and most requests need none. */
const RENEW_EVERY_MS = 60_000;

export class IdentityService {
  private renewedAt = new Map<string, number>();
  checkBoundMs = CHECK_BOUND_MS;

  constructor(
    private store: Pick<PostgresStore, 'userOf' | 'putUserOf' | 'signedIn'>,
    private sessions: SessionStore
  ) {}

  /**
   * The person a live sign-in names, with their user row and seats, read in one transaction.
   * @throws NotSignedIn, the same for every way of answering no; NoSuchUser; CouldNotCheck when the store cannot be asked.
   */
  async signIn(token: string): Promise<SignedIn> {
    let signed: SignedIn | NotSignedInRead;
    try {
      signed = await withinTheCheckBound(this.store.signedIn(token ?? ''), this.checkBoundMs);
    } catch (e) {
      throw new CouldNotCheck(e);
    }
    if ('user' in signed) return signed;
    if (signed.refused === 'no-such-user') throw new NoSuchUser(signed.person);
    throw new NotSignedIn(signed.refused === 'revoked' ? 'session-revoked' : 'session-unknown-or-expired');
  }

  /**
   * Gives a live sign-in running low a fresh lifetime; the new expiry, or null when nothing was extended.
   * Never fails a request: a renewal that could not be made is tried again on the next one.
   */
  async renew(token: string, now = new Date()): Promise<string | null> {
    const last = this.renewedAt.get(token);
    if (last !== undefined && now.getTime() - last < RENEW_EVERY_MS) return null;
    if (this.renewedAt.size > 1000) this.renewedAt.clear();
    this.renewedAt.set(token, now.getTime());
    try {
      return await withinTheCheckBound(this.sessions.renew(token, now), this.checkBoundMs);
    } catch {
      this.renewedAt.delete(token);
      return null;
    }
  }

  /** Ends this sign-in on the server. */
  async signOut(token: string): Promise<void> {
    await this.sessions.revoke(token);
  }

  /** Ends every other sign-in of the signed-in person, keeping the asking token's; the number ended. */
  async signOutEverywhere(person: PersonScopeOf, token: string): Promise<number> {
    return this.sessions.revokeAll(person, { except: token });
  }

  /** The signed-in person's devices, the asking token's marked. Never includes a token. */
  async listSessions(person: PersonScopeOf, token: string): Promise<SessionSummary[]> {
    return this.sessions.list(person, { current: token });
  }

  /** Ends one listed session by its id, only among the signed-in person's sign-ins. */
  async endSession(person: PersonScopeOf, id: string): Promise<boolean> {
    return this.sessions.revokeSession(person, id);
  }

  /**
   * The signed-in person's own user row.
   * @throws when the person has no user row.
   */
  async user(person: PersonScopeOf) {
    const u = await this.store.userOf(person);
    if (!u) throw new Error('user not found');
    return u;
  }

  /**
   * Replaces the sealed bundle, which this service takes on trust because it cannot read it.
   * @throws StaleKeyBundle when built on another version; KeyBundleVersionRequired when it names none over a kept bundle.
   */
  async updateKeyBundle(person: PersonScopeOf, keyBundle: Sealed, ifVersion?: number) {
    const user = await this.user(person);
    const current = user.keyBundleVersion ?? 0;
    /* A write that did not see the last one would erase another device's bundle; only a first save may omit `ifVersion`. */
    if (ifVersion === undefined && user.keyBundle) throw new KeyBundleVersionRequired(current);
    if (ifVersion !== undefined && ifVersion !== current) {
      throw new StaleKeyBundle(current);
    }
    user.keyBundle = keyBundle;
    user.keyBundleVersion = current + 1;
    try {
      await this.store.putUserOf(person, user, versionOf(user));
    } catch (e) {
      if (e instanceof VersionMoved) throw new StaleKeyBundle((await this.user(person)).keyBundleVersion ?? 0);
      throw e;
    }
    return user;
  }
}
