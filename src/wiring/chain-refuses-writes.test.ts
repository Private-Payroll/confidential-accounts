/** The chain set refuses a write above the ledger underneath, so nothing is staged on the way: a raise stages a salt
 * before it is built, and a refusal below that step leaves a salt for a round that was never raised. */
import { NETWORK } from 'midnight-identity/network';
import type { AccountOpening } from 'vaults-core/core/ledger.js';
import type { LedgerUnderneath } from 'vaults-core/midnight/ledger.js';
import { aLedgerUnderneath } from 'vaults-core/testing/a-ledger-underneath-answering-only-what-a-test-hands-it.js';
import { theCompiledAccount } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { describe, expect, it } from 'vitest';

import { ChainLedger } from './chain.js';
import type { Deployment } from './deployment.js';
import type { WriteCapability } from './write-capability.js';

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

/** A deployment holding everything writing needs; the members the write path calls, and nothing behind them real. */
const CAPABLE: WriteCapability = {
  maintenanceAuthority: { kind: 'unmaintainable' },
  compiled: COMPILED,
  customer: {
    coinPublicKey: () => 'not-a-secret: a test literal',
    encryptionPublicKey: () => 'not-a-secret: a test literal',
    balanceOwnLegs: async (tx) => tx,
    release: async () => undefined
  },
  sponsor: {
    addFeeAndFinalise: async (tx) => tx,
    submit: async () => ({ ref: 'tx', at: '' }),
    release: async () => undefined,
    payingFor: () => undefined,
    capacity: async () => ({ dust: 0n, night: 0n })
  },
  storagePassword: async () => 'not-a-secret: a test literal'
};

const OPENING: AccountOpening = {
  signerLeaves: [],
  threshold: 1,
  assetBlinding: '00',
  sealedState: { keyEpoch: 0, sealed: { iv: '', tag: '', body: '' } }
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

const WRITES: readonly [string, (l: ChainLedger) => Promise<unknown>][] = [['open', (l) => l.open('a', OPENING)]];

/** A capability whose fee payer records each company it is told it pays for. */
const naming = (named: string[]): WriteCapability => ({
  ...CAPABLE,
  sponsor: {
    ...CAPABLE.sponsor,
    payingFor: (id) => {
      named.push(id);
    }
  }
});

describe('the chain wiring refuses a write above the ledger', () => {
  /** RED WHEN: any write method in `ChainLedger` is changed to delegate to `this.inner` before refusing. */
  for (const [name, call] of WRITES) {
    it(`${name} refuses, and the ledger underneath is never called`, async () => {
      const { calls, ledger } = recorder();
      await expect(call(ledger)).rejects.toThrow(/cannot write to it/);
      expect(calls, `${name} reached the ledger before refusing`).toEqual([]);
    });
  }

  /** RED WHEN: the refusal names a thing to run rather than the state that resolves it. */
  it('the refusal says what is missing, not what to type', async () => {
    const { ledger } = recorder();
    const message = await ledger.open('a', OPENING).then(
      () => 'it did not refuse',
      (e: Error) => e.message
    );
    /* The pieces this deployment lacks, so one short of one thing is not handed the paragraph for five. */
    expect(message).toMatch(/no wallet is wired/);
    expect(message).toMatch(/nothing is wired to pay the transaction fee/);
    /* And what still works, so "broken" and "built to watch" come apart. */
    expect(message).toMatch(/Reading an account, its balances and its open rounds works/);
    expect(message).not.toMatch(/\.command|npm run|MIDNIGHT_/);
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

/* Each refusal above is paired with the same call on a deployment that can write, so a refusal is caused by the
   absence and not by the method. */
describe('and a deployment that can write is not stopped here', () => {
  for (const [name, call] of WRITES) {
    /** RED WHEN: a write method refuses whatever the deployment holds. */
    it(`${name} is delegated whole`, async () => {
      const { calls, ledger } = recorder(CAPABLE);
      await call(ledger);
      expect(calls, `${name} did not reach the ledger`).toEqual([name]);
    });
  }

  /** RED WHEN: `payingFor` is dropped from `write`, or names anything but the account the write is about. */
  it('names the company to the fee payer, on every one of the writes', async () => {
    for (const [name, call] of WRITES) {
      const named: string[] = [];
      await call(
        new ChainLedger(
          answeringEveryMember(async () => ({ ref: 'x' })),
          DEPLOYMENT,
          naming(named)
        )
      );
      expect(named, `${name} paid for a company it never named`).toEqual(['a']);
    }
  });

  /** RED WHEN: the `payingFor` call is moved below `go()`, and every record carries the previous company. */
  it('and it is told before the ledger is reached, not after', async () => {
    const order: string[] = [];
    const capability: WriteCapability = {
      ...CAPABLE,
      sponsor: {
        ...CAPABLE.sponsor,
        payingFor: () => {
          order.push('named');
        }
      }
    };
    const inner = answeringEveryMember(async () => {
      order.push('reached the ledger');
      return { ref: 'x' };
    });
    await new ChainLedger(inner, DEPLOYMENT, capability).open('a', OPENING);
    expect(order).toEqual(['named', 'reached the ledger']);
  });

  /** RED WHEN: the `payingFor` call is moved above the `cannotWrite` check. */
  it('a write that is refused tells the fee payer nothing', async () => {
    const named: string[] = [];
    const capability = naming(named);
    /* Short of one piece, as a partly configured deployment hands it, so every write refuses. */
    Reflect.deleteProperty(capability, 'compiled');
    const inner = answeringEveryMember(async () => ({ ref: 'x' }));
    await expect(new ChainLedger(inner, DEPLOYMENT, capability).open('a', OPENING)).rejects.toThrow(
      /cannot write to it/
    );
    expect(named, 'a deployment that cannot pay said whose transaction it was paying for').toEqual([]);
  });

  /** RED WHEN: a delegated write drops, reorders or invents an argument. */
  it('a delegated write carries its arguments through untouched', async () => {
    const seen: unknown[][] = [];
    const inner = answeringEveryMember(async (_member, args) => {
      seen.push(args);
      return { ref: 'x' };
    });
    const ledger = new ChainLedger(inner, DEPLOYMENT, CAPABLE);

    await ledger.open('acc_1', OPENING);
    expect(seen[0]).toEqual(['acc_1', OPENING]);
  });
});
