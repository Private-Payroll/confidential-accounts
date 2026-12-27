/** The chain ledger reads whole, passing on what it cannot answer, and adds a fee only where a payer is wired. */
import { NETWORK } from 'midnight-identity/network';
import type { LedgerUnderneath } from 'vaults-core/midnight/ledger.js';
import { aLedgerUnderneath } from 'vaults-core/testing/a-ledger-underneath-answering-only-what-a-test-hands-it.js';
import { describe, expect, it } from 'vitest';

import { finishedUntil, inAnHour } from './a-finished-transaction.test-support.js';
import { ChainLedger } from './chain.js';
import type { Deployment } from './deployment.js';
import type { WriteCapability } from './write-capability.js';

const DEPLOYMENT: Deployment = {
  network: NETWORK,
  contractAddress: 'bcb61fef',
  indexerUrl: 'https://indexer.example/api/v4/graphql',
  indexerWsUrl: 'wss://indexer.example/api/v4/graphql/ws',
  sealedStateRoot: '/nowhere/.midnight/sealed'
};

/** A deployment holding everything writing needs; the members the write path calls, and nothing behind them real. */
const CAPABLE: WriteCapability = {
  sponsor: { addFeeToHandBack: async (tx) => ({ finalised: tx }) }
};

/** A ledger underneath whose every member, asked for by any name, answers through `answer`. */
const answeringEveryMember = (answer: (member: string, args: unknown[]) => unknown): LedgerUnderneath =>
  new Proxy(aLedgerUnderneath({}), {
    get:
      (_target, member) =>
      (...args: unknown[]) =>
        answer(String(member), args)
  });

/** Records every call, and answers reads. A write reaching it is the defect. */
const recorder = (capability?: WriteCapability) => {
  const calls: string[] = [];
  const inner = answeringEveryMember((member, args) => {
    calls.push(member);
    if (member === 'status') return Promise.resolve(null);
    if (member === 'address') return Promise.resolve({ value: 'bcb61fef', source: 'chain' });
    if (member === 'paidAmong') return Promise.resolve({ known: true, paid: [] });
    if (member === 'fetch') return Promise.resolve(null);
    return Promise.resolve({ txRef: 'SHOULD-NOT-HAPPEN', args });
  });
  return { calls, ledger: new ChainLedger(inner, DEPLOYMENT, capability) };
};

describe('the chain ledger sends nothing', () => {
  /** RED WHEN: a fee is asked for on a deployment with no payer, or the refusal names a thing to run and not what is missing. */
  it('a deployment with no payer adds no fee, and says what is missing', async () => {
    const { calls, ledger } = recorder();
    const refused: unknown = await ledger.feeAddedTo('a', 'a call', finishedUntil(inAnHour())).catch((e: unknown) => e);
    expect(refused).toMatchObject({ nothingWasSent: true });
    expect(String(refused)).toMatch(/nothing is wired to pay the transaction fee/);
    expect(String(refused)).toMatch(/Reading an account, its balances and its open rounds works/);
    expect(String(refused)).not.toMatch(/\.command|npm run|MIDNIGHT_/);
    expect(calls).toEqual([]);
  });

  /** RED WHEN: a read is refused too; refusing reads buys no safety. */
  it('reads are delegated whole', async () => {
    const { calls, ledger } = recorder();
    await ledger.status('a');
    await ledger.address('a');
    await ledger.paidAmong('a', []);
    await ledger.fetch('a', 0);
    expect(calls).toEqual(['status', 'address', 'paidAmong', 'fetch']);
  });

  /** RED WHEN: `status` repairs a `null` into an empty status, which would let a caller close a record the chain holds. */
  it('passes an unanswered read through rather than repairing it', async () => {
    const { ledger } = recorder();
    expect(await ledger.status('a')).toBeNull();
  });

  /** RED WHEN: a rejected read is turned into a null. */
  it('a chain read that rejects stays a rejection and does not become a null', async () => {
    const inner = aLedgerUnderneath({ status: () => Promise.reject(new Error('indexer unreachable')) });
    const ledger = new ChainLedger(inner, DEPLOYMENT);
    await expect(ledger.status('a')).rejects.toThrow(/indexer unreachable/);
  });

  /** RED WHEN: `describe()` is delegated to the ledger underneath, which claims fees are sponsored. */
  it('describes what is running and claims no sponsorship', async () => {
    const { ledger } = recorder();
    expect(ledger.describe()).toContain('read-only');
    expect(ledger.describe()).not.toContain('sponsored');
    expect(ledger.describe()).toContain(NETWORK);
  });

  /** RED WHEN: the sentence names the indexer with its query, which on a network reached with a token is the token. */
  it('names the indexer without the project token its address carries', async () => {
    const ledger = new ChainLedger(aLedgerUnderneath({}), {
      ...DEPLOYMENT,
      indexerUrl: 'https://indexer.example/api/v0?project_id=aProjectToken42'
    });
    expect(ledger.describe()).toContain('via https://indexer.example/api/v0,');
    expect(ledger.describe()).not.toContain('aProjectToken42');
    expect(ledger.describe()).not.toContain('project_id');
  });

  /** RED WHEN: `describe()` says read-only whatever this deployment holds. */
  it('a deployment that can write does not describe itself as read-only', async () => {
    const { ledger } = recorder(CAPABLE);
    expect(ledger.describe()).not.toContain('read-only');
    expect(ledger.describe()).toContain('reading and writing');
    expect(ledger.describe()).toContain(NETWORK);
  });
});
