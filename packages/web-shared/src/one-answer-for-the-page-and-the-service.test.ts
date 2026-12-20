/** The device's one answer to what a vault holds and whether its notes can make a proposal's payments, over a record and a chain. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { pureCircuits as vaultCircuits } from '../../../contracts/managed-vault/contract/index.js';
import { aWorkerInThisProcess } from '../../../contracts/test/a-vault-worker-in-this-process.js';
import type { Hex } from '../../../src/core/crypto.js';
import { paymentChecked, paymentsCheckedDigest, paymentsOnTheWire } from '../../../src/core/device-raise.js';
import { paysCommitmentOf } from '../../../src/core/proposal-filing.js';
import {
  type HoldingAnswer,
  refuseWhatTheVaultCannotPay,
  type VaultCannotPayThisProposal
} from '../../../src/core/vault-holdings.js';
import { poolAgainstChain } from '../../../src/midnight/pool-against-chain.js';
import { paymentsFit, paymentsFitAnswer } from '../../../src/midnight/vault-notes.js';
import { commitmentForNote } from '../../../src/midnight/vault-recovery.js';
import { recordsHereServing, serviceServing } from '../../../src/testing/a-device-reads-only-what-a-test-serves.js';
import { workerDepsWith } from '../../../src/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { OTHER_TEST_TOKEN, registryWithTestPrivateForms, TEST_TOKEN } from '../../../src/testing/assets.js';
import { everyRoundHeldOpen } from '../../../src/testing/record-tree-double.js';
import { opensAs } from '../../../src/testing/sealed-records.js';
import { type ChainNotesView, type DeviceHoldingsDoors, deviceVaultHoldings } from './device-vault-holdings.js';
import type { OpenedRound } from './governed-call-builder.js';
import type * as MaterialMadeHere from './material-made-here.js';
import {
  type RaiseDoors,
  type RaiseOrderOnTheWire,
  type RetryOrderOnTheWire,
  sendRaiseFromDevice,
  sendRetryFromDevice
} from './payroll-run-on-device.js';
import type * as RoundOpenedHere from './round-opened-here.js';
import { paymentsFitNotes } from './vault-builder.js';
import { answerVaultAsk } from './vault-worker-entry.js';

/* What this device makes a raise or a retry from, and the proposal it opens, stand in through the modules that make them. */
const seams = vi.hoisted(() => {
  const nothingMade = async (): Promise<never> => {
    throw new Error('this test made nothing for the device yet');
  };
  const made: Record<'legPayments' | 'raiseOrder' | 'retryOrder' | 'retryPayments', () => Promise<unknown>> = {
    legPayments: nothingMade,
    raiseOrder: nothingMade,
    retryOrder: nothingMade,
    retryPayments: nothingMade
  };
  const opens: (proposalId: string, viewingKey: string, forARaise: boolean) => Promise<OpenedRound> = nothingMade;
  return { made, opens };
});
vi.mock('./material-made-here.js', async (importOriginal) => ({
  ...(await importOriginal<typeof MaterialMadeHere>()),
  legPaymentsHere: () => seams.made.legPayments(),
  raiseOrderHere: () => seams.made.raiseOrder(),
  retryOrderHere: () => seams.made.retryOrder(),
  retryPaymentsHere: () => seams.made.retryPayments()
}));
vi.mock('./round-opened-here.js', async (importOriginal) => ({
  ...(await importOriginal<typeof RoundOpenedHere>()),
  openTheRoundHere: (_s: unknown, _a: string, proposalId: string, viewingKey: string, forARaise: boolean) =>
    seams.opens(proposalId, viewingKey, forARaise)
}));

/* The vault's generated module faked down to its reader and shape, with the real pure circuits: each commitment is the chain's. */
const SLOTS = ['cell', 'map', 'map', 'cell', 'map'] as const;
const shapedLike = (slots: readonly string[]) => ({
  state: { type: () => 'array', asArray: () => slots.map((k) => ({ type: () => k })) }
});
vi.doMock('../../../contracts/managed-vault/contract/index.js', () => ({
  ledger: (d: unknown) => d,
  pureCircuits: vaultCircuits,
  Contract: class {
    constructor(_w: unknown) {
      /* runs no circuit */
    }
    async initialState() {
      return { currentContractState: { data: shapedLike(SLOTS) } };
    }
  }
}));

const VAULT = 'a7'.repeat(32) as Hex;
/* Two tokens the fixture registry holds, each with both forms. */
const PAY = TEST_TOKEN as Hex;
const OTHER = OTHER_TEST_TOKEN as Hex;
const coin = (n: number, value: bigint, token: Hex = PAY) => ({
  nonce: n.toString(16).padStart(64, '0') as Hex,
  token,
  value
});
const heldOf = (c: { nonce: Hex; token: Hex; value: bigint }) => commitmentForNote(vaultCircuits, VAULT, c);

/** This device's reader over a record holding `pool` and a chain holding `chain` (or not answering). */
const theDevice = (
  pool: ReturnType<typeof coin>[],
  chain: ReturnType<typeof coin>[] | 'unreadable',
  over: Partial<DeviceHoldingsDoors> = {}
) =>
  deviceVaultHoldings({
    chain: async (): Promise<ChainNotesView> => {
      if (chain === 'unreadable') throw new Error('the chain could not be read for this vault: no state');
      return { onChain: true, notesFromThisBuild: true, notes: chain.map(heldOf).map((h) => h.toUpperCase()) };
    },
    pool: async () => pool.map((c) => ({ ...c, createdIn: 'ee'.repeat(32) as Hex })),
    heldCommitmentOf: async (_v, n) => heldOf(n),
    paymentsFit: async (notes, payments) =>
      paymentsFitNotes({
        notes: notes.map((n) => ({
          nonce: n.nonce,
          token: n.token,
          value: n.value.toString(),
          createdIn: n.createdIn!
        })),
        payments: payments.map((p) => ({ token: p.token, amount: p.amount.toString() }))
      }),
    ...over
  });

/** The reason an answer gives. @throws when it gives none. */
const whyOf = (a: object): string => {
  if (!('why' in a) || typeof a.why !== 'string') throw new Error('this answer gives no reason');
  return a.why;
};
const answerOf = (a: HoldingAnswer) => (a.of === 'held' ? `held ${a.amount}` : a.of);
const assetPAY = registryWithTestPrivateForms().require(PAY);
const refusalOf = async (reader: ReturnType<typeof theDevice>, amount: bigint) =>
  refuseWhatTheVaultCannotPay(
    reader,
    {
      vault: VAULT,
      asset: assetPAY,
      total: amount,
      payees: 1n,
      payments: [{ payee: { kind: 'shielded' }, token: PAY, amount }]
    },
    ['shielded']
  ).then(
    () => 'pays',
    (e: VaultCannotPayThisProposal) => e.why
  );

describe('1. THE DEVICE ANSWERS WHAT A VAULT HOLDS FROM ITS RECORD AND THE CHAIN', () => {
  const A = coin(1, 600n);
  const B = coin(2, 400n);
  const C = coin(3, 250n);
  const cases: [string, ReturnType<typeof coin>[], ReturnType<typeof coin>[] | 'unreadable', string][] = [
    ['they agree', [A, B], [A, B], 'held 1000'],
    ['they agree on an empty vault', [], [], 'held 0'],
    ['the record holds a note the chain does not', [A, B], [A], 'contradicted'],
    /* A note nothing on this side names is not the vault's money: ignored, never a freeze. */
    ['the chain holds a note the record does not', [A], [A, B], 'held 600'],
    ['the record is empty and the chain is not', [], [C], 'held 0'],
    ['as many notes, but not the same ones', [A], [B], 'contradicted'],
    ['the record holds one note twice', [A, A], [A], 'contradicted'],
    ['the chain does not answer', [A], 'unreadable', 'unreadable']
  ];
  for (const [why, pool, chain, expected] of cases) {
    it(why, async () => {
      const device = await theDevice(pool, chain).held(VAULT, 'shielded', PAY);
      /* RED WHEN the device classifies a record against the chain differently. */
      expect(answerOf(device)).toBe(expected);
    });
  }

  it("A STRANGER'S NOTE NEVER FREEZES A VAULT: the vault pays from what it holds", async () => {
    /* RED WHEN a note on chain that the record does not name stops a payment the record's own notes can make. */
    expect(answerOf(await theDevice([A], [A, B]).held(VAULT, 'shielded', PAY))).toBe('held 600');
    /* The device's record names the transaction each note came from, so its notes can be spent: it pays. */
    const device = theDevice([A], [A, B]);
    expect(await refusalOf(device, 500n)).toBe('pays');
    /* And a payment beyond what the vault's own notes hold is short, never paid out of a stranger's note. */
    expect(await refusalOf(device, 1_000n)).toBe('short');
  });

  it("A NOTE THIS DEVICE NAMES AS THE VAULT'S IS RECOVERED; ONE IT DOES NOT NAME IS IGNORED", async () => {
    /* RED WHEN a named note the chain holds is left out of the balance, or a note nothing names is counted. */
    const named = theDevice([A], [A, B, C], {
      accountedFor: async () => [{ ...B, createdIn: 'ee'.repeat(32) as Hex }]
    });
    expect(answerOf(await named.held(VAULT, 'shielded', PAY))).toBe('held 1000');
    /* RED WHEN a named note the chain does not hold is counted as the vault's. */
    const notLanded = theDevice([A], [A], { accountedFor: async () => [{ ...B, createdIn: 'ee'.repeat(32) as Hex }] });
    expect(answerOf(await notLanded.held(VAULT, 'shielded', PAY))).toBe('held 600');
  });

  it('decides the answer in one place, which both sides call', () => {
    const held = [
      { note: 'a', commitment: 'x' },
      { note: 'b', commitment: 'y' }
    ];
    const chain = (xs: string[]) => ({ has: (c: string) => xs.includes(c), size: BigInt(xs.length) });
    /* RED WHEN: the comparison's answers or their order change - the record claiming more is named before any count. */
    expect(poolAgainstChain(held, chain(['x', 'y']))).toEqual({ of: 'agrees', recovered: [], ignored: 0n });
    expect(poolAgainstChain(held, chain(['x']))).toEqual({ of: 'pool-claims-more', missing: ['b'] });
    /* RED WHEN: a note the chain holds and nothing names stops the comparison instead of being ignored and counted. */
    expect(poolAgainstChain(held, chain(['x', 'y', 'z']))).toEqual({ of: 'agrees', recovered: [], ignored: 1n });
    /* RED WHEN: a note a journal names and the chain holds is not recovered, or is recovered twice when the record holds it. */
    expect(
      poolAgainstChain(held, chain(['x', 'y', 'z', 'w']), [
        { note: 'c', commitment: 'z' },
        { note: 'a', commitment: 'x' },
        { note: 'q', commitment: 'q' }
      ])
    ).toEqual({ of: 'agrees', recovered: ['c'], ignored: 1n });
    expect(poolAgainstChain(held, chain(['z', 'w']))).toEqual({ of: 'pool-claims-more', missing: ['a', 'b'] });
    expect(poolAgainstChain([], chain([]))).toEqual({ of: 'agrees', recovered: [], ignored: 0n });
    /* RED WHEN: a record holding one note twice is read as agreeing - its value would be counted twice. */
    expect(
      poolAgainstChain(
        [
          { note: 'a', commitment: 'x' },
          { note: 'a2', commitment: 'x' }
        ],
        chain(['x'])
      )
    ).toEqual({ of: 'counts-differ', chainHolds: 1n, poolHolds: 2n });
  });

  it('no file compares a record of notes with the chain but the one that decides it', () => {
    /* RED WHEN: a reader counts or matches the chain's notes itself again rather than asking `poolAgainstChain`. */
    for (const f of ['src/midnight/vault-chain-reads.ts', 'packages/web-shared/src/device-vault-holdings.ts']) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).toMatch(/poolAgainstChain\(/u);
      expect(text, f).not.toMatch(
        /\.size\s*(!==|===)\s*(notes\.length|held)\b|missing\.push\(|notes\.filter\(\(n\)\s*=>\s*!onChain/u
      );
    }
  });
});

describe('2. A SHORTFALL IS "DOES NOT FIT" BY ITS TYPE, WHATEVER ITS WORDS', () => {
  const pool = [coin(1, 40n), coin(2, 40n), coin(3, 40n)];

  it('the walk answers a real shortfall with its type, and the refusal a payment gives keeps its words', () => {
    const answer = paymentsFitAnswer(
      { notes: pool.map((c) => ({ ...c, index: 0n, createdIn: 'ee'.repeat(32) as Hex })) },
      [{ token: PAY, amount: 100n }]
    );
    expect(answer).toMatchObject({ of: 'does-not-fit', payment: 1, payments: 1 });
    /* RED WHEN: the payment path's own sentence changes while this answer is read - the two are written by one function. */
    expect(() =>
      paymentsFit({ notes: pool.map((c) => ({ ...c, index: 0n, createdIn: 'ee'.repeat(32) as Hex })) }, [
        { token: PAY, amount: 100n }
      ])
    ).toThrow(whyOf(answer));
  });

  it('the device reads the answer, not the sentence', async () => {
    const reworded = theDevice(pool, pool, {
      paymentsFit: async () => ({
        of: 'does-not-fit',
        payment: 1,
        payments: 1,
        why: 'the notes are each smaller than the payment'
      })
    });
    /* RED WHEN: "does not fit" is recognised by the words it opens with - these words open with nothing it knew. */
    expect(await reworded.fits(VAULT, [{ payee: { kind: 'shielded' }, token: PAY, amount: 100n }])).toEqual({
      of: 'does-not-fit',
      why: 'the notes are each smaller than the payment'
    });
    /* And a real one, through the real walk. */
    const real = await theDevice(pool, pool).fits(VAULT, [{ payee: { kind: 'shielded' }, token: PAY, amount: 100n }]);
    expect(real.of).toBe('does-not-fit');
    /* RED WHEN: the advice to merge reaches a screen - no vault can merge its notes. */
    expect(whyOf(real)).toMatch(
      /^payment 1 of 1 cannot be made out of this vault: no 2 notes a payment can spend cover 100/u
    );
    expect(whyOf(real)).not.toMatch(/Merge/u);
  });

  it('a failure to ask is passed on as that, never as money short', async () => {
    const thrown = new Error('payment 1 of 1 cannot be made out of this vault: the background thread did not start');
    const device = theDevice(pool, pool, {
      paymentsFit: async () => {
        throw thrown;
      }
    });
    /* RED WHEN: a thrown error whose words look like a shortfall is read as one. */
    await expect(device.fits(VAULT, [{ payee: { kind: 'shielded' }, token: PAY, amount: 10n }])).rejects.toBe(thrown);
    // @ts-expect-error an answer that is neither, which the walk's own type never gives
    const nonsense = theDevice(pool, pool, { paymentsFit: async () => ({ of: 'maybe' }) });
    /* RED WHEN: an answer that is neither is read as either. */
    await expect(nonsense.fits(VAULT, [{ payee: { kind: 'shielded' }, token: PAY, amount: 10n }])).rejects.toThrow(
      /did not finish on this device\. Reload the page and try again/u
    );
  });
});

const LEG = { asset: PAY, payments: [0, 1].map(() => ({ kind: 'shielded', token: PAY as string, amount: '100' })) };
const RUN = { root: '88'.repeat(32), payees: '2', opensAt: '1', closesAt: '2', vault: VAULT as string };
const HALF = {
  assetId: '44'.repeat(32),
  assetBlinding: '55'.repeat(32),
  proposalSalt: '66'.repeat(32),
  changeAmount: '1',
  changeBatchDigest: '77'.repeat(32)
};
/* What a proposal written down for `payments` commits to paying, under RUN's vault and HALF's salt and asset blinding. */
const paysFor = (payments: typeof LEG.payments): string =>
  paysCommitmentOf({ vault: VAULT, asset: PAY, payments }, HALF.proposalSalt, HALF.assetBlinding);
const ORDER: RaiseOrderOnTheWire = {
  proposalId: 'prp_1',
  chainId: 'cc'.repeat(32),
  order: { circuit: 'propose', run: RUN, half: HALF, proposal: 'cc'.repeat(32) },
  pays: paysFor(LEG.payments)
};
const aSender = (order: RaiseOrderOnTheWire) => {
  const log: string[] = [];
  /* What a raise or a retry is made from on this device. */
  seams.made = {
    legPayments: async () => {
      log.push('leg-payments');
      return LEG;
    },
    raiseOrder: async () => order,
    retryOrder: async () => ({ ...order, indices: [0, 1] }),
    retryPayments: async () => {
      log.push('retry-payments');
      return LEG;
    }
  };
  /* What the device opens is checked where the call is built, which this test stands in for. */
  seams.opens = opensAs({ prp_1: 'cc'.repeat(32) });
  const service = serviceServing({
    callState: async () => {
      log.push('call-state');
      return { account: 'ac'.repeat(32), blockHash: 'b', accountState: 'AS', parameters: 'PP' };
    },
    send: async () => {
      log.push('send');
      return { id: 'prp_1', chainId: 'cc'.repeat(32), status: 'open', raisedAt: 'now' };
    },
    standing: async () => ({ id: 'prp_1', chainId: 'cc'.repeat(32), status: 'open', raisedAt: 'now' })
  });
  const pool = [coin(1, 1_000n)];
  const doors: RaiseDoors = {
    /* The person's own wallet reads the chain holding every proposal sent. */
    service,
    records: recordsHereServing({ roundsOnChain: everyRoundHeldOpen }),
    holdings: theDevice(pool, pool),
    assets: registryWithTestPrivateForms(),
    builder: {
      governedCall: async () => {
        log.push('build');
        return { tx: 'TX' };
      }
    },
    material: { signingSecret: '11'.repeat(32), blinding: '22'.repeat(32), scope: '33'.repeat(32) },
    accountId: 'acc_1',
    sleep: async () => undefined,
    waitMs: 2,
    everyMs: 1
  };
  return { log, doors };
};

describe('3. THE DEVICE REFUSES A LEG WHOSE PAYMENTS ARE NOT WHAT THE SERVICE WILL RAISE', () => {
  it('builds and sends when the proposal written down pays what was checked', async () => {
    const s = aSender(ORDER);
    await sendRaiseFromDevice(s.doors, { runId: 'run_1', viewingKey: 'vk', asset: PAY });
    expect(s.log).toEqual(['leg-payments', 'call-state', 'build', 'send']);
  });

  const notWhatWasChecked: readonly (readonly [string, RaiseOrderOnTheWire])[] = [
    ['an amount changed', { ...ORDER, pays: paysFor([LEG.payments[0]!, { ...LEG.payments[1]!, amount: '101' }]) }],
    ['one payment fewer', { ...ORDER, pays: paysFor(LEG.payments.slice(1)) }],
    // @ts-expect-error an order with no commitment, which the wire's own type always carries
    ['no commitment at all', { ...ORDER, pays: undefined }],
    [
      'another salt',
      {
        ...ORDER,
        pays: paysCommitmentOf(
          { vault: VAULT, asset: PAY, payments: LEG.payments },
          '67'.repeat(32),
          HALF.assetBlinding
        )
      }
    ],
    [
      'another vault',
      {
        ...ORDER,
        pays: paysCommitmentOf(
          { vault: '98'.repeat(32), asset: PAY, payments: LEG.payments },
          HALF.proposalSalt,
          HALF.assetBlinding
        )
      }
    ],
    /* RED WHEN: the commitment a sent raise is held to is not keyed with the company's asset blinding. */
    [
      'another asset blinding',
      {
        ...ORDER,
        pays: paysCommitmentOf({ vault: VAULT, asset: PAY, payments: LEG.payments }, HALF.proposalSalt, '56'.repeat(32))
      }
    ]
  ];
  for (const [why, order] of notWhatWasChecked) {
    it(`refuses a raise before anything is built or sent: ${why}`, async () => {
      const s = aSender(order);
      /* RED WHEN: the device checks the list it was handed against itself and builds a proposal that pays something else. */
      await expect(sendRaiseFromDevice(s.doors, { runId: 'run_1', viewingKey: 'vk', asset: PAY })).rejects.toThrow(
        /not the payments in the proposal written down for it, so this device did not build it\. Nothing was sent\. Reload the page/u
      );
      expect(s.log).toEqual(['leg-payments']);
    });
  }

  it('checks the count of payees against the proposal written down, not against the list', async () => {
    const s = aSender({ ...ORDER, order: { ...ORDER.order, run: { ...RUN, payees: '3' } } });
    /* RED WHEN: the count the signers approve is taken from the same list it is compared with. */
    await expect(sendRaiseFromDevice(s.doors, { runId: 'run_1', viewingKey: 'vk', asset: PAY })).rejects.toThrow(
      /^this proposal is raised over 3 payments and 2 were handed in/u
    );
    expect(s.log).toEqual(['leg-payments']);
    const unread = aSender({ ...ORDER, order: { ...ORDER.order, run: { ...RUN, payees: 'two' } } });
    await expect(sendRaiseFromDevice(unread.doors, { runId: 'run_1', viewingKey: 'vk', asset: PAY })).rejects.toThrow(
      /does not say how many people it pays/u
    );
  });

  it('refuses a retry the same way', async () => {
    const order = { ...ORDER, pays: paysFor(LEG.payments.slice(1)) };
    const s = aSender(order);
    await expect(
      sendRetryFromDevice(s.doors, { runId: 'run_1', viewingKey: 'vk', asset: PAY, proposalId: 'prp_1' })
    ).rejects.toThrow(/not the payments in the proposal written down/u);
    expect(s.log).toEqual(['retry-payments']);
    const good = aSender({ ...ORDER, indices: [0, 1] } as RetryOrderOnTheWire);
    await sendRetryFromDevice(good.doors, { runId: 'run_1', viewingKey: 'vk', asset: PAY, proposalId: 'prp_1' });
    expect(good.log).toEqual(['retry-payments', 'call-state', 'build', 'send']);
  });
});

describe('4. THE PAYMENTS A DIGEST COVERS ARE WRITTEN IN ONE PLACE', () => {
  it('builds, sends and digests one shape', () => {
    const fact = { payee: { kind: 'shielded' as const, address: 'someone' }, token: PAY, amount: 100n };
    const checked = paymentChecked(fact);
    /* RED WHEN: anything but the kind, the token and the amount is carried - above all who is paid. */
    expect(checked).toEqual({ kind: 'shielded', token: PAY, amount: 100n });
    expect(paymentsOnTheWire([checked])).toEqual([{ kind: 'shielded', token: PAY, amount: '100' }]);
    /* RED WHEN what the service holds and what it hands to a device digest apart. */
    expect(paymentsCheckedDigest([checked])).toBe(paymentsCheckedDigest(paymentsOnTheWire([checked])));
    /* A list is not a payment: if this line compiles, the shape has been loosened. */
    // @ts-expect-error a payment is its kind, token and amount by name, never a list of three
    expect(() => paymentsCheckedDigest([['shielded', PAY, '100']])).toThrow();
  });

  it('no file outside the one that defines it spells the three fields out again', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/u.test(n) && !/\.test\.tsx?$/u.test(n)) files.push(p);
      }
    };
    /* The service's code and the page's own: the browser code both applications share is a package of its own. */
    walk('src');
    walk(join('packages', 'web-shared', 'src'));
    const spelled =
      /\[\s*\w+(\.payee)?\.kind\s*,\s*\w+\.token\s*,\s*\w+\.amount\s*\]|\{\s*kind:\s*\w+(\.payee)?\.kind\s*,\s*token:\s*\w+\.token\s*,\s*amount:\s*\w+\.amount(\.toString\(\))?\s*\}/u;
    const found = files.filter(
      (f) => relative('.', f) !== join('src', 'core', 'device-raise.ts') && spelled.test(readFileSync(f, 'utf8'))
    );
    /* RED WHEN: a site builds the digested list by hand again - it can then drift from the shape the other side digests. */
    expect(found).toEqual([]);
    expect(files.length).toBeGreaterThan(100);
    /* RED WHEN the shared browser package drops out of the walk: the page's side of the answer is no longer read. */
    expect(files.map((f) => relative('.', f))).toContain(join('packages', 'web-shared', 'src', 'vault-builder.ts'));
  });
});

describe('8. THE BACKGROUND THREAD\'S "payments-fit" STEP AND THE DEVICE READER\'S OWN BRANCHES', () => {
  const wire = (c: ReturnType<typeof coin>) => ({
    nonce: c.nonce,
    token: c.token,
    value: c.value.toString(),
    createdIn: 'ee'.repeat(32)
  });

  it("the step answers with the walk's typed answer, and crosses to the page as it is", async () => {
    const ask = (payments: { token: string; amount: string }[]) =>
      answerVaultAsk(async () => workerDepsWith({}), {
        id: 7,
        network: 'preview',
        ask: 'payments-fit',
        notes: [wire(coin(1, 60n))],
        payments
      });
    /* RED WHEN: the step stops answering, or answers a shortfall as an error the page must read the words of. */
    expect(await ask([{ token: PAY, amount: '60' }])).toEqual({
      id: 7,
      ok: true,
      ask: 'payments-fit',
      answer: { of: 'fits' }
    });
    expect(await ask([{ token: PAY, amount: '61' }])).toMatchObject({
      id: 7,
      ok: true,
      answer: { of: 'does-not-fit', payment: 1 }
    });
    /* RED WHEN: a payment it cannot read is answered as a shortfall rather than refused. */
    await expect(ask([{ token: 'not hex', amount: '1' }])).rejects.toThrow(/notes were not walked/u);

    const client = aWorkerInThisProcess(async () => workerDepsWith({}), 'preview');
    expect(
      await client.paymentsFit({ notes: [wire(coin(1, 60n))], payments: [{ token: PAY, amount: '61' }] })
    ).toMatchObject({ of: 'does-not-fit', payment: 1, payments: 1 });
  });

  const one = [coin(1, 600n), coin(2, 50n, OTHER)];
  it('reads only the token asked about, out of a record the chain agrees with in full', async () => {
    /* RED WHEN: another token's notes are summed into this one's balance. */
    expect(await theDevice(one, one).held(VAULT, 'shielded', PAY.toUpperCase())).toEqual({ of: 'held', amount: 600n });
    expect(await theDevice(one, one).held(VAULT, 'shielded', OTHER)).toEqual({ of: 'held', amount: 50n });
  });

  /* What a worker's answer crossing to the page may hold, whatever the view's type says: each is read as unreadable. */
  const unreadableViews: readonly (readonly [string, ChainNotesView, RegExp])[] = [
    ['no vault at this address yet', { onChain: false }, /no vault at this address/u],
    // @ts-expect-error a view that says nothing about being on chain
    ['a view that says nothing about being on chain', {}, /no vault at this address/u],
    // @ts-expect-error onChain as a word
    ['onChain as a word rather than true', { onChain: 'true' }, /no vault at this address/u],
    ['no list of notes', { onChain: true, notesFromThisBuild: true }, /did not say which notes/u],
    // @ts-expect-error notes that are not a list
    ['notes that are not a list', { onChain: true, notesFromThisBuild: true, notes: 'c1' }, /did not say which notes/u],
    [
      'notes read off a ledger of another shape',
      { onChain: true, notesFromThisBuild: false, notes: [], notesWhy: 'it holds 4 fields' },
      /did not confirm that this vault is laid out the way .*: it holds 4 fields$/u
    ],
    ['notes nobody vouched for', { onChain: true, notes: [] }, /did not confirm that this vault is laid out the way/u]
  ];
  for (const [why, view, expected] of unreadableViews) {
    it(`is unreadable, never a balance: ${why}`, async () => {
      const device = theDevice([], [], { chain: async () => view });
      /* RED WHEN: this branch reads as an empty vault - a balance of zero, or a comparison against nothing. */
      const held = await device.held(VAULT, 'shielded', PAY);
      expect(held.of).toBe('unreadable');
      expect(whyOf(held)).toMatch(expected);
    });
  }

  it('a record counting one note twice is contradicted, and a chain holding more is not', async () => {
    const A = coin(1, 600n);
    const more = await theDevice([A], [A, coin(2, 1n)]).held(VAULT, 'shielded', PAY);
    const twice = await theDevice([A, A], [A]).held(VAULT, 'shielded', PAY);
    /* RED WHEN: a note the record does not name stops the read, or a record counting one note twice is summed. */
    expect(more).toEqual({ of: 'held', amount: 600n });
    expect(whyOf(twice)).toMatch(/counts one of them more than once, so it counts money twice$/u);
  });

  it('a chain that throws is unreadable, with its reason', async () => {
    const device = theDevice(one, 'unreadable');
    /* RED WHEN: a failed read escapes as an exception or reads as a disagreement. */
    expect(await device.held(VAULT, 'shielded', PAY)).toEqual({
      of: 'unreadable',
      why: 'the chain could not be asked what this vault holds: the chain could not be read for this vault: no state'
    });
  });

  it('reads public money from the same read of the vault, on both questions, and never through the notes', async () => {
    const noWalk = {
      paymentsFit: async () => {
        throw new Error('public money is not walked through the notes');
      }
    };
    const silent = theDevice(one, one, noWalk);
    /* RED WHEN: a read of the vault that carries no list of public money is read as holding none. */
    expect(await silent.held(VAULT, 'unshielded', PAY)).toEqual({
      of: 'unreadable',
      why: 'the read of the chain did not say what this vault holds in public money'
    });
    const device = theDevice(one, one, {
      ...noWalk,
      chain: async () => ({
        onChain: true,
        notesFromThisBuild: true,
        notes: [],
        publicBalances: [{ token: PAY, amount: '5' }]
      })
    });
    /* RED WHEN: the vault's public money is not read off the read of the vault, so a public payment is checked by nobody. */
    expect(await device.held(VAULT, 'unshielded', PAY)).toEqual({ of: 'held', amount: 5n });
    expect(await device.fits(VAULT, [{ payee: { kind: 'unshielded' }, token: PAY, amount: 5n }])).toEqual({
      of: 'fits'
    });
    /* RED WHEN: public payments that add up to more than the vault holds publicly are said to fit. */
    expect(
      (
        await device.fits(VAULT, [
          { payee: { kind: 'unshielded' }, token: PAY, amount: 3n },
          { payee: { kind: 'unshielded' }, token: PAY, amount: 3n }
        ])
      ).of
    ).toBe('does-not-fit');
    /* RED WHEN: a run that pays both ways has its public payment walked through the notes. */
    expect(
      (
        await device.fits(VAULT, [
          { payee: { kind: 'shielded' }, token: PAY, amount: 1n },
          { payee: { kind: 'unshielded' }, token: PAY, amount: 1n }
        ])
      ).of
    ).toBe('unreadable');
    /* RED WHEN: a read that fails is read as no public money rather than as unreadable. */
    const failing = theDevice(one, 'unreadable', noWalk);
    expect((await failing.held(VAULT, 'unshielded', PAY)).of).toBe('unreadable');
  });
});
