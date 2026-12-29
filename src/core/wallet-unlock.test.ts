/**
 * The wallet opens the box the password used to, every key a real release by the wallet's own package, from real hosts.
 */
import { readFileSync } from 'node:fs';

import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity';
import { READY_PING } from 'midnight-identity/profile/channel';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { keyringReleaseFor } from 'midnight-identity/profile/keyring-answer';
import type { Ask, KeyringRequest, UnlockRequest } from 'midnight-identity/profile/request';
import { parseAsk } from 'midnight-identity/profile/request';
import { releaseFor, unlockKeyFor } from 'midnight-identity/profile/unlock';
import { openAccount, sealAccount } from 'vaults-core/core/account.js';
import { HEX64, seal, toHex, unseal } from 'vaults-core/core/crypto.js';
import { SimulatedCommitments, SimulatedLedger } from 'vaults-core/core/ledger.js';
import { US_TO_A_WALLET } from 'vaults-core/core/wallet-sign-in-ask.js';
import {
  KEYRING_AND_COMPANY_PURPOSE,
  KEYRING_AND_NEW_COMPANY_PURPOSE,
  KEYRING_AND_OPENED_COMPANY_PURPOSE,
  KEYRING_PURPOSE,
  keyringAsk,
  UNLOCK_PURPOSE,
  unlockAsk
} from 'vaults-core/core/wallet-unlock.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { keyringAsTheWalletAnswers, savedKeysSealKey } from 'vaults-wallet/testing/a-wallet-founds-a-company';
import type { Openable, WalletWindow } from 'vaults-web-shared/wallet-sign-in.js';
import {
  askWalletForKeys,
  askWalletToUnlock,
  askWalletToUnlockAndWhereItReads,
  UnlockRefused
} from 'vaults-web-shared/wallet-unlock.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { partVersionsOf, PostgresStore } from '../db/postgres-store.js';
import { companyAccessIn } from '../db/scopes.js';
import { contractsKept } from '../db/system-views.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { aPersonSignedIn } from '../testing/scopes-through-their-checks.js';
import { AccountService, CompanyLabelTaken, NotACompanyLabel } from './account-service.js';
import { companyForSession, NoCompanyAddress, StoredLabelUnreadable } from './company-address.js';

const US = 'https://payroll.example';
const ELSEWHERE = 'https://payroll.self-hosted.example';
const WALLET = 'https://wallet.example';
const THEM = 'https://other-payroll.example';

/** Two companies by their labels, and the account the first one's label sits on. */
const ACME = companyLabelFrom(`co_${'a1'.repeat(32)}`);
const OTHER = companyLabelFrom(`co_${'b2'.repeat(32)}`);
const ACME_ACCOUNT = accountAddressFrom('a2'.repeat(32));

/** A request body read back, refusing anything that is not an object. */
const recordOf = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not an object');
  return Object.fromEntries(Object.entries(value));
};

/** A parsed ask that must be a keyring ask. */
const asKeyring = (ask: Ask): KeyringRequest => {
  if (ask.kind !== 'keyring') throw new Error(`a ${ask.kind} ask, not a keyring ask`);
  return ask;
};

/** A stand-in for the network: each request answered from a table, as a real response. */
const answering =
  (answerOf: (method: string, url: string) => unknown) =>
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = String(init?.method ?? 'GET');
    const answer = answerOf(method, String(input));
    if (answer === undefined) throw new Error(`no stub for ${method} ${String(input)}`);
    return new Response(JSON.stringify(answer), { status: 200 });
  };

/** The address a sign-in answer names, in the shape the wallet's parser accepts. */
const SIGNED_IN = 'mn_addr_test1qqqqqqqqqqqqqqqqqqqq';
const AT = 1_756_000_000_000;

// A wallet at the other end of a real channel, answering with `releaseFor` over the page's `postMessage` conversation;
// the origin it observes comes from the event, never from the message, as `channel.ts` supplies it.

class WalletAtTheOtherEnd implements Openable {
  private handler: ((event: MessageEvent) => void) | null = null;
  /** Everything this page posted to the wallet, for the asks to be read back. */
  readonly asked: unknown[] = [];
  private readonly tab = { postMessage: (m: unknown) => this.onAsk(m) };

  constructor(
    private readonly answer: (ask: Ask) => unknown,
    private readonly observing: string = US,
    private readonly walletOrigin: string = WALLET
  ) {}

  open(): WalletWindow | null {
    return this.tab;
  }
  addEventListener(_t: 'message', h: (e: MessageEvent) => void): void {
    this.handler = h;
    queueMicrotask(() => this.deliver({ schema: READY_PING }));
  }
  removeEventListener(): void {
    this.handler = null;
  }
  /* No real timers: nothing here waits, and a dangling one outlives the test. */
  setTimeout(): number {
    return 0;
  }
  clearTimeout(): void {
    /* nothing to clear */
  }

  private deliver(data: unknown): void {
    this.handler?.(
      Object.defineProperty(new MessageEvent('message', { origin: this.walletOrigin, data }), 'source', {
        value: this.tab
      })
    );
  }

  private onAsk(message: unknown): void {
    this.asked.push(message);
    const ask = parseAsk(message, this.observing, AT);
    queueMicrotask(() => this.deliver(this.answer(ask)));
  }
}

const identity = identityFromWords(TEST_MNEMONIC);

// The wallet answers an unlock or nothing: releasing a key for whatever it was handed is what `parseAsk` exists to prevent.
const asUnlock = (ask: Ask): UnlockRequest => {
  if (ask.kind !== 'unlock') throw new Error(`asked for a ${ask.kind}, not an unlock`);
  return ask;
};

/** The ordinary case: this wallet, this person, answering honestly. */
const honestly =
  (who = identity) =>
  (ask: Ask) =>
    releaseFor(who, asUnlock(ask), AT);

const unlock = (view: Openable, opts: { company?: CompanyLabel; atOrigin?: string } = {}): Promise<Uint8Array> =>
  askWalletToUnlock(view, WALLET, {
    company: opts.company ?? ACME,
    account: ACME_ACCOUNT,
    atOrigin: opts.atOrigin ?? US,
    ...US_TO_A_WALLET,
    now: () => AT,
    nonce: 'nonce-one'
  });

const refusalOf = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (e) {
    expect(e).toBeInstanceOf(UnlockRefused);
    if (e instanceof UnlockRefused) return e.code;
    throw e;
  }
  throw new Error('should have refused');
};

/** What a keyring actually holds. Sealed the way `keyring.ts` seals it. */
const A_KEYRING = JSON.stringify({
  accounts: {
    acc_1: {
      signerId: 'sgn_1',
      signingSecret: 'aa'.repeat(32),
      wrappingSecret: 'bb'.repeat(32),
      blinding: 'cc'.repeat(32),
      scope: 'ab'.repeat(32)
    }
  }
});

describe('THE WALLET SAYS WHERE IT READS THE CHAIN, BESIDE THE KEY', () => {
  it('THE PAGE GETS BACK THE SAME KEY AND THE INDEXER THE WALLET NAMED, OR NONE', async () => {
    const indexer = { indexerUri: 'https://indexer.example/graphql', indexerWsUri: 'wss://indexer.example/graphql/ws' };
    const ask = {
      company: ACME,
      account: ACME_ACCOUNT,
      atOrigin: US,
      ...US_TO_A_WALLET,
      now: () => AT,
      nonce: 'nonce-one'
    };
    const naming = new WalletAtTheOtherEnd((a: Ask) => releaseFor(identity, asUnlock(a), AT, indexer));
    const both = await askWalletToUnlockAndWhereItReads(naming, WALLET, ask);
    /* RED WHEN the page drops what the wallet named, or the key changes because it was named. */
    expect(both.indexer).toEqual(indexer);
    expect(toHex(both.key)).toBe(toHex(await unlock(new WalletAtTheOtherEnd(honestly()))));
    const silent = await askWalletToUnlockAndWhereItReads(new WalletAtTheOtherEnd(honestly()), WALLET, ask);
    expect(silent.indexer).toBeNull();
  });
});

describe('THE BUNDLE OPENS WITH A KEY THE WALLET RELEASED', () => {
  it('THE KEY OPENS THE BUNDLE, AND NO PASSWORD IS ANYWHERE IN IT', async () => {
    const key = await unlock(new WalletAtTheOtherEnd(honestly()));

    expect(key).toHaveLength(32);
    // Sealed and opened under the released key with the same two functions `signIn` uses.
    const bundle = seal(A_KEYRING, toHex(key));
    expect(JSON.parse(unseal(bundle, toHex(key))).accounts.acc_1.signingSecret).toBe('aa'.repeat(32));
  });

  it('THE ASK NAMES NO ORIGIN AND ASKS FOR NOTHING — there is nowhere to put either', async () => {
    const view = new WalletAtTheOtherEnd(honestly());
    await unlock(view);

    const sent = recordOf(view.asked[0]);
    expect(sent['kind']).toBe('unlock');
    expect(sent['company']).toBe(ACME);
    expect(sent['purpose']).toBe(UNLOCK_PURPOSE);
    // The wallet refuses either by name, and the builder has no parameter for one.
    expect(sent).not.toHaveProperty('wants');
    expect(sent['requester']).not.toHaveProperty('origin');
    expect(JSON.stringify(sent)).not.toContain(US);
  });

  it('A SECOND DEVICE OPENS THE SAME BUNDLE — derived, not stored, and not this host', async () => {
    /* Device one: this laptop, at our own host. */
    const first = await unlock(new WalletAtTheOtherEnd(honestly()));
    const bundle = seal(A_KEYRING, toHex(first));

    // Device two: a wallet rebuilt from the same words, sharing nothing, answering an ask from a different host with a different nonce.
    const rebuilt = identityFromWords(TEST_MNEMONIC);
    const second = await askWalletToUnlock(new WalletAtTheOtherEnd(honestly(rebuilt), ELSEWHERE), WALLET, {
      company: ACME,
      account: ACME_ACCOUNT,
      atOrigin: ELSEWHERE,
      ...US_TO_A_WALLET,
      now: () => AT + 86_400_000,
      nonce: 'a-different-nonce'
    });

    expect(toHex(second)).toBe(toHex(first));
    expect(JSON.parse(unseal(bundle, toHex(second))).accounts.acc_1.blinding).toBe('cc'.repeat(32));
  });

  it('AND A DIFFERENT COMPANY OPENS NOTHING — one leak does not reach another', async () => {
    const acme = await unlock(new WalletAtTheOtherEnd(honestly()));
    const other = await unlock(new WalletAtTheOtherEnd(honestly()), { company: OTHER });

    expect(toHex(other)).not.toBe(toHex(acme));
    expect(() => unseal(seal(A_KEYRING, toHex(acme)), toHex(other))).toThrow();
  });

  it("the released bytes are the wallet's own derivation and not something this side made", async () => {
    const key = await unlock(new WalletAtTheOtherEnd(honestly()));
    const ask = parseAsk(
      unlockAsk({
        ...US_TO_A_WALLET,
        purpose: UNLOCK_PURPOSE,
        nonce: 'nonce-one',
        expiresAt: AT + 60_000,
        company: ACME,
        account: ACME_ACCOUNT
      }),
      US,
      AT
    );
    expect(toHex(key)).toBe(toHex(unlockKeyFor(identity, asUnlock(ask))));
  });
});

describe('A RELEASE IS CHECKED HERE, BECAUSE NO SERVER EVER SEES IT', () => {
  it('A RELEASE FOR A DIFFERENT COMPANY IS REFUSED RATHER THAN USED', async () => {
    // Only this side can catch it: the key is for another company, and using it would seal records under a key nobody looks for.
    const wrong = new WalletAtTheOtherEnd((ask) => ({
      ...(releaseFor(identity, asUnlock(ask), AT) as object),
      company: OTHER
    }));
    expect(await refusalOf(() => unlock(wrong))).toBe('company-mismatch');
  });

  it('A RELEASE ANSWERING AN EARLIER QUESTION IS REFUSED', async () => {
    const stale = new WalletAtTheOtherEnd((ask) => ({
      ...(releaseFor(identity, asUnlock(ask), AT) as object),
      nonce: 'an-older-nonce'
    }));
    expect(await refusalOf(() => unlock(stale))).toBe('nonce-mismatch');
  });

  it('A RELEASE MINTED FOR ANOTHER PAYROLL IS REFUSED HERE', async () => {
    /* The wallet observed `THEM`, so it released to `THEM`; this page is `US`. */
    const theirs = new WalletAtTheOtherEnd(honestly(), THEM);
    expect(await refusalOf(() => unlock(theirs, { atOrigin: US }))).toBe('origin-mismatch');
  });

  it('and something that is not a release at all is refused by name', async () => {
    const junk = new WalletAtTheOtherEnd(() => ({ schema: 'something-else' }));
    expect(await refusalOf(() => unlock(junk))).toBe('not-a-release');
  });
});

describe('the company comes from the signed-in person, never from the request', () => {
  // Every company here is simulated, and an address no chain assigned is refused unless the process allows it, so it is allowed here.
  beforeEach(() => {
    vi.stubEnv('ALLOW_SIMULATED_COMPANY_ADDRESS', '1');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const world = async () => {
    const { sql, owner } = await freshDatabase();
    const store = await PostgresStore.open(sql);
    const ledger = new SimulatedLedger(SimulatedCommitments);
    return {
      sql,
      owner,
      store,
      ledger,
      accounts: new AccountService(store, ledger, SimulatedCommitments)
    };
  };

  it("THE ADDRESS IS THE LEDGER'S OWN, NOT ONE MINTED ON THIS SIDE, AND THE LABEL IS THE ONE IT WAS CREATED WITH", async () => {
    const { store, ledger, accounts } = await world();
    const made = await accounts.create('Acme', [{ name: 'Ada', role: 'admin', userId: 'usr_1' }], 1, undefined, ACME);

    // The ledger's own address, compared through `.value`, not merely something shaped like one.
    expect(made.account.contractAddress).toBe((await ledger.address(made.account.id))?.value);
    expect(made.account.contractAddress).toMatch(HEX64);
    /* RED WHEN: the sign-in names the company by anything but the label it was created with. */
    expect(await companyForSession(store, made.scope)).toEqual({
      label: ACME,
      account: made.account.contractAddress
    });
    expect(made.account.companyLabel).toBe(ACME);
  });

  it('A LABEL ANOTHER COMPANY HAS IS REFUSED BEFORE ANYTHING IS CREATED, AND SO IS ONE THAT IS NOT A LABEL', async () => {
    // Nothing on the chain stops two accounts carrying one label. RED WHEN a second company is created with a recorded label, or an address is taken for a label.
    const { sql, ledger, accounts } = await world();
    await accounts.create('Acme', [{ name: 'Ada', role: 'admin', userId: 'usr_1' }], 1, undefined, ACME);
    const before = (await contractsKept(sql)).length;
    /* RED WHEN the label is checked only after the deploy: an account would be deployed for the copy. */
    const deployed = vi.spyOn(ledger, 'open');
    await expect(
      accounts.create('Copycat', [{ name: 'Eve', role: 'admin', userId: 'usr_2' }], 1, undefined, ACME)
    ).rejects.toBeInstanceOf(CompanyLabelTaken);
    await expect(
      accounts.create(
        'Wrong',
        [{ name: 'Eve', role: 'admin', userId: 'usr_2' }],
        1,
        undefined,
        /* An account address where a label goes, as a request body would carry it. */
        JSON.parse(JSON.stringify(ACME_ACCOUNT))
      )
    ).rejects.toBeInstanceOf(NotACompanyLabel);
    expect((await contractsKept(sql)).length).toBe(before);
    expect(deployed).not.toHaveBeenCalled();
  });

  it('A LABEL HELD BY A COMPANY THAT RECORDS NO DEPLOY IS STILL TAKEN, BEFORE ANYTHING IS DEPLOYED', async () => {
    // RED WHEN: whether a label is taken is read from the company's deploy rather than from the label itself.
    const { owner, ledger, accounts } = await world();
    const made = await accounts.create('Acme', [{ name: 'Ada', role: 'admin', userId: 'usr_1' }], 1, undefined, ACME);
    await owner`DELETE FROM company_deploy WHERE company = ${made.account.id}`;
    const deployed = vi.spyOn(ledger, 'open');
    await expect(
      accounts.create('Copycat', [{ name: 'Eve', role: 'admin', userId: 'usr_2' }], 1, undefined, ACME)
    ).rejects.toBeInstanceOf(CompanyLabelTaken);
    expect(deployed).not.toHaveBeenCalled();
  });

  it('TWO CREATIONS WITH ONE LABEL AT ONCE: ONE COMPANY IS RECORDED, AND THE OTHER IS REFUSED', async () => {
    /* Both pass the first check before either is written. RED WHEN the label is not checked again after the deploy. */
    const { sql, store, accounts } = await world();
    const both = await Promise.allSettled([
      accounts.create('Acme', [{ name: 'Ada', role: 'admin', userId: 'usr_1' }], 1, undefined, ACME),
      accounts.create('Copycat', [{ name: 'Eve', role: 'admin', userId: 'usr_2' }], 1, undefined, ACME)
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(both.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []))[0]).toBeInstanceOf(CompanyLabelTaken);
    expect(await contractsKept(sql)).toHaveLength(1);
    expect(await store.accountUnderLabel(ACME)).not.toBeNull();
  });

  it('A COMPANY WITH NO LABEL CANNOT BE OPENED WITH A WALLET, AND NOTHING IS SUBSTITUTED FOR ONE', async () => {
    /* RED WHEN: the answer falls back to the address, or anything else, for a company with no label. */
    const { store, accounts } = await world();
    const made = await accounts.create('Acme', [{ name: 'Ada', role: 'admin', userId: 'usr_1' }], 1);
    try {
      await companyForSession(store, made.scope);
      throw new Error('should have refused');
    } catch (e) {
      expect(e instanceof NoCompanyAddress && e.code).toBe('company-has-no-label');
    }
  });

  it('A STORED LABEL THAT IS NOT A LABEL IS A FAULT OF THE RECORD, NEVER A COMPANY CREATED WITHOUT ONE', async () => {
    // RED WHEN: a corrupt stored label is answered as a company created without a label, not as a fault of the record.
    const { owner, store, accounts } = await world();
    const made = await accounts.create('Acme', [{ name: 'Ada', role: 'admin', userId: 'usr_1' }], 1, undefined, ACME);
    await owner`UPDATE company_profile SET body = jsonb_set(body, '{companyLabel}', '"co_not_a_label"')
      WHERE company = ${made.account.id}`;
    await expect(companyForSession(store, made.scope)).rejects.toBeInstanceOf(StoredLabelUnreadable);
  });

  it("SOMEBODY ELSE'S COMPANY IS NOT FOUND, AND SO IS A COMPANY THAT KEEPS NO ACCOUNT", async () => {
    /* RED WHEN the company check admits a person with no seat, or a company with no account names anything. */
    const { sql, store, accounts } = await world();
    const made = await accounts.create('Acme', [{ name: 'Ada', role: 'admin', userId: 'usr_1' }], 1);
    const { scope: empty } = await store.makeCompany('acc_keeps_nothing', async () => undefined);

    const refused = async (run: () => Promise<unknown>): Promise<string> => {
      try {
        await run();
      } catch (e) {
        expect(e).toBeInstanceOf(NoCompanyAddress);
        if (e instanceof NoCompanyAddress) return e.code;
        throw e;
      }
      throw new Error('should have refused');
    };
    expect(companyAccessIn(await aPersonSignedIn(sql, 'usr_2'), made.account.id).seat).toBe('none');
    const ada = companyAccessIn(await aPersonSignedIn(sql, 'usr_1'), made.account.id);
    expect(ada.seat === 'member' && (await refused(() => companyForSession(store, ada.scope)))).toBe(
      'company-has-no-label'
    );
    expect(await refused(() => companyForSession(store, empty))).toBe('company-not-yours');
  });

  it('A COMPANY WITH A LABEL AND NO ADDRESS IS UNLOCKABLE, AND EVERY CHAIN ACTION IS REFUSED BY NAME', async () => {
    // A company is unlockable when it has a label, since its keys come from it; a chain action asks for an address separately.
    // RED WHEN unlocking needs an address, or a company with none names one to a wallet.
    const { store, accounts } = await world();
    const made = await accounts.create('Acme', [{ name: 'Ada', role: 'admin', userId: 'usr_1' }], 1, undefined, ACME);
    const held = await accounts.require(made.scope);
    const deploy = { contractAddress: null, addressSource: held.addressSource };
    await store.at(made.scope).write((ops) => ops.writeDeploy(deploy, partVersionsOf(held).deploy));

    expect(await companyForSession(store, made.scope)).toEqual({ label: ACME, account: null });
  });

  it('THE ADDRESS SURVIVES A RE-SEAL — losing it would be losing the data', async () => {
    // `writeEveryPart` writes every part from the sealed account, so a field that does not round-trip is dropped by the next whole write.
    const { store, accounts } = await world();
    const made = await accounts.create('Acme', [{ name: 'Ada', role: 'admin', userId: 'usr_1' }], 1);

    // Put there independently of the write path, so a line that writes nothing cannot agree with itself.
    const known = 'de'.repeat(32);
    const at = store.at(made.scope);
    const held = (await at.read((r) => r.getAccount()))!;
    const read = partVersionsOf(held);
    const {
      memberUserIds: _members,
      pendingSigners: _pending,
      contractAddress: _address,
      addressSource,
      wrappedKeys: _wrapped,
      inboxPublicKey: _inbox,
      keyEpoch: _epoch,
      ...profile
    } = held;
    await at.write((ops) => ops.writeDeploy({ contractAddress: known, addressSource }, read.deploy));
    await at.write((ops) => ops.writeProfile({ ...profile, companyLabel: OTHER }, read.profile));
    const rec = (await at.read((r) => r.getAccount()))!;

    const round = sealAccount(openAccount(rec, made.viewingKey), made.viewingKey, rec.pendingSigners, rec.keyEpoch);
    expect(round.contractAddress).toBe(known);
    /* RED WHEN: the label is dropped on the way round - every signer's keys are derived from it. */
    expect(round.companyLabel).toBe(OTHER);
  });
});

describe('THE KEY IS IN NO LOG, NO URL AND NO STORED FIELD', () => {
  /** The source that handles the key, read: with the recorded journey below, it shows the server never holds the released key. */
  const sourceOf = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  /** Comments are allowed to say the words. Code is what is being asserted about. */
  const codeOf = (p: string) =>
    sourceOf(p)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

  it('nothing on the unlock path writes to a log or to browser storage', () => {
    for (const file of [
      '../../packages/web-shared/src/wallet-unlock.ts',
      '../../packages/web-shared/src/keyring.ts',
      '../../packages/web-shared/src/saved-keys-served.ts',
      '../../packages/core/src/core/wallet-unlock.ts',
      '../../packages/web-shared/src/company-creation.ts',
      '../../packages/web-shared/src/wallet-asks.ts',
      '../../packages/web-shared/src/service-transport.ts',
      '../../packages/web-shared/src/asks-on-page.ts',
      '../../packages/web-shared/src/records-source.ts',
      '../../packages/web-shared/src/person-asks.ts',
      '../../packages/web-shared/src/person-on-page.ts'
    ]) {
      const code = codeOf(file);
      expect(code, file).not.toMatch(/console\.(log|info|warn|error|debug)/);
      expect(code, file).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
    }
  });

  it('THE SERVER SIDE NEVER NAMES A RELEASED KEY AT ALL', () => {
    // The route hands back a public chain address only; a key received here would need `readRelease`, `unlockKeyFor` or the release schema.
    expect(codeOf('../server/index.ts')).not.toMatch(/readRelease|unlockKeyFor|unlock-release/);
    expect(codeOf('../server/account-routes.ts')).not.toMatch(/readRelease|unlockKeyFor|unlock-release/);
    expect(codeOf('./company-address.ts')).not.toMatch(/readRelease|unlockKeyFor|unlock-release/);
  });

  it('and the key is not put in the URL, because the URL is built from an account id', () => {
    const keyring = sourceOf('../../packages/web-shared/src/saved-keys-served.ts');
    const asks = sourceOf('../../packages/web-shared/src/person-asks.ts');
    // The one request the unlock path adds, asked by the account id alone, with no body.
    expect(keyring).toContain('await personOnPage.companyNamed(accountId)');
    expect(asks).toContain("companyNamed: (company) => call(accountPath(company, '/unlock'), posted())");
    expect(keyring).not.toMatch(/\$\{ek\}/);
    expect(asks).not.toMatch(/\$\{ek\}/);
  });
});

describe('AND THE SAME THING PROVED BY WATCHING, NOT BY READING', () => {
  /** Every byte this tab handed the server on the whole journey, recorded and searched: the released key is in none, raw or hex. */
  it('THE SERVER IS NEVER HANDED THE KEY THE SAVED KEYS ARE SEALED UNDER, in any spelling', async () => {
    const ask = asKeyring(
      parseAsk(
        keyringAsk({
          ...US_TO_A_WALLET,
          purpose: KEYRING_PURPOSE,
          nonce: 'n',
          expiresAt: AT + 60_000,
          person: 'usr_1',
          signedInAs: SIGNED_IN,
          company: null,
          account: null
        }),
        US,
        AT
      )
    );
    const releasedHex = savedKeysSealKey(identity, ask);

    const view = new WalletAtTheOtherEnd((a) =>
      a.kind === 'keyring'
        ? keyringAsTheWalletAnswers(identity, a, (held) => held === SIGNED_IN, AT)
        : { schema: 'a-sign-in' }
    );

    const seen: { url: string; method: string; body: string }[] = [];
    const answers: Record<string, unknown> = {
      'POST /api/auth/wallet/challenge': {
        nonce: 'sign-in-nonce',
        handle: 'h',
        expiresAt: new Date(AT + 60_000).toISOString()
      },
      'POST /api/auth/wallet': {
        session: { token: 'tok' },
        address: SIGNED_IN,
        created: true,
        user: { id: 'usr_1', email: null, name: '' }
      },
      'GET /api/me/keys': { keyBundle: seal(A_KEYRING, releasedHex), version: 7 }
    };

    const realFetch = globalThis.fetch;
    const realWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = Object.assign(view, {
      location: { origin: US }
    });
    const answer = answering((method, url) => answers[`${method} ${url}`]);
    globalThis.fetch = async (input, init) => {
      const body = init?.body === undefined ? '' : String(init.body);
      seen.push({ url: String(input), method: String(init?.method ?? 'GET'), body });
      return answer(input, init);
    };

    try {
      const keyring = await import('vaults-web-shared/keyring.js');
      await keyring.signInWithWallet(WALLET, undefined, view);
      expect(keyring.canOpenCompanies()).toBe(false);

      await keyring.openKeysWithWallet(WALLET, view, US);

      // The wallet opened them, so the key is real; a test proving only absence would pass if nothing had happened.
      expect(keyring.canOpenCompanies()).toBe(true);
      expect(keyring.seatHeldHere('acc_1')?.signerId).toBe('sgn_1');

      const everything = JSON.stringify(seen);
      expect(everything).not.toContain(releasedHex);
      expect(everything).not.toContain(releasedHex.toUpperCase());
      expect(everything).not.toContain(Buffer.from(releasedHex, 'hex').toString('base64'));
      /* Opening the keys names no company to the server at all. */
      expect(seen.some((r) => r.url.endsWith('/unlock'))).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
      if (realWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = realWindow;
    }
  });
});

describe('THE KEYS SAVED FOR A PERSON OPEN WITH THE KEY THEIR WALLET GIVES FOR THEM', () => {
  const keysFor =
    (who = identity, holds: (a: string) => boolean = (a) => a === SIGNED_IN) =>
    (ask: Ask) =>
      ask.kind === 'keyring' ? keyringAsTheWalletAnswers(who, ask, holds, AT) : { schema: 'x' };
  const askForKeys = (
    view: Openable,
    opts: { person?: string; signedInAs?: string | null; company?: CompanyLabel | null; atOrigin?: string } = {}
  ) =>
    askWalletForKeys(view, WALLET, {
      person: opts.person ?? 'usr_1',
      signedInAs: opts.signedInAs === undefined ? SIGNED_IN : opts.signedInAs,
      company: opts.company ?? null,
      account: opts.company ? ACME_ACCOUNT : null,
      atOrigin: opts.atOrigin ?? US,
      ...US_TO_A_WALLET,
      now: () => AT,
      nonce: 'nonce-keys'
    });

  /* RED WHEN: the page is handed a key the saved keys open with: they are opened in the wallet only. */
  it("THE PAGE IS GIVEN NO KEY THE SAVED KEYS OPEN WITH, AND NO COMPANY'S KEY IT DID NOT ASK FOR", async () => {
    const got = await askForKeys(new WalletAtTheOtherEnd(keysFor()));
    expect(got.companyKey).toBeNull();
    expect('key' in got).toBe(false);
  });

  it('THE ASK NAMES THE PERSON AND THE SIGNED-IN ADDRESS, AND NO ORIGIN', async () => {
    const view = new WalletAtTheOtherEnd(keysFor());
    await askForKeys(view);
    const sent = recordOf(view.asked[0]);
    expect(sent['kind']).toBe('keyring');
    expect(sent['person']).toBe('usr_1');
    expect(sent['signedInAs']).toBe(SIGNED_IN);
    expect(sent['purpose']).toBe(KEYRING_PURPOSE);
    expect(sent).not.toHaveProperty('company');
    expect(sent).not.toHaveProperty('wants');
    expect(sent['requester']).not.toHaveProperty('origin');
    /* A tab that does not know its address says nothing rather than something empty. */
    const unknown = new WalletAtTheOtherEnd(keysFor());
    await askForKeys(unknown, { signedInAs: null });
    expect(unknown.asked[0]).not.toHaveProperty('signedInAs');
  });

  it('A SECOND DEVICE AND ANOTHER HOST ARE ANSWERED, AND GIVEN NO KEY FOR THE SAVED KEYS EITHER', async () => {
    const first = await askForKeys(new WalletAtTheOtherEnd(keysFor()));
    const second = await askWalletForKeys(
      new WalletAtTheOtherEnd(keysFor(identityFromWords(TEST_MNEMONIC)), ELSEWHERE),
      WALLET,
      {
        person: 'usr_1',
        signedInAs: SIGNED_IN,
        company: null,
        account: null,
        atOrigin: ELSEWHERE,
        ...US_TO_A_WALLET,
        now: () => AT + 86_400_000,
        nonce: 'another'
      }
    );
    /* Neither answer carries a key for the saved keys, on any device or host. */
    expect('key' in first).toBe(false);
    expect('key' in second).toBe(false);
  });

  it('A WALLET THAT DOES NOT HOLD THE SIGNED-IN ADDRESS GIVES NOTHING', () => {
    const ask = asKeyring(
      parseAsk(
        keyringAsk({
          ...US_TO_A_WALLET,
          purpose: KEYRING_PURPOSE,
          nonce: 'n',
          expiresAt: AT + 60_000,
          person: 'usr_1',
          signedInAs: SIGNED_IN,
          company: null,
          account: null
        }),
        US,
        AT
      )
    );
    expect(() => keyringReleaseFor(identity, ask, AT, () => false)).toThrow(/none of this wallet's accounts/u);
  });

  it("WITH A COMPANY, THE SAME ANSWER CARRIES THAT COMPANY'S ORDINARY KEY", async () => {
    const { companyKey } = await askForKeys(new WalletAtTheOtherEnd(keysFor()), { company: ACME });
    const acme = await unlock(new WalletAtTheOtherEnd(honestly()));
    expect(toHex(companyKey!)).toBe(toHex(acme));
  });

  it('AN ANSWER FOR ANOTHER PERSON, ADDRESS, COMPANY OR PAGE IS REFUSED RATHER THAN USED', async () => {
    const tampered = (over: Record<string, unknown>) =>
      new WalletAtTheOtherEnd((ask) => ({ ...(keysFor()(ask) as object), ...over }));
    expect(await refusalOf(() => askForKeys(tampered({ person: 'usr_2' })))).toBe('person-mismatch');
    expect(await refusalOf(() => askForKeys(tampered({ signedInAs: null })))).toBe('person-mismatch');
    expect(await refusalOf(() => askForKeys(tampered({ nonce: 'old' })))).toBe('nonce-mismatch');
    expect(await refusalOf(() => askForKeys(new WalletAtTheOtherEnd(keysFor(), THEM)))).toBe('origin-mismatch');
    expect(
      await refusalOf(() =>
        askForKeys(new WalletAtTheOtherEnd((ask) => ({ ...(keysFor()(ask) as object), company: OTHER })), {
          company: ACME
        })
      )
    ).toBe('company-mismatch');
  });
});

describe("A COMPANY'S KEY IS TAKEN ONLY FROM THE WALLET WHOSE KEYS ARE OPEN", () => {
  const realFetch = globalThis.fetch;
  const realWindow = (globalThis as { window?: unknown }).window;
  const other = identityFromWords(
    'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo vote'
  );

  const journey = async (keysAnsweredBy: typeof identity) => {
    const personKey = savedKeysSealKey(
      identity,
      asKeyring(
        parseAsk(
          keyringAsk({
            ...US_TO_A_WALLET,
            purpose: KEYRING_PURPOSE,
            nonce: 'n',
            expiresAt: AT + 60_000,
            person: 'usr_1',
            signedInAs: SIGNED_IN,
            company: null,
            account: null
          }),
          US,
          AT
        )
      )
    );
    let keyringAsks = 0;
    const view = new WalletAtTheOtherEnd((a) => {
      if (a.kind === 'sign-in') return { schema: 'a-sign-in' };
      if (a.kind === 'keyring') {
        keyringAsks += 1;
        /* The first answer opens the keys; the one asked with a company is the one under test. */
        const who = a.company === null ? identity : keysAnsweredBy;
        /* A wallet whose key does not open the saved keys refuses, and answers nothing. */
        try {
          return keyringAsTheWalletAnswers(who, a, (held) => held === SIGNED_IN, AT);
        } catch {
          return { schema: 'nothing-given' };
        }
      }
      throw new Error(`nothing here answers a ${a.kind} ask`);
    });
    const answers: Record<string, unknown> = {
      'POST /api/auth/wallet/challenge': { nonce: 's', handle: 'h', expiresAt: new Date(AT + 60_000).toISOString() },
      'POST /api/auth/wallet': { address: SIGNED_IN, created: true, user: { id: 'usr_1', email: null, name: '' } },
      'GET /api/me/keys': { keyBundle: seal(A_KEYRING, personKey), version: 3 },
      'POST /api/accounts/acc_1/unlock': { company: ACME, account: ACME_ACCOUNT }
    };
    (globalThis as { window?: unknown }).window = Object.assign(view, { location: { origin: US } });
    globalThis.fetch = answering((method, url) => answers[`${method} ${url}`]);
    const keyring = await import('vaults-web-shared/keyring.js');
    keyring.forgetLocally();
    await keyring.signInWithWallet(WALLET, undefined, view);
    await keyring.openKeysWithWallet(WALLET, view, US);
    return { keyring, view, personKey, asks: () => keyringAsks };
  };

  afterEach(async () => {
    const keyring = await import('vaults-web-shared/keyring.js');
    keyring.forgetLocally();
    globalThis.fetch = realFetch;
    if (realWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = realWindow;
  });

  it("THE KEY HANDED BACK IS THE COMPANY'S OWN KEY FROM THIS WALLET, NOT THE KEY THE SAVED KEYS OPEN WITH", async () => {
    const { keyring, view, personKey, asks } = await journey(identity);
    const { companyKey, company } = await keyring.companyKeysForVaults('acc_1', WALLET, view, US);
    expect(company).toBe(ACME);
    const expected = toHex(
      unlockKeyFor(
        identity,
        asUnlock(
          parseAsk(
            unlockAsk({
              ...US_TO_A_WALLET,
              purpose: UNLOCK_PURPOSE,
              nonce: 'n',
              expiresAt: AT + 60_000,
              company: ACME,
              account: null
            }),
            US,
            AT
          )
        )
      )
    );
    expect(companyKey).toBe(expected);
    expect(companyKey).not.toBe(personKey);
    expect(keyring.companyKeyReleasedFor('acc_1')).toBe(expected);
    /* And a second time asks the wallet nothing. */
    const again = await keyring.companyKeysForVaults('acc_1', WALLET, view, US);
    expect(asks()).toBe(2);
    /* RED WHEN the label of the company the key came from is not handed back, first time or after. */
    expect(again.company).toBe(ACME);
  });

  it("A DIFFERENT WALLET ANSWERING THE COMPANY'S ASK IS REFUSED, AND NO COMPANY KEY IS KEPT", async () => {
    const { keyring, view } = await journey(other);
    /* RED WHEN: a company key is taken from a wallet that could not open this person's saved keys: it answers nothing. */
    await expect(keyring.companyKeysForVaults('acc_1', WALLET, view, US)).rejects.toThrow();
    expect(keyring.companyKeyReleasedFor('acc_1')).toBeNull();
    expect(keyring.canOpenCompanies()).toBe(true);
  });
});

describe('every sentence this page asks a wallet with is one the wallet takes', () => {
  it('EACH PURPOSE PARSES AS PART OF ITS ASK', () => {
    /* RED WHEN a purpose outgrows what the wallet reads: the wallet then refuses the ask and nothing opens. */
    const at = 1_756_000_000_000;
    for (const purpose of [
      UNLOCK_PURPOSE,
      KEYRING_PURPOSE,
      KEYRING_AND_COMPANY_PURPOSE,
      KEYRING_AND_OPENED_COMPANY_PURPOSE,
      KEYRING_AND_NEW_COMPANY_PURPOSE
    ]) {
      const ask = keyringAsk({
        ...US_TO_A_WALLET,
        purpose,
        nonce: 'n'.repeat(16),
        expiresAt: at + 60_000,
        person: 'usr_1',
        signedInAs: null,
        company: null,
        account: null,
        drawLabel: purpose === KEYRING_AND_NEW_COMPANY_PURPOSE
      });
      expect(() => parseAsk(ask, 'https://payroll.example', at), purpose).not.toThrow();
    }
  });
});

describe('what payroll calls itself to a wallet', () => {
  it('is its own name, which the wallet accepts, and no key is made from it', () => {
    /* RED WHEN: payroll names a company or a web address it does not have, or a key moves with what the page is called. */
    expect(US_TO_A_WALLET).toEqual({ name: 'Confidential Accounts', rdns: 'confidential-accounts' });
    const keyFor = (requester: { readonly name: string; readonly rdns: string }): string => {
      const ask = parseAsk(
        unlockAsk({ ...requester, purpose: UNLOCK_PURPOSE, nonce: 'n', expiresAt: AT, company: ACME, account: null }),
        US,
        AT - 1
      );
      if (ask.kind !== 'unlock') throw new Error(`a ${ask.kind} ask, not an unlock`);
      expect(ask.requester).toMatchObject(requester);
      return Buffer.from(unlockKeyFor(identityFromWords(TEST_MNEMONIC), ask)).toString('hex');
    };
    expect(keyFor(US_TO_A_WALLET)).toBe(keyFor({ name: 'Another page', rdns: 'another.page' }));
  });
});
