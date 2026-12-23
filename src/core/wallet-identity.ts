/** Signing in with a wallet: a signature over this deployment's origin and nonce, and the person known by its address. */
import type { DisclosureResponse } from 'midnight-identity/profile/disclosure';
import { addressOfVerifyingKey, verify as verifySigned } from 'midnight-identity/profile/disclosure';
import { usableOrigin } from 'midnight-identity/profile/origin';
import { nanoid } from 'nanoid';
import { type Hex, randomBytes, toHex } from 'vaults-core/core/crypto.js';
import { walletKeyOf } from 'vaults-core/core/stored-keys.js';
import type { User } from 'vaults-core/core/types.js';
import { type NetworkName, NETWORKS } from 'vaults-core/midnight/network.js';

import { RowTaken } from '../db/company-store/row-taken.js';
import type { PostgresStore } from '../db/postgres-store.js';
import type { PersonOfWalletKey } from '../db/scopes.js';
import type { ChallengeStore } from './challenges.js';
import { type RequestContext, type SessionToken, TooManyAttempts } from './identity.js';
import type { RateLimiter } from './rate-limit.js';
import type { SessionStore } from './sessions.js';

/* Re-exported for the server; the browser imports the ask from its own file, which pulls in no signature code. */
export type { SignInAsk } from 'vaults-core/core/wallet-sign-in-ask.js';
export { SIGN_IN_KIND, signInAsk } from 'vaults-core/core/wallet-sign-in-ask.js';

/** Every way a sign-in is refused: the wallet's own verdict codes passed through unchanged, then this side's. */
export type SignInFailure =
  | 'not-a-response'
  | 'stale-challenge'
  | 'unusable-key'
  | 'address-not-the-signers'
  | 'discloses-something'
  | 'wrong-schema'
  | 'origin-mismatch'
  | 'nonce-mismatch'
  | 'address-mismatch'
  | 'signature-invalid'
  | 'expired-claim';

/** A refused sign-in; `code` names the binding that refused, so a caller never matches on a sentence. */
export class WalletSignInError extends Error {
  readonly code: SignInFailure;

  constructor(code: SignInFailure, message: string) {
    super(message);
    this.name = 'WalletSignInError';
    this.code = code;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/* Every field a later step reads is checked here, so a body off the wire is refused by one code, never a TypeError. */
const isResponse = (raw: unknown): raw is DisclosureResponse => {
  if (!isRecord(raw)) return false;
  const p = raw['payload'];
  return (
    isRecord(p) &&
    typeof p['schema'] === 'string' &&
    typeof p['origin'] === 'string' &&
    typeof p['nonce'] === 'string' &&
    typeof p['address'] === 'string' &&
    typeof p['at'] === 'number' &&
    Number.isSafeInteger(p['at']) &&
    Array.isArray(p['disclosed']) &&
    Array.isArray(p['declined']) &&
    typeof raw['signature'] === 'string' &&
    typeof raw['verifyingKey'] === 'string' &&
    typeof raw['scheme'] === 'string'
  );
};

function asResponse(raw: unknown): DisclosureResponse {
  if (!isResponse(raw)) {
    throw new WalletSignInError('not-a-response', 'that is not something this wallet could have signed.');
  }
  return raw;
}

/**
 * The origin a sign-in's signature must name, from configuration and never from a request header, which the caller chooses.
 * @throws when it is not one the wallet would answer: https with no path, or http on localhost in a development build.
 */
export function walletSignInOrigin(value: string | undefined): string {
  const origin = (value ?? '').trim().replace(/\/+$/, '');
  /* The wallet's own origin rule, imported, so the deployment and the wallet cannot disagree about who may sign in. */
  if (!usableOrigin(origin)) {
    throw new Error(
      `APP_ORIGIN must be the origin this deployment is served from, and it is ` +
        `${origin ? `"${origin}"` : 'not set'}. It is what a wallet signature names, so it ` +
        'cannot be read off a request header — a sign-in minted for another site would then ' +
        'verify here against itself. It must be an https origin with no path, or, in a ' +
        'development build, http on localhost, 127.0.0.1 or [::1].'
    );
  }
  return origin;
}

/*
 * A network name is part of an address, so a key that writes the claimed address on another network is a
 * configuration mismatch, and is said as one.
 */
function refusalOfAddress(verifyingKey: string, claimed: string, ours: NetworkName): string {
  const elsewhere = NETWORKS.find((n) => {
    if (n === ours) return false;
    try {
      return addressOfVerifyingKey(verifyingKey, n) === claimed;
    } catch {
      return false;
    }
  });

  if (elsewhere !== undefined) {
    return (
      "this sign-in is signed by the right key and names that key's own address — but " +
      `written for the "${elsewhere}" network, and this deployment writes addresses for ` +
      `"${ours}". A network name is part of every Midnight address, so one key produces a ` +
      'different string on each. Nothing is wrong with the wallet or the key: the two ' +
      'applications are configured for different networks, and one of the two settings has ' +
      'to change. It is refused until they agree.'
    );
  }

  return (
    'this sign-in names one address and was signed by the owner of another. It is ' +
    'refused: the key is what says who you are, and the two do not agree.'
  );
}

export interface WalletSignIn {
  readonly user: User;
  readonly session: SessionToken;
  /** Bech32, as the wallet shows it. Derived from the key, never read. */
  readonly address: string;
  /** True the first time this address was seen here. */
  readonly created: boolean;
}

export class WalletIdentityService {
  private readonly origin: string;

  constructor(
    private store: Pick<PostgresStore, 'personOfWalletKey' | 'makePerson'>,
    private sessions: SessionStore,
    private limiter: RateLimiter,
    /** Required: a sign-in with no one-use nonce is a signature that works for ever. */
    private challenges: ChallengeStore,
    where: { origin: string; network: NetworkName }
  ) {
    this.origin = walletSignInOrigin(where.origin);
    this.network = where.network;
  }

  private readonly network: NetworkName;

  /** What this deployment calls itself to a wallet. Untrusted words, shown as text. */
  get requesterOrigin(): string {
    return this.origin;
  }

  /**
   * A one-use nonce for the wallet to sign, and a handle that never leaves this deployment's page: a nonce without its
   * handle is no sign-in, so a nonce fixed by someone else cannot sign in as the person who signed it.
   */
  async challenge(ctx: RequestContext): Promise<{
    nonce: Hex;
    handle: Hex;
    expiresAt: string;
  }> {
    await this.limit(ctx);
    const handle = toHex(randomBytes(32));
    const { challenge, expiresAt } = await this.challenges.issue(handle);
    return { nonce: challenge, handle, expiresAt };
  }

  /**
   * Signs a person in by their wallet's signature over our origin and our unspent nonce, at the address its own key makes.
   * @throws WalletSignInError naming the binding that refused; TooManyAttempts when the limiter refuses.
   */
  async signIn(
    args: {
      handle: string;
      nonce: string;
      response: unknown;
    },
    ctx: RequestContext
  ): Promise<WalletSignIn> {
    await this.limit(ctx);

    /* Spent before anything else is looked at: a nonce that survives being presented could be tried again until it expired. */
    const ours = await this.challenges.consume(String(args.handle ?? ''), args.nonce);
    if (!ours) {
      throw new WalletSignInError(
        'stale-challenge',
        'this sign-in answers a request this deployment did not issue, or one that has ' +
          'already been used or has expired. Start again.'
      );
    }

    const response = asResponse(args.response);

    let address: string;
    try {
      address = addressOfVerifyingKey(response.verifyingKey, this.network);
    } catch {
      throw new WalletSignInError('unusable-key', 'the key that signed this is not one an address can be read from.');
    }

    /* The address is the derived one, so the signature binds it; the check after refuses a payload naming another address. */
    const verdict = verifySigned(response, {
      atOrigin: this.origin,
      expectingNonce: args.nonce,
      payingAddress: address,
      networkId: this.network,
      now: Date.now()
    });
    if (!verdict.ok) throw new WalletSignInError(verdict.code, verdict.says);

    if (response.payload.address !== address) {
      throw new WalletSignInError(
        'address-not-the-signers',
        refusalOfAddress(response.verifyingKey, response.payload.address, this.network)
      );
    }

    /* Personal details nobody asked for are refused, never kept or ignored. */
    if (response.payload.disclosed.length > 0 || response.payload.declined.length > 0) {
      throw new WalletSignInError(
        'discloses-something',
        'this is a sign-in and it carries personal details. Nothing was asked for, so they ' +
          'are refused rather than kept.'
      );
    }

    const existing = await this.store.personOfWalletKey(walletKeyOf(address));
    const made = existing === null ? await this.firstSignIn(address) : null;
    const signer = existing ?? made?.signer ?? null;
    if (signer === null)
      throw new Error('the person this address signs in as could not be read back. Nothing was changed.');
    return {
      user: signer.user,
      session: await this.sessions.issue(signer.person, { userAgent: ctx.userAgent }),
      address,
      created: made?.created ?? false
    };
  }

  /* A first sign-in of this address made at the same moment wins the row, and this one signs in as that person. */
  private async firstSignIn(address: string): Promise<{ signer: PersonOfWalletKey | null; created: boolean }> {
    try {
      return { signer: await this.createFor(address), created: true };
    } catch (e) {
      if (!(e instanceof RowTaken)) throw e;
      return { signer: await this.store.personOfWalletKey(walletKeyOf(address)), created: false };
    }
  }

  /*
   * Keeps only a hash of the address: beside the clear member ids an address would say which on-chain identity holds a seat,
   * and the verifying key is the address written another way.
   */
  private async createFor(address: string): Promise<PersonOfWalletKey> {
    const user: User = {
      id: 'usr_' + nanoid(12),
      email: null,
      name: '',
      keyBundle: null,
      keyBundleVersion: 0,
      walletKey: walletKeyOf(address),
      createdAt: new Date().toISOString()
    };
    return { user, person: await this.store.makePerson(user) };
  }

  /* Only the per-IP limit can count before the response is read, and it is what catches someone grinding signatures. */
  private async limit(ctx: RequestContext): Promise<void> {
    if (!ctx.ip) return;
    const decision = await this.limiter.record('ip', ctx.ip);
    if (!decision.allowed) throw new TooManyAttempts(decision.retryAfterSeconds);
  }
}
