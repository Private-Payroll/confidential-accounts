/** What a ledger says about fees follows who is in the fee payer seat, through the wiring that ships too. */
import { NETWORK } from 'midnight-identity/network';
import type { Contract as Vault } from 'vaults-contracts/vault';
import { paysNoFees } from 'vaults-core/midnight/fee-seat.js';
import type * as LedgerModule from 'vaults-core/midnight/ledger.js';
import {
  type FeeSponsor,
  type MidnightConfig,
  MidnightLedger,
  type SealedStateStore
} from 'vaults-core/midnight/ledger.js';
import { VaultLedger } from 'vaults-core/midnight/vault-ledger.js';
import type { NotePool } from 'vaults-core/midnight/vault-note-pool.js';
import { accountProvidersAnswering, providersAnswering } from 'vaults-core/testing/account-providers-a-test-hands.js';
import type { Built } from 'vaults-core/wiring/what-the-chain-wiring-builds.test-support.js';
import { describe, expect, it, vi } from 'vitest';

import { UNBOUND_VAULT } from '../testing/the-unbound-vault.js';
import { ContractBook } from '../wiring/account-contract.js';
import { chainLedger } from '../wiring/chain.js';
import type { Deployment } from '../wiring/deployment.js';

const built = vi.hoisted((): Built[] => []);
vi.mock('vaults-core/midnight/ledger.js', async (importOriginal) => {
  const { recordingWhatIsBuilt } = await import('vaults-core/wiring/what-the-chain-wiring-builds.test-support.js');
  return recordingWhatIsBuilt(await importOriginal<typeof LedgerModule>(), built);
});

const payer = (over: Partial<FeeSponsor> = {}): FeeSponsor => ({
  addFeeAndFinalise: async (tx) => tx,
  submit: async () => ({ ref: 'r', at: '' }),
  release: async () => undefined,
  payingFor: () => undefined,
  capacity: async () => ({ dust: 0n, night: 0n }),
  ...over
});
const standIn = (): FeeSponsor => ({ ...payer(), paysNothing: true });

const cfg: MidnightConfig = {
  networkId: 'preview',
  nodeUrl: 'https://rpc.example',
  indexerUrl: '',
  indexerWsUrl: '',
  proverUrl: '',
  zkConfigPath: '',
  privateStateId: 'p'
};
const noBlobs: SealedStateStore = { put: async () => undefined, get: async () => null };
const notReached = (what: string) => async (): Promise<never> => {
  throw new Error(`the note pool was ${what}, and describing a ledger reaches no pool`);
};
const noPool: NotePool = { load: notReached('loaded'), save: notReached('saved'), create: notReached('created') };

describe('who is in the fee payer seat', () => {
  /* RED WHEN: the mark is ignored, so the refusing stand-in counts as somebody paying. */
  it('the stand-in and an empty seat pay nothing; anything else is a fee payer', () => {
    expect(paysNoFees(standIn())).toBe(true);
    expect(paysNoFees(undefined)).toBe(true);
    expect(paysNoFees(null)).toBe(true);
    expect(paysNoFees(payer())).toBe(false);
  });

  /* RED WHEN: `MidnightLedger.describe` goes back to one sentence whatever it was given. */
  it('the chain ledger says which it has', () => {
    const over = (s: FeeSponsor) =>
      new MidnightLedger(
        cfg,
        s,
        noBlobs,
        async () => null,
        async () => accountProvidersAnswering(),
        undefined
      ).describe();
    expect(over(standIn())).toMatch(/with no fee payer, so nothing can be written/);
    expect(over(payer())).toMatch(/with fees paid by the fee payer it was given/);
    expect(over(standIn())).not.toMatch(/sponsored/);
  });

  /* RED WHEN: `MidnightLedger.describe` names the node with the query its address carries, so a project token reaches whoever reads it. */
  it('the chain ledger names its node without the project token in its address', () => {
    const said = new MidnightLedger(
      { ...cfg, nodeUrl: 'https://rpc.example/node?project_id=never-shown' },
      payer(),
      noBlobs,
      async () => null,
      async () => accountProvidersAnswering(),
      undefined
    ).describe();
    expect(said).toContain('https://rpc.example/node');
    expect(said).not.toMatch(/never-shown|project_id/);
  });

  /* RED WHEN: `VaultLedger.describe` reads the seat's truthiness again. */
  it('and so does the vault client', () => {
    const over = (s: FeeSponsor) =>
      new VaultLedger(
        cfg,
        s,
        async () => providersAnswering<Vault<unknown>>(),
        UNBOUND_VAULT,
        noPool,
        '/nowhere'
      ).describe();
    expect(over(standIn())).toMatch(/with no fee payer;/);
    expect(over(payer())).toMatch(/with fees paid by the fee payer it was given;/);
    expect(over(standIn())).toMatch(/pinned by the vault on chain/);
  });

  /* RED WHEN: the stand-in the chain wiring puts in the seat stops carrying the mark, so the ledger under a read-only deployment says it has a fee payer. */
  it('the ledger under a deployment that cannot pay says it has no fee payer', () => {
    const d: Deployment = {
      network: NETWORK,
      contractAddress: 'bcb61fef',
      indexerUrl: 'https://indexer.example',
      indexerWsUrl: 'wss://indexer.example',
      nodeUrl: 'https://rpc.example',
      proverUrl: 'http://prover.invalid:1',
      sealedStateRoot: '/nowhere/sealed',
      privateStateId: 'p',
      zkConfigPath: '/nowhere/managed',
      vaultZkConfigPath: '/nowhere/managed-vault'
    };
    built.length = 0;
    chainLedger(d, new ContractBook(async () => null, 'chain'));
    expect(built.map(({ ledger }) => ledger.describe())).toEqual([
      expect.stringMatching(/with no fee payer, so nothing can be written/)
    ]);
  });
});
