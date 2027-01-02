/** A finished call handed over: its record kept first, sent the one way the hand-over names, and refused where it names none. */
import { describe, expect, it } from 'vitest';

import { nothingWasSentBy } from './governed-call-on-device.js';
import {
  handedOver,
  type HandOver,
  MayStillLand,
  NotHandedOver,
  ONLY_BY_ITS_IDENTIFIERS,
  RECORDED_ALREADY,
  THE_CHAIN_IS_THE_RECORD
} from './hand-over.js';

const CALL = { kind: 'account-call', contract: 'ac'.repeat(32), circuit: 'approve' } as const;

/** What happened, in order, when a call was handed over `over`, and what was thrown. */
const handing = async (over: Omit<HandOver, 'toChain'>, sends?: () => Promise<void>, files?: () => Promise<void>) => {
  const did: string[] = [];
  const thrown: unknown = await handedOver(
    {
      ...over,
      ...(sends === undefined
        ? {}
        : {
            toChain: async (tx, call) => {
              did.push(`sent ${tx} as ${call.circuit}`);
              await sends();
            }
          })
    },
    {
      tx: 'T',
      call: CALL,
      before: async () => {
        did.push('record kept');
        await files?.();
      },
      shown: ONLY_BY_ITS_IDENTIFIERS
    }
  ).then(
    () => null,
    (e: unknown) => e
  );
  return { did, thrown };
};
const takes = async (): Promise<void> => undefined;

describe('A FINISHED CALL IS HANDED OVER', () => {
  it('its record kept before it leaves, by the wallet and by a company service alike', async () => {
    for (const path of ['chain', 'company-service'] as const) {
      /* RED WHEN: the call leaves before its record is kept, so one that lands names nothing the company holds. */
      expect(await handing({ path }, takes), path).toEqual({
        did: ['record kept', 'sent T as approve'],
        thrown: null
      });
    }
  });

  it('and not sent when its record is not kept', async () => {
    const down = new Error('the service did not keep it');
    const { did, thrown } = await handing({ path: 'chain' }, takes, async () => {
      throw down;
    });
    /* RED WHEN: a call goes out though the record of it was refused. */
    expect(did).toEqual(['record kept']);
    expect(thrown).toBe(down);
  });

  it('a step whose record is the chain, or was kept already, goes at once', async () => {
    for (const before of [THE_CHAIN_IS_THE_RECORD, RECORDED_ALREADY] as const) {
      const sent: string[] = [];
      await handedOver(
        { path: 'chain', toChain: async (tx) => void sent.push(tx) },
        { tx: 'T', call: CALL, before, shown: ONLY_BY_ITS_IDENTIFIERS }
      );
      expect(sent, before).toEqual(['T']);
    }
  });

  it('refused with nothing kept and nothing sent where the hand-over is refused, or reaches nobody who sends', async () => {
    const cases: readonly (readonly [Omit<HandOver, 'toChain'>, (() => Promise<void>) | undefined, RegExp])[] = [
      [{ path: 'company-service', refused: 'that address is not https. Nothing was sent.' }, takes, /not https/u],
      [{ path: 'chain' }, undefined, /reaches no wallet to send the call\. Nothing was sent\./u],
      [
        { path: 'company-service' },
        undefined,
        /cannot send the call to the company's own service\. Nothing was sent\./u
      ]
    ];
    for (const [over, sends, says] of cases) {
      const { did, thrown } = await handing(over, sends);
      /* RED WHEN: a call with no way out is dropped in silence, or its record is filed for a call that can never go. */
      expect(thrown, String(says)).toBeInstanceOf(NotHandedOver);
      expect(String(thrown)).toMatch(says);
      expect(nothingWasSentBy(thrown)).toBe(true);
      expect(did).toEqual([]);
    }
  });

  it('whatever the send ended as is what the step is told', async () => {
    const poor = Object.assign(new Error('too little DUST'), { nothingWasSent: true });
    const refused = await handing({ path: 'chain' }, async () => {
      throw poor;
    });
    expect(nothingWasSentBy(refused.thrown)).toBe(true);
    const open = await handing({ path: 'chain' }, async () => {
      throw new MayStillLand('the network has not said whether it took this call');
    });
    /* RED WHEN: a call somebody may still hold is told as not sent. */
    expect(nothingWasSentBy(open.thrown)).toBe(false);
  });
});
