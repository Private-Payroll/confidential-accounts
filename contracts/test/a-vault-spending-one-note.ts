/** A test's vault, compiled and called in this process, whose device spends the one note it is handed. */
import {
  type ChargedState,
  type CircuitContext,
  type CircuitResults,
  ContractState,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress
} from '@midnight-ntwrk/compact-runtime';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { depositCoinFor, depositReferenceOf } from 'vaults-core/midnight/deposits-on-the-chain.js';

import {
  Contract,
  type ImpureCircuits,
  ledger as vaultLedger,
  pureCircuits as V,
  type Witnesses
} from '../managed-vault/contract/index.js';
import type { AccountSimulator, privateStateFor } from './simulator.js';
import { carryTheAccount, type StartCircuits, startTheVault, TEST_VAULT_SECRET } from './start-a-vault.js';

/** A note the vault owns, with its place in the chain's commitment tree. */
export interface HeldNote {
  readonly nonce: Uint8Array;
  readonly color: Uint8Array;
  readonly value: bigint;
  readonly mt_index: bigint;
}

/** What the vault's device holds: the note it spends next, and the secret its nonces are made from. */
export interface VaultPrivate {
  readonly coin?: HeldNote;
  readonly secret?: Uint8Array;
}

/** The vault's state as a call is handed it: as deployed, or as the last call left it. */
export type VaultState = ContractState | ChargedState;

const witnesses: Witnesses<VaultPrivate> = {
  noteToSpend: ({ privateState }) => {
    if (privateState.coin === undefined) throw new Error('this vault call was handed no note to spend');
    return [privateState, privateState.coin];
  },
  nonceSecret: ({ privateState }) => [privateState, privateState.secret ?? TEST_VAULT_SECRET]
};

const BLOCK = '0'.repeat(64);

/** A compiled vault circuit's arguments after its context. */
export type VaultCircuitArguments<K extends keyof ImpureCircuits<VaultPrivate>> =
  Parameters<ImpureCircuits<VaultPrivate>[K]> extends [unknown, ...infer A] ? A : never;

/** The vault's impure circuits, read by name with each one's own arguments. */
export type VaultCircuits = {
  [K in keyof ImpureCircuits<VaultPrivate>]: (
    context: CircuitContext<VaultPrivate>,
    ...a: VaultCircuitArguments<K>
  ) => Promise<CircuitResults<VaultPrivate, unknown>>;
};

/** A compiled vault whose device spends the note it is handed. */
export const newVault = (): Contract<VaultPrivate> => new Contract<VaultPrivate>(witnesses);

/** The context a call on the vault at `address` runs in; with `account`, the call reaches that account at `now`. */
export const vaultCallContext = (
  circuitId: string,
  address: string,
  state: VaultState,
  privateState: VaultPrivate,
  account?: { readonly sim: AccountSimulator; readonly now: number }
): CircuitContext<VaultPrivate> =>
  createCircuitContext<VaultPrivate>({
    circuitId,
    contractAddress: address,
    coinPublicKeyOrZswapState: BLOCK,
    contractState: state,
    privateState,
    ...(account === undefined
      ? {}
      : { crossContract: account.sim.crossContract(), time: account.now, parentBlockHash: BLOCK })
  });

/** A private deposit of `money` from `sender` into the vault in `state`, made against its current deposit key. */
export const aDepositInto = (
  state: VaultState,
  money: { readonly color: Uint8Array; readonly value: bigint },
  sender: bigint
) => {
  const ledger = vaultLedger(state instanceof ContractState ? state.data : state);
  const made = depositCoinFor(ledger, V, { token: toHex(money.color), value: money.value }, sender).coin;
  const coin = { nonce: fromHex(made.nonce), color: money.color, value: money.value };
  return { coin, args: [coin, sender, depositReferenceOf()] as [typeof coin, bigint, Uint8Array] };
};

/** A vault married to `sim`'s account at a fresh address, adopted and started at `now` as the product starts one. */
export const aStartedVault = async (
  sim: AccountSimulator,
  now: number,
  approvers: ReturnType<typeof privateStateFor>[]
): Promise<{ contract: Contract<VaultPrivate>; address: string; state: ChargedState }> => {
  const contract = newVault();
  const address = sampleContractAddress();
  const init = await contract.initialState(createConstructorContext<VaultPrivate>({}, BLOCK), {
    bytes: fromHex(sim.address)
  });
  let state: VaultState = init.currentContractState;
  let started: ChargedState | undefined;
  const circuits: StartCircuits<VaultPrivate> = contract.impureCircuits;
  await startTheVault({
    sim,
    vault: fromHex(address),
    approvers,
    now,
    call: async (circuit, ...a) => {
      const r = await circuits[circuit](vaultCallContext(circuit, address, state, {}, { sim, now }), ...a);
      started = r.context.callContext.currentQueryContext.state;
      state = started;
      carryTheAccount(sim, r.context);
    }
  });
  if (started === undefined) throw new Error('starting the vault made no call on it');
  return { contract, address, state: started };
};
