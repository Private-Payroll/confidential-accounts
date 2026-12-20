/** The states a private deposit's circuit reads: a vault started under one secret, and the company account it asks. */
import { readFileSync } from 'node:fs';

import {
  type AlignedValue,
  type CompactType,
  CompactTypeBytes,
  CompactTypeField,
  CompactTypeJubjubPoint,
  CompactTypeUnsignedInteger,
  ContractOperation,
  ContractState,
  ecMul,
  ecMulGenerator,
  StateMap,
  StateValue
} from '@midnight-ntwrk/compact-runtime';

import { type DepositRecord, pureCircuits as vaultCircuits } from '../../contracts/managed-vault/contract/index.js';
import { initialStateOf } from '../../contracts/test/the-compiled-contracts.js';
import { fromHex, type Hex, toHex } from '../core/crypto.js';
import { depositReferenceOf } from '../midnight/deposits-on-the-chain.js';
import type { VaultCoin } from '../midnight/vault-coins.js';
import { aVaultStartedAs, aVaultStateWith } from './a-vault-started-here.js';

const BYTES32 = new CompactTypeBytes(32);
const aligned = <T>(type: CompactType<T>, value: T): AlignedValue => ({
  value: type.toValue(value),
  alignment: type.alignment()
});

/**
 * `serialized` started under `secret` (its own bytes as the commitment), with that secret's deposit key and no removal,
 * its deposit holding the verifier key this build compiled for it, as a deployed vault does.
 */
export async function aVaultTakingDepositsUnder(serialized: Uint8Array, secret: Uint8Array): Promise<Uint8Array> {
  const started = await aVaultStartedAs(serialized, secret);
  const key = ecMulGenerator(vaultCircuits.depositScalarOf(secret));
  const one = <T>(type: CompactType<T>, value: T) =>
    StateValue.newMap(new StateMap().insert(aligned(BYTES32, secret), StateValue.newCell(aligned(type, value))));
  const taking = await aVaultStateWith(started, {
    depositKeys: one(CompactTypeJubjubPoint, key),
    secretRemovals: one(new CompactTypeUnsignedInteger(2n ** 64n - 1n, 8), 0n)
  });
  const state = ContractState.deserialize(taking);
  const deposit = new ContractOperation();
  deposit.verifierKey = new Uint8Array(
    readFileSync(new URL('../../contracts/managed-vault/keys/deposit.verifier', import.meta.url))
  );
  state.setOperation('deposit', deposit);
  return state.serialize();
}

/** A company account as deployed, with no signer removed, holding the one operation a vault's deposit calls, under the key this build compiled for it. */
export async function anAccountCountingNoRemovals(): Promise<Uint8Array> {
  const state = ContractState.deserialize((await initialStateOf('account')).serialize());
  const operation = new ContractOperation();
  operation.verifierKey = new Uint8Array(
    readFileSync(new URL('../../contracts/managed/keys/removalCount.verifier', import.meta.url))
  );
  state.setOperation('removalCount', operation);
  return state.serialize();
}

/** A deposit record as the vault's `deposits` map holds it. */
export function depositRecordValue(record: DepositRecord): AlignedValue {
  const fields = [record.value, record.tokenHigh, record.tokenLow, record.reference].map((f) =>
    aligned(CompactTypeField, f)
  );
  const parts = [aligned(CompactTypeJubjubPoint, record.sender), ...fields];
  return { value: parts.flatMap((p) => p.value), alignment: parts.flatMap((p) => p.alignment) };
}

/** The coin a payer's `sender` makes against `secret`'s deposit key, and the record the vault's `deposit` writes for it. */
export function aDepositRecordedUnder(
  vault: Uint8Array,
  secret: Uint8Array,
  money: { readonly token: Hex; readonly value: bigint },
  sender: bigint,
  reference: Uint8Array = depositReferenceOf()
): { readonly coin: VaultCoin; readonly held: Uint8Array; readonly record: DepositRecord } {
  const shared = ecMul(ecMulGenerator(vaultCircuits.depositScalarOf(secret)), sender);
  const coin = { nonce: vaultCircuits.depositNonceOf(shared), color: fromHex(money.token), value: money.value };
  const held = vaultCircuits.heldCommitmentOf(coin, vaultCircuits.noteBlindingOf(vault, coin));
  return {
    coin: { nonce: toHex(coin.nonce), token: money.token, value: money.value },
    held,
    record: vaultCircuits.depositRecordOf(coin, ecMulGenerator(sender), shared, held, reference)
  };
}
