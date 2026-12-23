/** Writes over one fee payer run one at a time: the fee payer keeps whose transaction it pays for on itself, so two at
 * once would file the first company's fee against the second, wrongly and beyond recovery from a shielded transaction. */
import { NETWORK } from 'midnight-identity/network';
import type { AccountOpening } from 'vaults-core/core/ledger.js';
import { sponsorWalletStandIn } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import type { LedgerUnderneath } from 'vaults-core/midnight/ledger.js';
import type { FeeSponsor } from 'vaults-core/midnight/ledger.js';
import { WalletFeeSponsor } from 'vaults-core/midnight/sponsor.js';
import type { SponsoredFee } from 'vaults-core/midnight/sponsored-fees.js';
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

const capabilityWith = (sponsor: FeeSponsor): WriteCapability => ({
  maintenanceAuthority: { kind: 'unmaintainable' },
  compiled: COMPILED,
  customer: {
    coinPublicKey: () => 'not-a-secret: a test literal',
    encryptionPublicKey: () => 'not-a-secret: a test literal',
    balanceOwnLegs: async (tx) => tx,
    release: async () => undefined
  },
  sponsor,
  storagePassword: async () => 'not-a-secret: a test literal'
});

const OPENING: AccountOpening = {
  signerLeaves: [],
  threshold: 1,
  assetBlinding: '00',
  sealedState: { keyEpoch: 0, sealed: { iv: '', tag: '', body: '' } }
};

/** A promise and the function that settles it, so a test decides when a write finishes. */
const gate = () => {
  let open!: () => void;
  let fail!: (e: Error) => void;
  const p = new Promise<void>((res, rej) => {
    open = res;
    fail = rej;
  });
  return { p, open, fail };
};
const tick = () => new Promise((r) => setTimeout(r, 5));

const namingSponsor = (named: string[]): FeeSponsor => ({
  addFeeAndFinalise: async (tx) => tx,
  submit: async () => ({ ref: 'tx', at: '' }),
  release: async () => undefined,
  payingFor: (id) => {
    named.push(id);
  },
  capacity: async () => ({ dust: 0n, night: 0n })
});

/** A ledger underneath whose opening of `a` waits on `first`, recording each account it reaches. */
const holdingTheFirst = (first: Promise<void>, reached: string[] = []): LedgerUnderneath =>
  aLedgerUnderneath({
    open: async (id) => {
      reached.push(id);
      if (id === 'a') await first;
      return { ref: id, at: '' };
    }
  });

describe('writes over one fee payer wait their turn', () => {
  /** RED WHEN: `write` calls `go()` directly instead of waiting behind the lane. */
  it('the second write is not named or started until the first has settled', async () => {
    const named: string[] = [];
    const reached: string[] = [];
    const first = gate();
    const ledger = new ChainLedger(holdingTheFirst(first.p, reached), DEPLOYMENT, capabilityWith(namingSponsor(named)));

    const a = ledger.open('a', OPENING);
    const b = ledger.open('b', OPENING);
    await tick();
    expect(reached, 'the second write reached the ledger while the first was running').toEqual(['a']);
    expect(named, 'the second company was named while the first was being paid for').toEqual(['a']);

    first.open();
    await expect(a).resolves.toEqual({ ref: 'a', at: '' });
    await expect(b).resolves.toEqual({ ref: 'b', at: '' });
    expect(reached).toEqual(['a', 'b']);
    expect(named).toEqual(['a', 'b']);
  });

  /** RED WHEN: the lane is kept on the ledger object rather than keyed on the fee payer. */
  it('two ledgers over the same fee payer queue behind each other', async () => {
    const reached: string[] = [];
    const first = gate();
    const inner = holdingTheFirst(first.p, reached);
    const capability = capabilityWith(namingSponsor([]));
    const one = new ChainLedger(inner, DEPLOYMENT, capability);
    const two = new ChainLedger(inner, DEPLOYMENT, capability);

    const a = one.open('a', OPENING);
    const b = two.open('b', OPENING);
    await tick();
    expect(reached, 'a second ledger over the same wallet did not wait').toEqual(['a']);
    first.open();
    await Promise.all([a, b]);
    expect(reached).toEqual(['a', 'b']);
  });

  /** RED WHEN: the lane stores the write's own promise, so a failed write rejects those behind it with its error. */
  it('a write that fails lets the next one go, and keeps its own error', async () => {
    const named: string[] = [];
    const first = gate();
    const ledger = new ChainLedger(holdingTheFirst(first.p), DEPLOYMENT, capabilityWith(namingSponsor(named)));

    const a = ledger.open('a', OPENING);
    const b = ledger.open('b', OPENING);
    first.fail(new Error('the proof server went away'));
    await expect(a).rejects.toThrow('the proof server went away');
    await expect(b).resolves.toEqual({ ref: 'b', at: '' });
    expect(named).toEqual(['a', 'b']);
  });

  /** RED WHEN: the queue is removed, and the first payment is recorded against the second company. */
  it('two companies created at once are each recorded against their own payment', async () => {
    const records: SponsoredFee[] = [];
    let n = 0;
    const wallet = sponsorWalletStandIn({
      handleOf: (tx: unknown) => tx,
      ledgerTransactionOf: (tx: unknown) => tx,
      estimateFee: async () => 100n,
      balanceFinalizedTransaction: async (tx: unknown) => ({ recipe: tx }),
      /* Declares no DUST spent, and still reads as the id it was balanced for. */
      finalizeRecipe: async (r: { recipe: unknown }) => ({ intents: new Map(), toString: () => String(r.recipe) }),
      submitTransaction: async (tx: unknown) => `ref-${String(tx)}`,
      revert: async () => undefined,
      paidFee: async (ref: string) => (ref === 'ref-a' ? 90n : 80n),
      balances: async () => ({ dust: 0n, night: 0n }),
      lifecycle: async () => []
    });
    const sponsor = new WalletFeeSponsor(wallet, { perTransaction: 1_000n }, undefined, {
      record: (e) => {
        records.push(e);
      }
    });

    const inner = aLedgerUnderneath({
      open: async (id) => {
        const finalised = await sponsor.addFeeAndFinalise(id, new Date(Date.now() + 60_000));
        n++;
        await tick();
        await tick();
        return sponsor.submit(finalised);
      }
    });
    const ledger = new ChainLedger(inner, DEPLOYMENT, capabilityWith(sponsor));
    await Promise.all([ledger.open('a', OPENING), ledger.open('b', OPENING)]);

    expect(n).toBe(2);
    const byRef = Object.fromEntries(records.map((r) => [r.ref, r]));
    expect(byRef['ref-a']?.company, 'the first payment was filed against another company').toBe('a');
    expect(byRef['ref-b']?.company).toBe('b');
    expect(String(byRef['ref-a']?.actual)).toBe('90');
  });
});
