// @vitest-environment jsdom
import { StaticAssetRegistry } from 'vaults-core/core/assets.js';
import { SEED_ASSETS } from 'vaults-core/core/assets.js';
import type { Employee, PayrollRun } from 'vaults-core/core/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  chain,
  filedPerson,
  formatTokenAmount,
  kr,
  load,
  NIGHT,
  NIGHT_PUBLICLY,
  payable,
  PRIVATE_ADDRESS,
  PUBLIC_ADDRESS,
  putTheStandInsBack,
  ROUTE,
  sealedProposal,
  sealedRun,
  visibilityOf
} from './company-records.test-support.js';
import { aViewOf } from './page-view.test-support.js';

beforeEach(putTheStandInsBack);
afterEach(() => {
  vi.unstubAllEnvs();
});

/** A run that holds only the people its legs are read from. */
const aRunOf = (employees: Employee[], over: Partial<PayrollRun> = {}): PayrollRun => ({
  id: 'run_0000000000r1',
  accountId: 'c1',
  period: '2026-10',
  employees,
  payslips: [],
  totals: {},
  status: 'draft',
  proposalIds: {},
  ...over
});

describe('amounts, marked by how they are paid', () => {
  /* RED WHEN: a payee with no private address, or one with an address of neither kind, is marked private; a run's private and public money are added into one figure; decimals are not the token's record; or an unnamed token is shown as a figure. */
  it('marks each run amount by the address it is paid to, and never adds private and public together', async () => {
    const { readCompany } = await load();
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.runs.of !== 'read') throw new Error('not read');
    const [next, paid] = c.runs.value;
    expect([next!.id, paid!.id]).toEqual(['run_0000000000r1', 'run_0000000000r0']);
    expect(next!.payees.map((p) => [p.name, p.paid, p.amount === null ? null : visibilityOf(p.amount)])).toEqual([
      ['Ana', 'privately', 'private'],
      ['Bo', 'publicly', 'public'],
      ['Cy', 'not-known', 'public'],
      ['Di', 'privately', null],
      ['Ed', 'not-known', 'public']
    ]);
    const night = next!.currencies.find((x) => x.symbol === 'NIGHT')!;
    expect([visibilityOf(night.privately!), formatTokenAmount(night.privately!, 'en')]).toEqual(['private', '5']);
    expect([visibilityOf(night.publicly!), formatTokenAmount(night.publicly!, 'en')]).toEqual(['public', '3.5']);
    expect(next!.currencies.map((x) => [x.code, x.symbol])).toEqual([[NIGHT.code, 'NIGHT']]);
    expect(next!.unrecognised).toBe(1);
    /* RED WHEN a leg is named to a screen by its token rather than its symbol, or is not said to pay the form its key names. */
    /* RED WHEN a leg's token is not the token its key names, so a run's page would hang one token's approvals on another. */
    expect(next!.legs.map(({ pays: _pays, ...leg }) => leg)).toEqual([
      {
        code: NIGHT_PUBLICLY,
        asset: NIGHT.code,
        symbol: 'NIGHT',
        paid: 'publicly',
        vault: 'ab'.repeat(32),
        payees: 3,
        proposal: 'p1',
        form: 'unshielded',
        list: 'employees',
        people: 3,
        total: 3_500_000n,
        leaves: ['01', '02', '03'],
        paidOnChain: 0,
        amounts: [2_000_000n, 1_000_000n, 500_000n],
        unpaid: [0, 1, 2]
      }
    ]);
    /* RED WHEN a leg's people are counted from its recorded leaves rather than the run's people on that leg as the wallet counts them, its total is not their sum, or its payments lose a person, their address or their amount. */
    expect(
      next!.legs[0]!.pays.map((x) => [x.name, x.address, x.amount === null ? null : visibilityOf(x.amount)])
    ).toEqual([
      ['Bo', PUBLIC_ADDRESS, 'public'],
      ['Cy', null, 'public'],
      ['Ed', 'not an address', 'public']
    ]);
    /* RED WHEN: a run carries what the service says of it, its status or its settled day, for a screen to read as paid. */
    expect(['status' in paid!, 'settledAt' in paid!, 'status' in next!, 'settledAt' in next!]).toEqual([
      false,
      false,
      false,
      false
    ]);
    expect(paid!.currencies[0]!.publicly).toBeNull();
    /* The service says r0 settled, and its record names no payment the chain could be asked about, so what is paid of it is not read. */
    expect(paid!.paidOnChain).toBeUndefined();
  });

  /* RED WHEN: a run, a leg or a retry reads as paid from the service's status or settled day, not this device's own read of the chain; or all, some and none of a leg's payments are not told apart. */
  it("reads what is paid of a run from the chain, and never from the service's word that it settled", async () => {
    const { readCompany } = await load();
    const run = (id: string, leaves: string[]) =>
      sealedRun(
        id,
        '2026-11',
        'settled',
        [
          { id: 'e2', name: 'Bo', asset: NIGHT.code, amount: 2n, form: 'unshielded', paidTo: PUBLIC_ADDRESS },
          { id: 'e3', name: 'Cy', asset: NIGHT.code, amount: 1n, form: 'unshielded', paidTo: PUBLIC_ADDRESS }
        ],
        {
          settledAt: '2026-11-30T12:00:00.000Z',
          payout: { [NIGHT_PUBLICLY]: { vault: 'ab'.repeat(32), payees: 2n, leaves } }
        }
      );
    kr.answers[ROUTE('/runs')] = [run('run_0000000000r5', ['aa', 'bb'])];
    const stateOf = async () => {
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.runs.of !== 'read') throw new Error('not read');
      const [r] = c.runs.value;
      return ['status' in r! || 'settledAt' in r!, r!.paidOnChain, r!.legs[0]!.paidOnChain];
    };
    /* Settled by the service's word, and none of its payments on the chain: not paid, and the service's word is not carried. */
    expect(await stateOf()).toEqual([false, 0, 0]);
    expect(chain.paidAsked).toEqual([{ account: 'c0'.repeat(32), indexer: kr.indexer, leaves: ['aa', 'bb'] }]);
    chain.paid = { aa: true };
    expect(await stateOf()).toEqual([false, 1, 1]);
    chain.paid = { aa: true, bb: true };
    expect(await stateOf()).toEqual([false, 2, 2]);
    /* A chain that cannot be read says nothing of it: neither paid nor unpaid. */
    chain.paidFails = true;
    expect(await stateOf()).toEqual([false, undefined, undefined]);
    chain.paidFails = false;
    kr.indexer = null;
    expect(await stateOf()).toEqual([false, undefined, undefined]);
  });

  /* RED WHEN: the people a leg names are not the wallet's own for it (`legEmployees`, in the run's order and the leaves' order); or unpaid places, amounts or the closing time are not read off the leg's own record. */
  it("names the people of a leg in the wallet's order, and the places the chain shows unpaid among them", async () => {
    const { readCompany } = await load();
    const { legEmployees } = await import('vaults-core/core/run-legs.js');
    const other = 'f0'.repeat(32);
    const employees = [
      { id: 'e1', name: 'Ana', asset: NIGHT.code, amount: 5n, paidTo: PRIVATE_ADDRESS, wrappingPublicKey: null },
      {
        id: 'e2',
        name: 'Bo',
        asset: NIGHT.code,
        amount: 2n,
        form: 'unshielded' as const,
        paidTo: PUBLIC_ADDRESS,
        wrappingPublicKey: null
      },
      { id: 'e4', name: 'Di', asset: other, amount: 7n, paidTo: PRIVATE_ADDRESS, wrappingPublicKey: null },
      {
        id: 'e3',
        name: 'Cy',
        asset: NIGHT.code,
        amount: 1n,
        form: 'shielded' as const,
        paidTo: PRIVATE_ADDRESS,
        wrappingPublicKey: null
      },
      {
        id: 'e5',
        name: 'Ed',
        asset: NIGHT.code,
        amount: 4n,
        form: 'unshielded' as const,
        paidTo: PUBLIC_ADDRESS,
        wrappingPublicKey: null
      },
      { id: 'e6', name: 'Flo', asset: NIGHT.code, amount: 8n, paidTo: PRIVATE_ADDRESS, wrappingPublicKey: null }
    ];
    const SHIELDED = `${NIGHT.code}:shielded`;
    kr.answers[ROUTE('/runs')] = [
      sealedRun('run_0000000000r5', '2026-11', 'proposed', employees, {
        payout: {
          [SHIELDED]: { vault: 'ab'.repeat(32), payees: 3n, leaves: ['a1', 'a2', 'a3'], closesAt: 1_800_000_000n },
          [NIGHT_PUBLICLY]: { vault: 'ab'.repeat(32), payees: 2n, leaves: ['b1', 'b2'], closesAt: 1_800_000_000n }
        }
      })
    ];
    chain.paid = { a1: true, a3: true, b1: true, b2: true };
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.runs.of !== 'read') throw new Error('not read');
    const run = c.runs.value[0]!;
    const wallet = (leg: string) => legEmployees(aRunOf(employees), leg).map((e) => [e.name, e.amount]);
    const shielded = run.legs.find((l) => l.code === SHIELDED)!;
    const publicly = run.legs.find((l) => l.code === NIGHT_PUBLICLY)!;
    expect(wallet(SHIELDED)).toEqual([
      ['Ana', 5n],
      ['Cy', 1n],
      ['Flo', 8n]
    ]);
    expect(shielded.pays.map((x) => x.name)).toEqual(wallet(SHIELDED).map(([n]) => n));
    expect(shielded.amounts).toEqual(wallet(SHIELDED).map(([, a]) => a));
    expect(publicly.pays.map((x) => x.name)).toEqual(wallet(NIGHT_PUBLICLY).map(([n]) => n));
    expect(publicly.amounts).toEqual(wallet(NIGHT_PUBLICLY).map(([, a]) => a));
    /* The chain shows the first and third of the shielded leg paid: the second, Cy, is who a retry names. */
    expect([shielded.unpaid, shielded.paidOnChain, shielded.closesAt]).toEqual([[1], 1, 1_800_000_000n]);
    expect([publicly.unpaid, publicly.paidOnChain]).toEqual([[], 2]);
    /* A leg that lists other people than it was raised over names no amounts, so no place can be named for it. */
    kr.answers[ROUTE('/runs')] = [
      sealedRun('run_0000000000r5', '2026-11', 'proposed', employees, {
        payout: { [SHIELDED]: { vault: 'ab'.repeat(32), payees: 2n, leaves: ['a1', 'a2'], closesAt: 1n } }
      })
    ];
    const d = await readCompany('u1', aViewOf('c1'));
    if (d.of !== 'open' || d.runs.of !== 'read') throw new Error('not read');
    expect(d.runs.value[0]!.legs[0]!.amounts).toBeUndefined();
  });

  /* RED WHEN: a retry raised on a leg is not read with its proposal, its people and total, and only their payments, or its proposal is not said to pay its run. */
  it('reads a retry on a leg as a proposal of the run paying only the people it names, and what the chain shows of those', async () => {
    const { readCompany } = await load();
    kr.named = { proposal: ['p1', 'p2', 'p3'] };
    chain.rounds = { cc: { held: 'open', approvals: 2, needed: 2, raisedAt: Date.parse('2026-09-21T10:00:00.000Z') } };
    kr.answers[ROUTE('/proposals')] = [sealedProposal('p1', 'open', {}), sealedProposal('p3', 'open', {})];
    kr.answers[ROUTE('/runs')] = [
      sealedRun(
        'run_0000000000r5',
        '2026-11',
        'proposed',
        [
          { id: 'e2', name: 'Bo', asset: NIGHT.code, amount: 2_000_000n, form: 'unshielded', paidTo: PUBLIC_ADDRESS },
          { id: 'e3', name: 'Cy', asset: NIGHT.code, amount: 1_000_000n, form: 'unshielded', paidTo: PUBLIC_ADDRESS },
          { id: 'e5', name: 'Ed', asset: NIGHT.code, amount: 500_000n, form: 'unshielded', paidTo: PUBLIC_ADDRESS }
        ],
        {
          payout: {
            [NIGHT_PUBLICLY]: {
              vault: 'ab'.repeat(32),
              payees: 3n,
              leaves: ['aa', 'bb', 'cc'],
              retries: [
                {
                  originalIndices: [1, 2],
                  root: 'dd',
                  payees: 2n,
                  opensAt: 5n,
                  closesAt: 9n,
                  vault: 'cd'.repeat(32),
                  proposalId: 'p3',
                  proposedBy: 's1',
                  at: '2026-11-02T00:00:00.000Z'
                }
              ]
            }
          }
        }
      )
    ];
    chain.paid = { aa: true, bb: true };
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.runs.of !== 'read' || c.proposals.of !== 'read') throw new Error('not read');
    const leg = c.runs.value[0]!.legs[0]!;
    expect(leg.paidOnChain).toBe(1);
    expect(leg.retries!.map(({ pays, ...r }) => [r, pays.map((x) => x.name)])).toEqual([
      [
        { proposal: 'p3', vault: 'cd'.repeat(32), people: 2, total: 1_500_000n, leaves: ['bb', 'cc'], paidOnChain: 1 },
        ['Cy', 'Ed']
      ]
    ]);
    expect(c.proposals.value.find((p) => p.id === 'p3')!.pays).toMatchObject({
      run: 'run_0000000000r5',
      period: '2026-11',
      asset: NIGHT.code,
      paid: 'publicly'
    });
  });

  /* RED WHEN: a person's pay is marked private without a private address, where each stands is not their record's (waiting on us, waiting on them, active, left), or they are not listed by name. */
  it("marks a person's pay by their address, and says where each stands", async () => {
    const { readCompany } = await load();
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.people.of !== 'read') throw new Error('not read');
    expect(
      c.people.value.map((p) => [p.name, p.standing, p.paid, p.pay === null ? null : visibilityOf(p.pay)])
    ).toEqual([
      ['Ana', 'active', 'privately', 'private'],
      ['Bo', 'active', 'publicly', 'public'],
      ['Eve', 'waiting-for-check', 'not-set-up', 'public'],
      ['Fay', 'invited', 'not-set-up', 'public'],
      ['Gus', 'leaver', 'privately', 'private']
    ]);
  });

  /* RED WHEN: a person's row loses what the People page's panel shows: the currency they are paid in, the classification and the end and leaving dates in force, the whole salary and classification history with when each line was made, or when they were admitted. */
  it("gives a person's row everything the People panel shows, with the history lines in order", async () => {
    const { personRow } = await load();
    const person: Parameters<typeof personRow>[0] = {
      id: 'e',
      name: 'A',
      title: 'T',
      asset: NIGHT.code,
      baseAmount: 5_000_000n,
      startDate: '2026-01-01',
      status: 'active',
      address: { kind: 'shielded' },
      endDate: '2027-06-30',
      leavingDate: '2027-05-31',
      admittedAt: '2026-01-02T09:00:00.000Z',
      pay: [
        { amount: 5_000_000n, from: '2026-01-01', madeBy: null, madeAt: '2026-01-01T08:00:00.000Z' },
        { amount: 6_000_000n, from: '2027-01-01', madeBy: null, madeAt: '2026-12-01T10:30:00.000Z' }
      ],
      classifications: [
        { classification: 'full-time', from: '2026-01-01', madeBy: null, madeAt: '2026-01-01T08:00:00.000Z' },
        { classification: 'part-time', from: '2027-01-01', madeBy: null, madeAt: null }
      ]
    };
    const row = personRow(person, undefined, '2026-12-31');
    expect([row.asset, row.classification, row.endDate, row.leavingDate, row.admittedAt]).toEqual([
      NIGHT.code,
      'full-time',
      '2027-06-30',
      '2027-05-31',
      '2026-01-02T09:00:00.000Z'
    ]);
    expect(
      row.pays.map((l) => [
        l.amount === null ? null : formatTokenAmount(l.amount, 'en'),
        l.amount === null ? null : visibilityOf(l.amount),
        l.from,
        l.madeAt
      ])
    ).toEqual([
      ['5', 'private', '2026-01-01', '2026-01-01T08:00:00.000Z'],
      ['6', 'private', '2027-01-01', '2026-12-01T10:30:00.000Z']
    ]);
    expect(row.classifications).toEqual([
      { classification: 'full-time', from: '2026-01-01', madeAt: '2026-01-01T08:00:00.000Z' },
      { classification: 'part-time', from: '2027-01-01', madeAt: null }
    ]);
    expect(personRow(person, undefined, '2027-02-01').classification).toBe('part-time');
    /* A record filed before the history was kept has one line, from the start date; a person with no dates or lines has none to show. */
    const plain = personRow(
      {
        id: 'p',
        name: 'P',
        title: 'T',
        asset: NIGHT.code,
        baseAmount: 7_000_000n,
        startDate: '2026-03-01',
        status: 'pending',
        address: null
      },
      undefined,
      '2026-12-31'
    );
    expect([
      plain.pays.map((l) => [l.from, l.madeAt]),
      plain.classifications,
      plain.classification,
      plain.endDate,
      plain.leavingDate,
      plain.admittedAt
    ]).toEqual([[['2026-03-01', null]], [], null, null, null, null]);
  });

  /* RED WHEN: a person with no payment address yet is taken to be paid publicly or privately (a screen would then draw the Public pill, or promise privacy, before an address decides it), or one with an address is not. */
  it('knows how a person is paid only when the record holds the address that decides it', async () => {
    const { personRow, visibilityKnown } = await load();
    const at = (address: { kind: string } | null) =>
      personRow({
        id: 'e',
        name: 'A',
        title: 'T',
        asset: NIGHT.code,
        baseAmount: 1n,
        startDate: '2026-01-01',
        status: 'active',
        address
      });
    expect(
      [at(null), at({ kind: 'shielded' }), at({ kind: 'unshielded' })].map((r) => [r.paid, visibilityKnown(r.paid)])
    ).toEqual([
      ['not-set-up', false],
      ['privately', true],
      ['publicly', true]
    ]);
  });

  /* RED WHEN: a person added by an unshielded address is asked for a fingerprint they cannot give (their wallet's signed claim admits them), or one added by link or at a private address is admitted without the fingerprint they read out. */
  it("says whether a person is admitted on a fingerprint or on their wallet's signed claim, by the address they were added at", async () => {
    const { personRow } = await load();
    const at = (invitedAddress?: string | null) =>
      personRow({
        id: 'e',
        name: 'A',
        title: 'T',
        asset: NIGHT.code,
        baseAmount: 1n,
        startDate: '2026-01-01',
        status: 'pending',
        address: null,
        ...(invitedAddress === undefined ? {} : { invitedAddress })
      }).admitBy;
    expect([at(), at(null), at(PRIVATE_ADDRESS), at(PUBLIC_ADDRESS), at(`  ${PRIVATE_ADDRESS} `)]).toEqual([
      'fingerprint',
      'fingerprint',
      'fingerprint',
      'claim',
      'fingerprint'
    ]);
  });

  /* RED WHEN: one record this device does not believe, or one that is refused or active and not payable, takes the believed people off the page with it (the guard on `people` is lifted for the page by `rows`), or `rows` carries someone who is not believed or is active and not payable. */
  it('keeps the believed people in rows while the people read stays unreadable, and leaves the others out of them', async () => {
    const { readCompany } = await load();
    kr.unbelieved = ['emp_e1'];
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.peopleBelief?.of !== 'read') throw new Error('not read');
    expect(c.people.of).toBe('unreadable');
    expect(c.peopleBelief.value.notBelieved).toEqual(['emp_e1']);
    expect(c.peopleBelief.value.rows.map((p) => [p.id, p.name, p.standing, p.asset])).toEqual([
      ['emp_e2', 'Bo', 'active', NIGHT.code],
      ['emp_e5', 'Eve', 'waiting-for-check', NIGHT.code],
      ['emp_e6', 'Fay', 'invited', NIGHT.code],
      ['emp_e7', 'Gus', 'leaver', NIGHT.code]
    ]);
    kr.unbelieved = [];
    const ana = {
      id: 'emp_e1',
      name: 'Ana',
      title: 'Engineer',
      asset: NIGHT.code,
      baseAmount: 1n,
      startDate: '2026-01-01',
      status: 'active'
    };
    kr.answers[ROUTE('/people')] = {
      people: [
        filedPerson({ ...ana, ...payable(1, 'shielded'), payeeCode: null }, false),
        filedPerson({ ...ana, id: 'emp_e3', name: 'Cat', status: 'pending', address: null }, true)
      ]
    };
    const d = await readCompany('u1', aViewOf('c1'));
    if (d.of !== 'open' || d.peopleBelief?.of !== 'read') throw new Error('not read');
    expect([
      d.people.of,
      d.peopleBelief.value.notPayable.map((x) => x.person.id),
      d.peopleBelief.value.rows.map((p) => p.id)
    ]).toEqual(['unreadable', ['emp_e1'], ['emp_e1', 'emp_e3']]);
    /* The active person the check will not pay is a row marked with why, and the pending person is a row unmarked. */
    expect(d.peopleBelief.value.rows.map((p) => [p.id, p.notPayable !== null && p.notPayable !== ''])).toEqual([
      ['emp_e1', true],
      ['emp_e3', false]
    ]);
    expect(d.peopleBelief.value.rows[0]!.notPayable).toBe(d.peopleBelief.value.notPayable[0]!.why);
    kr.answers[ROUTE('/people')] = { people: [filedPerson({ ...ana, ...payable(1, 'shielded') }, false)] };
    const e = await readCompany('u1', aViewOf('c1'));
    expect(e.of === 'open' && e.people.of === 'read' && e.peopleBelief?.of === 'read' && e.people.value).toEqual(
      e.of === 'open' && e.peopleBelief?.of === 'read' ? e.peopleBelief.value.rows : null
    );
  });

  /* RED WHEN: decimals are written in the adapter instead of read from the registry it is given. */
  it('reads decimals from the registry', async () => {
    const { runRow } = await load();
    const registry = new StaticAssetRegistry([
      ...SEED_ASSETS.filter((a) => a.symbol !== 'NIGHT'),
      { ...NIGHT, decimals: 2 }
    ]);
    const row = runRow(
      aRunOf(
        [{ id: 'e', name: 'A', asset: NIGHT.code, amount: 150n, paidTo: PRIVATE_ADDRESS, wrappingPublicKey: null }],
        {
          id: 'r'
        }
      ),
      registry
    );
    expect(formatTokenAmount(row.currencies[0]!.privately!, 'en')).toBe('1.5');
  });

  /* RED WHEN: a person's pay is shown as the amount they were hired at after their salary changed. */
  it("shows a person's pay as the salary line in force, and before they start, the first", async () => {
    const { personRow } = await load();
    const person: Parameters<typeof personRow>[0] = {
      id: 'e',
      name: 'A',
      title: 'T',
      asset: NIGHT.code,
      baseAmount: 100000000n,
      startDate: '2026-10-01',
      status: 'active',
      address: null,
      pay: [
        { amount: 100000000n, from: '2026-10-01', madeBy: null, madeAt: null },
        { amount: 250000000n, from: '2027-01-01', madeBy: null, madeAt: null }
      ]
    };
    expect(formatTokenAmount(personRow(person, undefined, '2026-12-31').pay!, 'en')).toBe(
      formatTokenAmount(personRow({ ...person, pay: undefined }, undefined, '2026-12-31').pay!, 'en')
    );
    expect(formatTokenAmount(personRow(person, undefined, '2027-01-01').pay!, 'en')).not.toBe(
      formatTokenAmount(personRow(person, undefined, '2026-12-31').pay!, 'en')
    );
    expect(formatTokenAmount(personRow(person, undefined, '2026-09-01').pay!, 'en')).toBe(
      formatTokenAmount(personRow(person, undefined, '2026-12-31').pay!, 'en')
    );
  });
});
