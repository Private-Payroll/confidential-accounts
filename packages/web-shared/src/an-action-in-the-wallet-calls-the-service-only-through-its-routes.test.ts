import type * as ActChannelModule from 'midnight-identity/profile/act-channel';
import { describe, expect, it, vi } from 'vitest';

vi.mock('midnight-identity/profile/act-channel', async (importOriginal) => {
  const actual = await importOriginal<typeof ActChannelModule>();
  const shape = {
    fields: { company: 'record' },
    calls: [
      { method: 'GET', path: '/api/accounts/:company' },
      { method: 'POST', path: '/api/accounts/:company/vaults' },
      { method: 'POST', path: '/api/accounts/:company/proposals' }
    ]
  };
  return { ...actual, intentShapeOf: (name: string) => (name === 'name-a-vault' ? shape : actual.intentShapeOf(name)) };
});

import { ACT_CALL_SCHEMA, ACT_CALLED_SCHEMA, ACT_ENDED_SCHEMA, READY_PING } from 'midnight-identity/profile/channel';

import { ServiceNotReached } from './hand-over.js';
import { actInTheWallet } from './wallet-act.js';
import type { Openable, WalletWindow } from './wallet-sign-in.js';

/** The page calls the service for an action only by the routes its list names, answers with the service's status and body,
 * and takes a call that sends as handed over only when the service took it. */

const WALLET = 'https://wallet.example';
const NONCE = 'act-1';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

class APage implements Openable {
  private handler: ((e: MessageEvent) => void) | null = null;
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
  setTimeout(): number {
    return 0;
  }
  clearTimeout(): void {
    /* the test moves no clock */
  }
  now(): number {
    return 1_755_000_000_000;
  }
  say(data: unknown): void {
    const event = new MessageEvent('message', { origin: WALLET, data });
    Object.defineProperty(event, 'source', { value: this.wallet });
    this.handler?.(event);
  }
  sent(schema: string): Record<string, unknown>[] {
    return this.posted.filter(isRecord).filter((m) => m['schema'] === schema);
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};
const callOf = (n: number, method: string, path: string, body?: string) => ({
  schema: ACT_CALL_SCHEMA,
  nonce: NONCE,
  n,
  step: 1,
  steps: 1,
  method,
  path,
  ...(body === undefined ? {} : { body })
});

const start = (
  page: APage,
  call?: (r: { method: string; path: string; body?: string }) => Promise<{ status: number; body: unknown }>
) => {
  const made: string[] = [];
  const run = actInTheWallet(page, WALLET, {
    intent: { name: 'name-a-vault', company: 'acc_1' },
    nonce: NONCE,
    now: () => page.now(),
    ...(call === undefined
      ? {}
      : {
          call: async (r) => {
            made.push(`${r.method} ${r.path}${r.body === undefined ? '' : ` ${r.body}`}`);
            return call(r);
          }
        })
  });
  page.say({ schema: READY_PING });
  return { run, made };
};

describe('the page makes a call for an action only where its route list names one', () => {
  it("makes a listed call and answers with the service's status and body", async () => {
    const page = new APage();
    const { made } = start(page, async () => ({ status: 409, body: { error: 'taken' } }));
    page.say(callOf(1, 'POST', '/api/accounts/acc_1/vaults', '{"tx":"AAAA"}'));
    await settle();
    /* RED WHEN: a listed call is not made, or made without the body it carries. */
    expect(made).toEqual(['POST /api/accounts/acc_1/vaults {"tx":"AAAA"}']);
    /* RED WHEN: the service's answer does not reach the wallet as given. */
    expect(page.sent(ACT_CALLED_SCHEMA)).toEqual([
      { schema: ACT_CALLED_SCHEMA, nonce: NONCE, n: 1, outcome: 'answered', status: 409, body: { error: 'taken' } }
    ]);
  });

  it('refuses a call its route list does not name, one out of turn, and every call when it was given no way to make one', async () => {
    const page = new APage();
    const { made } = start(page, async () => ({ status: 200, body: {} }));
    page.say(callOf(1, 'GET', '/api/me/keys'));
    page.say(callOf(3, 'GET', '/api/accounts/acc_1'));
    page.say(callOf(2, 'PUT', '/api/accounts/acc_1'));
    await settle();
    /* RED WHEN: a wallet can have the page reach a route the action does not name, or skip a number. */
    expect(made).toEqual([]);
    expect(page.sent(ACT_CALLED_SCHEMA).map((m) => [m['n'], m['outcome']])).toEqual([
      [1, 'refused'],
      [3, 'refused'],
      [2, 'refused']
    ]);
    const bare = new APage();
    start(bare);
    bare.say(callOf(1, 'GET', '/api/accounts/acc_1'));
    await settle();
    /* RED WHEN: a page that offers no way to call is taken to have made one. */
    expect(bare.sent(ACT_CALLED_SCHEMA).map((m) => m['outcome'])).toEqual(['refused']);
  });

  it('a call that throws is refused, and what was sent is only what the wallet says it sent', async () => {
    const page = new APage();
    let next: 'throw' | number = 'throw';
    const { run } = start(page, async () => {
      if (next === 'throw') throw new Error('down');
      return { status: next, body: {} };
    });
    page.say(callOf(1, 'POST', '/api/accounts/acc_1/vaults', '{"tx":"AAAA"}'));
    await settle();
    next = 500;
    page.say(callOf(2, 'POST', '/api/accounts/acc_1/vaults', '{"tx":"AAAA"}'));
    await settle();
    next = 201;
    page.say(callOf(3, 'POST', '/api/accounts/acc_1/vaults', '{"tx":"AAAA"}'));
    page.say(callOf(4, 'GET', '/api/accounts/acc_1'));
    await settle();
    /* RED WHEN: a call that failed on the page is answered as if the service had said something. */
    expect(page.sent(ACT_CALLED_SCHEMA)[0]).toMatchObject({ n: 1, outcome: 'refused' });
    page.say({
      schema: ACT_ENDED_SCHEMA,
      nonce: NONCE,
      intent: 'name-a-vault',
      ended: 'stopped',
      why: 'step-failed',
      step: 1,
      steps: 1,
      unconfirmed: 2
    });
    /* RED WHEN: the page adds a call it made to what the wallet says it sent. */
    expect(await run).toMatchObject({ of: 'stopped', unconfirmed: 2 });
  });

  it('a call the service gave no answer to is told to the wallet as that, never as a refusal', async () => {
    const page = new APage();
    const { run } = start(page, async () => {
      throw new ServiceNotReached("the company's service could not be reached", false);
    });
    page.say(callOf(1, 'POST', '/api/accounts/acc_1/vaults', '{"tx":"AAAA"}'));
    await settle();
    /* RED WHEN: a service that gave no answer is told to the wallet as the page refusing the call. */
    expect(page.sent(ACT_CALLED_SCHEMA)[0]).toMatchObject({ n: 1, outcome: 'unreached' });
    page.say({
      schema: ACT_ENDED_SCHEMA,
      nonce: NONCE,
      intent: 'name-a-vault',
      ended: 'done',
      step: 1,
      steps: 1,
      unconfirmed: 0
    });
    expect(await run).toMatchObject({ of: 'done' });
  });
});
