/** The account layer, onboarding, identity and multi-tenancy, the simulated approval round and what a public observer sees. */
import { readFileSync } from 'node:fs';

import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { newSymmetricKey, parseCanonical, seal, unseal } from 'vaults-core/core/crypto.js';
import { SimulatedCommitments, SimulatedLedger } from 'vaults-core/core/ledger.js';
import { inboxPublicKey, openFromInbox, sealToInbox } from 'vaults-core/core/sealed-records.js';
import { inviteKeyOf } from 'vaults-core/core/stored-keys.js';
import type { StateBlinding, User } from 'vaults-core/core/types.js';
import { TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { type Harness, harness, present, THREE_SIGNERS } from '../testing/an-account-harness.js';
import { theCompaniesAPersonIsOn } from '../testing/scopes-through-their-checks.js';
import { AccountService, CompanyLabelTaken } from './account-service.js';
import { IdentityService, KeyBundleVersionRequired, StaleKeyBundle } from './identity.js';
import { PayrollService } from './payroll.js';

/** Two writers reading one row: the second's read is held until the first has written, so both build on one version. */
const oneReadsThenTheOtherWrites = () => {
  let reads = 0;
  let secondRead = (): void => undefined;
  const second = new Promise<void>((done) => (secondRead = done));
  let firstDone: Promise<unknown> = Promise.resolve();
  return {
    waited: async <T>(held: T): Promise<T> => {
      const n = ++reads;
      if (n === 1) await second;
      if (n === 2) {
        secondRead();
        await firstDone;
      }
      return held;
    },
    first: <T>(work: Promise<T>): Promise<T> => {
      firstDone = work.catch(() => undefined);
      return work;
    }
  };
};

describe('account layer', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });

  it("keeps, in the company's first state, the asset blinding its scheme derives from the state's first pay key", async () => {
    const { account, viewingKey } = await h.accounts.create('Acme', THREE_SIGNERS, 2, undefined, drawCompanyLabel());
    const held = present((await h.ledger.fetch(account.id, 0)) ?? undefined);
    const { blinding } = parseCanonical<{ blinding: StateBlinding }>(unseal(held.sealedState, viewingKey));
    /* RED WHEN: the service founds a company with an asset blinding apart from the one its first pay key makes. */
    expect(blinding.assetBlinding).toBe(SimulatedCommitments.assetBlindingOf(present(blinding.payRecordKey)));
  });

  it('refuses a threshold larger than the signer set', async () => {
    await expect(h.accounts.create('Bad', THREE_SIGNERS, 4, undefined, drawCompanyLabel())).rejects.toThrow(
      /not valid/
    );
  });

  /** The account service over the test's store, with its label check and its creation open to a stand-in. */
  const over = (stand: Partial<Pick<Harness['store'], 'companyOfLabel' | 'makeCompany'>>) =>
    new AccountService(
      {
        companyOfLabel: stand.companyOfLabel ?? ((l) => h.store.companyOfLabel(l)),
        makeCompany: stand.makeCompany ?? ((id, fn) => h.store.makeCompany(id, fn)),
        at: h.store.at.bind(h.store)
      },
      h.ledger,
      SimulatedCommitments
    );

  it('TWO CREATIONS WITH ONE LABEL THAT BOTH PASS THE CHECK: ONE IS MADE, THE OTHER TOLD THE LABEL IS TAKEN', async () => {
    // RED WHEN the store's refusal of the second write reaches the caller as anything but the label taken after a deploy.
    const label = drawCompanyLabel();
    let writes = 0;
    const blind = over({
      /* Blind until both writes are under way, so each create's own checks pass and only the write can refuse. */
      companyOfLabel: async (l) => (writes < 2 ? null : h.store.companyOfLabel(l)),
      makeCompany: (id, fn) => {
        writes += 1;
        return h.store.makeCompany(id, fn);
      }
    });
    const both = await Promise.allSettled([
      blind.create('Acme', THREE_SIGNERS, 2, undefined, label),
      blind.create('Acme', THREE_SIGNERS, 2, undefined, label)
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused: unknown = both.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []))[0];
    expect(refused).toBeInstanceOf(CompanyLabelTaken);
    expect(refused instanceof Error && refused.message).toMatch(/An empty account was put on the chain/);
    expect(writes).toBe(2);
    expect(await h.store.accountUnderLabel(label)).not.toBeNull();
  });

  it('A CREATE THE STORE REFUSES FOR ANOTHER REASON IS NOT TOLD THE LABEL IS TAKEN', async () => {
    // RED WHEN every refusal of the write is answered as the label taken.
    const down = over({
      makeCompany: async () => {
        throw new Error('the store could not be reached');
      }
    });
    await expect(down.create('Acme', THREE_SIGNERS, 2, undefined, drawCompanyLabel())).rejects.toThrow(
      'the store could not be reached'
    );
  });

  it('A CREATE WHOSE ANSWER WAS LOST IS REFUSED AS IT WAS, NOT ANSWERED AS MADE OR AS THE LABEL TAKEN', async () => {
    // RED WHEN the creation's refusal is swallowed, or answered as anything but itself.
    const lost = over({
      makeCompany: async (id, fn) => {
        await h.store.makeCompany(id, fn);
        throw new Error('the connection closed before the answer');
      }
    });
    await expect(lost.create('Acme', THREE_SIGNERS, 2, undefined, drawCompanyLabel())).rejects.toThrow(
      'the connection closed before the answer'
    );
  });
});

describe('onboarding', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });

  it('TWO WITHDRAWALS OF ONE INVITATION AT ONCE BOTH ANSWER THE ONE MOMENT KEPT', async () => {
    // RED WHEN the withdrawal writes without naming the version it read, and the second moment replaces the first.
    const { account, scope } = await h.accounts.create('Acme', THREE_SIGNERS, 2, undefined, drawCompanyLabel());
    const dana = {
      token: inviteKeyOf('the token handed to Dana'),
      accountId: account.id,
      kind: 'employee' as const,
      subjectId: 'emp_dana',
      createdAt: new Date().toISOString(),
      createdBy: 'usr_operator'
    };
    await h.store.at(scope).write((ops) => ops.putInvite(dana, 0));
    const { waited, first } = oneReadsThenTheOtherWrites();
    const payroll = new PayrollService({
      at: (s) => ({
        read: async (fn) => waited(await h.store.at(s).read(fn)),
        write: (fn) => h.store.at(s).write(fn)
      }),
      runsUnderLabel: (l, p) => h.store.runsUnderLabel(l, p),
      accountUnderLabel: (l) => h.store.accountUnderLabel(l)
    });
    const both = await Promise.allSettled([
      first(payroll.revokeInvite(scope, 'emp_dana')),
      payroll.revokeInvite(scope, 'emp_dana')
    ]);
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    const told = both.flatMap((r) => (r.status === 'fulfilled' ? [r.value.revokedAt] : []));
    expect(new Set(told).size).toBe(1);
    expect((await h.store.at(scope).read((r) => r.listInvites()))[0]?.revokedAt).toBe(told[0]);
  });

  it("A WITHDRAWAL IN ANOTHER COMPANY'S SCOPE FINDS NOTHING OF THIS ONE'S INVITATIONS", async () => {
    // RED WHEN the withdrawal reads invitations from anything but the scope it is handed.
    const { account, scope } = await h.accounts.create('Acme', THREE_SIGNERS, 2, undefined, drawCompanyLabel());
    const other = await h.accounts.create('Globex', THREE_SIGNERS, 2, undefined, drawCompanyLabel());
    const dana = {
      token: inviteKeyOf('the token handed to Dana'),
      accountId: account.id,
      kind: 'employee' as const,
      subjectId: 'emp_dana',
      createdAt: new Date().toISOString(),
      createdBy: 'usr_operator'
    };
    await h.store.at(scope).write((ops) => ops.putInvite(dana, 0));
    const payroll = new PayrollService(h.store);
    expect((await payroll.revokeInvite(scope, 'emp_dana')).revokedAt).toBeDefined();
    await expect(payroll.revokeInvite(other.scope, 'emp_dana')).rejects.toThrow(/no invitation on record for emp_dana/);
  });
});

/** Identity and multi-tenancy: two tenants on one deployment cannot reach each other. */

describe('identity', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });

  /** A person with a sign-in and a sealed bundle, made through the service's own doors; `encKey` stands in for the bytes the wallet releases. */
  let people = 0;
  const enrol = async (email: string | null, encKey = 'ee'.repeat(32)) => {
    const user: User = {
      id: 'usr_enrolled_' + ++people,
      email,
      name: email ?? '',
      keyBundle: seal(JSON.stringify({ signing: 'aa'.repeat(32) }), encKey),
      keyBundleVersion: 1,
      walletKey: 'wk_' + people,
      createdAt: '2026-08-25T00:00:00.000Z'
    };
    const person = await h.store.makePerson(user);
    return { user, person, session: await h.sessionStore.issue(person), encKey };
  };

  // RED WHEN two devices signed in at once can overwrite each other's bundle silently.
  it('A CLIENT CAN WRITE THE BUNDLE IT JUST READ — written back and read again', async () => {
    // The count a client presents is whatever the row already says, read rather than assumed.
    const { person, encKey } = await enrol('ada@acme.co');

    const onTheRow = (await h.store.userOf(person))!.keyBundleVersion!;
    await expect(h.identity.updateKeyBundle(person, seal('{"a":1}', encKey), onTheRow)).resolves.toBeDefined();

    // What a fresh tab is handed is the version it must present next.
    const served = (await h.identity.user(person)).keyBundleVersion ?? 0;
    expect(served).toBe(onTheRow + 1);
    await expect(h.identity.updateKeyBundle(person, seal('{"a":2}', encKey), served)).resolves.toBeDefined();
  });

  it('A KEY BUNDLE WRITE THAT DID NOT SEE THE LAST ONE IS REFUSED', async () => {
    const { person, encKey } = await enrol('ada@acme.co');
    const seal1 = seal(JSON.stringify({ from: 'laptop' }), encKey);
    const seal2 = seal(JSON.stringify({ from: 'phone' }), encKey);

    // RED WHEN the row does not arrive at version one, so every first bundle write is refused as stale.
    expect((await h.store.userOf(person))!.keyBundleVersion).toBe(1);

    /* Both devices read version 1. The laptop writes first and wins. */
    await h.identity.updateKeyBundle(person, seal1, 1);
    expect((await h.store.userOf(person))!.keyBundleVersion).toBe(2);

    /* The phone still thinks it is at 1. Its write would erase the laptop's. */
    await expect(h.identity.updateKeyBundle(person, seal2, 1)).rejects.toThrow(/changed somewhere else/);
    expect(unseal((await h.store.userOf(person))!.keyBundle!, encKey)).toContain('laptop');

    /* Re-reading, it writes cleanly. */
    await h.identity.updateKeyBundle(person, seal2, 2);
    expect(unseal((await h.store.userOf(person))!.keyBundle!, encKey)).toContain('phone');
    expect((await h.store.userOf(person))!.keyBundleVersion).toBe(3);
  });

  it('TWO DEVICES WRITING ON ONE READ: ONE IS REFUSED, AND NEITHER ERASES THE OTHER', async () => {
    // RED WHEN the bundle write does not name the version of the row it read.
    const { person, encKey } = await enrol('ada@acme.co');
    const { waited, first } = oneReadsThenTheOtherWrites();
    const racing = new IdentityService(
      {
        userOf: async (p) => waited(await h.store.userOf(p)),
        putUserOf: (p, u, builtOn) => h.store.putUserOf(p, u, builtOn),
        signedIn: (token) => h.store.signedIn(token)
      },
      h.sessionStore
    );
    const both = await Promise.allSettled([
      first(racing.updateKeyBundle(person, seal(JSON.stringify({ from: 'laptop' }), encKey), 1)),
      racing.updateKeyBundle(person, seal(JSON.stringify({ from: 'phone' }), encKey), 1)
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused: unknown = both.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []))[0];
    expect(refused).toBeInstanceOf(StaleKeyBundle);
    expect(refused instanceof StaleKeyBundle && refused.currentVersion).toBe(2);
    expect((await h.store.userOf(person))!.keyBundleVersion).toBe(2);
  });

  it('A CALLER THAT SENDS NO VERSION WRITES ONLY THE FIRST BUNDLE', async () => {
    // RED WHEN a write naming no version goes over a bundle already kept.
    const { user, encKey } = await enrol('bob@acme.co');
    const bare = await h.store.makePerson({
      ...user,
      id: 'usr_bare',
      walletKey: 'wk_bare',
      keyBundle: null,
      keyBundleVersion: 0
    });
    await h.identity.updateKeyBundle(bare, seal(JSON.stringify({ a: 1 }), encKey));
    await expect(h.identity.updateKeyBundle(bare, seal(JSON.stringify({ a: 2 }), encKey))).rejects.toBeInstanceOf(
      KeyBundleVersionRequired
    );
    expect(unseal((await h.store.userOf(bare))!.keyBundle!, encKey)).toContain('"a":1');
  });

  it('TWO FIRST SAVES NAMING NO VERSION: ONE IS REFUSED, AND THE FIRST IS NOT ERASED', async () => {
    // RED WHEN the check that a bundle is already kept reads apart from the write's own read.
    const { encKey } = await enrol('cy@acme.co');
    const cy = await h.store.makePerson({
      id: 'usr_cy',
      email: null,
      name: '',
      keyBundle: null,
      walletKey: 'wk_cy',
      createdAt: 'x'
    });
    let reads = 0;
    let firstDone: Promise<unknown> = Promise.resolve();
    const racing = new IdentityService(
      {
        userOf: async (p) => {
          if (++reads === 2) await firstDone;
          return h.store.userOf(p);
        },
        putUserOf: (p, u, builtOn) => h.store.putUserOf(p, u, builtOn),
        signedIn: (token) => h.store.signedIn(token)
      },
      h.sessionStore
    );
    const laptop = racing.updateKeyBundle(cy, seal(JSON.stringify({ from: 'laptop' }), encKey));
    firstDone = laptop.catch(() => undefined);
    const both = await Promise.allSettled([
      laptop,
      racing.updateKeyBundle(cy, seal(JSON.stringify({ from: 'phone' }), encKey))
    ]);
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(unseal((await h.store.userOf(cy))!.keyBundle!, encKey)).toContain('laptop');
  });

  it("EACH PERSON'S SCOPE READS AND WRITES ONLY THEIR OWN ROW", async () => {
    // RED WHEN a person's row is read or written from anything but the scope handed in.
    const ada = await enrol('ada@acme.co');
    const raj = await enrol('raj@globex.co');
    await h.identity.updateKeyBundle(ada.person, seal('{"ada":1}', ada.encKey), 1);
    await h.identity.updateKeyBundle(raj.person, seal('{"raj":1}', raj.encKey), 1);
    expect(unseal((await h.identity.user(ada.person)).keyBundle!, ada.encKey)).toContain('ada');
    expect((await h.identity.user(raj.person)).id).toBe(raj.user.id);
  });

  it('THE SERVER HOLDS NOTHING THAT DECRYPTS, and that did not depend on a password', async () => {
    // RED WHEN the row holds anything that opens the bundle: the wallet holds the only secret, off this machine.
    const { person, encKey } = await enrol('ada@acme.co');
    const stored = (await h.store.userOf(person))!;

    expect(JSON.stringify(stored)).not.toContain(encKey);
    expect(JSON.stringify(stored)).not.toContain('aa'.repeat(32));
    /* And nothing that was ever a credential is on the row under any name. */
    expect(JSON.stringify(stored)).not.toMatch(/authHash|authSalt|authKey|password/i);

    /* The client can open its own keys. This process could not have. */
    expect(unseal(stored.keyBundle!, encKey)).toContain('aa'.repeat(32));
  });

  it('signing out ends the sign-in on the server', async () => {
    const { user, session } = await enrol('ada@acme.co');
    expect((await h.identity.signIn(session.token)).person.person).toBe(user.id);

    await h.identity.signOut(session.token);
    await expect(h.identity.signIn(session.token)).rejects.toThrow(/not signed in/);
  });

  it('signs out the other devices and keeps the one asking', async () => {
    const { user, person: ada } = await enrol('ada@acme.co');
    const laptop = await h.sessionStore.issue(ada);
    const phone = await h.sessionStore.issue(ada);

    await h.identity.signOutEverywhere((await h.identity.signIn(laptop.token)).person, laptop.token);
    expect((await h.identity.signIn(laptop.token)).person.person).toBe(user.id);
    await expect(h.identity.signIn(phone.token)).rejects.toThrow(/not signed in/);
  });

  it('shows a person their sessions without showing a token, and ends one by id', async () => {
    const { user, person: ada } = await enrol('ada@acme.co');
    const here = await h.sessionStore.issue(ada, { userAgent: 'the laptop' });
    const phone = await h.sessionStore.issue(ada, { userAgent: 'the phone' });

    const person = (await h.identity.signIn(here.token)).person;
    const live = await h.identity.listSessions(person, here.token);
    expect(JSON.stringify(live)).not.toContain(phone.token);
    expect(live.find((s) => s.userAgent === 'the laptop')!.current).toBe(true);

    const id = live.find((s) => s.userAgent === 'the phone')!.id;
    expect(await h.identity.endSession(person, id)).toBe(true);
    await expect(h.identity.signIn(phone.token)).rejects.toThrow(/not signed in/);
    expect((await h.identity.signIn(here.token)).person.person).toBe(user.id);
  });

  it("a sign-in id is not a licence to end a stranger's sign-in, through the service", async () => {
    // A token is 32 random bytes and its own authority; an id is a short hash shown on a screen, not a credential.
    const { session: ada } = await enrol('ada@acme.co');
    const { user: mal, session: malSession } = await enrol('mal@evil.co');
    const adas = (await h.identity.signIn(ada.token)).person;
    const adaSession = (await h.identity.listSessions(adas, ada.token))[0];

    expect(
      await h.identity.endSession((await h.identity.signIn(malSession.token)).person, present(adaSession).id)
    ).toBe(false);
    expect(await h.identity.listSessions(adas, ada.token)).toHaveLength(1);
    expect((await h.identity.signIn(malSession.token)).person.person).toBe(mal.id);
  });

  it('one answer for a token that is unknown, expired, revoked or malformed', async () => {
    // RED WHEN the refusals differ: a different message for each would turn a stolen token into a question.
    const { user, person, session } = await enrol('ada@acme.co');
    const revoked = await h.sessionStore.issue(person);
    await h.identity.signOut(revoked.token);
    const expired = await h.sessionStore.issue(person, { ttlHours: -1 });

    for (const t of ['', 'garbage', 'a'.repeat(64), revoked.token, expired.token]) {
      await expect(h.identity.signIn(t)).rejects.toThrow(/^not signed in$/);
    }
    expect((await h.identity.signIn(session.token)).person.person).toBe(user.id);
  });

  it('a second instance sharing the store honours the same sessions', async () => {
    // Two IdentityServices over one session store stand in for two server processes; surviving a real restart
    // needs a database and is in sessions.test.ts.
    const { user, session } = await enrol('ada@acme.co');
    const other = new IdentityService(h.store, h.sessionStore);

    expect((await other.signIn(session.token)).person.person).toBe(user.id);
    await other.signOut(session.token);
    await expect(h.identity.signIn(session.token)).rejects.toThrow(/not signed in/);
  });

  it('A SIGN-IN OUTLIVES NOTHING — a token for a row that is gone is not signed in', async () => {
    // RED WHEN a sign-in outliving its user still resolves.
    const { user, session } = await enrol('ada@acme.co');
    expect((await h.identity.signIn(session.token)).person.person).toBe(user.id);

    await h.owner`DELETE FROM users WHERE id = ${user.id}`;
    await expect(h.identity.signIn(session.token)).rejects.toThrow(/not signed in/);
  });
});

describe('multi-tenancy', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });

  /** A person on this deployment: a `User` row, as a wallet sign-in leaves. */
  let people = 0;
  const enrol = async (email: string) => {
    const user: User = {
      id: 'usr_tenant_' + ++people,
      email,
      name: email,
      keyBundle: seal('{}', 'ee'.repeat(32)),
      keyBundleVersion: 1,
      walletKey: 'wk_tenant_' + people,
      createdAt: '2026-08-25T00:00:00.000Z'
    };
    await h.store.makePerson(user);
    return user;
  };

  /** Two unrelated companies on one deployment. */
  const twoTenants = async () => {
    const ada = await enrol('ada@acme.co');
    const raj = await enrol('raj@globex.co');
    const acme = await h.accounts.create(
      'Acme',
      [{ ...present(THREE_SIGNERS[0]), userId: ada.id }],
      1,
      undefined,
      drawCompanyLabel()
    );
    const globex = await h.accounts.create(
      'Globex',
      [{ ...present(THREE_SIGNERS[0]), userId: raj.id }],
      1,
      undefined,
      drawCompanyLabel()
    );
    return { ada, raj, acme, globex };
  };

  it("each company's scope reads that company's account and no other", async () => {
    // RED WHEN the account is read from anything but the scope it is handed.
    const { acme, globex } = await twoTenants();
    expect((await h.accounts.require(acme.scope)).id).toBe(acme.account.id);
    expect((await h.accounts.require(globex.scope)).id).toBe(globex.account.id);
  });

  it('lists only the accounts a user is actually on', async () => {
    const { ada, raj, acme, globex } = await twoTenants();
    expect(await theCompaniesAPersonIsOn(h.sql, ada.id)).toEqual([acme.account.id]);
    expect(await theCompaniesAPersonIsOn(h.sql, raj.id)).toEqual([globex.account.id]);
    expect(await theCompaniesAPersonIsOn(h.sql, 'usr_nobody')).toEqual([]);
  });
});

/** The approval round is enforced as the Compact contract enforces it, so the simulation does not accept what the chain would refuse. */
describe('the approval round, as the chain enforces it', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });

  async function funded(threshold = 2) {
    const c = await h.accounts.create('Acme', THREE_SIGNERS, threshold, undefined, drawCompanyLabel());
    return c;
  }

  it('an account publishes no assets at all, and nothing open', async () => {
    const c = await funded();
    const status = (await h.accounts.ledgerStatus(c.account.id))!;
    expect(status.openProposals).toEqual([]);
    expect(status.threshold).toBe(2);
    expect(status.signerCount).toBe(3);
    // RED WHEN an account publishes any asset entry: even the number of assets involved is not public.
    expect(status.assets).toEqual([]);
  });

  // The probe is run over a value that does carry money before it is trusted over one that should not.
  describe('the public observer view carries nothing denominated in money', () => {
    // Refuses every number and bigint but the named counts of people, and anything that is not an array or plain
    // object, so a formatted amount or a Map cannot pass; a new public figure must be argued into this list.
    const COUNTS_OF_PEOPLE = new Set(['approvalCount', 'threshold', 'signerCount']);

    /** Every money-shaped thing found in a value, as `path: why`. */
    const moneyIn = (value: unknown, path = '', key = ''): string[] => {
      if (typeof value === 'bigint') return [`${path}: a bigint`];
      if (typeof value === 'number') {
        return COUNTS_OF_PEOPLE.has(key) ? [] : [`${path}: a number, under the key "${key}"`];
      }
      if (typeof value === 'string' || typeof value === 'boolean' || value == null) return [];
      if (Array.isArray(value)) return value.flatMap((v, i) => moneyIn(v, `${path}[${i}]`, key));
      if (Object.getPrototypeOf(value) !== Object.prototype) {
        return [`${path}: neither an array nor a plain object, so nothing here can see into it`];
      }
      return Object.entries(value).flatMap(([k, v]) => [
        ...(k === 'amount' || k === 'asset' ? [`${path}.${k}: a field named "${k}"`] : []),
        ...moneyIn(v, `${path}.${k}`, k)
      ]);
    };

    it('THE CONTROL: the probe finds money when money is there', () => {
      // Held in memory, so the probe and the assertion below are not both reading one absence.
      const asItWas = {
        commitments: [{ accountId: 'a', commitment: '00', updatedAt: 't' }],
        settlements: [
          {
            ref: 'r',
            accountId: 'a',
            asset: TEST_TOKEN,
            amount: 12_000_00n,
            memo: 'Payroll 2026-06, 8 recipients',
            at: 't'
          }
        ]
      };
      expect(moneyIn(asItWas)).toEqual([
        '.settlements[0].asset: a field named "asset"',
        '.settlements[0].amount: a field named "amount"',
        '.settlements[0].amount: a bigint'
      ]);
    });

    it('THE SECOND CONTROL: and finds it under a name nobody chose in advance', () => {
      // A future settlement may be called `paid` or `total` and formatted as digits; the probe must see that too.
      const formatted = {
        commitments: [{ accountId: 'a', commitment: '00', updatedAt: 't' }],
        settlements: [{ ref: 'r', currency: TEST_TOKEN, paid: 1200000, at: 't' }]
      };
      expect(moneyIn(formatted)).toEqual(['.settlements[0].paid: a number, under the key "paid"']);

      // A count of people is allowed through, or the rule would refuse the fields this boundary is for.
      expect(moneyIn({ proposals: [{ approvalCount: 1, threshold: 2 }] })).toEqual([]);

      // A container the recursion cannot see into is refused rather than skipped, so it fails closed.
      expect(moneyIn({ rows: new Map([['a', 1n]]) })).toEqual([
        '.rows: neither an array nor a plain object, so nothing here can see into it'
      ]);
    });
  });
});

describe('what the ACCOUNTS table leaves in the store', () => {
  // These assert against the serialised store, not a public view: the claim is about what we hold.

  it("one account's inbox does not open another's, even on the same viewing key", async () => {
    // RED WHEN the account id is dropped from the inbox derivation; only a reused viewing key shows it.
    const vk = newSymmetricKey();
    const box = sealToInbox({ secret: 'devi@acme.co' }, inboxPublicKey(vk, 'acc_1'));
    expect(openFromInbox<{ secret: string }>(box, 'acc_1', vk).secret).toBe('devi@acme.co');
    expect(() => openFromInbox(box, 'acc_2', vk)).toThrow(/will not open/);
  });
});

/** What the simulated ledger says about who has been paid: that it cannot say, never that nobody was. */
describe('the payment set, on a ledger that keeps none', () => {
  // Lower-case and unprefixed, the one spelling this repository's hex round-trip produces.
  const leaf = (n: number) => String(n).padStart(64, '0');

  // RED WHEN it answers anything but null for an account it does not hold.
  it('answers null for an account it does not hold', async () => {
    const ledger = new SimulatedLedger(SimulatedCommitments);
    expect(await ledger.paidAmong('acct_nobody', [leaf(1)])).toBeNull();
  });

  // RED WHEN `known` is true: every payee would read as unpaid on a class that records no payments.
  it('answers that it does not know, rather than that nobody was paid', async () => {
    const h = await harness();
    const { account } = await h.accounts.create('Acme', THREE_SIGNERS, 2, undefined, drawCompanyLabel());
    const answer = await h.ledger.paidAmong(account.id, [leaf(1), leaf(2)]);
    expect(answer).not.toBeNull();
    expect(answer!.known).toBe(false);
    expect(answer!.paid).toEqual([]);
  });

  // RED WHEN anything in the class writes to the payment set, so `known: false` must be revisited.
  it('holds that answer honest: nothing in the class writes to the payment set', () => {
    const src = readFileSync(new URL('../../packages/core/src/core/ledger.ts', import.meta.url), 'utf8');
    const start = src.indexOf('export class SimulatedLedger');
    expect(start).toBeGreaterThan(-1);
    const next = src.indexOf('\nexport class ', start + 1);
    const body = src.slice(start, next === -1 ? src.length : next);
    /* The field really is in this class, so the check below is over something. */
    expect(body).toContain('movements');
    expect(body).not.toMatch(/movements\s*\.\s*(add|delete|clear)\s*\(/);
  });
});
