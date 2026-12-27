// @vitest-environment jsdom
/** A wallet that has not read past the fork yet still sends a call finished elsewhere, and an error in the sending is told. */
import { ContractDeploy, ContractState, Intent, Transaction } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import type * as Submission from '@midnightntwrk/wallet-sdk/capabilities/submission';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromWords } from 'midnight-identity';
import { firstValueFrom } from 'rxjs';
import { toBase64 } from 'vaults-core/core/base64-bytes.js';
import { finishedFrom, withItsFeeAdded } from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import { callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { ACCOUNT_IN_A_TEST } from 'vaults-web-shared/testing/record-tree-double.js';
import { describe, expect, it, vi } from 'vitest';

import { ownWalletOver } from '../actions/own-wallet-double.test-support.js';
import { NODE_RPC_URL } from './facade.js';
import { startRehearsal } from './rehearsal.js';
import * as sending from './sent-straight-to-the-chain.js';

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

const opened = () =>
  startRehearsal(identityFromWords(TEST_MNEMONIC), 0, { ledgerNineFrom: DefaultForkSchedule.v9, withoutDust: true });

describe('a wallet that has just opened, still on the earlier ledger', () => {
  it('is refused by its own facade, and sends the finished call all the same, once, byte for byte', async () => {
    const sent: Uint8Array[] = [];
    const r = await opened();
    vi.spyOn(r.facade.submissionService, 'submitTransaction').mockImplementation(async (tx) => {
      sent.push(tx.serialize());
      throw new Error('taken, and nothing more said');
    });
    try {
      expect((await firstValueFrom(r.facade.state())).activeProtocolVersion).toBeLessThan(DefaultForkSchedule.v9);
      const bytes = aFinishedDeploy();
      expect(() => r.facade.adoptTransaction(bytes, 'Finalized')).toThrow(/not a transaction of protocol version/u);
      /* RED WHEN: a call another payer finished waits for, or is refused by, a wallet still reading the earlier ledger. */
      await expect(sending.sentAsFinished(r.facade, toBase64(bytes))).rejects.toThrow(/taken/u);
      expect(sent.map(toBase64)).toEqual([toBase64(bytes)]);
    } finally {
      await r.stop();
    }
  });
});

describe('an error in the sending', () => {
  it('is told with its words after a short watch of the chain, not after ten minutes', async () => {
    vi.useFakeTimers();
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let ended: unknown = 'still silent';
      void sending
        .submittedAndSeen(
          { chain: { status: async () => ({ found: false }), newestBlockTime: async () => null } },
          { identifiers: ['aa'], parts: [1] },
          () =>
            Promise.reject(
              new Error('Transaction submission error', {
                cause: new Error('these bytes cannot be read by wss://node.invalid/?project_id=preprodSECRET now')
              })
            )
        )
        .catch((e: unknown) => {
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
    const node = await sending.ownWalletFrom({
      ledger: async () => import('@midnightntwrk/ledger-v9'),
      facade: () => Promise.reject(new Error('no wallet is opened')),
      dustKeys: () => {
        throw new Error('no wallet is opened');
      },
      signSegment: () => {
        throw new Error('no wallet is opened');
      }
    }).node!();
    await node.send(toBase64(bytes));
    await node.close();
    /* RED WHEN: a call only in the node's pool is told as landed, or it goes to another node, or as other bytes. */
    expect(toTheNode).toEqual([NODE_RPC_URL, 'Finalized', toBase64(bytes), 'closed']);
  });
});

describe('a call our payer has paid for', () => {
  const call = callsIn([[ACCOUNT_IN_A_TEST, 'approve']]);
  const CALL = toBase64(call.serialize());
  const send = async (
    log: string[],
    sponsor: sending.FeeAndSubmit['sponsor'],
    over: Partial<sending.OwnWalletDoors> = {}
  ) => {
    const own = ownWalletOver({ takes: () => undefined }, log);
    const doors: sending.OwnWalletDoors = {
      ...own,
      ledger: async () => ({
        Transaction: {
          deserialize: (_s, _p, b, raw) => (b === 'binding' ? finishedFrom(raw) : call)
        }
      }),
      facade: async () => {
        log.push('WALLET OPENED');
        return own.facade();
      },
      node: async () => ({
        send: async () => void log.push('sent by the node'),
        close: async () => void log.push('node closed')
      }),
      ...over
    };
    return sending
      .straightFromTheOwnWallet(
        () => doors,
        Date.now,
        () => true,
        { over: false },
        { sponsor, offer: async () => true }
      )(CALL, { kind: 'account-call', contract: ACCOUNT_IN_A_TEST, circuit: 'approve' })
      .then(
        () => null,
        (e: unknown) => e
      );
  };
  const pays: sending.FeeAndSubmit['sponsor'] = async () => ({ tx: toBase64(withItsFeeAdded(call).serialize()) });

  it('is sent by the node alone: the wallet is never opened, and the node is let go after', async () => {
    const log: string[] = [];
    expect(await send(log, pays)).toBeNull();
    /* RED WHEN: a paid call opens the whole wallet, which reads the chain in the thread that draws the window. */
    expect(log).toEqual(['sent by the node', 'node closed']);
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
});
