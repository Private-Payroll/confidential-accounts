import { describe, expect, it, vi } from 'vitest';

vi.mock('./act-intents.js', () => ({
  ACT_INTENTS: Object.freeze({ 'move-between-vaults': { fields: { vault: 'vault' } } })
}));

import type { ActingChannel, ChannelWindow } from './channel.js';
import { ACT_CALL_SCHEMA, ACT_CALLED_SCHEMA, listen, PROGRESS_SCHEMA } from './channel.js';

/* What a page says of a call is heard only from the page that asked: another page, another ask or a call never asked for is
 * not that answer. */

const ENDED = {
  schema: 'midnight-identity/act-ended/v1',
  nonce: 'n1',
  intent: 'an-action',
  ended: 'done',
  step: 1,
  steps: 1,
  unconfirmed: 0
} as const;
const NOW = 1_755_000_000_000;
const PAGE = 'https://app.payroll.example';
vi.stubEnv('VITE_APP_ORIGIN', PAGE);

const opened = () => {
  const posted: unknown[] = [];
  const opener = {
    postMessage: (m: unknown) => {
      posted.push(m);
    }
  };
  let handler: ((e: MessageEvent) => void) | null = null;
  const view: ChannelWindow = {
    opener,
    parent: null,
    addEventListener: (_t: string, h: (e: MessageEvent) => void) => {
      handler = h;
    },
    removeEventListener: () => {
      handler = null;
    }
  };
  const from = (data: unknown, source: unknown = opener, origin = PAGE): void => {
    const event = new MessageEvent('message', { data, origin });
    Object.defineProperty(event, 'source', { value: source });
    handler?.(event);
  };
  const channel = listen(
    view,
    () => NOW,
    () => undefined,
    PAGE
  ) as ActingChannel;
  return { posted, from, channel, opener };
};
const ask = (kind = 'act'): Record<string, unknown> => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind,
  requester: { name: 'Payroll', rdns: 'example.payroll' },
  purpose: 'To move money.',
  nonce: 'n1',
  expiresAt: NOW + 600_000,
  ...(kind === 'act' ? { intent: { name: 'move-between-vaults', vault: 'c'.repeat(64) } } : {})
});
const called = (n: number, outcome = 'answered', nonce = 'n1') => ({
  schema: ACT_CALLED_SCHEMA,
  nonce,
  n,
  outcome,
  ...(outcome === 'answered' ? { status: 200, body: {} } : {})
});
const PATH = '/api/accounts/acc_1';
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe('what a page says of a call is heard only from the page that asked', () => {
  it('a call asked for is answered by its number, from the asking window only', async () => {
    const { posted, from, channel } = opened();
    from(ask());
    let heard: unknown = null;
    void channel.call({ step: 1, steps: 2 }, 'GET', PATH).then((r) => {
      heard = r;
    });
    expect(posted.at(-1)).toEqual({
      schema: ACT_CALL_SCHEMA,
      nonce: 'n1',
      n: 1,
      step: 1,
      steps: 2,
      method: 'GET',
      path: PATH
    });
    /* RED WHEN: another window, another origin, another ask or another number can answer the call. */
    from(called(1), { postMessage: () => undefined });
    from(called(1), undefined, 'https://evil.example');
    from(called(1, 'answered', 'another-ask'));
    from(called(2));
    await settle();
    expect(heard).toBeNull();
    from(called(1, 'refused'));
    await settle();
    expect(heard).toBe('refused');
  });

  it('once the action has ended nothing more is handed over, and a wait still open hears it went unanswered', async () => {
    const { posted, from, channel } = opened();
    from(ask());
    const waiting = channel.call({ step: 1, steps: 1 }, 'GET', PATH);
    channel.answer(ENDED);
    /* RED WHEN: a call still waiting for the page's word is left waiting for ever once the action has ended, or is said
     * never to have been asked for although the page holds it. */
    expect(await waiting).toBe('unanswered');
    const count = posted.length;
    /* RED WHEN: a call or a step can still be sent after the action's one terminal answer. */
    expect(await channel.call({ step: 1, steps: 1 }, 'GET', PATH)).toBe('gone');
    expect(channel.step({ step: 1, steps: 1 })).toBe(false);
    expect(posted.length).toBe(count);
  });

  it('only an action asks for a call or says its step', async () => {
    const { posted, from, channel } = opened();
    from({ ...ask('sign-in'), progress: PROGRESS_SCHEMA });
    /* RED WHEN: an ask that is not an action can be made to post a call or a step to the page. */
    expect(await channel.call({ step: 1, steps: 1 }, 'GET', PATH)).toBe('gone');
    expect(channel.step({ step: 1, steps: 1 })).toBe(false);
    expect(posted).toEqual([{ schema: 'midnight-identity/wallet-ready/v1' }]);
  });
});
