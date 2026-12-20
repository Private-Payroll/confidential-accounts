/** A vault's state with fields put where the compiled vault nests them, and as its start leaves it: the secret it holds
 * and the one every sealed copy is written for, the same commitment, so it takes money. */
import { ChargedState, CompactTypeBytes, ContractState, StateValue } from '@midnight-ntwrk/compact-runtime';

import { compiledVaultLedgerShape } from '../midnight/vault-ledger-shape.js';

/** `serialized` with each named field replaced by its value, at the field's path in this build's vault. */
export async function aVaultStateWith(
  serialized: Uint8Array,
  values: Readonly<Record<string, StateValue>>
): Promise<Uint8Array> {
  const { shape, fields } = await compiledVaultLedgerShape();
  const state = ContractState.deserialize(serialized);
  const groups = (state.data.state.asArray() ?? []).map((group) => group.asArray() ?? []);
  for (const [name, value] of Object.entries(values)) {
    const [group, place] = (shape.paths[fields.indexOf(name)] ?? '').split('.').map(Number);
    const held = group === undefined ? undefined : groups[group];
    if (held === undefined || place === undefined || held[place] === undefined)
      throw new Error(`this vault state has no field ${name}`);
    held[place] = value;
  }
  let top = StateValue.newArray();
  for (const group of groups) top = top.arrayPush(group.reduce((a, f) => a.arrayPush(f), StateValue.newArray()));
  state.data = new ChargedState(top);
  return state.serialize();
}

/** A cell holding thirty-two bytes, as the vault's `Bytes<32>` fields hold them. */
export const aBytes32Cell = (bytes: Uint8Array): StateValue => {
  const bytes32 = new CompactTypeBytes(32);
  return StateValue.newCell({ value: bytes32.toValue(bytes), alignment: bytes32.alignment() });
};

/** `serialized` as an approved secret run with `commitment` and its last sealed copy leave the vault. */
export const aVaultStartedAs = (serialized: Uint8Array, commitment: Uint8Array): Promise<Uint8Array> =>
  aVaultStateWith(serialized, { nonceCommitment: aBytes32Cell(commitment), copiesWritten: aBytes32Cell(commitment) });
