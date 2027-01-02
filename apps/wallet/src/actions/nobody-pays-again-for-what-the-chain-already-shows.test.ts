/**
 * A fee payer paid for a copy of a call, and the node refused it. Before the person is asked to pay from their own DUST,
 * the chain is asked whether an earlier copy landed: then nobody is asked and the action goes on.
 */
import { identityFromSecret, newSecret } from 'midnight-identity';
import type { ActEnded, ActingChannel } from 'midnight-identity/profile/channel';
import type { ActRequest } from 'midnight-identity/profile/request';
import { finishedFrom, withItsFeeAdded } from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import { callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { describe, expect, it } from 'vitest';

import { OwnFeeNotPaid } from '../chain/fee-refused.js';
import { FailedOnTheChain, type OwnWalletDoors } from '../chain/own-wallet.js';
import { type ActionStep, type Held, type StepContext, type Words } from './definition.js';
import { sentFromHere } from './finish-company-handed-over.js';
import { runAction } from './run.js';

const ACCOUNT = 'ac'.repeat(32);
const CALL = { kind: 'account-call', contract: ACCOUNT, circuit: 'sealState' } as const;
const REFUSED = { when: 'at-the-door', custom: null, text: '1010: refused' } as const;
const b64 = (raw: Uint8Array): string => Buffer.from(raw).toString('base64');

/** One press of a creation's send, the node refusing the copy a payer paid for; `landed` is the step's read of the chain. */
const pressed = async (landed: () => Promise<boolean>, turnedDown: 'by-the-node' | 'on-the-chain' = 'by-the-node') => {
  const unproven = callsIn([[ACCOUNT, CALL.circuit]]);
  const did: string[] = [];
  const asked: (readonly Words[])[] = [];
  const ownWallet: OwnWalletDoors = {
    ledger: async () => ({
      Transaction: {
        deserialize: (_s: 'signature', _p: 'proof', binding: 'pre-binding' | 'binding', raw: Uint8Array) =>
          binding === 'binding' ? finishedFrom(raw) : unproven
      }
    }),
    node: async (_mine, paid) => {
      await paid();
      if (turnedDown === 'on-the-chain') throw new FailedOnTheChain();
      did.push('refused by the node');
      return { refusal: REFUSED };
    },
    fee: async (_finished, _mine, { confirm }) => {
      if ((await confirm?.(7n)) !== true) throw new OwnFeeNotPaid('declined', 'you said no');
      did.push('paid by the person');
      return { landed: true };
    },
    /* This copy is not on the chain; an earlier one, built anew since, has other identifiers. */
    chain: { status: async () => ({ found: false }), newestBlock: async () => null },
    pace: { lookEveryMs: 1, noAnswerAfterMs: 50 }
  };
  const send: ActionStep = {
    title: { key: 'send' },
    run: async (c) => {
      const ctx: StepContext = {
        ...c,
        fees: standIn<NonNullable<StepContext['fees']>>({
          fee: async (_company: string, { tx }: { tx: string }) => {
            did.push('paid by the payer');
            const fed = withItsFeeAdded(finishedFrom(new Uint8Array(Buffer.from(tx, 'base64'))));
            return { of: 'answered' as const, status: 200, body: { tx: b64(fed.serialize()) } };
          }
        })
      };
      const run = standIn<Parameters<typeof sentFromHere>[0]>({
        ctx,
        f: standIn({ creation: { accountId: 'acc_1' } }),
        reach: standIn({ ownWallet: () => ownWallet, now: Date.now, timeToLive: async () => null }),
        press: { mayHaveGone: false, newestUnrecorded: false }
      });
      const clock = standIn<Parameters<typeof sentFromHere>[3]>({ skew: 0, now: Date.now });
      await sentFromHere(run, b64(unproven.serialize()), CALL, clock, landed);
    }
  };
  const ended: ActEnded[] = [];
  await runAction({
    definition: {
      headline: 'ask.act.headline',
      shown: async () => [],
      checks: [],
      check: async () => null,
      steps: () => [send, { title: { key: 'next' }, run: async () => void did.push('went on') }]
    },
    request: standIn<ActRequest>({
      requester: { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' },
      nonce: 'n1',
      expiresAt: Date.now() + 20 * 60_000,
      intent: { name: 'finish-company', fields: {} }
    }),
    channel: standIn<ActingChannel>({ step: () => true, answer: (a: ActEnded) => ended.push(a) > 0 }),
    held: standIn<Held>({ secret: new Uint8Array(32), identity: identityFromSecret(newSecret()), account: 0 }),
    stop: new AbortController().signal,
    confirm: async (lines) => {
      asked.push(lines);
      return false;
    }
  });
  return { did, asked, ended: ended[0]?.ended };
};

describe('A COPY THE NODE REFUSED, AND AN EARLIER ONE', () => {
  it('that landed: nobody is asked for a fee, and the action goes on', async () => {
    /* RED WHEN: the person is asked to pay for an account that is on the chain, and their no ends its creation. */
    expect(await pressed(async () => true)).toEqual({
      did: ['paid by the payer', 'refused by the node', 'went on'],
      asked: [],
      ended: 'done'
    });
  });

  it('that the chain shows only a little after the refusal: nobody is asked either', async () => {
    let looks = 0;
    const { asked, ended } = await pressed(async () => (looks += 1) > 2);
    /* RED WHEN: the chain is looked at once, before the indexer shows the block that holds the earlier copy. */
    expect(asked).toEqual([]);
    expect(ended).toBe('done');
  });

  it('that landed, where this one reached a block and its part failed there: the creation goes on', async () => {
    /* RED WHEN: an account that is on the chain is told as failed because its second copy was. */
    const { asked, ended } = await pressed(async () => true, 'on-the-chain');
    expect(asked).toEqual([]);
    expect(ended).toBe('done');
    expect((await pressed(async () => false, 'on-the-chain')).ended).not.toBe('done');
  });

  it.each([
    ['that did not land', async () => false],
    [
      'on a chain that could not be read',
      async () => {
        throw new Error('the indexer gave no answer');
      }
    ]
  ])('%s: the person is asked, and a no ends the action', async (_, landed) => {
    const { did, asked, ended } = await pressed(landed);
    /* RED WHEN: a call nobody paid for is taken as landed, or a no no longer stops what comes after it. */
    expect(asked).toHaveLength(1);
    expect(did).toEqual(['paid by the payer', 'refused by the node']);
    expect(ended).toBe('stopped');
  });
});
