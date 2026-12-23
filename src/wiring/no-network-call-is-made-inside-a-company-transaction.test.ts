/** A chain write, a chain read and a fee payer call made while a company transaction is open are refused at their own doors. */
import { NETWORK } from 'midnight-identity/network';
import type { AccountOpening } from 'vaults-core/core/ledger.js';
import type { FeeSponsor } from 'vaults-core/midnight/ledger.js';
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
  nodeUrl: 'https://rpc.example',
  proverUrl: 'http://prover.invalid:1',
  sealedStateRoot: '/nowhere/.midnight/sealed',
  privateStateId: `confidential-accounts-${NETWORK}`,
  zkConfigPath: '/nowhere/contracts/managed',
  vaultZkConfigPath: '/nowhere/contracts/managed-vault'
};

const OPENING: AccountOpening = {
  signerLeaves: [],
  threshold: 1,
  assetBlinding: '00',
  sealedState: { keyEpoch: 0, sealed: { iv: '', tag: '', body: '' } }
};

describe('no network call is made while a company transaction is open', () => {
  // RED WHEN a chain write reaches the lane while a company transaction is open.
  it('a chain write is refused at the chain ledger, and outside a transaction it goes on to its own answer', async () => {
    const store = await freshStore();
    const ledger = chainLedger(DEPLOYMENT, new ContractBook(async () => null, 'chain'));
    await expect(store.makeCompany('co_1', async () => ledger.open('co_1', OPENING))).rejects.toThrow(
      /opening an account was called while company co_1's transaction is open/u
    );
    await expect(ledger.open('co_1', OPENING)).rejects.toThrow(/needs to write to the chain/u);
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
        return Response.json({ dust: '1', night: '2' });
      }
    );
    const inProcess: FeeSponsor = {
      addFeeAndFinalise: async (tx) => {
        asked.push('in-process fee');
        return tx;
      },
      submit: async () => {
        asked.push('in-process submit');
        return { ref: 'tx', at: '' };
      },
      release: async () => {
        asked.push('in-process release');
      },
      payingFor: () => undefined,
      capacity: async () => ({ dust: 1n, night: 2n })
    };
    for (const payer of [guardedFeeSponsor(remote), guardedFeeSponsor(inProcess)]) {
      payer.payingFor('co_1');
      const before = asked.length;
      const calls = [
        () => payer.capacity(),
        () => payer.addFeeAndFinalise({}, new Date()),
        () => payer.submit({}),
        () => payer.release({})
      ];
      for (const call of calls) {
        await expect(store.makeCompany('co_1', call)).rejects.toThrow(
          /^the fee payer was called while company co_1's transaction is open/u
        );
      }
      expect(asked).toHaveLength(before);
      expect(await payer.capacity()).toEqual({ dust: 1n, night: 2n });
    }
    expect(asked).toHaveLength(1);
  });
});
