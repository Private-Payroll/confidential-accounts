// @vitest-environment jsdom
/** A call finished elsewhere is sent by the node's client alone, with no wallet opened, and an error in the sending is told. */
import { ContractDeploy, ContractState, Intent, Transaction } from '@midnightntwrk/ledger-v9';
import { WalletFacade } from '@midnightntwrk/wallet-sdk';
import type * as Submission from '@midnightntwrk/wallet-sdk/capabilities/submission';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { fromBase64, toBase64 } from 'vaults-core/core/base64-bytes.js';
import { poolRefusalOf } from 'vaults-core/midnight/node-refusal.js';
import { finishedFrom, withItsFeeAdded } from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import { callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { MayStillLand } from 'vaults-web-shared/hand-over.js';
import { ACCOUNT_IN_A_TEST } from 'vaults-web-shared/testing/record-tree-double.js';
import { describe, expect, it, vi } from 'vitest';

import { ownWalletOver } from '../actions/own-wallet-double.test-support.js';
import { NODE_RPC_URL } from '../config.js';
import { FeeRefused } from './fee-refused.js';
import { finishedCallSent } from './finished-call-sent.js';
import { FailedOnTheChain, type OwnWalletDoors } from './own-wallet.js';
import * as sending from './sent-straight-to-the-chain.js';
import { submittedAndSeen } from './submitted-and-seen.js';

const toTheNode: string[] = [];
vi.mock('@midnightntwrk/wallet-sdk/capabilities/submission', async (real) => ({
  ...(await real<typeof Submission>()),
  makeDefaultSubmissionService: ({ relayURL }: { relayURL: URL }) => ({
    submitTransaction: async (tx: { serialize(): Uint8Array }, until: string) => {
      toTheNode.push(relayURL.toString(), until, toBase64(tx.serialize()));
    },
    close: async () => {
      toTheNode.push('closed');
    }
  })
}));

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

/** A finished transaction that starts a contract, as creating a company sends one. */
const aFinishedDeploy = (): Uint8Array =>
  Transaction.fromParts(
    'undeployed',
    undefined,
    undefined,
    Intent.new(new Date(Date.now() + 600_000)).addDeploy(new ContractDeploy(new ContractState()))
  )
    .mockProve()
    .bind()
    .serialize();

describe('an error in the sending', () => {
  it('is told with its words after a short watch of the chain, not after ten minutes', async () => {
    vi.useFakeTimers();
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let ended: unknown = 'still silent';
      void submittedAndSeen(
        { chain: { status: async () => ({ found: false }), newestBlock: async () => null } },
        { identifiers: ['aa'], parts: [1] },
        () =>
          Promise.reject(
            new Error('Transaction submission error', {
              cause: new Error('these bytes cannot be read by wss://node.invalid/?project_id=preprodSECRET now')
            })
          ),
        poolRefusalOf
      ).catch((e: unknown) => {
        ended = e;
      });
      await vi.advanceTimersByTimeAsync(91_000);
      /* RED WHEN: an error the wallet does not know is kept to itself while the chain is watched, or left out of its words. */
      expect(String(ended)).toContain('these bytes cannot be read by the node now');
      /* RED WHEN: the node's address, which carries the project's token, is shown to the person or written in a log. */
      expect(String(ended) + String(warned.mock.calls)).not.toContain('SECRET');
      expect(warned).toHaveBeenCalledTimes(1);
    } finally {
      warned.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("the node's own door", () => {
  it('sends the finished bytes to the node of this network and waits until they are final', async () => {
    const bytes = aFinishedDeploy();
    const init = vi.spyOn(WalletFacade, 'init');
    const ended = await finishedCallSent({}, { identifiers: ['aa'], parts: [1] }, async () => toBase64(bytes));
    expect(ended).toEqual({ landed: true });
    /* RED WHEN: a call somebody else paid for opens a wallet, which reads the chain for nothing. */
    expect(init).not.toHaveBeenCalled();
    /* RED WHEN: a call only in the node's pool is told as landed, or it goes to another node, or as other bytes. */
    expect(toTheNode).toEqual([NODE_RPC_URL, 'Finalized', toBase64(bytes), 'closed']);
  });

  it('stands before the bytes are asked for, and is closed when none come', async () => {
    toTheNode.length = 0;
    const none = finishedCallSent({}, { identifiers: ['aa'], parts: [1] }, async () => {
      expect(toTheNode).toEqual([]);
      throw new Error('nobody paid for it');
    });
    await expect(none).rejects.toThrow('nobody paid for it');
    /* RED WHEN: a connection to the node is left open by every payer that says no. */
    expect(toTheNode).toEqual(['closed']);
  });
});

describe('a call our payer has paid for', () => {
  const call = callsIn([[ACCOUNT_IN_A_TEST, 'approve']]);
  const CALL = toBase64(call.serialize());
  const send = async (log: string[], sponsor: sending.FeeAndSubmit['sponsor'], over: Partial<OwnWalletDoors> = {}) => {
    const own = ownWalletOver({ takes: () => undefined }, log);
    const doors: OwnWalletDoors = {
      ...own,
      ledger: async () => ({
        Transaction: {
          deserialize: (_s, _p, b, raw) => (b === 'binding' ? finishedFrom(raw) : call)
        }
      }),
      fee: (...asked) => {
        log.push('WALLET OPENED');
        return own.fee(...asked);
      },
      node: async (_mine, paid) => {
        await paid();
        log.push('sent by the node');
        return { landed: true };
      },
      ...over
    };
    return sending
      .straightFromTheOwnWallet(
        () => doors,
        () => true,
        { over: false },
        { sponsor, offer: async () => true }
      )(CALL, { kind: 'account-call', contract: ACCOUNT_IN_A_TEST, circuit: 'approve' })
      .then(
        () => null,
        (e: unknown) => e
      );
  };
  const pays: sending.FeeAndSubmit['sponsor'] = async (tx) => ({
    tx: toBase64(withItsFeeAdded(finishedFrom(fromBase64(tx))).serialize())
  });

  it('is sent by the node alone: the wallet is never opened', async () => {
    const log: string[] = [];
    expect(await send(log, pays)).toBeNull();
    /* RED WHEN: a paid call opens the whole wallet, which reads the chain in the thread that draws the window. */
    expect(log).toEqual(['sent by the node']);
  });

  it("opens the wallet when the payer refuses, so the person's own DUST can still pay", async () => {
    const log: string[] = [];
    await send(log, async () => {
      throw Object.assign(new Error('not now'), { status: 503, nothingWasSent: true });
    });
    /* RED WHEN: a payer that refuses leaves the person no way to pay. */
    expect(log).toContain('WALLET OPENED');
    expect(log).not.toContain('sent by the node');
  });

  it('asks no payer when the node cannot be got ready, and says nothing was sent', async () => {
    const log: string[] = [];
    const e = await send(log, async (tx) => (log.push('PAYER ASKED'), { tx }), {
      node: () => Promise.reject(new Error('no such address'))
    });
    expect(log).not.toContain('PAYER ASKED');
    expect(e).toMatchObject({ nothingWasSent: true });
  });

  it.each([
    ['anything it does not know', new Error('the socket closed'), MayStillLand],
    ['that nothing was sent', new FeeRefused('it is gone, so nothing was sent', 'it is gone'), MayStillLand],
    ['that the chain refused it', new FailedOnTheChain(), FailedOnTheChain]
  ])('may still land when the node ends with %s, unless the chain has said', async (_, ends, told) => {
    const e = await send([], pays, { node: (_mine, paid) => paid().then(() => Promise.reject(ends)) });
    /* RED WHEN: a call its payer can still send is told as not sent. */
    expect(e).toBeInstanceOf(told);
  });

  it('may still land when the wallet that would pay instead ends in an error it does not know', async () => {
    const e = await send([], () => Promise.reject(new Error('not now')), {
      fee: () => Promise.reject(new TypeError('no such thing'))
    });
    /* RED WHEN: the person is not told that the payer holds a copy. */
    expect(e).toBeInstanceOf(MayStillLand);
    expect(String(e)).toMatch(/no such thing.*a fee payer was asked and holds a copy of it/u);
  });
});
