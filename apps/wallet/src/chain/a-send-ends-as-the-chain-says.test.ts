/** How a send ends: nothing was sent, it is on the chain, the chain refused it, or it may still land. */
import type * as L from '@midnightntwrk/ledger-v9';
import { letGoLater, neverReached, refusedAtTheDoor } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import { proofNotValid } from 'vaults-core/midnight/pool-refusal.js';
import {
  dustSpentOn,
  type Finished,
  finishedFrom,
  theFeeFor,
  withItsFeeAdded
} from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import { callsIn, type Unproven } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import {
  type CallKept,
  callWasOutrun,
  type ChainCall,
  MayStillLand,
  proofWasRefused
} from 'vaults-web-shared/hand-over.js';
import { describe, expect, it, vi } from 'vitest';

import { facadeOf } from '../actions/own-wallet-double.test-support.js';
import { FeeRefused, OwnFeeNotPaid } from './fee-refused.js';
import { fieldOf } from './fields-read-off-unknown-values.js';
import type { OwnWalletDoors } from './own-wallet.js';
import { ownWalletOverAFacade, type WalletInATest } from './own-wallet-over-a-facade.test-support.js';
import type { ChainAnswer } from './seen-on-the-chain.js';
import { type FeeAndSubmit, sentFromTheOwnWallet } from './sent-straight-to-the-chain.js';
import { arrivesFinished } from './what-is-sent-straight.js';

/*
 * The check of what each kind of transaction must be is replaced here; it has tests of its own. These tests are about
 * how a send of any kind ends.
 */
vi.mock(import('./what-is-sent-straight.js'), async (real) => ({
  ...(await real()),
  notWhatIsSentRefusal: () => null
}));

const ACCOUNT = 'ac'.repeat(32);
const APPROVE: ChainCall = { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' };
const b64 = (tx: { serialize(): Uint8Array }): string => Buffer.from(tx.serialize()).toString('base64');

interface World {
  /** What each submission in turn does; the last holds after. */
  readonly submits?: readonly (() => Promise<unknown>)[];
  /** What the chain answers when it is asked about this very call. */
  readonly chain?: () => ChainAnswer;
  readonly noAnswerAfterMs?: number;
  readonly cannotOpen?: boolean;
}

/** The person's own wallet over a scripted network and chain, every step logged. */
const aWallet = (log: string[], call: Unproven | Finished, w: World = {}): OwnWalletDoors => {
  let sent = 0;
  const submits = w.submits ?? [async () => 'sent'];
  return ownWalletOverAFacade({
    pace: { lookEveryMs: 5, noAnswerAfterMs: w.noAnswerAfterMs ?? 60 },
    chain: { newestBlock: async () => null, status: async () => w.chain?.() ?? { found: false } },
    ledger: async () => ({
      Transaction: {
        deserialize: (_s, _p, b, raw): L.Transaction<L.SignatureEnabled, L.Proofish, L.Bindingish> =>
          b === 'binding' ? finishedFrom(raw) : call
      }
    }),
    signSegment: () => vi.fn<ReturnType<WalletInATest['signSegment']>>(),
    facade: async () => {
      if (w.cannotOpen === true) throw new Error('no connection');
      return facadeOf({
        adoptTransaction: finishedFrom,
        estimateTransactionFee: async (tx: Finished) => dustSpentOn(tx),
        balanceFinalizedTransaction: async (tx: Finished) => {
          log.push('own DUST');
          return { originalTransaction: tx, balancingTransaction: theFeeFor(tx) };
        },
        signRecipe: async (r: unknown) => r,
        finalizeRecipe: async (r: { originalTransaction: Finished }) => withItsFeeAdded(r.originalTransaction),
        submitTransaction: async () => {
          log.push('sent');
          const submit = submits[Math.min(sent, submits.length - 1)];
          sent += 1;
          return submit?.();
        },
        revert: async () => {
          log.push('given back');
        }
      });
    }
  });
};

const rejects = (e: Promise<unknown>) => async (): Promise<never> => {
  throw await e;
};
const silent = () => new Promise<never>(() => undefined);
const payer =
  (log: string[]): NonNullable<FeeAndSubmit['sponsor']> =>
  async (tx) => {
    log.push('payer asked');
    return { tx: b64(withItsFeeAdded(finishedFrom(Buffer.from(tx, 'base64')))) };
  };

const send = async (w: World, way: (log: string[]) => FeeAndSubmit = () => ({}), expected: ChainCall = APPROVE) => {
  const log: string[] = [];
  const finished = arrivesFinished(expected);
  const unproven = callsIn([[ACCOUNT, 'approve']]);
  const call = finished ? finishedFrom(unproven.bind().serialize()) : unproven;
  const handed = { over: false };
  const e = await sentFromTheOwnWallet(aWallet(log, call, w), b64(call), expected, () => true, handed, {
    offer: async () => true,
    ...way(log)
  }).then(
    () => null,
    (x: unknown) => x
  );
  return { log, e, handed, call };
};

const EVERY_KIND: readonly ChainCall['kind'][] = [
  'account-call',
  'registry-put',
  'vault-secret',
  'vault-copy',
  'vault-retire',
  'payout',
  'merge',
  'public-payout',
  'account-deploy',
  'creation-step',
  'vault-deploy',
  'committee-change',
  'deposit',
  'public-deposit'
];
/** A send of this kind; what it is held to is not read here. */
const ofKind = (kind: ChainCall['kind']): ChainCall => {
  const named: unknown = { kind, contract: ACCOUNT, circuit: 'approve', account: ACCOUNT, expect: {} };
  const isCall = (x: unknown): x is ChainCall => fieldOf(x, 'kind') === kind;
  if (!isCall(named)) throw new Error('no such kind');
  return named;
};

describe("WHAT THE NETWORK SAYS OF A CALL PAID FROM THE PERSON'S OWN DUST", () => {
  for (const kind of EVERY_KIND) {
    it(`${kind}: refused at the door, nothing was sent; let go after it was taken in, it may still land`, async () => {
      for (const door of [refusedAtTheDoor(1010, 'Custom error: 115'), neverReached()]) {
        const { e } = await send({ submits: [rejects(door)] }, () => ({ ownWalletChosen: true }), ofKind(kind));
        /* RED WHEN: a call the network never took in is held as one that may land. */
        expect(e).toBeInstanceOf(FeeRefused);
      }
      for (const later of [letGoLater('invalid'), letGoLater('usurped')]) {
        const { e } = await send({ submits: [rejects(later)] }, () => ({ ownWalletChosen: true }), ofKind(kind));
        /* RED WHEN: a call the node had taken in, and may have passed on, is told as nothing sent. */
        expect(e).toBeInstanceOf(MayStillLand);
        expect(fieldOf(e, 'nothingWasSent')).toBe(false);
      }
    });
  }

  it('the node lets go of one copy while another copy of the same call lands: it is done', async () => {
    let looks = 0;
    const { e } = await send(
      {
        submits: [rejects(letGoLater('invalid'))],
        chain: () => ({ found: (looks += 1) > 2, status: 'SUCCESS' })
      },
      () => ({ ownWalletChosen: true })
    );
    /* RED WHEN: the person is told their call may still land, or is asked to pay again, while the chain takes it. */
    expect(e).toBeNull();
  });

  it('a fee the node let go of says that DUST still in use is the likely reason', async () => {
    const { e } = await send({ submits: [rejects(letGoLater('invalid'))] }, () => ({ ownWalletChosen: true }));
    /* RED WHEN: a second fee from DUST that a waiting one spends ends with no reason the person can act on. */
    expect(String(fieldOf(e, 'message'))).toMatch(/its DUST was still in use: wait a minute/u);
  });

  it('a fee whose DUST just paid the last one says so and says to try again in a minute', async () => {
    for (const code of ['170', '196']) {
      const { e } = await send({ submits: [rejects(refusedAtTheDoor(1010, `Custom error: ${code}`))] }, () => ({
        ownWalletChosen: true
      }));
      /* RED WHEN: a second own-DUST fee sent while the first is on its way fails with no reason the person can act on. */
      expect(e).toBeInstanceOf(OwnFeeNotPaid);
      expect(fieldOf(e, 'why')).toBe('just-used');
      expect(fieldOf(e, 'message')).toMatch(/your DUST was just used for the last fee; try again in a minute/u);
    }
  });
});

describe('A CALL A FEE PAYER HAS HELD', () => {
  it('counts as handed over from the moment the payer is asked, and reaches it finished, so its deadline cannot be moved', async () => {
    let over: boolean | undefined;
    let told = 0;
    let given: Finished | undefined;
    const { call } = await send({}, () => ({
      handedOver: () => {
        told += 1;
      },
      sponsor: async (tx) => {
        over = told === 1;
        given = finishedFrom(Buffer.from(tx, 'base64'));
        throw new Error('no');
      }
    }));
    /* RED WHEN: a window stopped while a payer holds the call says nothing left the wallet. */
    expect(over).toBe(true);
    expect(told).toBe(1);
    /* RED WHEN: a payer is handed a call that is not bound, or is not this one. */
    expect(given?.identifiers()).toEqual(call.identifiers());
  });

  it("paid by the payer and then refused by the network, it is offered the person's own DUST, and never told as not sent", async () => {
    const refusal = rejects(refusedAtTheDoor(1010, 'Custom error: 170'));
    const yes = await send({ submits: [refusal, async () => 'sent'] }, (log) => ({ sponsor: payer(log) }));
    /* RED WHEN: the network refusing what a payer paid for ends the send with no offer of own DUST. */
    expect(yes.e).toBeNull();
    expect(yes.log).toEqual(['payer asked', 'sent', 'own DUST', 'sent']);
    const both = await send({ submits: [refusal] }, (log) => ({ sponsor: payer(log) }));
    /* RED WHEN: a call a payer still holds is told as nothing sent because the network refused our own copy. */
    expect(both.e).toBeInstanceOf(MayStillLand);
  });

  it('an anchor the account outran is told as that and asks nobody for a fee; any other call is offered own DUST as before', async () => {
    const outrun = rejects(refusedAtTheDoor(1010, 'Custom error: 104'));
    const anchor: ChainCall = { ...APPROVE, circuit: 'anchor' };
    const paid = await send({ submits: [outrun] }, (log) => ({ sponsor: payer(log) }), anchor);
    /* RED WHEN: the person is asked to pay for an anchor that can no longer land, or it is told as nothing sent. */
    expect(paid.log).toEqual(['payer asked', 'sent']);
    expect(paid.e).toBeInstanceOf(MayStillLand);
    const own = await send({ submits: [outrun] }, () => ({ ownWalletChosen: true }), anchor);
    const other = await send({ submits: [rejects(refusedAtTheDoor(1010, 'Custom error: 115'))] }, () => ({}), anchor);
    /* RED WHEN: the refusal reaches the anchor without its mark, or another refusal carries it. */
    expect([paid.e, own.e, other.e].map(callWasOutrun)).toEqual([true, true, false]);
    const approve = await send({ submits: [outrun] }, (log) => ({ sponsor: payer(log) }));
    /* RED WHEN: another call than an anchor stops at the payer's refusal. */
    expect(approve.log).toEqual(['payer asked', 'sent', 'own DUST', 'sent']);
  });

  it('a payer that says nothing is waited for no longer than its time, then own DUST is offered', async () => {
    let said: string | null = null;
    const { log, e } = await send({}, () => ({
      sponsor: silent,
      payerAnswersWithinMs: 20,
      offer: async (_fee, before) => {
        said = before;
        return true;
      }
    }));
    /* RED WHEN: a payer that never answers keeps the person from paying the fee themselves. */
    expect(e).toBeNull();
    expect(log).toEqual(['own DUST', 'sent']);
    /* RED WHEN: own DUST is offered with no word on why the payer did not pay. */
    expect(said).toMatch(/no answer/u);
  });

  it('a wallet that cannot be opened has no fee paid for it, and says at once that nothing was sent', async () => {
    const { log, e } = await send({ cannotOpen: true }, (into) => ({ sponsor: payer(into) }));
    /* RED WHEN: a payer pays for a call this wallet cannot send, and the person waits for it. */
    expect(log).toEqual([]);
    expect(e).toBeInstanceOf(FeeRefused);
  });

  it("a company's service that went silent may hold the call: its own copy refused is never told as not sent", async () => {
    const { e } = await send({ submits: [rejects(refusedAtTheDoor(1010, 'Custom error: 196'))] }, () => ({
      ownWalletChosen: true,
      submit: async () =>
        Promise.reject(Object.assign(new Error('gone quiet'), { unreached: true, nothingWasSent: false }))
    }));
    /* RED WHEN: the record of a payment is let go though the first copy may still land. */
    expect(e).toBeInstanceOf(MayStillLand);
  });

  it('a call the node says is final, whose own part the chain refused, is told as failed', async () => {
    let looks = 0;
    const { e } = await send(
      {
        noAnswerAfterMs: 5_000,
        chain: () => ((looks += 1) > 2 ? { found: true, status: 'FAILURE' } : { found: false })
      },
      () => ({ ownWalletChosen: true })
    );
    /* RED WHEN: final is read as done before the indexer shows how the call's own part ended. */
    expect(fieldOf(e, 'message')).toMatch(/refused what it does/u);
  });

  it('is found on the chain although the payer refused it: it is done, and nobody pays again', async () => {
    const { log, e } = await send({ chain: () => ({ found: true, status: 'SUCCESS' }) }, () => ({
      sponsor: async () => {
        throw new Error('this fee payer pays for nothing');
      }
    }));
    /* RED WHEN: a payer that refuses a call and sends it has the person pay for it a second time. */
    expect(e).toBeNull();
    expect(log).toEqual([]);
  });

  it("lands when only the payer's own part failed beside it, and fails when its own part did", async () => {
    let own: readonly number[] = [];
    const partly = (mine: boolean): ChainAnswer => ({
      found: true,
      status: 'PARTIAL_SUCCESS',
      segments: [{ id: 0, success: true }, ...own.map((id) => ({ id, success: mine })), { id: 65_000, success: !mine }]
    });
    const seen = async (mine: boolean) =>
      send({ submits: [silent], chain: () => partly(mine) }, () => ({
        sponsor: async (tx) => {
          const call = finishedFrom(Buffer.from(tx, 'base64'));
          own = [...(call.intents?.keys() ?? [])];
          return { tx: b64(withItsFeeAdded(call)) };
        }
      }));
    /* RED WHEN: a call that landed beside a payer's failing part is told as failed. */
    expect((await seen(true)).e).toBeNull();
    const failed = await seen(false);
    /* RED WHEN: a call whose own part the chain refused is told as landed, or as one that may still land. */
    expect(fieldOf(failed.e, 'message')).toMatch(/the chain took this call and refused what it does/u);
    expect(failed.e).not.toBeInstanceOf(MayStillLand);
  });
});

describe('A CALL WHOSE STEP KEEPS ITS FINISHED BYTES', () => {
  const PAYOUT = ofKind('payout');
  const keeping = (log: string[], over: Partial<CallKept> = {}): CallKept => ({
    heldBefore: false,
    feeAdded: async (until) => {
      log.push(until === null ? 'kept before the payer' : `kept until ${until}`);
    },
    payerSaidNo: async (again) => {
      log.push(again === null ? 'it said no' : `it said no until ${again}`);
    },
    ...over
  });

  it("keeps when a fee could last land before the payer is asked, and then the paid transaction's own end", async () => {
    const { log, e, call } = await send({}, (into) => ({ sponsor: payer(into), kept: keeping(into) }), PAYOUT);
    expect(e).toBeNull();
    const own = [...(call.intents?.values() ?? [])].map((i) => i.ttl.getTime());
    const kept = log.find((l) => l.startsWith('kept until'));
    /* RED WHEN: a payer is asked before anything says when its fee ends, or its end is not kept once it answers. */
    expect(log).toEqual(['kept before the payer', 'payer asked', kept, 'sent']);
    /* RED WHEN: the end kept is later than the paid transaction's earliest. */
    expect(Number(kept?.replace('kept until ', ''))).toBeLessThanOrEqual(Math.min(...own));
  });

  it('keeps that a payer said no, with the time it named; a silence, a late answer or a gateway in its place says nothing', async () => {
    const no = (over: object) => Object.assign(new Error('the fee payer is busy.'), over);
    for (const [answer, last] of [
      [no({ status: 503, error: 'the fee payer is busy.', body: { until: 5 } }), 'it said no until 5'],
      [no({ status: 422, error: 'the fee payer is busy.', body: {} }), 'it said no'],
      [no({ status: 502, body: null }), 'kept before the payer'],
      [no({ unreached: true, nothingWasSent: false }), 'kept before the payer']
    ] as const) {
      const { log } = await send(
        {},
        (into) => ({
          sponsor: async () => {
            throw answer;
          },
          offer: async () => false,
          kept: keeping(into)
        }),
        PAYOUT
      );
      /* RED WHEN: a payer that added no fee is kept as one that may have, or one that said nothing as one that did not. */
      expect(log.at(-1), last).toBe(last);
    }
  });

  it('asks no payer, and sends nothing, when the record cannot be kept', async () => {
    const { log, e } = await send(
      {},
      (into) => ({
        sponsor: payer(into),
        kept: keeping(into, { feeAdded: async () => Promise.reject(new Error('full')) })
      }),
      PAYOUT
    );
    /* RED WHEN: a payer is asked for a fee nothing on this device knows of. */
    expect(log).toEqual([]);
    expect(e).toBeInstanceOf(FeeRefused);
  });

  it("offers own DUST at once, saying why, while the payer's earlier fee may still land", async () => {
    let said: string | null = null;
    const { log, e } = await send(
      {},
      (into) => ({
        sponsor: payer(into),
        kept: keeping(into, { heldBefore: true, payerNotAsked: 'it was asked already' }),
        offer: async (_fee, before) => {
          said = before;
          return true;
        }
      }),
      PAYOUT
    );
    /* RED WHEN: a second fee is asked of the payer for the same payment, or the person is not told why it was not. */
    expect(log).toEqual(['own DUST', 'sent']);
    expect(said).toBe('it was asked already');
    expect(e).toBeNull();
  });

  it('a no to paying after a payer was asked says nothing was paid, who holds a copy and until when, and never that nothing was sent', async () => {
    const { e, call } = await send({}, () => ({
      sponsor: async () => {
        throw new Error('our fee payer is empty.');
      },
      offer: async () => false
    }));
    const said = e instanceof Error ? e.message : '';
    const until = new Date([...call.intents!.values()][0]!.ttl.getTime()).toLocaleTimeString();
    expect(e).toBeInstanceOf(MayStillLand);
    /* RED WHEN: one sentence says the call was not sent and the next that it may still go through. */
    expect(said).not.toMatch(/sent nothing/u);
    expect(said).toContain(
      `you chose not to pay the fee from your own DUST. You paid nothing for this step, but a fee payer was asked and holds a copy of it, which it can send until ${until}`
    );
  });

  it('says what the payer answered of this step, and that the steps before it were paid', async () => {
    const no = Object.assign(new Error('the fee payer is empty.'), {
      error: 'the fee payer is empty.',
      nothingWasSent: true
    });
    const refused = (went: boolean) =>
      send({}, () => ({ sponsor: async () => Promise.reject(no), offer: async () => false, wentBefore: () => went }));
    const [first, later] = [await refused(false), await refused(true)];
    /* RED WHEN: a payer that said it sent nothing is told as one holding a copy it can send. */
    expect(fieldOf(first.e, 'message')).toMatch(
      /You paid nothing for this step, but a fee payer was asked and said it sent nothing/u
    );
    expect(fieldOf(first.e, 'message')).not.toMatch(/holds a copy|steps before/u);
    /* RED WHEN: a person who paid for earlier steps is told they paid nothing. */
    expect(fieldOf(later.e, 'message')).toMatch(/the steps before it went through, and their fees are paid/u);
    /* RED WHEN: the payer's word alone makes a call it has seen one that was never sent. */
    for (const { e } of [first, later]) expect(e).toBeInstanceOf(MayStillLand);
  });

  it('never says a payment handed over before was not sent, whatever refuses it now', async () => {
    for (const way of [{ offer: async () => false }, { ownWalletChosen: true }] satisfies FeeAndSubmit[]) {
      const { e } = await send(
        { submits: [rejects(refusedAtTheDoor(1010, 'Custom error: 171'))] },
        (into) => ({ ...way, kept: keeping(into, { heldBefore: true, payerNotAsked: 'it was asked already' }) }),
        PAYOUT
      );
      /* RED WHEN: a second press that is declined, or refused at the door, reads as nothing sent though the first may land. */
      expect(e).toBeInstanceOf(MayStillLand);
    }
  });
});

describe('A PROOF THE NETWORK SAYS IS NOT VALID', () => {
  const theProof = (code: number) => rejects(refusedAtTheDoor(1010, `Custom error: ${code}`));
  const NOT_VALID = 'the proof was not valid, so the network did not take it and nothing was paid by it. Try again.';
  const wentQuiet = async () =>
    Promise.reject(Object.assign(new Error('gone quiet'), { unreached: true, nothingWasSent: false }));
  const heldBefore: CallKept = {
    heldBefore: true,
    payerNotAsked: 'it was asked already',
    feeAdded: async () => undefined,
    payerSaidNo: async () => undefined
  };
  const WAYS: Readonly<Record<string, readonly [(log: string[]) => FeeAndSubmit, readonly string[]]>> = {
    'the fee payer paid': [(log) => ({ sponsor: payer(log) }), ['payer asked', 'sent']],
    'the fee payer gave no answer': [() => ({ sponsor: silent, payerAnswersWithinMs: 20 }), ['own DUST', 'sent']],
    'the person chose their own DUST': [() => ({ ownWalletChosen: true }), ['own DUST', 'sent']],
    'the person said yes to their own DUST': [() => ({}), ['own DUST', 'sent']],
    'an earlier press handed over the same bytes': [() => ({ kept: heldBefore }), ['own DUST', 'sent']],
    "the company's service went quiet on what the payer paid": [
      (log) => ({ sponsor: payer(log), submit: wentQuiet }),
      ['payer asked', 'sent']
    ],
    "the company's service went quiet on what the person paid": [
      () => ({ ownWalletChosen: true, submit: wentQuiet }),
      ['own DUST', 'sent']
    ]
  };
  for (const [name, [way, steps]] of Object.entries(WAYS)) {
    it.each([115, 235])(`${name}: code %i ends it, and says that nothing was paid`, async (code) => {
      let refused = 0;
      const { log, e } = await send(
        { submits: [theProof(code)] },
        (into) => ({ ...way(into), refusedForGood: () => void (refused += 1) }),
        ofKind('payout')
      );
      /* RED WHEN: the person is asked to pay a fee for bytes the network has said it can never take. */
      expect(log).toEqual(steps);
      /* RED WHEN: it is told as one that may still land, or its step cannot tell that these bytes are over. */
      expect(fieldOf(e, 'message')).toBe(NOT_VALID);
      expect([proofWasRefused(e), fieldOf(e, 'nothingWasSent')]).toEqual([true, true]);
      /* RED WHEN: the window counts it among what may still reach the network. */
      expect(refused).toBe(1);
    });
  }

  it('is no other refusal: one that may pass later, or of the fee alone, ends as before', async () => {
    for (const code of [104, 113, 170, 171, 196, 241]) {
      const { log, e } = await send({ submits: [theProof(code)] }, (into) => ({ sponsor: payer(into) }));
      /* RED WHEN: a payment good bytes could still make is told as over, and made a second time beside the first. */
      expect([log, e instanceof MayStillLand], String(code)).toEqual([
        ['payer asked', 'sent', 'own DUST', 'sent'],
        true
      ]);
      expect(proofWasRefused(e), String(code)).toBe(false);
    }
  });

  it('is said only at the door: of a call the node had taken in, its proof held then', () => {
    const said = (when: 'at-the-door' | 'later', custom: number | null) => proofNotValid({ when, custom });
    /* RED WHEN: a call another node may still hold is told as one that can never land. */
    expect([said('at-the-door', 115), said('later', 115), said('later', 235), said('at-the-door', null)]).toEqual([
      true,
      false,
      false,
      false
    ]);
  });

  it('says nothing of a call the chain already shows', async () => {
    const { e } = await send(
      { submits: [theProof(115)], chain: () => ({ found: true, status: 'SUCCESS' }) },
      (log) => ({
        sponsor: payer(log)
      })
    );
    /* RED WHEN: a payment that landed is told as refused, and made again. */
    expect(e).toBeNull();
  });
});

describe('A NETWORK THAT GIVES NO ANSWER', () => {
  it('is not waited for once the chain shows the call', async () => {
    let looks = 0;
    const { e } = await send(
      {
        submits: [silent],
        noAnswerAfterMs: 5_000,
        chain: () => ((looks += 1) > 2 ? { found: true, status: 'SUCCESS' } : { found: false })
      },
      () => ({ ownWalletChosen: true })
    );
    /* RED WHEN: a dropped connection leaves the window waiting for a call the chain already shows. */
    expect(e).toBeNull();
  });

  it('ends as a call that may still land, whether it stays silent or fails with no word on where the call is', async () => {
    for (const submit of [
      silent,
      rejects(refusedAtTheDoor(1010, 'Custom error: 230')),
      rejects(Promise.resolve(new Error('socket closed')))
    ]) {
      const { e } = await send({ submits: [submit] }, () => ({ ownWalletChosen: true }));
      /* RED WHEN: silence, or a refusal that says the chain already holds the call, is told as nothing sent. */
      expect(e).toBeInstanceOf(MayStillLand);
    }
  });
});
