/**
 * What a person is told when the product has not been told which chain it is on: the cause whole, never a stack, and
 * no half start or silent fallback; the rules are pure, so each case plants its change in an argument.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AccountOpening, Ledger } from 'vaults-core/core/ledger.js';
import { describe, expect, it } from 'vitest';

import { theNetwork } from '../network-setting.js';
import { ContractBook } from './account-contract.js';
import { type Deployment, deploymentRecordPath, storeDir } from './deployment.js';
import {
  assembleFor,
  CANNOT_START,
  halvesDisagree,
  startProduct,
  startupRefusal,
  unconfiguredLedger,
  unconfiguredWiring
} from './product.js';
import { wiring } from './selection.js';

/** The network this pair is compiled for. Read, never spelled out here. */
const NETWORK = theNetwork({});

/** A deployment that is complete and points at nothing reachable. */
const FACTS: Deployment = {
  network: NETWORK,
  contractAddress: '0200aabb',
  indexerUrl: 'https://indexer.invalid/api/v1/graphql',
  indexerWsUrl: 'wss://indexer.invalid/api/v1/graphql/ws',
  sealedStateRoot: join(tmpdir(), 'mn-s97-sealed')
};

/** A book over a store with nothing in it: every account resolves to no contract, as an account nobody opened does. */
const noAddress = new ContractBook(async () => null, 'chain');

describe('what a person is told when there is no deployment', () => {
  /* RED WHEN: the formatter carries `.stack`, which begins with the message and so would still start correctly. */
  it('carries the cause and never the stack', () => {
    const e = new Error('the deployment record is not at /tmp/x/.midnight/y-contract.json');
    e.stack = `${e.message}\n    at somewhere (/src/wiring/product.ts:1:1)`;
    const text = startupRefusal(e);

    expect(text).toContain('the deployment record is not at /tmp/x/.midnight/y-contract.json');
    expect(text).not.toContain('at somewhere');
    expect(text).not.toContain('product.ts:1:1');
  });

  /* RED WHEN: the cause is reworded or summarised; the sentences that arrive already name the missing fact. */
  it('quotes the cause whole rather than summarising it', () => {
    const long =
      'the deployment record carries no contract address. A record without one is a deploy that did not finish; ' +
      'there is deliberately no other place to put the address.';
    expect(startupRefusal(new Error(long))).toContain(long);
  });

  /** Whatever was thrown, a person still gets words. */
  it('survives something that is not an Error', () => {
    expect(startupRefusal('a bare string')).toContain('a bare string');
    expect(startupRefusal(undefined)).toContain(CANNOT_START);
  });

  /* RED WHEN: the refusal stops saying the process is not up and not half up, the half a cause cannot say. */
  it('says that nothing was served and that there is no other mode', () => {
    const text = startupRefusal(new Error('anything'));
    expect(text).toContain(CANNOT_START);
    expect(text).toContain('nothing has been served');
    expect(text).toContain('no other mode to fall back to');
  });
});

describe('starting the product with nothing configured', () => {
  it('with no record it starts with no address of its own', () => {
    const root = mkdtempSync(join(tmpdir(), 'mn-s97-norecord-'));
    const started = startProduct(noAddress, root, {});
    expect(started.started, started.started ? '' : started.refusal).toBe(true);
    if (!started.started) return;
    expect(started.deployment.contractAddress).toBeNull();
    expect(started.wiring.name).toBe('chain');
  });

  /* RED WHEN: a record written on another network is served from, so one chain's contract is read as this one's. */
  it('with a record of another network, refuses and serves nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'mn-s97-record-'));
    mkdirSync(storeDir(root, NETWORK), { recursive: true });
    writeFileSync(
      deploymentRecordPath(root, NETWORK),
      JSON.stringify({ network: 'another', contractAddress: '0200aabb' })
    );
    const started = startProduct(noAddress, root, {});
    expect(started.started).toBe(false);
    if (started.started) return;
    expect(started.refusal).toContain(CANNOT_START);
    expect(started.refusal).toContain('was written for "another"');
  });

  /* The positive control: without it every case above would pass against a startProduct that always refused. Nothing
     is dialled: the ledger's providers are a thunk. */
  it('and it starts when the record is there', () => {
    const root = mkdtempSync(join(tmpdir(), 'mn-s97-full-'));
    mkdirSync(storeDir(root, NETWORK), { recursive: true });
    writeFileSync(
      deploymentRecordPath(root, NETWORK),
      JSON.stringify({ network: NETWORK, contractAddress: '0200aabb' })
    );

    const started = startProduct(noAddress, root, {});
    expect(started.started, started.started ? '' : started.refusal).toBe(true);
    if (!started.started) return;

    expect(started.deployment.contractAddress).toBe('0200aabb');
    expect(started.wiring.name).toBe('chain');
    /* One scheme, taken off the selector and never restated here. */
    expect(started.wiring.commitments).toBe(wiring().commitments);
  });
});

const OPENING: AccountOpening = {
  signerLeaves: ['00'],
  threshold: 1,
  assetBlinding: '00',
  sealedState: { keyEpoch: 0, sealed: { iv: '', tag: '', body: '' } }
};

/** Every member of the boundary, each called only when its thunk is. */
const everyMember = (ledger: Ledger): [string, () => Promise<unknown>][] => [
  ['open', () => ledger.open('a', OPENING)],
  ['address', () => ledger.address('a')],
  ['status', () => ledger.status('a')],
  ['paidAmong', () => ledger.paidAmong('a', [])],
  ['fetch', () => ledger.fetch('a', 0)]
];

describe('the set a process holds when it could not resolve one', () => {
  const REFUSAL = 'this deployment has not been told which contract to talk to';

  /* RED WHEN: a member answers empty instead of refusing by name: a company shown no rounds cannot tell that from none. */
  it('refuses every read and every write, and says why', async () => {
    const ledger = unconfiguredLedger(REFUSAL, 'chain');
    const calls = everyMember(ledger).map(([name, call]): [string, Promise<unknown>] => [name, call()]);
    for (const [name, call] of calls) {
      await expect(call, `${name} did not refuse`).rejects.toThrow(REFUSAL);
    }
    expect(calls).toHaveLength(5);
  });

  /* RED WHEN: a member throws out of the call, so a caller's `.catch` misses the refusal and it becomes a crash. */
  it('every member rejects, and none of them throws out of the call', async () => {
    const ledger = unconfiguredLedger(REFUSAL, 'chain');
    /* Called one at a time, so a member that throws before returning fails here and not while a list is built; one that
       answers instead of refusing fails the second assertion. */
    const calls = everyMember(ledger);
    expect(calls, 'a member was added to the boundary and not to this list').toHaveLength(5);

    for (const [name, call] of calls) {
      let returned: Promise<unknown> | undefined;
      expect(() => {
        returned = call();
      }, `${name} threw out of the call instead of rejecting, so a caller's .catch does not see it`).not.toThrow();
      await expect(returned!, `${name} answered instead of refusing`).rejects.toThrow(REFUSAL);
    }
  });

  /* RED WHEN: the getter answers a word instead of refusing: a record marked as a chain's by something that wrote
     nothing can never be unpicked. */
  it('refuses to say which ledger wrote a record, because it has written none', () => {
    const ledger = unconfiguredLedger(REFUSAL, 'chain');
    expect(() => ledger.wiring).toThrow(/cannot be answered/);
    expect(() => ledger.wiring).toThrow(/nothing has been written/);
  });

  it('describes itself as having no ledger rather than naming one', () => {
    expect(unconfiguredLedger(REFUSAL, 'chain').describe()).toContain('no ledger');
  });

  /* The commitment scheme is still the real one: two schemes in one product typecheck and boot until a proof is tried. */
  it('keeps the one commitment scheme even with nothing configured', () => {
    const w = unconfiguredWiring(REFUSAL);
    expect(w.commitments).toBe(wiring().commitments);
    expect(w.name).toBe(wiring().name);
  });
});

describe('the two halves cannot be assembled apart', () => {
  const scheme = { a: 1 };

  it('agrees when the scheme and the word are the same object and the same word', () => {
    expect(halvesDisagree({ name: 'chain', commitments: scheme }, { name: 'chain', commitments: scheme })).toBeNull();
  });

  /* RED WHEN: a ledger computing under another scheme is not refused, or the refusal stops saying which two disagree
     and that the money behind the leaves cannot be spent. */
  it('refuses when the ledger computes under a different scheme', () => {
    const said = halvesDisagree(
      { name: 'chain', commitments: { a: 1 } }, // equal, and not the same object
      { name: 'chain', commitments: scheme }
    );
    expect(said).not.toBeNull();
    expect(said).toContain('different scheme');
    expect(said).toContain('cannot be spent by the signers');
  });

  /* RED WHEN: a ledger stamping records with another word than the build's is not refused: such records stay unknown. */
  it('refuses when the ledger would mark records with the other word', () => {
    const said = halvesDisagree({ name: 'simulated', commitments: scheme }, { name: 'chain', commitments: scheme });
    expect(said).toContain('"simulated"');
    expect(said).toContain('"chain"');
    expect(said).toContain('nothing can classify');
  });

  /** And the real assembly passes its own rule, which is what makes it worth having. */
  it("the assembled set carries the selector's own scheme and word", () => {
    const real = assembleFor(FACTS, noAddress);
    expect(real.commitments).toBe(wiring().commitments);
    expect(real.name).toBe(wiring().name);
  });
});
