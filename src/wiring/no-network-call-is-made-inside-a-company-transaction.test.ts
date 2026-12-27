/** A chain write, a chain read and a fee payer call made while a company transaction is open are refused at their own doors. */
import { NETWORK } from 'midnight-identity/network';
import type { AccountOpening } from 'vaults-core/core/ledger.js';
import type { FeePayer } from 'vaults-core/midnight/ledger.js';
import { describe, expect, it } from 'vitest';

import { finalisedTransactionCodec, RemoteFeeSponsor } from '../fee-payer/client.js';
import { freshStore } from '../testing/fresh-store.js';
import { ContractBook } from './account-contract.js';
import { chainLedger } from './chain.js';
import type { Deployment } from './deployment.js';
import { guardedFeeSponsor } from './write-capability-for-deployment.js';

const DEPLOYMENT: Deployment = {
  network: NETWORK,
  contractAddress: 'bcb61fef',
  indexerUrl: 'https://indexer.example/api/v4/graphql',
  indexerWsUrl: 'wss://indexer.example/api/v4/graphql/ws',
  sealedStateRoot: '/nowhere/.midnight/sealed'
};

const OPENING: AccountOpening = {
  signerLeaves: [],
  threshold: 1,
  assetBlinding: '00',
  sealedState: { keyEpoch: 0, sealed: { iv: '', tag: '', body: '' } }
};

describe('no network call is made while a company transaction is open', () => {
  // RED WHEN an opening goes on while a company transaction is open.
  it('an opening is refused at the chain ledger, and outside a transaction it goes on to its own answer', async () => {
    const store = await freshStore();
    const ledger = chainLedger(DEPLOYMENT, new ContractBook(async () => null, 'chain'));
    await expect(store.makeCompany('co_1', async () => ledger.open('co_1', OPENING))).rejects.toThrow(
      /opening an account was called while company co_1's transaction is open/u
    );
    await expect(ledger.open('co_1', OPENING)).rejects.toThrow(/created only from its founding signer's browser/u);
  });

  // RED WHEN a chain read reaches the indexer while a company transaction is open.
  it('a chain read is refused at the chain ledger, and outside a transaction it is answered', async () => {
    const store = await freshStore();
    const ledger = chainLedger(DEPLOYMENT, new ContractBook(async () => null, 'chain'));
    await expect(store.makeCompany('co_1', async () => ledger.address('co_1'))).rejects.toThrow(
      /reading the chain was called while company co_1's transaction is open/u
    );
    expect(await ledger.address('co_1')).toBeNull();
  });

  // RED WHEN a fee payer the service is handed is asked anything while a company transaction is open.
  it('every fee payer call is refused before the payer is asked, whichever payer it is, and outside it is asked', async () => {
    const store = await freshStore();
    const asked: string[] = [];
    const remote = new RemoteFeeSponsor(
      new URL('http://127.0.0.1:1/'),
      'a test literal',
      finalisedTransactionCodec(),
      async (url) => {
        asked.push(url);
        return Response.json({ error: 'busy' }, { status: 503 });
      }
    );
    const inProcess: FeePayer = {
      addFeeToHandBack: async (tx) => {
        asked.push('in-process fee handed back');
        return { finalised: tx };
      },
      release: async () => {
        asked.push('in-process release');
      },
      payingFor: () => undefined
    };
    for (const payer of [guardedFeeSponsor(remote), guardedFeeSponsor(inProcess)]) {
      payer.payingFor?.('co_1');
      const before = asked.length;
      const calls = [
        () => payer.addFeeToHandBack({ serialize: () => new Uint8Array([1]) }, new Date()),
        ...(payer.release === undefined ? [] : [async () => ({ finalised: await payer.release?.({}) })])
      ];
      for (const call of calls) {
        await expect(store.makeCompany('co_1', call)).rejects.toThrow(
          /^the fee payer was called while company co_1's transaction is open/u
        );
      }
      expect(asked).toHaveLength(before);
      await payer.addFeeToHandBack({ serialize: () => new Uint8Array([1]) }, new Date()).catch(() => undefined);
      expect(asked).toHaveLength(before + 1);
    }
  });
});
