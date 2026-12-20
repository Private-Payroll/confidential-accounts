/** The vault as the chain holds it and an indexer serving it, stood in for the tests of the vault's read on this device. */
import * as runtime from '@midnight-ntwrk/compact-runtime';
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { readCompanyLabel } from 'midnight-identity/profile/company-label';

import * as vaultModule from '../../../contracts/managed-vault/contract/index.js';
import { compiledVaultLedgerShape } from '../../../src/midnight/vault-ledger-shape.js';
import { aWorkerOnThePageThread } from '../../../src/testing/a-worker-answering-on-the-page-thread.js';
import { workerDepsWith } from '../../../src/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import type { VaultChainSource } from './vault-on-chain-here.js';
import { vaultBuilderOver, type VaultOnChainOnTheWire } from './vault-worker-client.js';

export const VAULT = 'ab'.repeat(32);
export const ACCOUNT = 'c0'.repeat(32);
export const NOTE = '5e'.repeat(32);
const LABEL = readCompanyLabel(`co_${'c1'.repeat(32)}`);
if (LABEL === null) throw new Error('the test company label is not a label');
export const KEY = committeeKeyFor(identityFromSecret(new Uint8Array(32).fill(71)), LABEL);
export const INDEXER = {
  indexerUri: 'https://indexer.example/api/v3/graphql',
  indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
};
/** What the vault's read is handed: this build's compiled vault and the runtime's reader of a contract state. */
export const d = { vault: vaultModule, runtimeState: runtime.ContractState };
export const bytes = (h: string) => Uint8Array.from(h.match(/../gu)!, (x) => Number.parseInt(x, 16));
const runsNoWitness = (): never => {
  throw new Error('no circuit runs here');
};
const { shape, fields: FIELDS } = await compiledVaultLedgerShape();
/* Where the compiled vault nests a field: its group and its place in it. */
const pathOf = (name: string): [number, number] => {
  const [group, place] = shape.paths[FIELDS.indexOf(name)]!.split('.').map(Number);
  return [group!, place!];
};
const made = await new vaultModule.Contract<object>({
  noteToSpend: runsNoWitness,
  nonceSecret: runsNoWitness
}).initialState(runtime.createConstructorContext({}, '0'.repeat(64)), { bytes: bytes(ACCOUNT) });

/** This build's vault as the chain would hold it, held by `KEY` alone with `notes`; `started` sets its first secret and
 * last copy, `retired` its retire's mark, `fewer` drops a field and `split` journals a split. */
export const aVault = (o: {
  notes: string[];
  started: boolean;
  fewer?: boolean;
  split?: [string, string];
  retired?: boolean;
}): runtime.ContractState => {
  const state = runtime.ContractState.deserialize(made.currentContractState.serialize());
  state.maintenanceAuthority = new runtime.ContractMaintenanceAuthority([{ tag: 'schnorr', value: KEY.value }], 1, 0n);
  const groups = (state.data.state.asArray() ?? []).map((group) => group.asArray() ?? []);
  const at = (name: string): runtime.StateValue => groups[pathOf(name)[0]]![pathOf(name)[1]]!;
  const put = (name: string, value: runtime.StateValue): void => {
    groups[pathOf(name)[0]]![pathOf(name)[1]] = value;
  };
  const bytes32 = new runtime.CompactTypeBytes(32);
  const aligned = (b: Uint8Array) => ({ value: bytes32.toValue(b), alignment: bytes32.alignment() });
  let notes = at('notes').asMap()!;
  for (const n of o.notes) notes = notes.insert(aligned(bytes(n)), runtime.StateValue.newNull());
  put('notes', runtime.StateValue.newMap(notes));
  const bool = runtime.CompactTypeBoolean;
  if (o.retired === true)
    put('retired', runtime.StateValue.newCell({ value: bool.toValue(true), alignment: bool.alignment() }));
  const held = vaultModule.pureCircuits.secretCommitmentOf(bytes(VAULT), bytes('51'.repeat(32)));
  if (o.started) {
    put('nonceCommitment', runtime.StateValue.newCell(aligned(held)));
    put('copiesWritten', runtime.StateValue.newCell(aligned(held)));
  }
  if (o.split !== undefined) {
    const journal = at('splitJournal').asMap()!;
    put(
      'splitJournal',
      runtime.StateValue.newMap(
        journal.insert(aligned(bytes(o.split[0])), runtime.StateValue.newCell(aligned(bytes(o.split[1]))))
      )
    );
  }
  if (o.fewer === true) groups[groups.length - 1]!.pop();
  let top = runtime.StateValue.newArray();
  for (const group of groups)
    top = top.arrayPush(group.reduce((a, f) => a.arrayPush(f), runtime.StateValue.newArray()));
  state.data = new runtime.ChargedState(top);
  return state;
};

export const bytesOf = (t: string) => ({ serialize: () => new TextEncoder().encode(t) });
/** The indexer the wallet names, standing in: the state above and a history of one transaction that made an output for the vault. */
export const anIndexer = (
  served: { serialize(): Uint8Array } | null | undefined,
  asked: string[] = []
): VaultChainSource => ({
  contractState: async (address) => {
    asked.push(`state of ${address.slice(0, 4)}`);
    return served;
  },
  deployState: async (address) => {
    asked.push(`deploy of ${address.slice(0, 4)}`);
    return null;
  },
  transactions: {
    of: async (v) => {
      asked.push(`history of ${v.slice(0, 4)}`);
      return ['e1'.repeat(32)];
    }
  },
  events: {
    eventsOf: async () => [
      {
        transactionHash: 'e1'.repeat(32),
        details: { tag: 'zswapOutput', commitment: 'f0'.repeat(32), contract: VAULT, mtIndex: 3n }
      },
      {
        transactionHash: 'e1'.repeat(32),
        details: { tag: 'zswapOutput', commitment: 'f1'.repeat(32), contract: 'cd'.repeat(32), mtIndex: 4n }
      }
    ]
  },
  /* One block, and as of it the commitment tree, the vault's state, the parameters and the account's state; none while there is no vault. */
  atOneBlock: async (vault, account) => {
    asked.push(`block for ${vault.slice(0, 4)} and ${account.slice(0, 4)}`);
    if (served === null || served === undefined) return null;
    return {
      blockHash: 'b1'.repeat(32),
      zswap: bytesOf('zswap'),
      vault: served,
      parameters: bytesOf('parameters'),
      account: bytesOf('account')
    };
  }
});
/** The page's own client over the worker's own handler, with the indexer the worker reads at stood in by `source`. */
export const aClient = (source: () => VaultChainSource, at: unknown[]) =>
  vaultBuilderOver(
    aWorkerOnThePageThread(async () =>
      workerDepsWith({
        chainSourceAt: (i) => {
          at.push(i);
          return source();
        }
      })
    ),
    'undeployed'
  );

/** The read of a vault the chain holds, or a throw: a read that finds no vault is a broken test here. */
export const onChain = (read: VaultOnChainOnTheWire): Extract<VaultOnChainOnTheWire, { onChain: true }> => {
  if (!read.onChain) throw new Error('read as absent');
  return read;
};
