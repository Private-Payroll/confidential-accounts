// A send's own start hook runs as its write leaves the fee payer's queue, so a claim it renews lapses from then.
import { NETWORK } from 'midnight-identity/network';
import { saysNothingWasSent } from 'vaults-core/core/jobs.js';
import type { FeeSponsor } from 'vaults-core/midnight/ledger.js';
import type { CustomerWallet } from 'vaults-core/midnight/providers.js';
import { callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { theCompiledAccount } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { describe, expect, it } from 'vitest';

import { ContractBook } from './account-contract.js';
import { chainLedger } from './chain.js';
import type { Deployment } from './deployment.js';

const COMPILED = await theCompiledAccount();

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

/** A fee payer that is told whose write runs and never pays: each write here is refused by its own check first. */
const payerTelling = (log: string[]): FeeSponsor => ({
  addFeeAndFinalise: () => Promise.reject(new Error('no fee is added in this test')),
  submit: () => Promise.reject(new Error('nothing is submitted in this test')),
  release: () => Promise.resolve(),
  payingFor: (accountId) => {
    log.push(`paying for ${accountId}`);
  },
  capacity: () => Promise.resolve({ dust: 0n, night: 0n })
});

const customer: CustomerWallet = {
  coinPublicKey: () => 'not-a-secret: a test literal',
  encryptionPublicKey: () => 'not-a-secret: a test literal',
  balanceOwnLegs: () => Promise.reject(new Error("the company's legs are not balanced in this test")),
  release: () => Promise.resolve()
};

const ledgerTelling = (log: string[]) =>
  chainLedger(DEPLOYMENT, new ContractBook(async () => null, 'chain'), {
    maintenanceAuthority: { kind: 'unmaintainable' },
    compiled: COMPILED,
    customer,
    sponsor: payerTelling(log),
    storagePassword: () => Promise.resolve('not-a-secret: a test literal')
  });

const VAULT = 'cc'.repeat(32);

describe("A SEND'S START IS TOLD WHEN ITS WRITE LEAVES THE FEE PAYER'S QUEUE", () => {
  it('a send queued behind another write is told it starts only once that write is done, before its own check', async () => {
    const log: string[] = [];
    const ledger = ledgerTelling(log);
    let letGo!: () => void;
    const held = new Promise<null>((resolve) => (letGo = () => resolve(null)));
    const refused = (what: string) => () => {
      log.push(`${what} checked`);
      return `${what} is refused by its check here`;
    };
    const read = () => Promise.resolve(callsIn([[VAULT, 'start']]));
    const first = ledger
      .sendVault(
        'acc_1',
        'the first',
        'proven-moving-nothing',
        new Uint8Array([1]),
        () => held.then(refused('the first')),
        read
      )
      .catch(saysNothingWasSent);
    const second = ledger
      .sendVault('acc_2', 'the second', 'proven-moving-nothing', new Uint8Array([2]), refused('the second'), read, {
        started: () => {
          log.push('the second started');
          return Promise.resolve();
        }
      })
      .catch(saysNothingWasSent);
    await new Promise((resolve) => setTimeout(resolve, 20));
    /* RED WHEN: the send is told it starts while it still waits behind the first write. */
    expect(log).toEqual(['paying for acc_1']);
    letGo();
    expect([await first, await second]).toEqual([true, true]);
    expect(log).toEqual([
      'paying for acc_1',
      'the first checked',
      'paying for acc_2',
      'the second started',
      'the second checked'
    ]);
  });

  it('a send whose start refuses is not checked, paid for or sent, and says nothing was sent', async () => {
    const log: string[] = [];
    const sent = ledgerTelling(log).sendVault(
      'acc_1',
      'a step',
      'proven-moving-nothing',
      new Uint8Array([1]),
      () => {
        log.push('checked');
        return null;
      },
      () => Promise.resolve(callsIn([[VAULT, 'start']])),
      { started: () => Promise.reject(new Error('another request took this send over')) }
    );
    /* RED WHEN: the write goes on after its claim could not be renewed. */
    await expect(sent).rejects.toSatisfy(saysNothingWasSent);
    expect(log).toEqual(['paying for acc_1']);
  });
});
