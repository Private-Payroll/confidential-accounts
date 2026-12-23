/**
 * Signing in with the wallet and its four bindings, with every sign-in minted and verified by the wallet's own package against real origins.
 */
import { join } from 'node:path';

import { signatureVerifyingKey } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity';
import { NETWORK as WALLET_NETWORK } from 'midnight-identity/network';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { DisclosureResponse } from 'midnight-identity/profile/disclosure';
import { addressOfVerifyingKey, mint } from 'midnight-identity/profile/disclosure';
import type { Sent } from 'midnight-identity/profile/model';
import type { Sql } from 'postgres';
import { SimulatedCommitments, SimulatedLedger } from 'vaults-core/core/ledger.js';
import { walletKeyOf } from 'vaults-core/core/stored-keys.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';
import { PAIR_NETWORK } from 'vaults-core/midnight/network.js';
import { productFiles } from 'vaults-core/testing/product-files.js';
import { describe, expect, it, vi } from 'vitest';

import { PostgresSessionStore } from '../db/postgres-sessions.js';
import { PostgresStore } from '../db/postgres-store.js';
import { theNetwork } from '../network-setting.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { aPersonSignedIn, theCompaniesAPersonIsOn, whoATokenNames } from '../testing/scopes-through-their-checks.js';
import { AccountService } from './account-service.js';
import { MemoryChallengeStore } from './challenges.js';
import { TooManyAttempts } from './identity.js';
import { type LimitPolicy, PostgresRateLimiter, type RateLimiter } from './rate-limit.js';
import { signInAsk, WalletIdentityService, WalletSignInError, walletSignInOrigin } from './wallet-identity.js';

const US = 'https://payroll.example';
const THEM = 'https://other-payroll.example';
const NETWORK = 'undeployed' as const;
const SLOT = 3;
const OTHER_SLOT = 4;

const identity = identityFromWords(TEST_MNEMONIC);

const addressOf = (slot: number): string =>
  addressOfVerifyingKey(
    signatureVerifyingKey({
      tag: 'schnorr',
      value: Buffer.from(identity.moneyAt(slot).night).toString('hex')
    }).value,
    NETWORK
  );

interface World {
  store: PostgresStore;
  sql: Sql;
  owner: Sql;
  sessions: PostgresSessionStore;
  wallet: WalletIdentityService;
}

/** A moment halfway through a 900-second window. */
const MID_WINDOW = new Date('2026-11-01T00:07:30.000Z');

/**
 * The wallet sign-in on a database of its own, at `origin` on `network`.
 * With `limits`, the limiter counts by them at MID_WINDOW, so a case's attempts never fall in two windows.
 */
const world = async ({
  origin = US,
  network = NETWORK,
  limits
}: { origin?: string; network?: NetworkName; limits?: Record<string, LimitPolicy> } = {}): Promise<World> => {
  const { sql, owner } = await freshDatabase();
  const store = await PostgresStore.open(sql);
  const sessions = new PostgresSessionStore(sql);
  const counted = new PostgresRateLimiter(sql, limits);
  const limiter: RateLimiter =
    limits === undefined ? counted : { record: (scope, key) => counted.record(scope, key, MID_WINDOW) };
  const wallet = new WalletIdentityService(store, sessions, limiter, new MemoryChallengeStore(), { origin, network });
  return { store, sql, owner, sessions, wallet };
};

/** The wallet's side, done properly. `at` is the wallet's clock, not ours. */
const signedBy = (
  slot: number,
  parts: {
    origin?: string;
    nonce: string;
    address?: string;
    at?: number;
    disclosed?: readonly Sent[];
    declined?: readonly string[];
  }
): DisclosureResponse =>
  mint(identity, slot, {
    origin: parts.origin ?? US,
    nonce: parts.nonce,
    address: parts.address ?? addressOf(slot),
    at: parts.at ?? Date.now(),
    disclosed: parts.disclosed ?? [],
    declined: parts.declined ?? [],
    requesterSaidItWas: { name: 'Payroll', rdns: 'example.payroll' }
  }).response;

const HERE = { ip: '198.51.100.7', userAgent: 'a browser' };

const refusalOf = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (e) {
    expect(e).toBeInstanceOf(WalletSignInError);
    if (!(e instanceof WalletSignInError)) throw e;
    return e.code;
  }
  throw new Error('should have refused');
};

describe('§10 step 1 — THE WALLET IS THE ACCOUNT', () => {
  it('a wallet that signs OUR nonce for OUR origin becomes a person here', async () => {
    const { wallet, store } = await world();
    const { nonce, handle } = await wallet.challenge(HERE);
    const r = await wallet.signIn({ handle, nonce, response: signedBy(SLOT, { nonce }) }, HERE);

    expect(r.created).toBe(true);
    expect(r.address).toBe(addressOf(SLOT));
    expect(await whoATokenNames(store, r.session.token)).toBe(r.user.id);
  });

  it('TWO FIRST SIGN-INS OF ONE ADDRESS AT ONCE: ONE PERSON, AND BOTH SIGNED IN AS THEM', async () => {
    // RED WHEN the sign-in that loses the row to one made at the same moment is refused instead of signed in.
    const { store, sql, sessions } = await world();
    let reads = 0;
    let bothRead = (): void => undefined;
    const read = new Promise<void>((done) => (bothRead = done));
    const racing = new WalletIdentityService(
      {
        personOfWalletKey: async (key) => {
          const held = await store.personOfWalletKey(key);
          const n = ++reads;
          if (n === 2) bothRead();
          if (n <= 2) await read;
          return held;
        },
        makePerson: (u) => store.makePerson(u)
      },
      sessions,
      new PostgresRateLimiter(sql),
      new MemoryChallengeStore(),
      { origin: US, network: NETWORK }
    );
    const first = await racing.challenge(HERE);
    const second = await racing.challenge(HERE);
    const [a, b] = await Promise.all([
      racing.signIn({ ...first, response: signedBy(SLOT, { nonce: first.nonce }) }, HERE),
      racing.signIn({ ...second, response: signedBy(SLOT, { nonce: second.nonce }) }, HERE)
    ]);
    expect(a.user.id).toBe(b.user.id);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(await whoATokenNames(store, b.session.token)).toBe(b.user.id);
  });

  it('NO EMAIL, NO PASSWORD AND NO NAME — nothing asked for any of them', async () => {
    const { wallet, store, sql } = await world();
    const { nonce, handle } = await wallet.challenge(HERE);
    const r = await wallet.signIn({ handle, nonce, response: signedBy(SLOT, { nonce }) }, HERE);

    const u = (await store.userOf((await aPersonSignedIn(sql, r.user.id)).person))!;
    expect(u.email).toBeNull();
    // Nothing on the row is a credential: the password fields are not there under any spelling.
    expect(Object.keys(u).sort()).toEqual([
      'createdAt',
      'email',
      'id',
      'keyBundle',
      'keyBundleVersion',
      'name',
      'walletKey'
    ]);
    expect(JSON.stringify(u)).not.toMatch(/authHash|authSalt|password|argon/i);
    /* The address itself is not on the row, only its hash. */
    expect(u.walletKey).toBe(walletKeyOf(addressOf(SLOT)));
    expect(JSON.stringify(u)).not.toContain(addressOf(SLOT));
  });

  it('the same subwallet signing in twice is ONE person, not two', async () => {
    const { wallet } = await world();
    const first = await wallet.challenge(HERE);
    const a = await wallet.signIn({ ...first, response: signedBy(SLOT, { nonce: first.nonce }) }, HERE);
    const second = await wallet.challenge(HERE);
    const b = await wallet.signIn({ ...second, response: signedBy(SLOT, { nonce: second.nonce }) }, HERE);

    expect(b.user.id).toBe(a.user.id);
    expect(b.created).toBe(false);
  });

  it('A DIFFERENT SUBWALLET IS A DIFFERENT PERSON HERE, and that is the design', async () => {
    // The slots come from one secret, so these two are one human, and this platform must not be able to tell: two rows, never merged.
    const { wallet } = await world();
    const one = await wallet.challenge(HERE);
    const a = await wallet.signIn({ ...one, response: signedBy(SLOT, { nonce: one.nonce }) }, HERE);
    const two = await wallet.challenge(HERE);
    const b = await wallet.signIn({ ...two, response: signedBy(OTHER_SLOT, { nonce: two.nonce }) }, HERE);

    expect(b.user.id).not.toBe(a.user.id);
  });
});

describe('BINDING 1 — THE ORIGIN IS OURS, AND IT IS OBSERVED RATHER THAN CLAIMED', () => {
  it('A SIGN-IN MINTED FOR ANOTHER PAYROLL IS REFUSED HERE', async () => {
    const { wallet } = await world({ origin: US });
    const { nonce, handle } = await wallet.challenge(HERE);
    expect(
      await refusalOf(() => wallet.signIn({ handle, nonce, response: signedBy(SLOT, { nonce, origin: THEM }) }, HERE))
    ).toBe('origin-mismatch');
  });

  it('and the SAME sign-in is accepted by the deployment it was made for', async () => {
    // It is refused for being somebody else's, not for being malformed.
    const theirs = await world({ origin: THEM });
    const { nonce, handle } = await theirs.wallet.challenge(HERE);
    const r = await theirs.wallet.signIn({ handle, nonce, response: signedBy(SLOT, { nonce, origin: THEM }) }, HERE);
    expect(r.address).toBe(addressOf(SLOT));
  });

  it('REWRITING THE PAYLOAD TO SAY OUR ORIGIN DOES NOT HELP', async () => {
    // The tampering replay, refused on the receiving side: `verify` rebuilds the preimage from the payload and the signature stops matching.
    const { wallet } = await world({ origin: US });
    const { nonce, handle } = await wallet.challenge(HERE);
    const theirs = signedBy(SLOT, { nonce, origin: THEM });
    const rewritten = { ...theirs, payload: { ...theirs.payload, origin: US } };
    expect(await refusalOf(() => wallet.signIn({ handle, nonce, response: rewritten }, HERE))).toBe(
      'signature-invalid'
    );
  });

  it('the origin this deployment answers to is CONFIGURATION, and it is checked', () => {
    expect(walletSignInOrigin('https://payroll.example/')).toBe('https://payroll.example');
    expect(() => walletSignInOrigin(undefined)).toThrow(/APP_ORIGIN/);
    // The wallet refuses any observed origin that is not https, so a plain-HTTP deployment cannot be signed in to.
    expect(() => walletSignInOrigin('http://localhost:5173')).toThrow(/https/);
    expect(() => walletSignInOrigin('https://payroll.example/app')).toThrow(/path/);
  });

  it('AND A LOCAL DEVELOPMENT ORIGIN IS ACCEPTED IN A DEVELOPMENT BUILD, AND ONLY THERE', () => {
    // The local exception is the wallet's own `usableOrigin`, imported, so this deployment enforces the wallet's rule rather than a copy.
    expect(() => walletSignInOrigin('http://localhost:5173')).toThrow(/APP_ORIGIN/);

    vi.stubEnv('VITE_ALLOW_LOCALHOST_ORIGIN', '1');
    expect(walletSignInOrigin('http://localhost:5173')).toBe('http://localhost:5173');
    expect(walletSignInOrigin('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');

    // RED WHEN a host merely containing `localhost` is accepted in either posture.
    expect(() => walletSignInOrigin('http://localhost.evil.com')).toThrow(/APP_ORIGIN/);
    expect(() => walletSignInOrigin('http://localhost.evil.com:3000')).toThrow(/APP_ORIGIN/);
    expect(() => walletSignInOrigin('http://notlocalhost')).toThrow(/APP_ORIGIN/);

    vi.unstubAllEnvs();
    expect(() => walletSignInOrigin('http://localhost:5173')).toThrow(/APP_ORIGIN/);
  });
});

describe('BINDING 2 — THE NONCE IS OURS, USED ONCE, AND EXPIRES', () => {
  it('A NONCE THIS DEPLOYMENT NEVER ISSUED IS REFUSED', async () => {
    const { wallet } = await world();
    const { handle } = await wallet.challenge(HERE);
    expect(
      await refusalOf(() =>
        wallet.signIn({ handle, nonce: 'not-ours', response: signedBy(SLOT, { nonce: 'not-ours' }) }, HERE)
      )
    ).toBe('stale-challenge');
  });

  it('A REPLAYED SIGN-IN IS NOT A SIGN-IN — the second use of a nonce is refused', async () => {
    const { wallet } = await world();
    const { nonce, handle } = await wallet.challenge(HERE);
    const response = signedBy(SLOT, { nonce });
    await wallet.signIn({ handle, nonce, response }, HERE);
    expect(await refusalOf(() => wallet.signIn({ handle, nonce, response }, HERE))).toBe('stale-challenge');
  });

  it('a sign-in answering an EARLIER request is refused against the open one', async () => {
    const { wallet } = await world();
    const old = await wallet.challenge(HERE);
    const open = await wallet.challenge(HERE);
    expect(
      await refusalOf(() =>
        wallet.signIn({ handle: open.handle, nonce: open.nonce, response: signedBy(SLOT, { nonce: old.nonce }) }, HERE)
      )
    ).toBe('nonce-mismatch');
  });

  it('A NONCE WITHOUT ITS HANDLE IS NOT A SIGN-IN — the fixation half', async () => {
    // A signature an honest wallet made over our nonce is not enough: the handle never leaves the page that asked.
    const { wallet } = await world();
    const mine = await wallet.challenge(HERE);
    const theirs = await wallet.challenge(HERE);
    expect(
      await refusalOf(() =>
        wallet.signIn(
          { handle: theirs.handle, nonce: mine.nonce, response: signedBy(SLOT, { nonce: mine.nonce }) },
          HERE
        )
      )
    ).toBe('stale-challenge');
  });

  it('a challenge presented ONCE is spent, even when what came with it was rubbish', async () => {
    const { wallet } = await world();
    const { nonce, handle } = await wallet.challenge(HERE);
    await refusalOf(() => wallet.signIn({ handle, nonce, response: { nope: true } }, HERE));
    /* The good one now finds nothing: a one-use proof is not a two-minute window. */
    expect(await refusalOf(() => wallet.signIn({ handle, nonce, response: signedBy(SLOT, { nonce }) }, HERE))).toBe(
      'stale-challenge'
    );
  });
});

describe('BINDING 3 — THE ADDRESS IS RECOMPUTED FROM THE KEY THAT SIGNED', () => {
  it('A PAYLOAD NAMING AN ADDRESS ITS OWN KEY DOES NOT PRODUCE IS REFUSED', async () => {
    // Validly signed by slot 3 claiming slot 4, so the refusal has to be a comparison, not a signature check.
    const { wallet } = await world();
    const { nonce, handle } = await wallet.challenge(HERE);
    expect(
      await refusalOf(() =>
        wallet.signIn({ handle, nonce, response: signedBy(SLOT, { nonce, address: addressOf(OTHER_SLOT) }) }, HERE)
      )
    ).toBe('address-not-the-signers');
  });

  it('a key no address can be read from is refused before anything else is', async () => {
    const { wallet } = await world();
    const { nonce, handle } = await wallet.challenge(HERE);
    const good = signedBy(SLOT, { nonce });
    expect(
      await refusalOf(() => wallet.signIn({ handle, nonce, response: { ...good, verifyingKey: 'not a key' } }, HERE))
    ).toBe('unusable-key');
  });
});

/**
 * The network the wallet is compiled for and the one this repository resolves must be equal; the address is minted on the wallet's value and offered to a deployment holding ours.
 */
describe('ONE NETWORK, AND SOMETHING FAILS IF THE TWO EVER DISAGREE', () => {
  const onNetwork = (slot: number, network: NetworkName): string =>
    addressOfVerifyingKey(
      signatureVerifyingKey({
        tag: 'schnorr',
        value: Buffer.from(identity.moneyAt(slot).night).toString('hex')
      }).value,
      network
    );

  it('WATCHED FAILING: the wallet and payroll name the same Midnight network', () => {
    // Written out rather than compared to itself, so changing the network in either repository is a decision made here.
    /* RED WHEN the compiled network changes: the network the pair runs on today is preprod. */
    expect(WALLET_NETWORK).toBe('preprod');
    expect(PAIR_NETWORK).toBe('preprod');
  });

  it('A SIGN-IN MINTED ON THE WALLET’S NETWORK IS ACCEPTED ON PAYROLL’S', async () => {
    const { wallet } = await world({ network: PAIR_NETWORK });
    const { nonce, handle } = await wallet.challenge(HERE);

    const r = await wallet.signIn(
      {
        handle,
        nonce,
        response: signedBy(SLOT, { nonce, address: onNetwork(SLOT, WALLET_NETWORK) })
      },
      HERE
    );

    expect(r.address).toBe(onNetwork(SLOT, WALLET_NETWORK));
  });

  it(
    'WATCHED FAILING: THE WALK-THROUGH ITSELF — a payroll on another network refuses ' +
      'a sign-in that is perfectly good',
    async () => {
      // The mismatch reproduced: the same key and signature, a deployment on `preview` and a wallet compiled for `WALLET_NETWORK`.
      const { wallet } = await world({ network: 'preview' });
      const { nonce, handle } = await wallet.challenge(HERE);

      expect(
        await refusalOf(() =>
          wallet.signIn(
            {
              handle,
              nonce,
              response: signedBy(SLOT, { nonce, address: onNetwork(SLOT, WALLET_NETWORK) })
            },
            HERE
          )
        )
      ).toBe('address-not-the-signers');
    }
  );

  it(
    'WATCHED FAILING: a deployment that names a DIFFERENT network is refused at boot,' +
      ' and the sentence carries both values',
    () => {
      let said = '';
      try {
        theNetwork({ MIDNIGHT_NETWORK_ID: 'preview' });
      } catch (e) {
        said = e instanceof Error ? e.message : String(e);
      }

      // RED WHEN the refusal stops naming what was asked for, what this pair is compiled for, or where the second value lives.
      expect(said).toContain('preview');
      expect(said).toContain(PAIR_NETWORK);
      expect(said).toContain('MIDNIGHT_NETWORK_ID');
      expect(said).toContain('midnight-identity/network');
    }
  );

  it('and naming the pair’s own network, or naming nothing, is the ordinary case', () => {
    // RED WHEN the environment stops being able to agree, which would make every door that exports the variable refuse.
    expect(theNetwork({ MIDNIGHT_NETWORK_ID: PAIR_NETWORK })).toBe(PAIR_NETWORK);
    expect(theNetwork({})).toBe(PAIR_NETWORK);
    expect(theNetwork({ MIDNIGHT_NETWORK_ID: '' })).toBe(PAIR_NETWORK);
  });
});

/**
 * The refusal says whether the two addresses differ only by network or are different keys; both are refused with the same code, so these check words, never a verdict.
 */
describe('THE REFUSAL SAYS WHETHER THE TWO DIFFER ONLY BY NETWORK', () => {
  const onNetwork = (slot: number, network: NetworkName): string =>
    addressOfVerifyingKey(
      signatureVerifyingKey({
        tag: 'schnorr',
        value: Buffer.from(identity.moneyAt(slot).night).toString('hex')
      }).value,
      network
    );

  const refusedBy = async (ours: NetworkName, claimed: string): Promise<WalletSignInError> => {
    const { wallet } = await world({ network: ours });
    const { nonce, handle } = await wallet.challenge(HERE);
    try {
      await wallet.signIn({ handle, nonce, response: signedBy(SLOT, { nonce, address: claimed }) }, HERE);
    } catch (e) {
      expect(e).toBeInstanceOf(WalletSignInError);
      if (!(e instanceof WalletSignInError)) throw e;
      return e;
    }
    throw new Error('should have refused');
  };

  it(
    'WATCHED FAILING: ONE KEY, TWO NETWORKS — the refusal names both networks and ' + 'clears the wallet',
    async () => {
      const e = await refusedBy('preview', onNetwork(SLOT, WALLET_NETWORK));

      expect(e.code).toBe('address-not-the-signers');
      expect(e.message).toContain(WALLET_NETWORK);
      expect(e.message).toContain('preview');
      /* A network mismatch is not a wallet or key fault, and the refusal says so. */
      expect(e.message).toContain('Nothing is wrong with the wallet or the key');
      expect(e.message).not.toContain('the two do not agree');
    }
  );

  it('WATCHED FAILING: TWO KEYS IS STILL THE OLD SENTENCE, and it says nothing about ' + 'networks', async () => {
    // Slot 3 signing, claiming slot 4, both on this deployment's own network: no network makes this key write that string.
    const e = await refusedBy(PAIR_NETWORK, onNetwork(OTHER_SLOT, PAIR_NETWORK));

    expect(e.code).toBe('address-not-the-signers');
    expect(e.message).toContain('the key is what says who you are');
    expect(e.message).not.toContain('network');
  });
});

describe('BINDING 4 — A SIGNATURE THAT DOES NOT VERIFY IS A REFUSAL', () => {
  it('ONE FLIPPED CHARACTER IN THE SIGNATURE AND NOBODY IS SIGNED IN', async () => {
    const { wallet, owner } = await world();
    const { nonce, handle } = await wallet.challenge(HERE);
    const good = signedBy(SLOT, { nonce });
    const flipped = good.signature[0] === 'a' ? 'b' : 'a';
    expect(
      await refusalOf(() =>
        wallet.signIn({ handle, nonce, response: { ...good, signature: flipped + good.signature.slice(1) } }, HERE)
      )
    ).toBe('signature-invalid');
    /* And nothing was written on the way past. */
    expect(await owner`SELECT id FROM users`).toHaveLength(0);
  });

  it('something that is not a response at all is refused by name', async () => {
    const { wallet } = await world();
    for (const junk of [null, 'a string', 42, [], { payload: null }, { payload: {} }]) {
      /* A challenge each, because presenting one spends it; see `signIn`. */
      const { nonce, handle } = await wallet.challenge(HERE);
      expect(await refusalOf(() => wallet.signIn({ handle, nonce, response: junk }, HERE))).toBe('not-a-response');
    }
  });
});

describe('A SIGN-IN CARRIES NOTHING ABOUT A PERSON', () => {
  const said: Sent = {
    id: 'v1',
    about: 'given-name',
    says: { of: 'value', value: 'Sarah' },
    asserted: { by: 'self', formerly: null }
  };

  it('a response carrying details is REFUSED rather than quietly kept', async () => {
    const { wallet } = await world();
    const { nonce, handle } = await wallet.challenge(HERE);
    expect(
      await refusalOf(() =>
        wallet.signIn({ handle, nonce, response: signedBy(SLOT, { nonce, disclosed: [said] }) }, HERE)
      )
    ).toBe('discloses-something');
  });

  it('and a list of what was DECLINED is refused too — nothing was asked', async () => {
    const { wallet } = await world();
    const { nonce, handle } = await wallet.challenge(HERE);
    expect(
      await refusalOf(() =>
        wallet.signIn({ handle, nonce, response: signedBy(SLOT, { nonce, declined: ['email'] }) }, HERE)
      )
    ).toBe('discloses-something');
  });

  it('the ask this platform sends has no `wants` KEY and no `origin` KEY', () => {
    // The wallet refuses both by name, so an ask carrying either would fail; the builder has nowhere to put one.
    const ask = signInAsk({
      name: 'Payroll',
      rdns: 'example.payroll',
      purpose: 'So we know it is you.',
      nonce: 'n1',
      expiresAt: 1
    });
    expect('wants' in ask).toBe(false);
    expect('origin' in ask).toBe(false);
    expect('origin' in ask.requester).toBe(false);
    expect(ask.kind).toBe('sign-in');
  });
});

/** One wallet may create and belong to as many companies as it likes, seen from the side that holds both memberships. */
describe('§3 — ONE WALLET MAY CREATE AND BELONG TO AS MANY COMPANIES AS IT LIKES', () => {
  const aWalletPerson = async () => {
    const w = await world();
    const accounts = new AccountService(w.store, new SimulatedLedger(SimulatedCommitments), SimulatedCommitments);
    const { nonce, handle } = await w.wallet.challenge(HERE);
    const person = await w.wallet.signIn({ handle, nonce, response: signedBy(SLOT, { nonce }) }, HERE);
    return { ...w, accounts, person };
  };

  it('WATCHED FAILING: the same wallet creates a SECOND company, and it is a real one', async () => {
    const { sql, accounts, person } = await aWalletPerson();
    const first = await accounts.create(
      'Northwind',
      [{ name: 'Ada', role: 'admin', userId: person.user.id }],
      1,
      undefined,
      drawCompanyLabel()
    );
    const second = await accounts.create(
      'Eastgate',
      [{ name: 'Ada', role: 'admin', userId: person.user.id }],
      1,
      undefined,
      drawCompanyLabel()
    );

    expect(second.account.id).not.toBe(first.account.id);
    /* Both, on the same person, seen from the side that holds both. */
    expect((await theCompaniesAPersonIsOn(sql, person.user.id)).sort()).toEqual(
      [first.account.id, second.account.id].sort()
    );
  });

  it('and a THIRD is not a special case either', async () => {
    const { sql, accounts, person } = await aWalletPerson();
    for (const name of ['Northwind', 'Eastgate', 'Southgate']) {
      await accounts.create(
        name,
        [{ name: 'Ada', role: 'admin', userId: person.user.id }],
        1,
        undefined,
        drawCompanyLabel()
      );
    }
    expect(await theCompaniesAPersonIsOn(sql, person.user.id)).toHaveLength(3);
  });

  it('NOTHING IN THIS REPOSITORY REFUSES A REUSED SUBWALLET ANY MORE', async () => {
    // RED WHEN the reused-subwallet refusal comes back; it reads the tree, since importing a missing file is a type error, not a test.
    const files = productFiles(join(import.meta.dirname, '../..'));
    expect(files.filter((file) => file.endsWith('/subwallet-binding.ts'))).toEqual([]);
  });
});

describe('THE DOOR THAT COUNTS IS THIS ONE NOW', () => {
  /** The wallet sign-in is the door that answers strangers, so the rate limit's count is asserted here, inside the only credential check. */
  const metered = (max: number): Promise<World> => world({ limits: { ip: { max, windowSeconds: 900 } } });

  it('ASKING FOR A CHALLENGE COUNTS, so nobody can mint nonces for free', async () => {
    const { wallet } = await metered(3);
    for (let i = 0; i < 3; i++) await wallet.challenge(HERE);
    await expect(wallet.challenge(HERE)).rejects.toThrow(TooManyAttempts);
  });

  it('AND THE SIGN-IN ITSELF COUNTS — a correct one is refused once the address is over', async () => {
    // The right signature is refused too: a limit on the challenge alone would leave the expensive check open to anyone holding a nonce.
    const { wallet } = await metered(3);
    const first = await wallet.challenge(HERE);
    const second = await wallet.challenge(HERE);

    const ok = await wallet.signIn({ ...first, response: signedBy(SLOT, { nonce: first.nonce }) }, HERE);
    expect(ok.created).toBe(true);

    // Four attempts against a ceiling of three: two challenges, the sign-in that worked, and this one.
    await expect(wallet.signIn({ ...second, response: signedBy(SLOT, { nonce: second.nonce }) }, HERE)).rejects.toThrow(
      TooManyAttempts
    );
  });

  it('the refusal says how long to wait and nothing about who was asking', async () => {
    const { wallet } = await metered(1);
    await wallet.challenge(HERE);
    const e = await wallet.challenge(HERE).catch((x) => x);
    expect(e).toBeInstanceOf(TooManyAttempts);
    expect(e.retryAfterSeconds).toBeGreaterThan(0);
    expect(e.message).not.toMatch(/registered|unknown|exists|no such|address|wallet/i);
  });
});
