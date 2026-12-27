import type { ActEnded, ActingChannel, StepAt } from 'midnight-identity/profile/channel';
import { MOST_ACT_STEPS } from 'midnight-identity/profile/channel';
import type { ActRequest } from 'midnight-identity/profile/request';
import { VIEW_TIMING } from 'vaults-core/midnight/fee-payer-view.js';
import { A_WALLET_WAITS_FOR_ITS_FEE_MS, OUR_PAYER_ANSWERS_WITHIN_MS } from 'vaults-core/midnight/payer-time.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActionDefinition, ActionStep, Held } from './definition.js';
import { StepRefused } from './definition.js';
import { DEADLINE_MARGIN_MS, HEARTBEAT_MS, PAGE_PATIENCE_MS, runAction } from './run.js';

/* An action keeps its own limits, whatever the page does: the runner is driven on a clock the test moves, over a channel
 * that records what the wallet would post. */

const START = 1_755_000_000_000;
const held = standIn<Held>({ identity: {}, secret: new Uint8Array(32) });

const request = (minutes = 20): ActRequest => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'act',
  requester: { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' },
  purpose: 'A test.',
  nonce: 'n1',
  expiresAt: START + minutes * 60_000,
  hearsProgress: true,
  intent: { name: 'one-off-payment', fields: {} }
});

const aChannel = () => {
  const said: StepAt[] = [];
  const ended: ActEnded[] = [];
  const channel = standIn<ActingChannel>({
    step: (at: StepAt) => {
      said.push(at);
      return true;
    },
    answer: (a) => {
      if ('ended' in a) ended.push(a);
      return true;
    }
  });
  return { channel, said, ended };
};

const actionOf = (
  steps: readonly ActionStep[],
  check: ActionDefinition['check'] = async () => null
): ActionDefinition => ({
  headline: 'ask.act.headline',
  shown: async () => [],
  checks: [],
  check,
  steps: () => steps
});
const never = (): Promise<void> => new Promise(() => undefined);

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

const turn = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

describe('what this wallet sent is counted where an action stops', () => {
  const endedAfter = async (run: ActionStep['run']) => {
    const { channel } = aChannel();
    return runAction({
      definition: actionOf([{ title: { key: 'x' }, run }]),
      request: request(),
      channel,
      held,
      stop: new AbortController().signal
    });
  };

  it('a transaction sent before a step refused may land, and is counted so; one sent by an action that ran to its end is not', async () => {
    const stopped = await endedAfter(async (c) => {
      c.sentByTheWallet();
      throw new StepRefused({ key: 'act.why.the-clock', values: { minutes: 20 } });
    });
    /* RED WHEN: a stop after a send is told as having sent nothing, or what the step says of it is dropped. */
    expect(stopped.ended).toMatchObject({ ended: 'stopped', why: 'check-failed', unconfirmed: 1 });
    expect(stopped.says).toEqual({ key: 'act.why.the-clock', values: { minutes: 20 } });
    const done = await endedAfter(async (c) => {
      c.sentByTheWallet();
    });
    /* RED WHEN: an action that read back what it sent ends with it still in doubt. */
    expect(done.ended).toMatchObject({ ended: 'done', unconfirmed: 0 });
  });
});

describe("an action that ends cuts its steps off from the wallet's keys", () => {
  it('a step still running at the deadline is aborted, cannot read the keys afterwards, and the end says it was abandoned', async () => {
    const { channel } = aChannel();
    let context: Parameters<ActionStep['run']>[0] | null = null;
    const done = runAction({
      definition: actionOf([
        {
          title: { key: 'x' },
          run: (c) => {
            context = c;
            return never();
          }
        }
      ]),
      request: request(10),
      channel,
      held,
      stop: new AbortController().signal
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const end = await done;
    /* RED WHEN: the step's signal is not aborted when the action ends without it. */
    expect(context!.signal.aborted).toBe(true);
    /* RED WHEN: a step left running keeps reaching the wallet's seed after the action has ended. */
    expect(() => context!.held.secret).toThrow();
    /* RED WHEN: the end does not record that a step was still running, so the screen says its work is over. */
    expect(end.abandoned).toBe(true);
  });

  it('a step finishing what it handed over when Stop is pressed keeps the keys until it settles, and ends done', async () => {
    const { channel, ended } = aChannel();
    let sent = (): void => undefined;
    const landed = new Promise<void>((resolve) => {
      sent = resolve;
    });
    const stop = new AbortController();
    let keysReadAfterStop = false;
    const done = runAction({
      definition: actionOf([
        {
          title: { key: 'x' },
          run: async (c) => {
            c.sentByTheWallet();
            await landed;
            keysReadAfterStop = c.held.secret instanceof Uint8Array;
          }
        }
      ]),
      request: request(),
      channel,
      held,
      stop: stop.signal
    });
    await turn();
    stop.abort();
    await turn();
    sent();
    const end = await done;
    /* RED WHEN: the keys are let go as Stop is pressed, before the step that is finishing what it handed over has settled. */
    expect(keysReadAfterStop).toBe(true);
    /* RED WHEN: the end is written before that step settles, so a transaction that went is said to have stopped. */
    expect(end.ended.ended).toBe('done');
    expect(ended).toHaveLength(1);
  });

  it('a definition that cannot list its steps still gets one answer, and nothing is thrown', async () => {
    const { channel, ended } = aChannel();
    const broken = {
      ...actionOf([]),
      steps: () => {
        throw new Error('no steps');
      }
    };
    /* RED WHEN: a throw while listing the steps escapes, so the page gets no answer and the wallet never locks. */
    const end = await runAction({
      definition: broken,
      request: request(),
      channel,
      held,
      stop: new AbortController().signal
    });
    expect(ended).toEqual([expect.objectContaining({ ended: 'stopped', why: 'step-failed' })]);
    expect(end.abandoned).toBe(false);
  });
});

describe('an action keeps its own limits whatever the page does', () => {
  it('a step that builds for minutes is said again and again, so the page keeps waiting', async () => {
    const { channel, said, ended } = aChannel();
    const done = runAction({
      definition: actionOf([
        {
          title: { key: 'x' },
          run: () =>
            new Promise((r) => {
              setTimeout(r, 4 * 60_000);
            })
        }
      ]),
      request: request(),
      channel,
      held,
      stop: new AbortController().signal
    });
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    await done;
    /* RED WHEN: the step is said only when it starts, so a page waiting out a long build gives up on a wallet at work. */
    expect(said.length).toBeGreaterThanOrEqual(1 + (4 * 60_000) / HEARTBEAT_MS - 1);
    expect(new Set(said.map((s) => `${s.step}/${s.steps}`))).toEqual(new Set(['1/1']));
    expect(ended.map((e) => e.ended)).toEqual(['done']);
    const afterwards = said.length;
    await vi.advanceTimersByTimeAsync(5 * HEARTBEAT_MS);
    /* RED WHEN: the clock keeps saying the step after the action has ended, so a page would wait on a finished wallet. */
    expect(said.length).toBe(afterwards);
  });

  it("a step that never ends is stopped at the wallet's own deadline, a little before the page's", async () => {
    const { channel, ended } = aChannel();
    const done = runAction({
      definition: actionOf([{ title: { key: 'x' }, run: never }]),
      request: request(10),
      channel,
      held,
      stop: new AbortController().signal
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000 - DEADLINE_MARGIN_MS - 1);
    /* RED WHEN: the wallet stops before its deadline. */
    expect(ended).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    /* RED WHEN: the wallet keeps no deadline of its own and waits on a dead step for as long as the page does. */
    expect(ended).toEqual([expect.objectContaining({ ended: 'stopped', why: 'out-of-time', step: 1, steps: 1 })]);
  });

  it('an action with more steps than any action may have runs none of them', async () => {
    const ran = vi.fn(async () => undefined);
    const { channel, ended, said } = aChannel();
    const steps = Array.from({ length: MOST_ACT_STEPS + 1 }, () => ({ title: { key: 'x' }, run: ran }));
    await runAction({
      definition: actionOf(steps),
      request: request(),
      channel,
      held,
      stop: new AbortController().signal
    });
    /* RED WHEN: the wallet runs as many steps as an action lists. */
    expect(ran).not.toHaveBeenCalled();
    expect(said).toEqual([]);
    expect(ended).toEqual([expect.objectContaining({ ended: 'stopped', why: 'too-many', step: 1 })]);
  });

  it('a check after the passkey that does not hold builds nothing, and says why', async () => {
    const ran = vi.fn(async () => undefined);
    const { channel, ended } = aChannel();
    const end = await runAction({
      definition: actionOf([{ title: { key: 'x' }, run: ran }], async () => ({ key: 'ask.act.unread' })),
      request: request(),
      channel,
      held,
      stop: new AbortController().signal
    });
    /* RED WHEN: the steps run although the check after the passkey did not hold. */
    expect(ran).not.toHaveBeenCalled();
    expect(ended).toEqual([expect.objectContaining({ ended: 'stopped', why: 'check-failed' })]);
    expect(end.says).toEqual({ key: 'ask.act.unread' });
  });

  it('a check that could not finish builds nothing, and says so in words of its own, not the title again', async () => {
    const ran = vi.fn(async () => undefined);
    const { channel, ended } = aChannel();
    const end = await runAction({
      definition: actionOf([{ title: { key: 'x' }, run: ran }], async () => {
        throw new Error('the read failed');
      }),
      request: request(),
      channel,
      held,
      stop: new AbortController().signal
    });
    expect(ran).not.toHaveBeenCalled();
    expect(ended).toEqual([expect.objectContaining({ ended: 'stopped', why: 'check-failed' })]);
    /* RED WHEN: the window's body repeats the stopped window's title instead of saying the checks could not finish. */
    expect(end.says).toEqual({ key: 'act.over.check-threw' });
  });
});

describe('the running window is shown what the action has told so far', () => {
  it('hands the watcher what each step told, so a later step can be listed as not needed', async () => {
    const { channel } = aChannel();
    const seen: (readonly string[])[] = [];
    await runAction({
      definition: actionOf([
        {
          title: { key: 'x' },
          run: async (c) => {
            c.tell({ state: 'awaiting-approvals' });
            return 'needs-approvals';
          }
        },
        { title: { key: 'y' }, run: async () => undefined }
      ]),
      request: request(),
      channel,
      held,
      stop: new AbortController().signal,
      watch: (at) => {
        seen.push(at.passed);
      }
    });
    /* RED WHEN: the running window is not told how a step ended, so one that waits for other signers is listed as done. */
    expect(seen.at(-1)).toEqual(['needs-approvals']);
  });
});

describe('the waits for a fee end from the inside out', () => {
  it('the payer gives up on its view first, then our service on the payer, then the wallet, then the wallet on the page', () => {
    /* RED WHEN: a wallet stops waiting for a fee our payer still adds, so the person is asked to pay it themselves. */
    expect(VIEW_TIMING.waitMs + 15_000).toBeLessThan(OUR_PAYER_ANSWERS_WITHIN_MS);
    expect(OUR_PAYER_ANSWERS_WITHIN_MS).toBeLessThan(A_WALLET_WAITS_FOR_ITS_FEE_MS);
    expect(A_WALLET_WAITS_FOR_ITS_FEE_MS).toBeLessThan(PAGE_PATIENCE_MS);
  });
});
