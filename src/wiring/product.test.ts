/**
 * What a person is told when the product has not been told which chain it is on: the cause whole, never a stack, and
 * no half start or silent fallback; the rules are pure, so each case plants its change in an argument.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { AccountOpening, Ledger, RunProposal, SignerRef, StateChange } from '../core/ledger.js';
import { theNetwork } from '../midnight/network.js';
import { ContractBook } from './account-contract.js';
import { type Deployment, deploymentRecordPath, storeDir } from './deployment.js';
import {
  assembleFor,
  CANNOT_START,
  halvesDisagree,
  startProduct,
  startupRefusal,
  unconfiguredLedger,
  unconfiguredProofSystem,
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
  nodeUrl: 'https://node.invalid',
  proverUrl: 'http://127.0.0.1:1', // not-a-secret: a port nothing listens on
  sealedStateRoot: join(tmpdir(), 'mn-s97-sealed'),
  privateStateId: 'confidential-accounts-test',
  zkConfigPath: join(tmpdir(), 'mn-s97-zk'),
  vaultZkConfigPath: join(tmpdir(), 'mn-s97-zk-vault')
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
      'no proof server is configured, and there is deliberately no default, because ' +
      'a deployment that guesses wrong comes up looking healthy and fails at the first round.';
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
  /* A fresh network has no deployment record (every company is founded from its signer's browser): the refusal is the
     proof server's, the next fact with no default, and asks for no deploy. */
  it('with no record, refuses for the proof server and not for a deploy', () => {
    const root = mkdtempSync(join(tmpdir(), 'mn-s97-empty-'));
    const started = startProduct(noAddress, root, {});

    expect(started.started).toBe(false);
    if (started.started) return;

    expect(started.refusal).toContain(CANNOT_START);
    expect(started.refusal).toContain('proof server');
    expect(started.refusal).not.toContain(deploymentRecordPath(root, NETWORK));
  });

  it('and with no record and a proof server, it starts with no address of its own', () => {
    const root = mkdtempSync(join(tmpdir(), 'mn-s97-norecord-'));
    const started = startProduct(noAddress, root, { MIDNIGHT_PROVER_URL: 'http://127.0.0.1:1' });
    expect(started.started, started.started ? '' : started.refusal).toBe(true);
    if (!started.started) return;
    expect(started.deployment.contractAddress).toBeNull();
    expect(started.wiring.name).toBe('chain');
  });

  /* RED WHEN: the refusal is wired to the first check only, so with the record in place it repeats the fixed problem. */
  it('moves on to the next missing fact rather than repeating the first', () => {
    const root = mkdtempSync(join(tmpdir(), 'mn-s97-record-'));
    mkdirSync(storeDir(root, NETWORK), { recursive: true });
    writeFileSync(
      deploymentRecordPath(root, NETWORK),
      JSON.stringify({ network: NETWORK, contractAddress: '0200aabb' })
    );

    const started = startProduct(noAddress, root, {});
    expect(started.started).toBe(false);
    if (started.started) return;

    expect(started.refusal).toContain('proof server');
    expect(started.refusal, 'the refusal is still talking about the record, which is now present').not.toContain(
      'there is nothing for the product to talk to'
    );
  });

  /* The positive control: without it every case above would pass against a startProduct that always refused. Nothing
     is dialled: the ledger's providers are a thunk. */
  it('and it starts when the four facts are there', () => {
    const root = mkdtempSync(join(tmpdir(), 'mn-s97-full-'));
    mkdirSync(storeDir(root, NETWORK), { recursive: true });
    writeFileSync(
      deploymentRecordPath(root, NETWORK),
      JSON.stringify({ network: NETWORK, contractAddress: '0200aabb' })
    );

    const started = startProduct(noAddress, root, { MIDNIGHT_PROVER_URL: 'http://127.0.0.1:1' });
    expect(started.started, started.started ? '' : started.refusal).toBe(true);
    if (!started.started) return;

    expect(started.deployment.contractAddress).toBe('0200aabb');
    expect(started.wiring.name).toBe('chain');
    /* One scheme, taken off the selector and never restated here. */
    expect(started.wiring.commitments).toBe(wiring().commitments);
  });
});

const BY: SignerRef = { signerId: 'a signer', leaf: '00' };
const CHANGE: StateChange = { asset: '00'.repeat(32), amount: 1n, batchDigest: '00', salt: '00' };
const RUN: RunProposal = { root: '00', payees: 1n, opensAt: 0n, closesAt: 1n, vault: '00' };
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
  ['fetch', () => ledger.fetch('a', 0)],
  ['propose', () => ledger.propose('a', '00', CHANGE, BY, '00')],
  ['proposeRun', () => ledger.proposeRun('a', RUN, CHANGE, BY)],
  ['approve', () => ledger.approve('a', '00', BY)],
  ['cancel', () => ledger.cancel('a', '00', BY)],
  ['removeSigner', () => ledger.removeSigner('a', '00', '00', BY)],
  ['setThreshold', () => ledger.setThreshold('a', 2, '00', BY)],
  ['setVaultThreshold', () => ledger.setVaultThreshold('a', '00', 2, '00', BY)]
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
    expect(calls).toHaveLength(12);
  });

  /* RED WHEN: a member throws out of the call, so a caller's `.catch` misses the refusal and it becomes a crash. */
  it('every member rejects, and none of them throws out of the call', async () => {
    const ledger = unconfiguredLedger(REFUSAL, 'chain');
    /* Called one at a time, so a member that throws before returning fails here and not while a list is built; one that
       answers instead of refusing fails the second assertion. */
    const calls = everyMember(ledger);
    expect(calls, 'a member was added to the boundary and not to this list').toHaveLength(12);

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
    expect(unconfiguredProofSystem(REFUSAL).describe()).toContain('no proof system');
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
