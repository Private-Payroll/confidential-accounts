import type { ActEnded, ActingChannel } from 'midnight-identity/profile/channel';
import type { ActRequest } from 'midnight-identity/profile/request';
import { madeAgainHere, paymentsProving } from 'vaults-web-shared/payment-proved-where-chosen.js';
import { ProofServerFailed } from 'vaults-web-shared/proof-server-failed.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { describe, expect, it } from 'vitest';

import { DEADLINE_MARGIN_MS, type RunEnded } from './action-run-shapes.js';
import { type Held, type StepContext, StepRefused } from './definition.js';
import { runAction } from './run.js';

/* A payment a proving service was given may still be sent by that service. Until it is seen landed, no ending of the action
 * says to the person or to the page that nothing is outstanding. */

const ranWith = async (
  step: (c: StepContext, stop: () => void) => Promise<void>,
  lastsMs = 20 * 60_000
): Promise<{ readonly page: ActEnded; readonly here: RunEnded }> => {
  const page: ActEnded[] = [];
  const stop = new AbortController();
  const request: ActRequest = {
    schema: 'midnight-identity/disclosure-request/v1',
    kind: 'act',
    requester: { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' },
    purpose: 'A test.',
    nonce: 'n1',
    expiresAt: Date.now() + DEADLINE_MARGIN_MS + lastsMs,
    hearsProgress: true,
    intent: { name: 'one-off-payment', fields: {} }
  };
  const here = await runAction({
    definition: {
      headline: 'ask.act.headline',
      shown: async () => [],
      checks: [],
      check: async () => null,
      steps: () => [{ title: { key: 'x' }, run: (c) => step(c, () => stop.abort()) }]
    },
    request,
    channel: standIn<ActingChannel>({
      step: () => true,
      answer: (a: ActEnded) => {
        page.push(a);
        return true;
      }
    }),
    held: standIn<Held>({ secret: new Uint8Array(32) }),
    stop: stop.signal
  });
  return { page: page[0]!, here };
};
/* The step's own wait on the server, which ends when the action is cut short. */
const cutShort = (c: StepContext): Promise<never> =>
  new Promise((_, no) => c.signal.addEventListener('abort', () => no(new Error('cut short')), { once: true }));

/** Every ending of an action that is not done, reached with the step's own payment as it stands. */
const ENDINGS = {
  Stop: {
    why: 'stopped',
    lastsMs: undefined,
    end: (c: StepContext, stop: () => void) => {
      setTimeout(stop, 0);
      return cutShort(c);
    }
  },
  'out of time': { why: 'out-of-time', lastsMs: 300, end: cutShort },
  'a send that says nothing was sent': {
    why: 'check-failed',
    lastsMs: undefined,
    end: async () => {
      throw new StepRefused({ key: 'ask.act.unread' });
    }
  },
  "this device's own error": {
    why: 'step-failed',
    lastsMs: undefined,
    end: async () => {
      throw new Error('this device could not prove it');
    }
  }
} as const;

describe('a payment a proving service was given is told at every ending but done', () => {
  for (const [name, { why, lastsMs, end }] of Object.entries(ENDINGS)) {
    it(`${name}: the page is told of one payment outstanding, and the window that a service holds it`, async () => {
      const { page, here } = await ranWith(async (c, stop) => {
        c.heldByAService!(1);
        await end(c, stop);
      }, lastsMs);
      expect(page).toMatchObject({ ended: 'stopped', why });
      /* RED WHEN: this ending tells the page that nothing of the action may still land. */
      expect(page.unconfirmed).toBe(1);
      /* RED WHEN: this ending leaves the window without the mark its warning is shown on. */
      expect(here.heldByAService).toBe(1);
    });

    it(`${name}: once that payment was seen landed, nothing is told as outstanding`, async () => {
      const { page, here } = await ranWith(async (c, stop) => {
        c.heldByAService!(1);
        c.heldByAService!(null);
        await end(c, stop);
      }, lastsMs);
      /* RED WHEN: a payment already seen on the chain is still told as one that may be sent. */
      expect([page.unconfirmed, here.heldByAService]).toEqual([0, undefined]);
    });
  }

  it('a step reads how long the action has left, so it starts nothing it cannot finish', async () => {
    const left: (number | undefined)[] = [];
    await ranWith(async (c) => void left.push(c.timeLeft?.()), 60_000);
    /* RED WHEN: a step cannot tell the time it has, and a vault's secret is set with none left to write its copies. */
    expect(left[0]).toBeGreaterThan(0);
    expect(left[0]).toBeLessThanOrEqual(60_000);
  });

  it('a payment this wallet sent too is counted once, and one only the service could send beside it', async () => {
    const stoppedWith = (notSentHere: number, sent: boolean) =>
      ranWith(async (c) => {
        c.heldByAService!(notSentHere);
        if (sent) c.sentByTheWallet();
        throw new Error('not seen to land');
      });
    const told = async (notSentHere: number, sent: boolean) => {
      const { page, here } = await stoppedWith(notSentHere, sent);
      return [page.unconfirmed, here.heldByAService];
    };
    /* RED WHEN: a payment a service proved and this wallet sent is counted as two that may still land. */
    expect(await told(0, true)).toEqual([1, 0]);
    /* RED WHEN: the transaction this wallet sent hides the one only the service may send, or the other way round. */
    expect(await told(1, true)).toEqual([2, 1]);
    /* RED WHEN: a payment about to be sent when the action ended is told as nothing outstanding. */
    expect(await told(0, false)).toEqual([1, 1]);
  });

  it('a transaction the network can never take is not counted, and one a service could still send is', async () => {
    const refusedForGood = (heldNotSent: number | null) =>
      ranWith(async (c) => {
        c.heldByAService!(heldNotSent);
        await c.sendStraight(async (door) => {
          await door.ready();
          door.handedOver();
          door.refusedForGood?.();
        });
        throw new StepRefused({ key: 'ask.act.unread' });
      });
    const [alone, beside] = [await refusedForGood(null), await refusedForGood(1)];
    /* RED WHEN: the page or the window says that a transaction with a bad proof may still reach the network. */
    expect([alone.page.unconfirmed, alone.here.heldByAService, alone.here.notTaken]).toEqual([0, undefined, true]);
    /* RED WHEN: the warning of the copy a service may send with a good proof goes with it. */
    expect([beside.page.unconfirmed, beside.here.heldByAService, beside.here.notTaken]).toEqual([1, 1, true]);
  });

  it('another person paid after it does not clear it: the server may still send the first', async () => {
    const { page, here } = await ranWith(async (c, stop) => {
      const proving = paymentsProving({
        onThisDevice: false,
        chosen: async () => ({ prover: 'own', at: 'https://prover.acme.example' }),
        network: 'preprod',
        answers: async () => null,
        ask: async () => true,
        heldByAService: (notSentHere) => c.heldByAService!(notSentHere),
        signal: c.signal
      });
      const paid = (leaf: string, onThisDevice: () => Promise<string>) =>
        madeAgainHere(proving, leaf, () =>
          proving.proved({
            leaf,
            build: (prover) =>
              prover === undefined ? onThisDevice() : Promise.reject(new ProofServerFailed('no-proof'))
          })
        );
      await paid('a1'.repeat(32), () => Promise.reject(new Error('her coin was spent by another step'))).catch(
        () => undefined
      );
      await paid('b2'.repeat(32), async () => 'built');
      setTimeout(stop, 0);
      await cutShort(c);
    });
    /* RED WHEN: Ben's payment landing says that the server holds nothing, though it was given Ana's. */
    expect([page.why, page.unconfirmed, here.heldByAService]).toEqual(['stopped', 1, 1]);
  });

  it('an action that is done tells of nothing outstanding', async () => {
    const { page, here } = await ranWith(async (c) => c.heldByAService!(1));
    /* RED WHEN: an action that ran to its end warns of a payment that may still be sent. */
    expect([page.ended, page.unconfirmed, here.heldByAService]).toEqual(['done', 0, undefined]);
  });
});
