/** The vault as the chain holds it, read on this device by the worker's own read over a stood-in indexer. */
import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import {
  SerializedContractState,
  SerializedLedgerParameters,
  SerializedZswapChainState
} from '@midnightntwrk/midnight-js-types';
import * as vaultModule from 'vaults-contracts/vault';
import { describe, expect, it, vi } from 'vitest';

import { workerDepsWith } from './testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { vaultAsDeployed } from './vault-as-deployed.js';
import {
  accountAtOneBlockOver,
  atOneBlockOver,
  type BlockReader,
  readAccountCallChain,
  readVaultOnChain,
  type VaultChainSource,
  vaultChainSourceAt
} from './vault-on-chain-here.js';
import {
  ACCOUNT,
  aClient,
  anIndexer,
  aVault,
  bytes,
  bytesOf,
  d,
  INDEXER,
  KEY,
  NOTE,
  onChain,
  VAULT
} from './vault-on-chain-here.test-support.js';

/* The block a stand-in indexer reader names, and the hash a read was asked at. */
type At = Parameters<BlockReader['queryContractState']>[1];
const hashOf = (at: At): string => (at?.type === 'blockHash' ? at.blockHash : 'no block named');
const BLOCK = { hash: 'b7'.repeat(32), height: 1, protocolVersion: 1 };
/** Real states as the indexer package hands them, each told apart by its bytes: the account's is a contract's first. */
const SERVED = {
  zswap: SerializedZswapChainState.fromBytes('v9', new L.ZswapChainState().serialize()),
  vault: SerializedContractState.fromBytes('v9', aVault({ notes: [NOTE], started: true }).serialize()),
  account: SerializedContractState.fromBytes('v9', new runtime.ContractState().serialize()),
  parameters: SerializedLedgerParameters.fromBytes('v9', L.LedgerParameters.initialParameters().serialize()),
  otherParameters: SerializedLedgerParameters.fromBytes('v9', L.LedgerParameters.initialParameters().serialize())
};
/** A decoded state's `operation`, which the indexer's own read of a state does not carry. */
const operationOf = (s: unknown): unknown =>
  typeof s === 'object' && s !== null && 'operation' in s ? s.operation : undefined;

describe('THE VAULT, READ ON THIS DEVICE', () => {
  it('READS THE STATE, THE NOTES, EVERY COIN EVER MADE FOR IT AND WHETHER IT IS STARTED, OFF THE STATE THE INDEXER SERVES, AND NEVER WHO HOLDS IT', async () => {
    const served = aVault({ notes: [NOTE], started: true });
    const read = await readVaultOnChain(d, anIndexer(served), VAULT);
    if (!read.onChain) throw new Error('read as absent');
    /* RED WHEN: the notes are read off another field, or not read at all. */
    expect(read.notes).toEqual([NOTE]);
    expect(read.notesFromThisBuild).toBe(true);
    /* RED WHEN: the read money goes in and out on carries who holds the vault, which no payment or deposit waits on. */
    expect(Object.keys(read)).not.toContain('authority');
    /* RED WHEN: a vault whose secret is set and every copy written reads as not started. */
    expect(read.started).toBe(true);
    expect(read.account).toBe(ACCOUNT);
    /* RED WHEN: an output made for another contract is counted as one of this vault's coins. */
    expect(read.everCreated).toEqual(['f0'.repeat(32)]);
    /* The state is handed on exactly as served, so what a deposit is built against is what the chain holds. */
    expect(read.state).toBe(Buffer.from(served.serialize()).toString('base64'));
  });

  it('A VAULT WHOSE FIRST SECRET IS NOT SET READS AS NOT STARTED, AND AN EMPTY ONE HOLDS NO NOTES', async () => {
    const read = await readVaultOnChain(d, anIndexer(aVault({ notes: [], started: false })), VAULT);
    /* RED WHEN: `started` is read as true for a vault fresh from its deploy - money then goes into a vault no one can pay out of. */
    expect(read).toMatchObject({ onChain: true, started: false, notes: [] });
  });

  it('AN ADDRESS THE INDEXER HOLDS NO STATE FOR IS NO VAULT, NEVER AN EMPTY ONE, AND ITS HISTORY IS NOT ASKED', async () => {
    const asked: string[] = [];
    /* RED WHEN: a missing state - the reader answers either null or nothing - is read as a vault with no notes. */
    expect(await readVaultOnChain(d, anIndexer(null, asked), VAULT)).toEqual({ onChain: false });
    expect(await readVaultOnChain(d, anIndexer(undefined, asked), VAULT)).toEqual({ onChain: false });
    expect(asked).toEqual([`state of ${VAULT.slice(0, 4)}`, `state of ${VAULT.slice(0, 4)}`]);
  });

  it('NOTES ARE NOT HANDED ON FROM A LEDGER OF ANOTHER SHAPE, AND THE READ SAYS WHY', async () => {
    const read = await readVaultOnChain(d, anIndexer(aVault({ notes: [NOTE], started: false, fewer: true })), VAULT);
    /* RED WHEN: the notes of a state laid out another way are handed on - they are then whatever field sits in their place. */
    expect(read).toMatchObject({ onChain: true, notesFromThisBuild: false });
    expect(read).not.toHaveProperty('notes');
    expect(onChain(read).notesWhy).toMatch(/ledger fields/);
  });

  it("A STATE THAT IS NOT A VAULT'S READS AS NOT STARTED, PINNED TO NO ACCOUNT, AND WITH NO NOTES", async () => {
    const read = await readVaultOnChain(d, anIndexer(new runtime.ContractState()), VAULT);
    /* RED WHEN: a state the vault's ledger cannot be read from reads as started, or as pinned to an account. */
    expect(read).toMatchObject({ onChain: true, started: false, account: null, notesFromThisBuild: false });
    expect(read).not.toHaveProperty('notes');
  });

  it("THE READ CARRIES THE SECRET'S COMMITMENT AND THE SPLIT JOURNAL THE VAULT HOLDS, AND NEITHER FROM A LEDGER OF ANOTHER SHAPE", async () => {
    const read = await readVaultOnChain(
      d,
      anIndexer(aVault({ notes: [NOTE], started: true, split: ['5e'.repeat(32), '3a'.repeat(32)] })),
      VAULT
    );
    /* RED WHEN: the commitment or the split journal is read off another field, or not read: a split's pieces are then named by nothing. */
    expect(read).toMatchObject({
      nonceCommitment: Buffer.from(
        vaultModule.pureCircuits.secretCommitmentOf(bytes(VAULT), bytes('51'.repeat(32)))
      ).toString('hex'),
      splitJournal: [['5e'.repeat(32), '3a'.repeat(32)]]
    });
    const other = await readVaultOnChain(d, anIndexer(aVault({ notes: [NOTE], started: true, fewer: true })), VAULT);
    /* RED WHEN: a ledger of another shape hands on a commitment or a split journal, which would be whatever field sits there, or an empty one. */
    expect(other).not.toHaveProperty('nonceCommitment');
    expect(other).not.toHaveProperty('splitJournal');
  });

  it('A HISTORY THAT CANNOT BE READ IN FULL REFUSES THE READ', async () => {
    const broken: VaultChainSource = {
      ...anIndexer(aVault({ notes: [], started: true })),
      transactions: {
        of: async () => {
          throw new Error('the indexer did not answer');
        }
      }
    };
    /* RED WHEN: an unreadable history is read as a vault that never held a coin. */
    await expect(readVaultOnChain(d, broken, VAULT)).rejects.toThrow(/the indexer did not answer/);
  });

  it('THE PAGE ASKS ITS VAULT WORKER, WHICH READS AT THE INDEXER THE WALLET NAMED AND NOWHERE ELSE', async () => {
    const at: unknown[] = [];
    const asked: string[] = [];
    const client = aClient(() => anIndexer(aVault({ notes: [NOTE], started: true }), asked), at);
    const read = await client.vaultOnChain({ vault: VAULT, indexer: INDEXER });
    /* RED WHEN: the worker reads at any endpoint but the one the page was handed by the wallet. */
    expect(at).toEqual([INDEXER]);
    expect(asked).toEqual([`state of ${VAULT.slice(0, 4)}`, `history of ${VAULT.slice(0, 4)}`]);
    expect(read).toMatchObject({ onChain: true, notes: [NOTE], started: true });
  });

  it("WHAT A STEP OUT OF THE VAULT IS BUILT ON IS READ BY THE WORKER AT THE WALLET'S INDEXER, BOTH CONTRACTS AT ONE BLOCK", async () => {
    const at: unknown[] = [];
    const asked: string[] = [];
    const state = aVault({ notes: [NOTE], started: true });
    const chain = await aClient(() => anIndexer(state, asked), at).chainAtOneBlock({
      vault: VAULT,
      account: ACCOUNT,
      indexer: INDEXER
    });
    /* RED WHEN: the worker reads the block anywhere but at the indexer the page was handed by the wallet. */
    expect(at).toEqual([INDEXER]);
    /* RED WHEN: the account read is any but the one the page named, or the vault any but the one asked. */
    expect(asked).toEqual([`block for ${VAULT.slice(0, 4)} and ${ACCOUNT.slice(0, 4)}`]);
    const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
    /* RED WHEN: any of the four is taken from somewhere but the one block read, or two of them are swapped. */
    expect(chain).toEqual({
      blockHash: 'b1'.repeat(32),
      vaultState: b64(state.serialize()),
      zswapState: b64(bytesOf('zswap').serialize()),
      parameters: b64(bytesOf('parameters').serialize()),
      accountState: b64(bytesOf('account').serialize())
    });
    /* RED WHEN: a block that holds no vault is answered as an empty one rather than as not read yet. */
    expect(
      await aClient(() => anIndexer(null, []), []).chainAtOneBlock({ vault: VAULT, account: ACCOUNT, indexer: INDEXER })
    ).toBeNull();
  });

  it('THE INDEXER IS ASKED FOR ONE BLOCK FIRST, AND BOTH CONTRACTS ARE READ AS OF THAT BLOCK; A CONTRACT IT HOLDS AT NONE IS NOT READ YET', async () => {
    const asked: string[] = [];
    /* A stand-in for the indexer package's reader, answering only the three reads asked of it. */
    const reader = (o: { block?: boolean; vault?: boolean; account?: boolean } = {}): BlockReader => ({
      queryBlock: async () => {
        asked.push('block');
        return o.block === false ? null : BLOCK;
      },
      queryZSwapAndContractState: async (address: string, at: At) => {
        asked.push(`tree, state and parameters of ${address.slice(0, 4)} at ${hashOf(at).slice(0, 4)}`);
        return o.vault === false
          ? null
          : {
              protocolVersion: 1,
              zswapChainState: SERVED.zswap,
              contractState: SERVED.vault,
              ledgerParameters: SERVED.parameters
            };
      },
      queryContractState: async (address: string, at: At) => {
        asked.push(`state of ${address.slice(0, 4)} at ${hashOf(at).slice(0, 4)}`);
        return o.account === false
          ? null
          : { protocolVersion: 1, contractState: SERVED.account, ledgerParameters: SERVED.otherParameters };
      }
    });
    const read = await atOneBlockOver(reader(), VAULT, ACCOUNT);
    /* RED WHEN: either contract is read at any moment but the block named first, or the account read is not the one asked. */
    expect(asked).toEqual([
      'block',
      `tree, state and parameters of ${VAULT.slice(0, 4)} at b7b7`,
      `state of ${ACCOUNT.slice(0, 4)} at b7b7`
    ]);
    /* RED WHEN: the three the vault's read answers are taken in any other order, or the parameters off the account's read. */
    expect([
      read!.blockHash,
      ...[read!.zswap, read!.vault, read!.parameters, read!.account].map((b) => b.serialize())
    ]).toEqual([
      'b7'.repeat(32),
      ...[SERVED.zswap, SERVED.vault, SERVED.parameters, SERVED.account].map((b) => b.serialize())
    ]);
    expect(read!.parameters).toBe(SERVED.parameters);
    /* RED WHEN: a block, a vault or an account the indexer does not hold is answered as anything but not read yet. */
    for (const o of [{ block: false }, { vault: false }, { account: false }])
      expect(await atOneBlockOver(reader(o), VAULT, ACCOUNT), JSON.stringify(o)).toBeNull();
  });

  it("A CONTRACT'S STATE AND ITS DEPLOY ARE THE STATES THE INDEXER READ, DECODED HERE, AND ONE IT HOLDS NONE OF IS NOT READ YET", async () => {
    const held = new runtime.ContractState();
    const served = { protocolVersion: 1, contractState: SerializedContractState.fromBytes('v9', held.serialize()) };
    const asked: string[] = [];
    vi.resetModules();
    vi.doMock('./public-data.js', async (original) => ({
      ...(await original<object>()),
      publicDataProviderFor: async () => ({
        queryContractState: async (address: string, at?: { readonly blockHash: string }) => {
          asked.push(`state of ${address.slice(0, 4)}${at === undefined ? '' : ` at ${at.blockHash.slice(0, 4)}`}`);
          return address === VAULT ? served : null;
        }
      })
    }));
    vi.doMock('vaults-core/midnight/contract-deploy-block.js', () => ({
      deployBlockOf: async (url: string, address: string) => {
        asked.push(`deploy block of ${address.slice(0, 4)} at ${url}`);
        return 'b5'.repeat(32);
      }
    }));
    try {
      const { vaultChainSourceAt: sourceAt } = await import('./vault-on-chain-here.js');
      const source = sourceAt(INDEXER);
      const state = await source.contractState(VAULT);
      const deploy = await source.deployState(VAULT);
      /* RED WHEN: a state is handed on as the indexer's read, which has no maintenance authority or circuits to check, rather than decoded. */
      expect(typeof operationOf(state)).toBe('function');
      expect(typeof operationOf(deploy)).toBe('function');
      expect(state!.serialize()).toEqual(held.serialize());
      /* RED WHEN: a contract the indexer holds no state or deploy for is answered as anything but not read yet. */
      expect(await source.contractState(ACCOUNT)).toBeNull();
      expect(await source.deployState(ACCOUNT)).toBeNull();
      expect(asked).toEqual([
        `state of ${VAULT.slice(0, 4)}`,
        `state of ${VAULT.slice(0, 4)}`,
        `deploy block of ${VAULT.slice(0, 4)} at ${INDEXER.indexerWsUri}`,
        `state of ${VAULT.slice(0, 4)} at b5b5`,
        `state of ${ACCOUNT.slice(0, 4)}`,
        `state of ${ACCOUNT.slice(0, 4)}`
      ]);
    } finally {
      vi.doUnmock('./public-data.js');
      vi.doUnmock('vaults-core/midnight/contract-deploy-block.js');
      vi.resetModules();
    }
  });

  it("WHAT A CALL TO THE ACCOUNT ALONE IS BUILT ON - ITS STATE AND THE LEDGER'S PARAMETERS AT ONE BLOCK - IS READ AT THE WALLET'S INDEXER", async () => {
    const asked: string[] = [];
    const reader = (o: { block?: boolean; account?: boolean } = {}): BlockReader => ({
      queryBlock: async () => {
        asked.push('block');
        return o.block === false ? null : BLOCK;
      },
      queryZSwapAndContractState: async (address: string, at: At) => {
        asked.push(`tree, state and parameters of ${address.slice(0, 4)} at ${hashOf(at).slice(0, 4)}`);
        return o.account === false
          ? null
          : {
              protocolVersion: 1,
              zswapChainState: SERVED.zswap,
              contractState: SERVED.account,
              ledgerParameters: SERVED.parameters
            };
      },
      queryContractState: async () => {
        asked.push('a state alone');
        return null;
      }
    });
    const read = await accountAtOneBlockOver(reader(), ACCOUNT);
    /* RED WHEN: the account is read at any moment but the block named first, or its parameters from another read. */
    expect(asked).toEqual(['block', `tree, state and parameters of ${ACCOUNT.slice(0, 4)} at b7b7`]);
    expect([read!.blockHash, read!.account.serialize(), read!.parameters.serialize()]).toEqual([
      'b7'.repeat(32),
      SERVED.account.serialize(),
      SERVED.parameters.serialize()
    ]);
    /* RED WHEN: a block or an account the indexer does not hold is answered as anything but not read yet. */
    for (const o of [{ block: false }, { account: false }])
      expect(await accountAtOneBlockOver(reader(o), ACCOUNT), JSON.stringify(o)).toBeNull();
    const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
    const source: VaultChainSource = {
      ...anIndexer(null),
      accountAtOneBlock: (a: string) => accountAtOneBlockOver(reader(), a)
    };
    /* RED WHEN: the call state crosses as anything but the block and base64 of the two it was read as. */
    expect(await readAccountCallChain(source, ACCOUNT)).toEqual({
      blockHash: 'b7'.repeat(32),
      accountState: b64(SERVED.account.serialize()),
      parameters: b64(SERVED.parameters.serialize())
    });
    /* RED WHEN: a source that cannot read the account alone is answered as an account at no block. */
    await expect(readAccountCallChain(anIndexer(null), ACCOUNT)).rejects.toThrow(/cannot read the company's account/);
  });

  it("A TRANSACTION'S EVENTS AND THE ONE THAT CREATED AN OUTPUT ARE READ BY THE WORKER AT THE WALLET'S INDEXER, ONLY THE VAULT'S OWN", async () => {
    const at: unknown[] = [];
    const client = aClient(() => anIndexer(aVault({ notes: [], started: true })), at);
    /* RED WHEN: an index crosses as anything but its decimal digits, or an event's owner is dropped on the way. */
    expect(await client.eventsOf({ transactionHash: 'e1'.repeat(32), indexer: INDEXER })).toEqual([
      {
        transactionHash: 'e1'.repeat(32),
        details: { tag: 'zswapOutput', commitment: 'f0'.repeat(32), contract: VAULT, mtIndex: '3' }
      },
      {
        transactionHash: 'e1'.repeat(32),
        details: { tag: 'zswapOutput', commitment: 'f1'.repeat(32), contract: 'cd'.repeat(32), mtIndex: '4' }
      }
    ]);
    expect(await client.createdBy({ vault: VAULT, commitment: 'f0'.repeat(32), indexer: INDEXER })).toMatchObject({
      transactionHash: 'e1'.repeat(32),
      events: [{ details: { mtIndex: '3' } }, { details: { mtIndex: '4' } }]
    });
    /* RED WHEN: an output another contract owns answers for this vault. */
    expect(await client.createdBy({ vault: VAULT, commitment: 'f1'.repeat(32), indexer: INDEXER })).toBeNull();
    expect(at).toEqual([INDEXER, INDEXER, INDEXER]);
  });

  it('READS WHAT THE VAULT HOLDS IN PUBLIC MONEY OFF THE SAME STATE, AND SAYS WHY WHEN IT CANNOT', async () => {
    const state = aVault({ notes: [], started: true });
    const token = 'ab'.repeat(32);
    const served = {
      serialize: () => state.serialize(),
      balance: new Map<unknown, bigint>([
        [{ tag: 'unshielded', raw: token }, 4_000_000n],
        [{ tag: 'shielded', raw: 'cd'.repeat(32) }, 9n]
      ])
    };
    /* RED WHEN: the vault's public money is not read off the state this device read, or a private entry is counted as public. */
    expect(await readVaultOnChain(d, anIndexer(served), VAULT)).toMatchObject({
      onChain: true,
      publicBalances: [{ token, amount: '4000000' }]
    });
    const unreadable = {
      serialize: () => state.serialize(),
      balance: new Map<unknown, bigint>([[{ tag: 'unshielded', raw: 'not a token' }, 1n]])
    };
    const read = await readVaultOnChain(d, anIndexer(unreadable), VAULT);
    /* RED WHEN: a balance that cannot be read is handed on as holding nothing. */
    expect(read).not.toHaveProperty('publicBalances');
    expect(onChain(read).publicBalancesWhy).toMatch(/Skipping it would understate/);
  });

  it("READS THE VAULT'S OWN RETIRED MARK, WHICH ITS DEPOSITS REFUSE ON, AND NONE FROM A LEDGER OF ANOTHER SHAPE", async () => {
    /* RED WHEN: the mark the vault's retire writes is not read, so a retired vault is read as taking deposits. */
    expect(
      await readVaultOnChain(d, anIndexer(aVault({ notes: [], started: true, retired: true })), VAULT)
    ).toMatchObject({ onChain: true, retired: true });
    expect(await readVaultOnChain(d, anIndexer(aVault({ notes: [], started: true })), VAULT)).toMatchObject({
      retired: false
    });
    /* RED WHEN: a mark read off a ledger of another shape is handed on as the vault's. */
    const other = await readVaultOnChain(d, anIndexer(aVault({ notes: [], started: true, fewer: true })), VAULT);
    expect(other).not.toHaveProperty('retired');
  });

  it("A VAULT'S DEPLOY IS READ FROM THE CHAIN AT ITS OWN ADDRESS, AND ONE THE CHAIN HOLDS NONE FOR IS NO VAULT THIS COMPANY CAN USE", async () => {
    const asked: string[] = [];
    const refusal = await vaultAsDeployed(
      workerDepsWith({}),
      { vault: VAULT, account: ACCOUNT, holders: { committee: [KEY], threshold: 1 } },
      anIndexer(null, asked)
    );
    /* RED WHEN: a vault with no deploy on the chain is read as born held, or its deploy is read anywhere but at its own address. */
    expect(refusal).toMatch(/the chain holds no deploy at this vault's address/);
    expect(asked).toEqual([`deploy of ${VAULT.slice(0, 4)}`]);
  });

  it('AN INDEXER ADDRESS THAT CANNOT BE READ OVER HTTP IS REFUSED BEFORE ANYTHING IS ASKED', () => {
    /* RED WHEN: the endpoints are taken as they come - a wallet's misreport is then read from, or fails somewhere less plain. */
    expect(() =>
      vaultChainSourceAt({ indexerUri: 'ftp://indexer.example', indexerWsUri: INDEXER.indexerWsUri })
    ).toThrow(/not an address this can read from over HTTP/);
    expect(() => vaultChainSourceAt({ indexerUri: '', indexerWsUri: '' })).toThrow(/did not say which indexer/);
  });
});
