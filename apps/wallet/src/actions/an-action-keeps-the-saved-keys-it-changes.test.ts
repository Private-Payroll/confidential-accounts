import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import type { ActEnded, KeptOver } from 'midnight-identity/profile/channel';
import type { ActRequest } from 'midnight-identity/profile/request';
import type { SealedKeyring } from 'midnight-identity/profile/unlock';
import { toHex, unseal } from 'vaults-core/core/crypto.js';
import { sealKeyring, withNewSeat } from 'vaults-web-shared/keyring-blob.js';
import { describe, expect, it, vi } from 'vitest';

import type { KeyringMark, KeyringMarks } from '../keyring/keyring-marks.js';
import { keyringSealKeyFor } from '../keyring/seal-key.js';
import { anActingChannel, endedInto } from './a-company-reach.test-support.js';
import type { ActionDefinition, ActionStep, Held } from './definition.js';
import { runAction } from './run.js';

/* An action keeps the saved keys it changes before it hands over what needs them, and stops where they are refused or not kept. */

const START = Date.now();
const secret = newSecret();
const identity = identityFromSecret(secret);
const held: Held = { identity, secret };
const REQUESTER = { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' };
const KEY = toHex(keyringSealKeyFor(identity, { requester: REQUESTER, person: 'usr_a' }));
const SEAT = {
  signerId: 'sig_1',
  signingSecret: '11'.repeat(32),
  wrappingSecret: '22'.repeat(32),
  blinding: '33'.repeat(32),
  scope: '44'.repeat(32)
};

const request = (count: number | null): ActRequest => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'act',
  requester: REQUESTER,
  purpose: 'A test.',
  nonce: 'n1',
  expiresAt: START + 20 * 60_000,
  hearsProgress: true,
  intent: { name: 'set-recovery-window', fields: {} },
  person: 'usr_a',
  keyring: { sealed: count === null ? null : sealKeyring({ accounts: {}, counter: count - 1 }, KEY).sealed, version: 5 }
});

const marks = (start?: number): KeyringMarks & { count(p: string): number | undefined } => {
  const seen = new Map<string, KeyringMark>(
    start === undefined ? [] : [['usr_a', { counter: start, digest: 'ab'.repeat(32) }]]
  );
  return {
    count: (p) => seen.get(p)?.counter,
    markOf: (p) => seen.get(p) ?? null,
    raise: (p, m) => {
      if ((seen.get(p)?.counter ?? -1) < m.counter) seen.set(p, m);
    }
  };
};

/** A page that keeps or refuses saved keys and relays every transaction, recording the order it was handed them. */
const aPage = (keeps: (n: number) => KeptOver) => {
  const order: string[] = [];
  const kept: { sealed: SealedKeyring; ifVersion: number }[] = [];
  const ended: ActEnded[] = [];
  let k = 0;
  const channel = anActingChannel({
    call: async () => {
      throw new Error("this test's page is never asked for a call");
    },
    keep: async (_at, sealed, ifVersion): Promise<KeptOver> => {
      order.push('keep');
      kept.push({ sealed, ifVersion });
      return keeps((k += 1));
    },
    answer: endedInto(ended)
  });
  return { channel, order, kept, ended };
};

const actionOf = (steps: readonly ActionStep[]): ActionDefinition => ({
  headline: 'ask.act.headline',
  shown: async () => [],
  checks: [],
  check: async () => null,
  steps: () => steps
});
/** A transaction this wallet sends itself, written into `order`. */
const sends = (c: Parameters<ActionStep['run']>[0], order: string[]) =>
  c.sendStraight(async (door) => {
    door.handedOver();
    order.push('sent');
  });
const seatThenSend = (order: string[]): ActionStep => ({
  title: { key: 'x' },
  run: async (c) => {
    c.keyring!.open();
    await c.keyring!.keep((k) => withNewSeat(k, 'acc_A', SEAT));
    await sends(c, order);
  }
});

describe('an action keeps the saved keys it changes', () => {
  it('keeps them before the transaction that needs them, one write on, over the version handed in, and counts them once kept', async () => {
    const page = aPage(() => ({ of: 'kept', version: 6 }));
    const m = marks();
    const end = await runAction({
      definition: actionOf([seatThenSend(page.order)]),
      request: request(2),
      channel: page.channel,
      held,
      stop: new AbortController().signal,
      marks: m
    });
    expect(end.ended).toMatchObject({ ended: 'done' });
    /* RED WHEN: a transaction that needs the changed saved keys is sent before they are kept. */
    expect(page.order).toEqual(['keep', 'sent']);
    expect(page.kept[0]!.ifVersion).toBe(5);
    const inside = JSON.parse(unseal(page.kept[0]!.sealed, KEY));
    expect(inside.counter).toBe(3);
    expect(inside.accounts.acc_A.signingSecret).toBe(SEAT.signingSecret);
    /* RED WHEN: the wallet does not count kept saved keys as the newest, so an older copy still opens. */
    expect(m.count('usr_a')).toBe(3);
    /* RED WHEN: the end answer does not say what the saved keys now hold, so the page cannot list the seat without opening them;
     * or it says it with a seat's secret in it. */
    expect(Object.keys(page.ended[0]!.keys!.seats)).toEqual(['acc_A']);
    expect(page.ended[0]!.keys!.viewing).toEqual({});
    for (const s of [SEAT.signingSecret, SEAT.wrappingSecret, SEAT.blinding, KEY])
      expect(JSON.stringify(page.ended[0])).not.toContain(s);
  });

  it('stops at the step when the page says the saved keys were not kept, and hands over nothing after', async () => {
    const page = aPage(() => 'refused');
    const m = marks();
    const end = await runAction({
      definition: actionOf([seatThenSend(page.order)]),
      request: request(2),
      channel: page.channel,
      held,
      stop: new AbortController().signal,
      marks: m
    });
    /* RED WHEN: a transaction that needs saved keys the service did not keep is still sent. */
    expect(end.ended).toMatchObject({ ended: 'stopped', why: 'keep-refused', step: 1, unconfirmed: 0 });
    expect(page.order).toEqual(['keep']);
    /* RED WHEN: saved keys the page did not keep are counted as the newest, so the copy the service still holds is refused. */
    expect(m.count('usr_a')).toBe(2);
  });

  it.each([
    ['refuses to keep them', 'refused', false],
    ['does not say whether it kept them', 'unanswered', false],
    ['was never handed them', 'gone', true]
  ] as const)(
    'where the page %s, its end names saved keys only if what the page holds is known',
    async (_, outcome, named) => {
      const page = aPage(() => outcome);
      await runAction({
        definition: actionOf([seatThenSend(page.order)]),
        request: request(2),
        channel: page.channel,
        held,
        stop: new AbortController().signal,
        marks: marks()
      });
      /* RED WHEN: a page that may hold a newer copy is told what the older one held, and lists seats from it. */
      expect(page.ended).toHaveLength(1);
      expect(page.ended[0]?.keys !== undefined).toBe(named);
    }
  );

  it('stops when the page does not say whether they were kept', async () => {
    const page = aPage(() => 'unanswered');
    const end = await runAction({
      definition: actionOf([seatThenSend(page.order)]),
      request: request(2),
      channel: page.channel,
      held,
      stop: new AbortController().signal,
      marks: marks()
    });
    /* RED WHEN: saved keys handed over and never answered are taken as kept. */
    expect(end.ended).toMatchObject({ ended: 'stopped', why: 'no-keep-answer' });
  });

  it('stops before building anything on an older copy of the saved keys', async () => {
    const page = aPage(() => ({ of: 'kept', version: 6 }));
    const end = await runAction({
      definition: actionOf([seatThenSend(page.order)]),
      request: request(2),
      channel: page.channel,
      held,
      stop: new AbortController().signal,
      marks: marks(4)
    });
    /* RED WHEN: an older copy handed in by the page is opened, changed and handed back as the newest. */
    expect(end.ended).toMatchObject({ ended: 'stopped', why: 'older-keys', step: 1 });
    expect(page.order).toEqual([]);
  });

  it('runs an action that writes nothing to the saved keys on an older copy, and tells the page they are read only', async () => {
    const page = aPage(() => ({ of: 'kept', version: 6 }));
    const end = await runAction({
      definition: actionOf([
        {
          title: { key: 'x' },
          run: async (c) => {
            c.keyring!.open();
            await sends(c, page.order);
          }
        }
      ]),
      request: request(2),
      channel: page.channel,
      held,
      stop: new AbortController().signal,
      marks: marks(4)
    });
    /* RED WHEN: an older copy stops an action that saves nothing, or its end does not say the keys are read only. */
    expect(end.ended).toMatchObject({ ended: 'done' });
    expect(page.order).toEqual(['sent']);
    expect(page.ended.at(-1)?.keys?.readOnly).toBe(true);
  });

  /** Marks whose saving fails from the `nth` on, as on a full disk. */
  const failingFrom = (nth: number): KeyringMarks => {
    let asked = 0;
    return {
      markOf: () => null,
      raise: () => ((asked += 1) >= nth ? Promise.reject(new Error('the disk is full')) : Promise.resolve())
    };
  };

  it.each([
    ['a step that keeps them', (order: string[]) => seatThenSend(order)],
    [
      'a step that only sends',
      (order: string[]): ActionStep => ({
        title: { key: 'x' },
        run: async (c) => {
          c.keyring!.open();
          await sends(c, order);
        }
      })
    ]
  ])('stops %s before anything is sent, where the copy it opened could not be noted', async (_, stepOf) => {
    const page = aPage(() => ({ of: 'kept', version: 6 }));
    const end = await runAction({
      definition: actionOf([stepOf(page.order)]),
      request: request(2),
      channel: page.channel,
      held,
      stop: new AbortController().signal,
      marks: failingFrom(1)
    });
    /* RED WHEN: something is sent though this device could take an older copy for the newest one after it. */
    expect(end.ended).toMatchObject({ ended: 'stopped', refused: 'act.saved-keys.why.not-noted' });
    expect(page.order).toEqual([]);
  });

  it('goes on with a seat that the service keeps, though the note of the new copy fails', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page = aPage(() => ({ of: 'kept', version: 6 }));
    const end = await runAction({
      definition: actionOf([seatThenSend(page.order)]),
      request: request(2),
      channel: page.channel,
      held,
      stop: new AbortController().signal,
      marks: failingFrom(2)
    });
    /* RED WHEN: a seat that the service keeps already is told as failed, and made a second time. */
    expect(end.ended).toMatchObject({ ended: 'done' });
    expect(page.order).toEqual(['keep', 'sent']);
    expect(said).toHaveBeenCalled();
    said.mockRestore();
  });

  it.each([
    ['until it is noted', true],
    ['and no longer than a few seconds where the note does not come', false]
  ])('tells the page that it is over only after the note of the copy it kept, %s', async (_, comes) => {
    let raised = 0;
    let note = (): void => undefined;
    const slow: KeyringMarks = {
      markOf: () => null,
      raise: () =>
        (raised += 1) === 1
          ? Promise.resolve()
          : new Promise((resolve) => {
              note = resolve;
            })
    };
    const page = aPage(() => ({ of: 'kept', version: 6 }));
    const running = runAction({
      definition: actionOf([seatThenSend(page.order)]),
      request: request(2),
      channel: page.channel,
      held,
      stop: new AbortController().signal,
      marks: slow
    });
    await vi.waitFor(() => expect(page.order).toEqual(['keep', 'sent']));
    await new Promise((resolve) => setTimeout(resolve, 30));
    /* RED WHEN: the page closes the window at the end, and this device still counts the copy before it as the newest. */
    expect(page.ended).toEqual([]);
    if (comes) note();
    expect((await running).ended).toMatchObject({ ended: 'done' });
    expect(page.ended).toHaveLength(1);
  });

  it('a step of an ask that carried no saved keys has none to open', async () => {
    let seen: unknown = 'not run';
    const { person: _p, keyring: _k, ...bare } = request(2);
    const page = aPage(() => 'refused');
    await runAction({
      definition: actionOf([
        {
          title: { key: 'x' },
          run: async (c) => {
            seen = c.keyring;
          }
        }
      ]),
      request: bare as ActRequest,
      channel: page.channel,
      held,
      stop: new AbortController().signal,
      marks: marks()
    });
    /* RED WHEN: a step can reach saved keys the page never handed in. */
    expect(seen).toBeNull();
  });
});
