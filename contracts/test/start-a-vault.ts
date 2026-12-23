/**
 * Starts a test's vault as the product does: adopted, one secret run approved, the secret set over a tree of one
 * sealed copy and that copy written; a vault takes no money until then.
 */
import type { CircuitContext, CircuitResults } from '@midnight-ntwrk/compact-runtime';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { CELL_BYTES, cellsOf, SEALED_KEY_BYTES } from 'vaults-core/midnight/on-chain-seal.js';
import { copiesTreeOf, copyPathOf, pathEntriesOf } from 'vaults-core/midnight/sealed-copies-tree.js';

import { pureCircuits as P } from '../managed/contract/index.js';
import { type ImpureCircuits, pureCircuits as V } from '../managed-vault/contract/index.js';
import { type AccountSimulator, change, payoutTreeOf, type privateStateFor, sumArgsOf } from './simulator.js';

/** The secret a started test vault holds, unless a test names another: thirty-one bytes and a zero, as every secret is. */
export const TEST_VAULT_SECRET = (() => {
  const b = new Uint8Array(32).fill(0x51);
  b[31] = 0;
  return b;
})();

const ZERO = new Uint8Array(32);

/** The one sealed copy a started test vault's secret is written to: a sealed key's cells, zero past its end. */
export const TEST_VAULT_COPY = {
  reader: new Uint8Array(32).fill(0x31),
  parts: cellsOf(
    Uint8Array.from({ length: SEALED_KEY_BYTES }, (_, i) => Math.floor(i / CELL_BYTES) + 1),
    SEALED_KEY_BYTES
  )
};

/** The vault circuits a start calls, each with its own arguments after the circuit's context. */
export type StartCircuit = 'setNonceSecret' | 'writeSecretCopy';
export type StartCircuitArgs<K extends StartCircuit> =
  Parameters<ImpureCircuits<unknown>[K]> extends [unknown, ...infer A] ? A : never;
/** The vault's impure circuits a start calls, read by name with each one's own arguments. */
export type StartCircuits<PS> = {
  [K in StartCircuit]: (context: CircuitContext<PS>, ...a: StartCircuitArgs<K>) => Promise<CircuitResults<PS, []>>;
};

/** Carries forward what a vault's call wrote to the account, when it reached the account at all. */
export const carryTheAccount = (sim: AccountSimulator, context: Pick<CircuitContext, 'queryContexts'>): void => {
  if (context.queryContexts[sim.address] === undefined) return;
  sim.adoptFromCall(context);
};

export async function startTheVault(args: {
  sim: AccountSimulator;
  vault: Uint8Array;
  /** Calls one of the vault's circuits with the account reachable, carrying both states forward. */
  call: <K extends StartCircuit>(circuit: K, ...a: StartCircuitArgs<K>) => Promise<unknown>;
  approvers: ReturnType<typeof privateStateFor>[];
  /** The vault's time: the run's window opens an hour before it and closes an hour after. */
  now: number;
  secret?: Uint8Array;
  seed?: number;
}): Promise<{ commitment: Uint8Array }> {
  const { sim, vault, call, approvers, now } = args;
  const secret = args.secret ?? TEST_VAULT_SECRET;
  const seed = args.seed ?? 297;
  if (!sim.ledger.vaults.member(vault)) await sim.adoptVault(vault, approvers, seed + 1);
  const commitment = V.secretCommitmentOf(vault, secret);
  const copy = TEST_VAULT_COPY;
  const copies = copiesTreeOf(V, commitment, [copy]);
  const leaves = [
    {
      details: toHex(V.secretRunDetails(vault, ZERO, commitment, { field: copies.root }, copies.count)),
      nonce: toHex(new Uint8Array(32).fill(seed % 256))
    }
  ];
  const tree = payoutTreeOf(leaves, [0n]);
  const opensAt = BigInt(now - 3_600);
  const closesAt = BigInt(now + 3_600);
  const c = change(0n, seed);
  await sim.as(sim.applying(approvers[0]!, c)).proposeRun({
    root: fromHex(tree.root),
    payees: tree.payees,
    from: opensAt,
    until: closesAt,
    vault
  });
  const id = sim.proposalId(P.runPayload(fromHex(tree.root), tree.payees, opensAt, closesAt, 0n), c.salt, vault);
  for (const a of approvers.slice(1)) await sim.as(sim.applying(a, c)).approve(id);
  const sum = sumArgsOf(tree, 0);
  const run = {
    terms: {
      proposal: id,
      runVault: vault,
      root: fromHex(tree.root),
      payees: tree.payees,
      opensAt,
      closesAt,
      required: 0n,
      salt: c.salt
    },
    nonce: fromHex(leaves[0]!.nonce),
    asset: sum.asset,
    path: sum.path
  };
  await call(
    'setNonceSecret',
    run,
    ZERO,
    commitment,
    { field: copies.root },
    copies.count,
    pathEntriesOf(copies.edge),
    secret,
    ZERO
  );
  const [path] = copies.paths;
  const [leaf] = copies.leaves;
  if (path === undefined || leaf === undefined) throw new Error('the tree of one sealed copy holds no path to it');
  await call('writeSecretCopy', commitment, copy.reader, copy.parts, copyPathOf(leaf, path));
  return { commitment };
}
