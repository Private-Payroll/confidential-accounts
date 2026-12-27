import type * as ActIntentsModule from 'midnight-identity/profile/act-intents';
import type { ActEnded, CalledOver, StepAt } from 'midnight-identity/profile/channel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { anActingChannel, anActRequest, endedInto, HELD as held } from './a-company-reach.test-support.js';
import { saidAsItGoes } from './create-vault.js';
import { type ActionDefinition, type ActionStep, type StepContext } from './definition.js';
import { PAGE_PATIENCE_MS, runAction } from './run.js';

vi.mock('midnight-identity/profile/act-intents', async (importOriginal) => {
  const actual = await importOriginal<typeof ActIntentsModule>();
  return {
    ...actual,
    ACT_INTENTS: Object.freeze({
      'create-vault': {
        fields: { company: 'record' },
        calls: [
          { method: 'GET', path: '/api/invites/:invitation/offer' },
          { method: 'POST', path: '/api/invites/:invitation/accept-signer' },
          { method: 'POST', path: '/api/invites/:invitation/filed-to' }
        ],
        outcome: { vault: 'vault' }
      }
    })
  };
});

/**
 * The page is asked for a call to the service only where the action's entry names one, in turn with what it hands over;
 * the runner is driven over a channel that records what the wallet would post.
 */

const START = 1_755_000_000_000;
const request = anActRequest({ name: 'create-vault', fields: { company: 'acc_1' } }, START + 20 * 60_000);

const channelThat = (answer: (method: string, path: string) => Promise<CalledOver>) => {
  const posted: string[] = [];
  const ended: ActEnded[] = [];
  const channel = anActingChannel({
    call: (_at: StepAt, method: string, path: string, body?: string) => {
      posted.push(`${method} ${path}${body === undefined ? '' : ` ${body}`}`);
      return answer(method, path);
    },
    answer: endedInto(ended)
  });
  return { channel, posted, ended };
};
const actionOf = (steps: readonly ActionStep[]): ActionDefinition => ({
  headline: 'ask.act.headline',
  shown: async () => [],
  checks: [],
  check: async () => null,
  steps: () => steps
});
const stepThat = (run: (c: StepContext) => Promise<void>): ActionStep => ({ title: { key: 'ask.act.headline' }, run });
/** A transaction this wallet sends itself, through the runner's door, written into `into`. */
const sends = (c: StepContext, into: string[]) =>
  c.sendStraight(async (door) => {
    door.handedOver();
    into.push('sent');
  });
const ok = (body: unknown = {}): Promise<CalledOver> => Promise.resolve({ of: 'answered', status: 200, body });
const go = (channel: ReturnType<typeof anActingChannel>, steps: readonly ActionStep[]) =>
  runAction({
    definition: actionOf(steps),
    request,
    channel,
    held,
    stop: new AbortController().signal,
    now: () => Date.now()
  });

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a call goes to the page only where the action's entry names it", () => {
  it("hands a listed call over and gives the step the service's status and body as the page reports them", async () => {
    const { channel, posted, ended } = channelThat(async () => ({
      of: 'answered',
      status: 404,
      body: { error: 'none' }
    }));
    let seen: unknown = null;
    await go(channel, [
      stepThat(async (c) => {
        seen = await c.invitations.offer('inv_1');
      })
    ]);
    /* RED WHEN: a listed call is not handed to the page, or its answer does not reach the step as the page gave it. */
    expect(posted).toEqual(['GET /api/invites/inv_1/offer']);
    expect(seen).toEqual({ status: 404, body: { error: 'none' } });
    expect(ended[0]).toMatchObject({ ended: 'done' });
  });

  it('never posts a call its entry does not name, and stops the action there', async () => {
    const { channel, posted, ended } = channelThat(() => ok());
    const after: string[] = [];
    await go(channel, [
      stepThat(async (c) => {
        await c.invitations.acceptPayee('inv_1', {}).catch(() => undefined);
        await sends(c, after).catch(() => {
          after.push('send refused');
        });
      })
    ]);
    /* RED WHEN: the wallet asks the page for a call outside the action's route list. */
    expect(posted).toEqual([]);
    /* RED WHEN: a step that catches the refusal can carry on handing things over. */
    expect(after).toEqual(['send refused']);
    expect(ended[0]).toMatchObject({ ended: 'stopped', why: 'call-refused', step: 1 });
  });

  it('a call the page refuses stops the action, and so does one it does not answer in time', async () => {
    const refused = channelThat(async () => 'refused');
    await go(refused.channel, [
      stepThat(async (c) => {
        await c.invitations.offer('inv_1');
      })
    ]);
    /* RED WHEN: a page's refusal to make a call lets the action carry on as if it had been answered. */
    expect(refused.ended[0]).toMatchObject({ ended: 'stopped', why: 'call-refused' });
    const quiet = channelThat(() => new Promise<CalledOver>(() => undefined));
    const ran = go(quiet.channel, [
      stepThat(async (c) => {
        await c.invitations.acceptSigner('inv_1', JSON.parse('{"tx":"AAAA"}'));
      })
    ]);
    await vi.advanceTimersByTimeAsync(PAGE_PATIENCE_MS + 1);
    await ran;
    /* RED WHEN: a call left unanswered waits for ever, or counts as a transaction this wallet sent. */
    expect(quiet.ended[0]).toMatchObject({ ended: 'stopped', why: 'no-call-answer', unconfirmed: 0 });
  });

  it('a call the service gave no answer to does not stop the action: the step is told, and whether the call carried anything', async () => {
    const { channel, ended } = channelThat(async () => 'unreached');
    const told: unknown[] = [];
    await go(channel, [
      stepThat(async (c) => {
        await c.invitations.offer('inv_1').catch((e: { unreached?: unknown; nothingWasSent?: unknown }) => {
          told.push({ unreached: e.unreached, nothingWasSent: e.nothingWasSent });
        });
        await c.invitations
          .filedTo('inv_1', JSON.parse('{"tx":"AAAA"}'))
          .catch((e: { unreached?: unknown; nothingWasSent?: unknown }) => {
            told.push({ unreached: e.unreached, nothingWasSent: e.nothingWasSent });
          });
        await sends(c, []);
      })
    ]);
    /* RED WHEN: a read the service did not answer is said to have handed something over, or a transaction said to have handed nothing. */
    expect(told).toEqual([
      { unreached: true, nothingWasSent: true },
      { unreached: true, nothingWasSent: false }
    ]);
    /* RED WHEN: a service that gave no answer stops a step that went another way. */
    expect(ended[0]).toMatchObject({ ended: 'done' });
    const left = channelThat(async () => 'unreached');
    await go(left.channel, [
      stepThat(async (c) => {
        await c.invitations.offer('inv_1');
      })
    ]);
    /* RED WHEN: a step that could not go around the service stops as anything but a call with no answer. */
    expect(left.ended[0]).toMatchObject({ ended: 'stopped', why: 'no-call-answer' });
  });

  it('once anything was handed over, a read the service gave no answer to never says nothing was sent', async () => {
    let first = true;
    const { channel } = channelThat(async () => {
      if (first) {
        first = false;
        return { of: 'answered', status: 200, body: {} };
      }
      return 'unreached';
    });
    const told: unknown[] = [];
    await go(channel, [
      stepThat(async (c) => {
        await c.invitations.filedTo('inv_1', JSON.parse('{"tx":"AAAA"}'));
        await c.invitations.offer('inv_1').catch((e: { nothingWasSent?: unknown }) => {
          told.push(e.nothingWasSent);
        });
      })
    ]);
    /* RED WHEN: a read with no answer after a hand-over lets the step tell the person nothing was sent. */
    expect(told).toEqual([false]);
  });

  it("calls and sends go one at a time, each after the page's answer to the one before", async () => {
    const answers: (() => void)[] = [];
    const { channel, posted } = channelThat(
      () =>
        new Promise<CalledOver>((resolve) => {
          answers.push(() => resolve({ of: 'answered', status: 200, body: {} }));
        })
    );
    const ran = go(channel, [
      stepThat(async (c) => {
        void c.invitations.offer('inv_1');
        await sends(c, posted);
        await c.invitations.offer('inv_1');
      })
    ]);
    await vi.advanceTimersByTimeAsync(0);
    /* RED WHEN: a send overtakes a call still waiting for the page's answer. */
    expect(posted).toEqual(['GET /api/invites/inv_1/offer']);
    answers.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(posted).toEqual(['GET /api/invites/inv_1/offer', 'sent', 'GET /api/invites/inv_1/offer']);
    answers.shift()!();
    await ran;
  });
});

describe("the end tells the page only the outcome the action's entry lists", () => {
  it('carries a listed part and drops an outcome with a part the entry does not list', async () => {
    const one = channelThat(() => ok());
    await go(one.channel, [
      stepThat(async (c) => {
        c.tell({ vault: 'c'.repeat(64) });
      })
    ]);
    /* RED WHEN: what the action got to does not reach the page. */
    expect(one.ended[0]?.outcome).toEqual({ vault: 'c'.repeat(64) });
    const two = channelThat(() => ok());
    await go(two.channel, [
      stepThat(async (c) => {
        c.tell({ vault: 'c'.repeat(64), secret: 'ab'.repeat(32) });
      })
    ]);
    /* RED WHEN: an action's end can carry anything beyond the public parts its entry names. */
    expect(two.ended[0]?.outcome).toBeUndefined();
  });
});

describe('a running step says what it is doing', () => {
  const watched = async (steps: readonly ActionStep[]) => {
    const said: string[] = [];
    await runAction({
      definition: actionOf(steps),
      request,
      channel: channelThat(() => ok()).channel,
      held,
      stop: new AbortController().signal,
      now: () => Date.now(),
      watch: (at) => {
        const now = `${at.step} ${at.doing ?? '-'}`;
        if (said.at(-1) !== now) said.push(now);
      }
    });
    return said;
  };

  it('says each stage, that it awaits the network while a transaction is out, and nothing of it at the next step', async () => {
    const said = await watched([
      stepThat(async (c) => {
        c.doing?.('opening-pool');
        await sends(c, []);
        c.doing?.('setting-secret');
      }),
      stepThat(async () => undefined)
    ]);
    /* RED WHEN: a stage is not shown, a send that waits on the network looks like work, or a stage outlives its step. */
    expect(said).toEqual(['1 -', '1 opening-pool', '1 awaiting-network', '1 opening-pool', '1 setting-secret', '2 -']);
  });

  it('says nothing for a step that names no stage, though it sends', async () => {
    /* RED WHEN: a step whose words nobody agreed starts to say something beside its note. */
    expect(await watched([stepThat(async (c) => sends(c, []))])).toEqual(['1 -']);
  });

  it("has words for each stage of a vault's start, and drops them while other signers are waited for", () => {
    const said: (string | null)[] = [];
    const say = saidAsItGoes({ doing: (stage) => said.push(stage) });
    for (const stage of [
      'building the vault',
      'sending the vault',
      'filing the name',
      'adopting the vault',
      'opening the pool',
      'setting the secret',
      'waiting for approvals'
    ] as const)
      say(stage);
    /* RED WHEN: the person is told less, or something else, than where the vault's start is. */
    expect(said).toEqual([
      'building-vault',
      'awaiting-network',
      'adopting-vault',
      'opening-pool',
      'setting-secret',
      null
    ]);
  });
});
