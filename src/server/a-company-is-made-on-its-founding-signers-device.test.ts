// On a chain the service makes nothing for a company: it records what the founding device made, and refuses a secret.
import express from 'express';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { newStateBlinding, openAccount, sealState } from 'vaults-core/core/account.js';
import { type CompanyFounded, foundTheCompanyHere } from 'vaults-core/core/company-founding.js';
import { type Hex, newSigningKeypair, newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { type Ledger, SimulatedCommitments, SimulatedLedger } from 'vaults-core/core/ledger.js';
import { accountStartOf, assetBlindingOf } from 'vaults-core/midnight/commitments.js';
import { signCompanyFiling } from 'vaults-core/midnight/sealed-record-wire.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { newSeatKeys } from 'vaults-web-shared/accept-seat.js';
import { afterEach, describe, expect, it } from 'vitest';

import { AccountService } from '../core/account-service.js';
import { IdentityService } from '../core/identity.js';
import type { CompanyReads } from '../db/company-at.js';
import { PostgresSessionStore } from '../db/postgres-sessions.js';
import { PostgresStore } from '../db/postgres-store.js';
import { contractsKept } from '../db/system-views.js';
import { PostgresCompanyRecords } from '../db/vault-records.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { aSignInIssued, theMembersScope, thePersonSignedInBy } from '../testing/scopes-through-their-checks.js';
import { ContractBook } from '../wiring/account-contract.js';
import { chainLedger } from '../wiring/chain.js';
import { accountRoutes } from './account-routes.js';
import { authedBy } from './authed.js';
import {
  aCompanyCreatedOnTheLedger,
  recordTheCompanyMadeOnTheDevice,
  secretCarried
} from './company-made-on-the-device.js';
import { A_DEPLOYMENT } from './company-vaults.test-support.js';
import { companyCheck } from './readers-route.js';

const LABEL = companyLabelFrom(`co_${'3d'.repeat(32)}`);
const OTHER_LABEL = companyLabelFrom(`co_${'4d'.repeat(32)}`);
const PERSON = 'usr_founder';
const KEY = { tag: 'schnorr' as const, value: '7a'.repeat(32) };
const LEAF = '4e'.repeat(32);
const FIRST_PAY_KEY: Hex = `${'2a'.repeat(31)}00`;

/** The founding seat's signing secret each company made here was signed with, for a test that signs another of its records. */
const SEAT_SECRET = new WeakMap<CompanyFounded, Hex>();
const madeHere = (over: { label?: CompanyLabel; userId?: string } = {}): CompanyFounded => {
  const signing = newSigningKeypair();
  const f = foundTheCompanyHere({
    name: 'Acme Ltd',
    signer: { name: 'Priya' },
    userId: over.userId ?? PERSON,
    label: over.label ?? LABEL,
    seat: { signingPublicKey: signing.publicKey, wrappingPublicKey: newWrappingKeypair().publicKey, leaf: LEAF },
    signingSecret: signing.secret,
    firstPayKey: FIRST_PAY_KEY,
    assetBlindingOf,
    startOf: accountStartOf
  });
  SEAT_SECRET.set(f, signing.secret);
  return f;
};

const request = (founding: unknown, over: Record<string, unknown> = {}) => ({
  name: 'Acme Ltd',
  signers: [{ name: 'Priya', role: 'admin' }],
  threshold: 1,
  companyLabel: LABEL,
  foundingKey: KEY,
  founding,
  ...over
});

async function aService(opts: { wiring?: 'chain' | 'simulated'; ledger?: Pick<Ledger, 'wiring'> } = {}) {
  const { sql, owner } = await freshDatabase();
  const store = await PostgresStore.open(sql);
  const records = await PostgresCompanyRecords.open(sql);
  const ledger: Pick<Ledger, 'wiring'> = opts.ledger ?? { wiring: opts.wiring ?? 'chain' };
  /* Every company record the service filed, write by write; one write's state before its roster. */
  const filed = async (): Promise<unknown[]> =>
    (await owner<{ body: string }[]>`SELECT body FROM company_sealed_records ORDER BY position, kind DESC`).map(
      (r): unknown => JSON.parse(r.body)
    );
  /* The sign-in check for `person`, run afresh on every call as the route runs it, over one session issued once. */
  const issued = new Map<string, Promise<{ readonly token: string }>>();
  const signInOf =
    (person = PERSON) =>
    async () => {
      const once = issued.get(person) ?? aSignInIssued(sql, store, person);
      issued.set(person, once);
      return thePersonSignedInBy(store, (await once).token);
    };
  const send = (body: unknown, userId = PERSON) =>
    recordTheCompanyMadeOnTheDevice({ store, ledger, records }, signInOf(userId), body);
  /* What `company` keeps now, read through the scope its founder's sign-in makes. */
  const read = async <T>(company: string, fn: (reads: CompanyReads) => Promise<T>): Promise<T> =>
    store.at(await theMembersScope(sql, PERSON, company)).read(fn);
  /* The openings kept for a company never made: none is made, so there is no scope to read them through. */
  const openingsOf = async (company: string): Promise<number> =>
    (await owner<{ n: number }[]>`SELECT count(*)::int AS n FROM account_openings WHERE company = ${company}`)[0]!.n;
  return { store, sql, filed, records, send, signInOf, read, openingsOf };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** A deep copy with the value at `path` changed by `to`, or removed when it answers undefined. */
const edited = (value: unknown, path: readonly string[], to: (was: unknown) => unknown): unknown => {
  const copy: unknown = JSON.parse(JSON.stringify(value));
  let at: unknown = copy;
  for (const key of path.slice(0, -1)) at = isRecord(at) ? at[key] : undefined;
  const last = path.at(-1);
  if (!isRecord(at) || last === undefined) throw new Error(`nothing at ${path.join('.')} to change`);
  const next = to(at[last]);
  if (next === undefined) delete at[last];
  else at[last] = next;
  return copy;
};
/** A copy of a company made here with one change, so a refusal is of exactly that change. */
const changed = (f: CompanyFounded, path: readonly string[], to: (was: unknown) => unknown): unknown =>
  edited(f, path, to);

describe("A COMPANY ITS FOUNDING SIGNER'S DEVICE MADE", () => {
  it('IS RECORDED AS SENT: THE COMPANY, ITS FIRST STATE, AND WHAT ITS ACCOUNT MUST BE DEPLOYED FROM, AND NOTHING IS MADE HERE', async () => {
    const s = await aService();
    const f = madeHere();
    const answer = await s.send(request(f));
    expect(answer).toEqual({ status: 201, body: { account: { id: f.account.id }, state: 'made' } });
    /* RED WHEN: the record kept is not the one the device sealed, or does not say which ledger it is on. */
    expect(await s.read(f.account.id, (r) => r.getAccount())).toEqual({ ...f.account, wiring: 'chain' });
    /* RED WHEN: the account would be read against another seat, key, label or starting commitments than the device made. */
    expect(await s.read(f.account.id, (r) => r.getAccountOpening())).toEqual({
      accountId: f.account.id,
      foundingKey: KEY,
      foundingLeaf: LEAF,
      companyLabel: LABEL,
      ...f.start
    });
    /* RED WHEN: the first state or roster kept is not the record the device sealed and its founding seat signed. */
    expect(await s.filed()).toEqual([f.state, f.roster]);
    /* RED WHEN: the signers are kept anywhere but the roster record: the account record carries none. */
    expect(f.account.sealedRoster).toBeUndefined();
    expect((await s.read(f.account.id, (r) => r.getAccount()))?.sealedRoster).toBeUndefined();
    /* RED WHEN: the answer carries anything secret, or anything this service made. */
    expect(secretCarried(answer)).toBeNull();
  });

  it('SENT AGAIN, IS THE SAME COMPANY: THE SAME ANSWER, NOTHING NEW RECORDED, AND A DIFFERENT ONE UNDER THE SAME ID IS REFUSED', async () => {
    const s = await aService();
    const f = madeHere();
    await s.send(request(f));
    /* RED WHEN: a page that did not hear the first answer makes a second company, or is refused, by sending it again. */
    expect(await s.send(request(f))).toEqual({ status: 200, body: { account: { id: f.account.id }, state: 'made' } });
    expect(await s.filed()).toHaveLength(2);
    expect(await contractsKept(s.sql)).toHaveLength(1);
    /* RED WHEN: another company sent under an id already recorded is written over the first. */
    const other = (() => {
      const o = madeHere();
      const signing = newSigningKeypair();
      const { filedBy: _was, ...unsigned } = o.state;
      const { filedBy: _wasToo, ...unsignedRoster } = o.roster;
      return {
        ...o,
        account: {
          ...o.account,
          id: f.account.id,
          wrappedKeys: o.account.wrappedKeys.map((w, i) => (i === 0 ? { ...w, signerId: o.seat.signerId } : w))
        },
        seat: { ...o.seat, signingPublicKey: signing.publicKey },
        state: signCompanyFiling({ ...unsigned, company: f.account.id }, signing.secret),
        roster: signCompanyFiling({ ...unsignedRoster, company: f.account.id }, signing.secret)
      };
    })();
    const refused = await s.send(request(other));
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('company-taken');
    expect(await s.read(f.account.id, (r) => r.getAccount())).toEqual({ ...f.account, wiring: 'chain' });
  });

  it('SENT AGAIN WITH ANOTHER FIRST ROSTER, THE COMPANY RECORDED IS REFUSED, AND ITS ROSTER IS NOT WRITTEN OVER', async () => {
    const s = await aService();
    const f = madeHere();
    await s.send(request(f));
    /* The same company, with a first roster of other bytes, still signed by the founding seat. */
    const { filedBy: _was, ...unsigned } = f.roster;
    const other = {
      ...f,
      roster: signCompanyFiling(
        { ...unsigned, sealed: { ...unsigned.sealed, iv: '00'.repeat(12) } },
        SEAT_SECRET.get(f)!
      )
    };
    const answer = await s.send(request(other));
    /* RED WHEN: a creation sent again with a different first roster answers as the same company, or writes the roster over. */
    expect([answer.status, answer.body.code]).toEqual([409, 'company-taken']);
    expect(await s.filed()).toEqual([f.state, f.roster]);
  });

  it('SENT AGAIN WITH ANOTHER FIRST STATE, THE COMPANY RECORDED IS REFUSED, AND ITS STATE IS NOT WRITTEN OVER', async () => {
    const s = await aService();
    const f = madeHere();
    await s.send(request(f));
    /* The same company, with a first state of other bytes, still signed by the founding seat. */
    const { filedBy: _was, ...unsigned } = f.state;
    const other = {
      ...f,
      state: signCompanyFiling(
        { ...unsigned, sealed: { ...unsigned.sealed, iv: '00'.repeat(12) } },
        SEAT_SECRET.get(f)!
      )
    };
    const answer = await s.send(request(other));
    /* RED WHEN: a creation sent again with a different first state answers as the same company, or writes the state over. */
    expect([answer.status, answer.body.code]).toEqual([409, 'company-taken']);
    expect(await s.filed()).toEqual([f.state, f.roster]);
  });

  it('THE SAME CREATION SENT TWICE AT ONCE FILES ITS FIRST STATE ONCE AND IS ONE COMPANY', async () => {
    const s = await aService();
    const f = madeHere();
    const answers = await Promise.all([s.send(request(f)), s.send(request(f))]);
    /* RED WHEN: the second of two concurrent sends is refused, or fails on the store's refusal of a second version 1. */
    expect(answers.map((a) => a.status).sort()).toEqual([200, 201]);
    expect(await s.filed()).toEqual([f.state, f.roster]);
    expect((await contractsKept(s.sql)).map((a) => a.company)).toEqual([f.account.id]);
  });

  it('EVERY SECRET THE DEVICE MAKES AT A FOUNDING IS ONE THE SERVICE REFUSES BY NAME', () => {
    const seat = newSeatKeys({ tag: 'schnorr', value: '4c'.repeat(32) });
    const secretOfTheSeat = Object.keys(seat).filter((k) => !k.endsWith('PublicKey'));
    /* RED WHEN: the device makes a secret under a name the service's refusal does not know, so it would be carried as an unknown field and not refused as a secret. */
    for (const name of [
      ...secretOfTheSeat,
      ...Object.keys(newStateBlinding(assetBlindingOf, `${'2a'.repeat(31)}00`)),
      'viewingKey'
    ]) {
      expect(secretCarried({ founding: { [name]: 'aa' } }), name).toBe(name);
    }
    expect(secretOfTheSeat.length).toBeGreaterThan(0);
  });

  it('A REQUEST CARRYING ANY SECRET IS REFUSED BY NAME BEFORE ANYTHING IS READ OR RECORDED', async () => {
    const places: (readonly string[])[] = [[], ['founding'], ['founding', 'seat'], ['founding', 'state']];
    const s = await aService();
    for (const name of [
      'signingSecret',
      'wrappingSecret',
      'blinding',
      'viewingKey',
      'assetBlinding',
      'payoutSeeds',
      'payRecordKey',
      'secrets',
      'seed'
    ]) {
      for (const place of places) {
        const answer = await s.send(edited(request(madeHere()), [...place, name], () => 'aa'.repeat(32)));
        /* RED WHEN: a secret sent under that name, at that depth, is carried, ignored or recorded. */
        expect([answer.status, answer.body.code, answer.body.error], name).toEqual([
          400,
          'a-secret-was-sent',
          expect.stringContaining(`"${name}"`)
        ]);
        expect(await contractsKept(s.sql)).toEqual([]);
        expect(await s.filed()).toEqual([]);
      }
    }
  });

  it('A CREATION THAT CARRIES NOTHING THE DEVICE MADE IS REFUSED: ON A CHAIN THIS SERVICE MAKES NO SECRET', async () => {
    const s = await aService();
    const { founding: _none, ...rest } = request(madeHere());
    const answer = await s.send(rest);
    /* RED WHEN: a creation with no company made on the device is taken, which is this service making its secrets. */
    expect([answer.status, answer.body.code]).toEqual([409, 'made-on-the-founding-signers-device']);
    expect(await contractsKept(s.sql)).toEqual([]);
  });

  it('A COMPANY IS CREATED WITH ITS FOUNDING SIGNER ONLY', async () => {
    for (const over of [
      {
        signers: [
          { name: 'Priya', role: 'admin' },
          { name: 'Sam', role: 'approver' }
        ]
      },
      { threshold: 2 }
    ]) {
      const s = await aService();
      const answer = await s.send(request(madeHere(), over));
      /* RED WHEN: a second signer or a threshold above one is taken. */
      expect([answer.status, answer.body.code]).toEqual([400, 'founded-with-its-founding-signer-only']);
      expect(await contractsKept(s.sql)).toEqual([]);
    }
  });

  it('REFUSES A COMPANY THAT DOES NOT FIT ITSELF, THE PERSON OR THE LABEL, AND ANY PART NOT AS THE DEVICE MAKES IT', async () => {
    const cases: [string, unknown, number, string][] = [
      ['held by somebody else', madeHere({ userId: 'usr_other' }), 422, 'the-company-does-not-fit'],
      ['another label', madeHere({ label: OTHER_LABEL }), 422, 'the-company-does-not-fit'],
      [
        'viewing key wrapped to another seat',
        changed(madeHere(), ['account', 'wrappedKeys', '0', 'signerId'], () => 'sgn_AAAAAAAAAA'),
        422,
        'the-company-does-not-fit'
      ],
      [
        'a seat of zeroes',
        changed(madeHere(), ['seat', 'leaf'], () => '00'.repeat(32)),
        422,
        'the-company-does-not-fit'
      ],
      [
        'a second wrapped key',
        changed(madeHere(), ['account', 'wrappedKeys'], (was) => (Array.isArray(was) ? [...was, was[0]] : was)),
        400,
        'not-a-company-made-on-the-device'
      ],
      [
        'a pending signer',
        changed(madeHere(), ['account', 'pendingSigners'], (was) => (Array.isArray(was) ? [...was, { id: 'p' }] : was)),
        400,
        'not-a-company-made-on-the-device'
      ],
      [
        'a later key epoch',
        changed(madeHere(), ['state', 'keyEpoch'], () => 1),
        400,
        'not-a-company-made-on-the-device'
      ],
      [
        'a first state with no signature',
        changed(madeHere(), ['state', 'filedBy'], () => undefined),
        400,
        'not-a-company-made-on-the-device'
      ],
      [
        'a first state its signature does not cover',
        changed(madeHere(), ['state', 'sealed', 'body'], (was) => `${String(was)}00`),
        422,
        'the-company-does-not-fit'
      ],
      [
        'a first state signed by another seat',
        (() => {
          const f = madeHere();
          const { filedBy: _was, ...unsigned } = f.state;
          return { ...f, state: signCompanyFiling(unsigned, newSigningKeypair().secret) };
        })(),
        422,
        'the-company-does-not-fit'
      ],
      [
        "a first roster signed by a seat other than the founding signer's",
        (() => {
          const f = madeHere();
          const { filedBy: _was, ...unsigned } = f.roster;
          return { ...f, roster: signCompanyFiling(unsigned, newSigningKeypair().secret) };
        })(),
        422,
        'the-company-does-not-fit'
      ],
      [
        'a first roster at a later version',
        (() => {
          const f = madeHere();
          const { filedBy: _was, ...unsigned } = f.roster;
          return { ...f, roster: { ...unsigned, version: 2, filedBy: f.roster.filedBy } };
        })(),
        400,
        'not-a-company-made-on-the-device'
      ],
      [
        'a first roster filed for another company',
        (() => {
          const f = madeHere();
          const { filedBy: _was, ...unsigned } = f.roster;
          return { ...f, roster: { ...unsigned, company: 'acc_another', filedBy: f.roster.filedBy } };
        })(),
        422,
        'the-company-does-not-fit'
      ],
      [
        'the signers carried on the account record as well',
        (() => {
          const f = madeHere();
          return changed(f, ['account', 'sealedRoster'], () => f.account.sealedPolicy);
        })(),
        400,
        'not-a-company-made-on-the-device'
      ],
      [
        'a first state filed for another company',
        (() => {
          const f = madeHere();
          const { filedBy: _was, ...unsigned } = f.state;
          return { ...f, state: { ...unsigned, company: 'acc_another', filedBy: f.state.filedBy } };
        })(),
        422,
        'the-company-does-not-fit'
      ],
      [
        'a record already given an address',
        changed(madeHere(), ['account', 'contractAddress'], () => 'aa'.repeat(32)),
        400,
        'not-a-company-made-on-the-device'
      ],
      [
        'a threshold carried on the record',
        changed(madeHere(), ['account', 'threshold'], () => 1),
        400,
        'not-a-company-made-on-the-device'
      ],
      [
        'two seats on the record',
        changed(madeHere(), ['account', 'signerCount'], () => 2),
        400,
        'not-a-company-made-on-the-device'
      ],
      [
        'a field nobody named',
        changed(madeHere(), ['seat', 'extra'], () => 'aa'),
        400,
        'not-a-company-made-on-the-device'
      ],
      [
        'an id this service would not make',
        changed(madeHere(), ['account', 'id'], () => 'acc_../../x'),
        400,
        'not-a-company-made-on-the-device'
      ]
    ];
    const s = await aService();
    for (const [why, founding, status, code] of cases) {
      const answer = await s.send(request(founding));
      /* RED WHEN: the named misfit is recorded. */
      expect([answer.status, answer.body.code], why).toEqual([status, code]);
      expect(await contractsKept(s.sql), why).toEqual([]);
      expect(await s.filed(), why).toEqual([]);
    }
  });

  it('REFUSES A LABEL ANOTHER COMPANY HAS, AND A DEPLOYMENT THAT KEEPS NO FIRST STATE, RECORDING NOTHING', async () => {
    const s = await aService();
    await s.send(request(madeHere()));
    const second = await s.send(request(madeHere()));
    /* RED WHEN: two companies are recorded with one label. */
    expect([second.status, second.body.code]).toEqual([409, 'company-label-taken']);
    expect(await contractsKept(s.sql)).toHaveLength(1);
  });

  it('A DEPLOYMENT WITH NO FEE PAYER RECORDS A NEW COMPANY: RECORDING ONE PAYS NOTHING', async () => {
    const readsOnly = chainLedger(A_DEPLOYMENT, new ContractBook(async () => null, 'chain'));
    const s = await aService({ ledger: readsOnly });
    /* RED WHEN: a company made on its founding signer's device is refused because nobody here pays fees. */
    expect((await s.send(request(madeHere()))).status).toBe(201);
    expect(await contractsKept(s.sql)).toHaveLength(1);
  });
});

describe('THE ONE SEALING CODE', () => {
  it('THE DEVICE SEALS WITH THE FUNCTIONS THIS SERVICE SEALS WITH: ITS STATE OPENS AS THE SERVICE READS ONE', async () => {
    const { unwrapKey, unseal, parseCanonical } = await import('vaults-core/core/crypto.js');
    const wk = newWrappingKeypair();
    const signing = newSigningKeypair();
    const f = foundTheCompanyHere({
      name: 'Acme Ltd',
      signer: { name: 'Priya' },
      userId: PERSON,
      label: LABEL,
      seat: { signingPublicKey: signing.publicKey, wrappingPublicKey: wk.publicKey, leaf: LEAF },
      signingSecret: signing.secret,
      firstPayKey: FIRST_PAY_KEY,
      assetBlindingOf,
      startOf: accountStartOf
    });
    const viewingKey = unwrapKey(f.account.wrappedKeys[0]!, wk.secret) as Hex;
    /* RED WHEN: the record is sealed some other way than the one opener reads. */
    expect(openAccount(f.account, viewingKey, f.roster).name).toBe('Acme Ltd');
    /* RED WHEN: the record carries the signers beside the roster record, a second copy of them. */
    expect(() => openAccount(f.account, viewingKey, null)).toThrow(/could not be found/u);
    type Opened = { state: Parameters<typeof sealState>[0]; blinding: Parameters<typeof sealState>[1] };
    const opened = parseCanonical<Opened>(unseal(f.state.sealed, viewingKey));
    /* RED WHEN: the state is sealed in another shape than the service's own sealing makes, or with other parts. */
    const ours = parseCanonical<Opened>(
      unseal(sealState(opened.state, opened.blinding, viewingKey, 0).sealed, viewingKey)
    );
    expect(opened).toEqual(ours);
    expect(Object.keys(newStateBlinding(assetBlindingOf, `${'2a'.repeat(31)}00`)).sort()).toEqual(
      Object.keys(opened.blinding).sort()
    );
    expect(new Set([opened.blinding.assetBlinding, opened.blinding.payRecordKey]).size).toBe(2);
  });
});

describe('THE ONE WAY A COMPANY IS CREATED ON A CHAIN', () => {
  it('ON A CHAIN, ONLY AS THE DEVICE MADE IT: THE OLD CREATION IS REFUSED BY NAME, AND THE SIMULATED LEDGER KEEPS ITS OWN', async () => {
    const chain = await aService();
    const old = { name: 'Acme Ltd', signers: [{ name: 'Priya', role: 'admin' }], threshold: 1, companyLabel: LABEL };
    /* RED WHEN: on a chain, a creation that names no founding key reaches any creation at all, which would make the company's secrets here. */
    expect(
      await aCompanyCreatedOnTheLedger(
        { store: chain.store, ledger: { wiring: 'chain' }, records: chain.records },
        chain.signInOf(),
        old
      )
    ).toMatchObject({ status: 409, body: { code: 'created-from-the-founding-signers-browser' } });
    expect(await contractsKept(chain.sql)).toEqual([]);
    /* RED WHEN: on a chain, a company the device made is not recorded as it was sent. */
    const f = madeHere();
    const sim = await aService({ wiring: 'simulated' });
    const send = (s: Awaited<ReturnType<typeof aService>>, body: unknown) =>
      aCompanyCreatedOnTheLedger(
        {
          store: s.store,
          ledger: { wiring: s === sim ? 'simulated' : 'chain' },
          records: s.records
        },
        s.signInOf(),
        body
      );
    expect(await send(chain, request(f))).toEqual({
      status: 201,
      body: { account: { id: f.account.id }, state: 'made' }
    });
    expect(await chain.filed()).toHaveLength(2);
    /* RED WHEN: the simulated ledger, which development and the tests run on, is sent down the chain's path. */
    expect(await send(sim, old)).toBeNull();
    expect(await contractsKept(sim.sql)).toEqual([]);
  });

  it('AN ID WHOSE OPENING ANOTHER CREATION ALREADY RECORDED IS REFUSED, AND NOTHING OF THIS ONE IS KEPT', async () => {
    const s = await aService();
    const f = madeHere();
    const { scope } = await s.store.makeCompany(f.account.id, (ops) =>
      ops.recordAccountOpening({
        accountId: f.account.id,
        foundingKey: KEY,
        foundingLeaf: '5f'.repeat(32),
        companyLabel: LABEL,
        ...f.start
      })
    );
    /* RED WHEN: a creation goes on to keep its state and its company under an id another creation has already opened. */
    expect((await s.send(request(f))).body).toMatchObject({ code: 'company-taken' });
    expect(await s.filed()).toEqual([]);
    expect(await s.store.at(scope).read((r) => r.getAccount())).toBeNull();
  });

  it('TWO COMPANIES WITH ONE LABEL SENT AT ONCE: ONE IS RECORDED, AND NOTHING OF THE OTHER IS KEPT', async () => {
    const s = await aService();
    const [one, two] = [madeHere(), madeHere()];
    const answers = await Promise.all([s.send(request(one)), s.send(request(two))]);
    /* RED WHEN: the label is asked about apart from the write, so two companies sent at once are both recorded with it. */
    expect(answers.map((a) => a.body.code ?? a.status).sort()).toEqual([201, 'company-label-taken']);
    expect(await contractsKept(s.sql)).toHaveLength(1);
    expect(await s.filed()).toHaveLength(2);
  });

  describe('THROUGH THE ACCOUNT ROUTES', () => {
    let close: () => Promise<void> = async () => undefined;
    afterEach(() => close());

    it('A COMPANY MADE ON A DEVICE IS TAKEN FOR THE PERSON SIGNED IN, AND THE SAME ONE SENT AGAIN IS THE SAME COMPANY', async () => {
      const s = await aService();
      const identity = new IdentityService(s.store, new PostgresSessionStore(s.sql));
      const app = express();
      app.use(express.json({ limit: '1mb' }));
      accountRoutes(app, {
        store: s.store,
        accounts: new AccountService(s.store, new SimulatedLedger(SimulatedCommitments), SimulatedCommitments),
        identity,
        ledger: { wiring: 'chain' },
        chosen: { name: 'simulated' },
        companyRecordStore: s.records,
        authed: authedBy({ identity, cookieScope: { domain: null, secure: false }, appOrigin: () => undefined }),
        member: companyCheck,
        wrap: (fn) => fn
      });
      const server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', () => resolve()));
      close = () => new Promise<void>((resolve) => server.close(() => resolve()));
      const send = async (person: string, body: unknown) => {
        const { token } = await aSignInIssued(s.sql, s.store, person);
        const r = await fetch(`http://127.0.0.1:${portOf(server)}/api/accounts`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify(body)
        });
        const answered: unknown = await r.json();
        return { status: r.status, body: answered };
      };
      const f = madeHere();
      /* RED WHEN: the route takes the company for anybody but the person its session signs in. */
      expect((await send('usr_other', request(f))).body).toMatchObject({ code: 'the-company-does-not-fit' });
      expect(await send(PERSON, request(f))).toEqual({
        status: 201,
        body: { account: { id: f.account.id }, state: 'made' }
      });
      /* RED WHEN: the same company sent again is not read through the scope its founder's sign-in makes. */
      expect(await send(PERSON, request(f))).toEqual({
        status: 200,
        body: { account: { id: f.account.id }, state: 'made' }
      });
    });
  });
});
