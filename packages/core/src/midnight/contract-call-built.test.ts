import * as runtime from '@midnight-ntwrk/compact-runtime';
import { make } from '@midnightntwrk/compact-js/effect/CompiledContract';
import * as L from '@midnightntwrk/ledger-v9';
import * as midnightTypes from '@midnightntwrk/midnight-js-types';
import { Contract as VaultContract } from 'vaults-contracts/vault';
import { describe, expect, it } from 'vitest';

import { type CallMakers, contractCallsOf } from './contract-call-built.js';
import { SPENDS_NO_COIN } from './contract-calls.js';
import { accountModuleFor } from './contract-modules.js';
import { NO_KEY_FILES } from './no-key-files.test-support.js';
import { transactionSettingsFor } from './providers.js';

const COMPILED = make('Vault', VaultContract);
const NO_COINS: runtime.ZswapLocalState = {
  coinPublicKey: 'cpk',
  currentIndex: 0n,
  inputs: [],
  outputs: []
};
const bytesOf = (read: unknown): Uint8Array => {
  if (read instanceof L.Transaction) return read.serialize();
  throw new Error('the transaction was not read back as the ledger reads it');
};
const VAULT = 'ab'.repeat(32);
const ACCOUNT = 'cd'.repeat(32);
const BLOCK = 'b7'.repeat(32);
const STATE = new runtime.ContractState().serialize();
const ACCOUNT_STATE = new runtime.ContractState().serialize();
const PARAMETERS = L.LedgerParameters.initialParameters().serialize();
const ZSWAP = new L.ZswapChainState().serialize();
const unproven = () => midnightTypes.LedgerTransaction.seal('v9', 'Unproven', L.Transaction.fromParts('undeployed'));

type Builders = CallMakers['contracts'];
type CallHanded = Parameters<Builders['createUnprovenCallTxFromInitialStates']>;
type DeployHanded = Parameters<Builders['createUnprovenDeployTxFromVerifierKeys']>;

/** Midnight.js's builders, stood in: each records what it was handed and answers as Midnight.js does. */
const recording = () => {
  const handed: CallHanded[] = [];
  const deploys: DeployHanded[] = [];
  const contracts: Builders = {
    createUnprovenCallTxFromInitialStates: async (...asked) => {
      handed.push(asked);
      return { private: { unprovenTx: unproven(), nextZswapLocalState: NO_COINS, nextPrivateState: undefined } };
    },
    createUnprovenDeployTxFromVerifierKeys: async (...asked) => {
      deploys.push(asked);
      return {
        public: {
          contractAddress: VAULT,
          initialContractState: midnightTypes.SerializedContractState.fromBytes('v9', STATE)
        },
        private: { unprovenTx: unproven(), newCoins: [] }
      };
    }
  };
  const calls = contractCallsOf({
    contracts,
    types: midnightTypes,
    ledger: L,
    ContractState: runtime.ContractState,
    settingsFor: transactionSettingsFor,
    accountModuleFor
  });
  return { calls, handed, deploys };
};

const asked = {
  compiledContract: COMPILED,
  circuitId: 'deposit',
  contractAddress: VAULT,
  coinPublicKey: 'cpk',
  args: [1]
};

describe('a call built with Midnight.js', () => {
  it("IS BUILT ON THE BYTES THE PAGE READ, AS MIDNIGHT.JS'S OWN STATES, WITH THE SETTINGS OF THE NETWORK THE ASK NAMES", async () => {
    const { calls, handed } = recording();
    const built = await calls.buildCall(
      NO_KEY_FILES,
      { ...asked, network: 'preprod', read: { contract: STATE, zswap: ZSWAP, parameters: PARAMETERS } },
      'epk'
    );
    const [, options, , crossContract] = handed[0]!;
    /* RED WHEN: a state is handed over as the page's bytes, or as a decoded object, rather than as Midnight.js's serialized state. */
    expect(midnightTypes.SerializedContractState.isSerializedContractState(options.initialContractState)).toBe(true);
    expect(options.initialContractState.serialize()).toEqual(STATE);
    expect(options.initialZswapChainState.serialize()).toEqual(ZSWAP);
    expect(options.ledgerParameters.serialize()).toEqual(PARAMETERS);
    /* RED WHEN: the call is built for a network other than the one the ask names, or for none. */
    expect(options.config).toEqual(transactionSettingsFor('preprod'));
    expect([options.circuitId, options.contractAddress, options.args]).toEqual(['deposit', VAULT, [1]]);
    /* RED WHEN: a call that asks no other contract is handed a reader for one. */
    expect(crossContract).toBeUndefined();
    /* RED WHEN: what is proved is not Midnight.js's sealed handle, or the transaction read back is not that same one. */
    expect(midnightTypes.LedgerTransaction.isLedgerTransaction(built.private.unprovenTx)).toBe(true);
    expect(bytesOf(built.private.transaction)).toEqual(built.private.unprovenTx.serialize());
  });

  it('IS GIVEN AN EMPTY COMMITMENT TREE WHERE THE CALL MOVES NO COIN', async () => {
    const { calls, handed } = recording();
    await calls.buildCall(
      NO_KEY_FILES,
      { ...asked, network: 'undeployed', read: { contract: STATE, zswap: SPENDS_NO_COIN, parameters: PARAMETERS } },
      'epk'
    );
    /* RED WHEN: a call that moves no coin is built on some other tree. */
    expect(handed[0]![1].initialZswapChainState.serialize()).toEqual(ZSWAP);
  });

  it("IS NOT BUILT WHEN IT NAMES NEITHER THE CHAIN'S COMMITMENT TREE NOR THAT IT SPENDS NO COIN", async () => {
    const { calls, handed } = recording();
    const unnamed = { contract: STATE, zswap: ZSWAP, parameters: PARAMETERS };
    Reflect.deleteProperty(unnamed, 'zswap');
    /* RED WHEN: a call that left its tree out is built on an empty one, where a payment's coins cannot be found. */
    await expect(
      calls.buildCall(NO_KEY_FILES, { ...asked, network: 'undeployed', read: unnamed }, 'epk')
    ).rejects.toThrow(/neither the chain's commitment tree/);
    expect(handed).toHaveLength(0);
  });

  it('IS NOT BUILT WHEN IT NAMES NO COMPILED CONTRACT', async () => {
    const { calls, handed, deploys } = recording();
    const read = { contract: STATE, zswap: ZSWAP, parameters: PARAMETERS };
    /* RED WHEN: a call or a deploy with no contract to build it from is handed to Midnight.js. */
    await expect(
      calls.buildCall(NO_KEY_FILES, { ...asked, compiledContract: undefined, network: 'undeployed', read }, 'epk')
    ).rejects.toThrow(/names no compiled contract/);
    await expect(
      calls.buildDeploy(NO_KEY_FILES, 'cpk', { compiledContract: L.sampleSigningKey(), args: [] }, 'epk', 'preprod')
    ).rejects.toThrow(/names no compiled contract/);
    expect([handed, deploys]).toEqual([[], []]);
  });

  it('A DEPLOY CARRIES THE MAINTENANCE KEY IT IS GIVEN, AND A NEW ONE WHERE IT IS GIVEN NONE', async () => {
    const { calls, deploys } = recording();
    const signingKey = L.sampleSigningKey();
    const deploy = { compiledContract: COMPILED, args: [] };
    await calls.buildDeploy(NO_KEY_FILES, 'cpk', { ...deploy, signingKey }, 'epk', 'preprod');
    await calls.buildDeploy(NO_KEY_FILES, 'cpk', deploy, 'epk', 'preprod');
    await calls.buildDeploy(NO_KEY_FILES, 'cpk', deploy, 'epk', 'preprod');
    const keys = deploys.map(([, , options]) => options.signingKey);
    /* RED WHEN: the key a deploy names is not the one it is built with. */
    expect(keys[0]).toEqual(signingKey);
    /* RED WHEN: two deploys that name no key are held by one and the same key. */
    expect(new Set(keys.map((k) => k.value)).size).toBe(3);
  });

  it("A VAULT CIRCUIT THAT ASKS THE ACCOUNT READS THAT ACCOUNT ALONE, AT THE VAULT'S OWN BLOCK, WITH ITS ONE MODULE", async () => {
    const { calls, handed } = recording();
    await calls.buildCall(
      NO_KEY_FILES,
      {
        ...asked,
        circuitId: 'payout',
        network: 'undeployed',
        read: { contract: STATE, zswap: ZSWAP, parameters: PARAMETERS },
        account: { address: ACCOUNT.toUpperCase(), state: ACCOUNT_STATE, blockHash: BLOCK }
      },
      'epk'
    );
    const cross = handed[0]![3]!;
    expect(cross.blockHash).toBe(BLOCK);
    const read = (await cross.publicDataProvider.queryZSwapAndContractState(ACCOUNT, {
      type: 'blockHash',
      blockHash: BLOCK
    }))!;
    /* RED WHEN: the account's state is not the one read at the vault's block. */
    expect(read.contractState.serialize()).toEqual(ACCOUNT_STATE);
    expect(read.ledgerParameters.serialize()).toEqual(PARAMETERS);
    /* RED WHEN: any other contract, or the account at any other block, is answered: the vault would call into what the page never read. */
    expect(
      await cross.publicDataProvider.queryZSwapAndContractState(VAULT, { type: 'blockHash', blockHash: BLOCK })
    ).toBeNull();
    expect(
      await cross.publicDataProvider.queryZSwapAndContractState(ACCOUNT, {
        type: 'blockHash',
        blockHash: 'b8'.repeat(32)
      })
    ).toBeNull();
    expect(
      await cross.publicDataProvider.queryZSwapAndContractState(ACCOUNT, { type: 'blockHeight', blockHeight: 1 })
    ).toBeNull();
    expect(await cross.publicDataProvider.queryZSwapAndContractState(ACCOUNT)).toBeNull();
    /* RED WHEN: the reader handed over for the account answers any other read, which this page never made. */
    expect(() => cross.publicDataProvider.queryContractState(ACCOUNT)).toThrow(/nothing else/);
    /* RED WHEN: a module is offered for any contract but the company's account. */
    expect(cross.moduleProvider!.resolve(ACCOUNT)).toBeTypeOf('function');
    expect(cross.moduleProvider!.resolve(VAULT)).toBeUndefined();
  });

  it("A DEPLOY IS BUILT WITH THE NETWORK'S SETTINGS, AND ITS STARTING STATE AND TRANSACTION ARE READ BACK DECODED", async () => {
    const { calls, deploys } = recording();
    const built = await calls.buildDeploy(
      NO_KEY_FILES,
      'cpk',
      { compiledContract: COMPILED, args: [] },
      'epk',
      'preprod'
    );
    /* RED WHEN: a deploy is built for another network, or for none. */
    expect(deploys[0]![4]).toEqual(transactionSettingsFor('preprod'));
    expect(built.public.contractAddress).toBe(VAULT);
    /* RED WHEN: the starting state is handed on as bytes, which the one state assembly cannot read a circuit off. */
    expect(built.public.initialContractState).toBeInstanceOf(runtime.ContractState);
    expect(bytesOf(built.private.transaction)).toEqual(built.private.unprovenTx.serialize());
  });
});
