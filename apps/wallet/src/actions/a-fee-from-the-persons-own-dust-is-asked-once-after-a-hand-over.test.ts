import type { ActEnded, ActingChannel } from 'midnight-identity/profile/channel';
import type { ActRequest } from 'midnight-identity/profile/request';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { describe, expect, it } from 'vitest';

import { WORDS } from './a-company-reach.test-support.js';
import type { Asks } from './action-run-shapes.js';
import {
  type ActionDefinition,
  type ActionStep,
  type Held,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import { ActionStopped, runAction } from './run.js';
import { upkeepSteps } from './upkeep.js';

/* The one question asked after a hand-over: whether to pay a network fee from the person's own DUST. It says which question
 * it is, a no ends the action, a yes covers later fees no larger, and a window that cannot ask answers no. */

const held = standIn<Held>({ secret: new Uint8Array(32) });
const request: ActRequest = {
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'act',
  requester: { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' },
  purpose: 'A test.',
  nonce: 'n1',
  expiresAt: Date.now() + 20 * 60_000,
  hearsProgress: true,
  intent: { name: 'one-off-payment', fields: {} }
};
const channel = (ended: ActEnded[]) =>
  standIn<ActingChannel>({
    step: () => true,
    answer: (a: ActEnded) => {
      ended.push(a);
      return true;
    }
  });
const actionOf = (steps: readonly ActionStep[]): ActionDefinition => ({
  headline: 'ask.act.headline',
  shown: async () => [],
  checks: [],
  check: async () => null,
  steps: () => steps
});
const LINES: readonly Words[] = [{ key: 'act.private-deposit.fee.own' }];

const ranWith = async (
  step: (c: StepContext) => Promise<void>,
  window?: (lines: readonly Words[], cut: AbortSignal, asks?: Asks) => Promise<boolean>
) => {
  const ended: ActEnded[] = [];
  await runAction({
    definition: actionOf([{ title: { key: 'x' }, run: step }]),
    request,
    channel: channel(ended),
    held,
    stop: new AbortController().signal,
    ...(window === undefined ? {} : { confirm: window })
  });
  return ended;
};

describe('the fee question comes after a hand-over, once', () => {
  it("after a relay the fee is asked, as the fee question, and the person's answer is the step's", async () => {
    const asked: { lines: readonly Words[]; asks: string | undefined }[] = [];
    const answers: boolean[] = [];
    const ended = await ranWith(
      async (c) => {
        c.sentByTheWallet();
        answers.push(await c.confirmFee!(LINES));
      },
      async (lines, _cut, asks) => {
        asked.push({ lines, asks });
        return true;
      }
    );
    /* RED WHEN: the fee question is refused after a hand-over, as the read question is, or the window is not told which question it shows. */
    expect(asked).toEqual([{ lines: LINES, asks: 'fee' }]);
    expect(answers).toEqual([true]);
    expect(ended).toEqual([expect.objectContaining({ ended: 'done' })]);
  });

  it('Stop in the window is a no, and the step asks no more', async () => {
    let asks = 0;
    const answers: boolean[] = [];
    await ranWith(
      async (c) => {
        answers.push(await c.confirmFee!(LINES));
        answers.push(await c.confirmFee!(LINES));
      },
      async () => {
        asks += 1;
        return false;
      }
    );
    /* RED WHEN: the person is asked to pay a fee from their DUST twice in one action, or a Stop is read as yes. */
    expect(asks).toBe(1);
    expect(answers).toEqual([false]);
  });

  it("the person's answer holds for every later fee of the action no larger than the one shown: one yes pays each, one no ends it", async () => {
    for (const said of [true, false]) {
      let asks = 0;
      const answers: boolean[] = [];
      await ranWith(
        async (c) => {
          c.sentByTheWallet();
          for (const fee of [5n, 5n, 3n]) answers.push(await c.confirmFee!(LINES, fee));
        },
        async () => {
          asks += 1;
          return said;
        }
      );
      /* RED WHEN: a multi-call action asks the fee question again for a fee no larger, or a yes stops paying from the second call on. */
      expect(asks, String(said)).toBe(1);
      expect(answers).toEqual(said ? [true, true, true] : [false]);
    }
  });

  it('the question says that a yes also pays the later fees no larger, and an action that sends once says nothing of them', async () => {
    const shown = async (sendsOnce: boolean): Promise<string[][]> => {
      const asked: string[][] = [];
      await runAction({
        definition: {
          ...actionOf([
            {
              title: { key: 'x' },
              run: async (c) => {
                c.sentByTheWallet();
                for (const fee of sendsOnce ? [5n] : [5n, 3n, 9n]) await c.confirmFee!(LINES, fee);
              }
            }
          ]),
          ...(sendsOnce ? { sendsOnce } : {})
        },
        request,
        channel: channel([]),
        held,
        stop: new AbortController().signal,
        confirm: async (lines) => {
          asked.push(lines.map((l) => l.key));
          return true;
        }
      });
      return asked;
    };
    const own = LINES.map((l) => l.key);
    /* RED WHEN: one yes pays several fees and the window that took it said it pays no more than one, or a larger one is asked without it. */
    expect(await shown(false)).toEqual([
      [...own, 'act.fee.covers-the-rest'],
      [...own, 'act.fee.covers-the-rest']
    ]);
    /* RED WHEN: a public deposit, which sends one transaction, is said to send more. */
    expect(await shown(true)).toEqual([own]);
  });

  it('a later fee larger than the one a yes was given for is asked again; a no is not', async () => {
    const asked: (bigint | undefined)[] = [];
    const answers: boolean[] = [];
    let n = 0;
    await ranWith(
      async (c) => {
        c.sentByTheWallet();
        for (const fee of [5n, 9n, 9n, undefined]) answers.push(await c.confirmFee!(LINES, fee));
      },
      async () => {
        n += 1;
        asked.push(n === 1 ? 5n : n === 2 ? 9n : undefined);
        return n < 3;
      }
    );
    /* RED WHEN: a yes given for one fee pays a larger one never shown, or a fee not named is paid unasked. */
    expect(asked).toEqual([5n, 9n, undefined]);
    expect(answers).toEqual([true, true, true, false]);
    let noAsks = 0;
    const noAnswers: boolean[] = [];
    await ranWith(
      async (c) => {
        c.sentByTheWallet();
        for (const fee of [5n, 9n]) noAnswers.push(await c.confirmFee!(LINES, fee));
      },
      async () => {
        noAsks += 1;
        return false;
      }
    );
    /* RED WHEN: a no is asked again for a larger fee. */
    expect(noAsks).toBe(1);
    expect(noAnswers).toEqual([false]);
  });

  /** What an action of these steps comes to where the person says no to every fee. */
  const saidNo = async (steps: readonly ActionStep[], over: Partial<ActionDefinition> = {}) => {
    const ended: ActEnded[] = [];
    await runAction({
      definition: { ...actionOf(steps), ...over },
      request,
      channel: channel(ended),
      held,
      stop: new AbortController().signal,
      confirm: async () => false
    });
    return ended;
  };
  /** A step that goes on after the no, as the upkeep does when a fee is not paid. */
  const swallows: ActionStep = {
    title: { key: 'first' },
    run: async (c) => {
      await c.confirmFee!(LINES);
      await c.sendStraight(async () => undefined).catch(() => undefined);
    }
  };

  it('a no in one step starts no later one, though the step goes on, and the action ends as stopped there', async () => {
    const ran: string[] = [];
    const proposes: ActionStep = { title: { key: 'propose' }, run: async () => void ran.push('proposed') };
    const lands: ActionStep = {
      title: { key: 'lands' },
      run: async (c) => {
        await c.sendStraight(async (door) => {
          await door.ready();
          door.handedOver();
        });
        await swallows.run(c);
      }
    };
    /* RED WHEN: the page is told that nothing was sent, though a transaction had gone through before the no. */
    expect(await saidNo([lands, proposes])).toEqual([expect.objectContaining({ ended: 'stopped', unconfirmed: 1 })]);
    const ended = await saidNo([swallows, proposes]);
    /* RED WHEN: after Stop at a fee the action goes on, so a run is proposed and approved in the person's name. */
    expect(ran).toEqual([]);
    expect(ended).toEqual([expect.objectContaining({ ended: 'stopped', why: 'stopped', step: 1, unconfirmed: 0 })]);
  });

  it('a no leaves in the window what the step had to say', async () => {
    const LINE = { key: 'act.remove-signer.end.secrets-to-press' };
    const says: ActionStep = {
      title: { key: 'first' },
      run: async (c) => {
        await c.confirmFee!(LINES);
        c.show(LINE);
      }
    };
    const end = await runAction({
      definition: actionOf([says, swallows]),
      request,
      channel: channel([]),
      held,
      stop: new AbortController().signal,
      confirm: async () => false
    });
    /* RED WHEN: a removal is carried out, the fee of the new secret is not paid, and nobody is told that the leaver can still open the vault. */
    expect(end).toMatchObject({ ended: { ended: 'stopped' }, more: [LINE] });
  });

  it('a no after a payer was given the call says that it may still land', async () => {
    const handed: ActionStep = {
      title: { key: 'first' },
      run: async (c) => {
        c.sentByTheWallet();
        await c.confirmFee!(LINES);
        throw new Error('the fee was not paid');
      }
    };
    /* RED WHEN: what a payer already holds is told as not sent, or the no as a step that failed. */
    expect(await saidNo([handed])).toEqual([
      expect.objectContaining({ ended: 'stopped', why: 'stopped', unconfirmed: 1 })
    ]);
  });

  it('a step that words its own end for a no keeps its words and its code', async () => {
    const words: ActionStep = {
      title: { key: 'first' },
      run: async (c) => {
        await c.confirmFee!(LINES);
        throw new StepRefused({ key: 'act.private-deposit.why.not-paid' }, 'declined');
      }
    };
    /* RED WHEN: the page is no longer told that it was a no to the fee, and until when a deposit may still arrive. */
    expect(await saidNo([words, swallows])).toEqual([
      expect.objectContaining({ ended: 'stopped', why: 'check-failed', code: 'declined' })
    ]);
  });

  it('a no to the fee of the upkeep after the act leaves the act done', async () => {
    const pays: ActionStep = { title: { key: 'pay' }, run: async (c) => c.sentByTheWallet() };
    const { last } = upkeepSteps(
      {
        reach: async (c) => {
          await c.confirmFee!(LINES);
          throw new ActionStopped('stopped');
        },
        renew: () => undefined
      },
      {}
    );
    const ended = await saidNo([pays, last]);
    /* RED WHEN: a payment that landed is told as stopped and as one that may still arrive, which leads to paying it again. */
    expect(ended).toEqual([
      expect.objectContaining({
        ended: 'done',
        unconfirmed: 0,
        outcome: expect.objectContaining({ upkeep: 'partial' })
      })
    ]);
  });

  it("where the question is the action's whole send, a no is the step's answer and ends nothing", async () => {
    const answers: boolean[] = [];
    const converts: ActionStep = {
      title: { key: 'x' },
      run: async (c) => void answers.push(await c.confirmFee!(LINES), await c.confirmFee!(LINES))
    };
    /* RED WHEN: a conversion the person said no to ends as a stopped action and not as one they declined. */
    expect(await saidNo([converts], { feeAsks: 'send' })).toEqual([expect.objectContaining({ ended: 'done' })]);
    expect(answers).toEqual([false, false]);
  });

  it('a window that cannot ask answers no', async () => {
    const answers: boolean[] = [];
    await ranWith(async (c) => {
      answers.push(await c.confirmFee!(LINES));
    });
    /* RED WHEN: with no window to ask, the fee is taken as confirmed. */
    expect(answers).toEqual([false]);
  });

  it('the read question is asked once in an action: a second stops it, and the window is never opened again', async () => {
    let asked = 0;
    const ended = await ranWith(
      async (c) => {
        await c.confirm(LINES);
        await c.confirm(LINES);
      },
      async () => {
        asked += 1;
        return true;
      }
    );
    /* RED WHEN: an action asks again after a yes, so a person cannot tell which answer sends. */
    expect(asked).toBe(1);
    expect(ended).toEqual([expect.objectContaining({ ended: 'stopped', why: 'step-failed' })]);
  });

  it('the read question is still refused after a hand-over', async () => {
    let asks = 0;
    const ended = await ranWith(
      async (c) => {
        c.sentByTheWallet();
        await c.confirm(LINES);
      },
      async () => {
        asks += 1;
        return true;
      }
    );
    /* RED WHEN: the fee question's room after a hand-over lets the read question in too. */
    expect(asks).toBe(0);
    expect(ended).toEqual([expect.objectContaining({ ended: 'stopped' })]);
  });
});

describe('whether a payment is proved on this device after all', () => {
  it("is asked as that question, before a hand-over or after one, and the answer is the step's", async () => {
    const asked: (string | undefined)[] = [];
    const answers: (boolean | undefined)[] = [];
    const ended = await ranWith(
      async (c) => {
        answers.push(await c.proveHereInstead?.(LINES));
        c.sentByTheWallet();
        answers.push(await c.proveHereInstead?.(LINES));
      },
      async (_lines, _cut, asks) => {
        asked.push(asks);
        return asked.length === 1;
      }
    );
    /* RED WHEN: the question is refused once a payment was handed over, or shown as another one. */
    expect([asked, answers]).toEqual([
      ['prove-here', 'prove-here'],
      [true, false]
    ]);
    expect(ended).toEqual([expect.objectContaining({ ended: 'done' })]);
  });

  it('is no where the window cannot ask, and the window has words for it', async () => {
    const answers: (boolean | undefined)[] = [];
    await ranWith(async (c) => void answers.push(await c.proveHereInstead?.(LINES)));
    /* RED WHEN: a payment comes to this device with nobody asked. */
    expect(answers).toEqual([false]);
    for (const part of ['title', 'lede', 'more', 'button', 'stop-why'])
      expect(WORDS[`act.confirm.prove-here-${part}`], part).toBeTypeOf('string');
  });
});
