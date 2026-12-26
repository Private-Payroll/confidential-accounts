import { ACT_ENDED_SCHEMA, PROGRESS_SCHEMA, READY_PING } from 'midnight-identity/profile/channel';
import { describe, expect, it } from 'vitest';

import { actInTheWallet } from './wallet-act.js';
import type { Openable, WalletWindow } from './wallet-sign-in.js';
import { ANSWER_TIMEOUT_MS } from './wallet-sign-in.js';

/* The page's half of an action the wallet runs whole; the wallet's side is spoken by the test, message by message, on a clock it moves. */

const WALLET = 'https://wallet.example';
const START = 1_755_000_000_000;
const NONCE = 'act-1';

class APage implements Openable {
  clock = START;
  private handler: ((e: MessageEvent) => void) | null = null;
  private timers = new Map<number, { run: () => void; at: number }>();
  private next = 1;
  readonly posted: unknown[] = [];
  readonly wallet: WalletWindow = {
    postMessage: (m: unknown) => {
      this.posted.push(m);
    },
    close: () => undefined,
    focus: () => undefined,
    closed: false
  };

  open(): WalletWindow {
    return this.wallet;
  }
  addEventListener(_t: 'message', h: (e: MessageEvent) => void): void {
    this.handler = h;
  }
  removeEventListener(): void {
    this.handler = null;
  }
  setTimeout(run: () => void, ms: number): number {
    const id = this.next++;
    this.timers.set(id, { run, at: this.clock + ms });
    return id;
  }
  clearTimeout(id: number): void {
    this.timers.delete(id);
  }
  now(): number {
    return this.clock;
  }
  get armedFor(): number[] {
    return [...this.timers.values()].map((t) => t.at - this.clock);
  }
  pass(ms: number): void {
    this.clock += ms;
    for (const [id, t] of [...this.timers])
      if (t.at <= this.clock) {
        this.timers.delete(id);
        t.run();
      }
  }
  say(data: unknown): void {
    const event = new MessageEvent('message', { origin: WALLET, data });
    Object.defineProperty(event, 'source', { value: this.wallet });
    this.handler?.(event);
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};
const outcome = <T>(p: Promise<T>) => {
  const seen: { value?: T; error?: unknown; done: boolean } = { done: false };
  p.then(
    (value) => {
      seen.value = value;
      seen.done = true;
    },
    (error: unknown) => {
      seen.error = error;
      seen.done = true;
    }
  );
  return seen;
};
const endOf = (over: Record<string, unknown>) => ({
  schema: ACT_ENDED_SCHEMA,
  nonce: NONCE,
  intent: 'move-between-vaults',
  unconfirmed: 0,
  ...over
});

const start = (page: APage, minutes = 25) =>
  outcome(
    actInTheWallet(page, WALLET, {
      intent: { name: 'move-between-vaults', vault: 'c'.repeat(64) },
      minutes,
      nonce: NONCE,
      now: () => page.clock
    })
  );

describe('the page asks the wallet to run an action, and is told how it ended', () => {
  it('the ask names the action alone, a step said is not the answer, and the action ends done', async () => {
    const page = new APage();
    const run = start(page);
    page.say({ schema: READY_PING });
    /* RED WHEN: the ask is not an action, says nothing of progress, or carries anything but the action and its fields. */
    expect(page.posted[0]).toMatchObject({
      kind: 'act',
      nonce: NONCE,
      progress: PROGRESS_SCHEMA,
      intent: { name: 'move-between-vaults' },
      expiresAt: START + 25 * 60_000
    });
    page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step: 1, steps: 3 });
    await settle();
    /* RED WHEN: a step the wallet says it is on is taken as the answer. */
    expect(run.done).toBe(false);
    page.say(endOf({ ended: 'done', step: 3, steps: 3 }));
    await settle();
    expect(run.value).toEqual({ of: 'done', steps: 3 });
  });

  it('a call the wallet sent to the chain is held as perhaps sent when the action stops', async () => {
    const page = new APage();
    const run = start(page);
    page.say({ schema: READY_PING });
    page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step: 1, steps: 2 });
    page.say(
      endOf({
        ended: 'stopped',
        step: 1,
        steps: 2,
        unconfirmed: 1,
        why: 'check-failed',
        refused: 'act.remove-signer.why.may-be-sent'
      })
    );
    await settle();
    /* RED WHEN: a stop after the wallet sent a call is held as nothing sent, so the page offers the same payment again. */
    expect(run.value).toMatchObject({ of: 'stopped', unconfirmed: 1, why: 'check-failed' });
  });

  it('a page never takes a transaction from the wallet to send: a message that hands it one is not answered', async () => {
    const page = new APage();
    const run = start(page);
    page.say({ schema: READY_PING });
    const before = page.posted.length;
    page.say({
      schema: 'midnight-identity/act-relay/v1',
      nonce: NONCE,
      n: 1,
      step: 1,
      steps: 1,
      transaction: 'dHgx'
    });
    await settle();
    /* RED WHEN: the page sends a transaction for the wallet, or tells it that it did. */
    expect(page.posted.length).toBe(before);
    /* RED WHEN: a message the page cannot read is taken as the action ending done. */
    expect(run.value).toBeUndefined();
  });

  it('a long action keeps the page waiting while its steps are said, and only its own deadline ends the wait', async () => {
    const page = new APage();
    const run = start(page, 20);
    page.say({ schema: READY_PING });
    for (let minute = 0; minute < 16; minute += 4) {
      page.pass(4 * 60_000);
      page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step: 1, steps: 3 });
      /* RED WHEN: the step messages that are an action's heartbeat do not restart the page's wait. */
      expect(page.armedFor[0], `minute ${minute + 4}`).toBe(
        Math.min(ANSWER_TIMEOUT_MS, START + 20 * 60_000 - page.clock)
      );
    }
    await settle();
    /* RED WHEN: a page gives up on a wallet that has kept saying its step for longer than one wait. */
    expect(run.done).toBe(false);
    /* RED WHEN: the step messages keep the page waiting past the deadline it wrote into the ask. */
    expect(page.armedFor).toEqual([4 * 60_000]);
    page.pass(4 * 60_000);
    await settle();
    /* RED WHEN: an action cut off by its deadline is reported as never having started, losing the step it was on. */
    expect(run.value).toEqual({ of: 'stopped', step: 1, steps: 3, unconfirmed: 1, why: 'out-of-time' });
  });
});
