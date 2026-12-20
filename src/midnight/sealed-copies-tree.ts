/** The tree of a secret's sealed copies, built on the ledger's own bounded Merkle tree, as the vault checks it. */
import {
  CompactTypeBytes,
  CompactTypeMerkleTreeDigest,
  CompactTypeMerkleTreePath,
  type MerkleTreePath,
  type MerkleTreePathEntry,
  StateBoundedMerkleTree
} from '@midnight-ntwrk/compact-runtime';

import { bytesOfCells, SEALED_KEY_BYTES } from './on-chain-seal.js';

/** How many levels the tree of copies has; the vault's `writeSecretCopy` takes a path of exactly this many steps. */
export const COPIES_TREE_DEPTH = 10;

/** The most copies one secret can have: one for each signer the account can seat. */
export const MOST_COPIES = 2 ** COPIES_TREE_DEPTH;

/** One seat's sealed copy: the seat's leaf and the cells sealed to its key. */
export interface SealedCopy {
  readonly reader: Uint8Array;
  readonly parts: readonly Uint8Array[];
}

/** One step of a path as devices keep it: the sibling's digest and whether the path goes left. */
export interface CopyStep {
  readonly sibling: bigint;
  readonly goesLeft: boolean;
}

/** A tree of copies: its root's digest, its count, each copy's leaf and path, and the path to the first empty place. */
export interface CopiesTree {
  readonly root: bigint;
  readonly count: bigint;
  readonly leaves: readonly Uint8Array[];
  readonly paths: readonly (readonly CopyStep[])[];
  readonly edge: readonly CopyStep[];
}

/** The vault's own leaf of a copy, so a root built here is the root the vault checks. */
export interface CopiesTreeCircuits {
  copyLeafOf(commitment: Uint8Array, reader: Uint8Array, parts: Uint8Array[]): Uint8Array;
}

const LEAF = new CompactTypeBytes(32);
const PATH = new CompactTypeMerkleTreePath(COPIES_TREE_DEPTH, LEAF);

const stepsOf = (tree: StateBoundedMerkleTree, index: bigint, leaf: Uint8Array): CopyStep[] => {
  const path = tree.pathForLeaf(index, { value: LEAF.toValue(leaf), alignment: LEAF.alignment() });
  return PATH.fromValue(path.value).path.map((e) => ({ sibling: e.sibling.field, goesLeft: e.goes_left }));
};

// A path's siblings do not depend on its own leaf, and the ledger gives paths only to filled places, so the empty
// place at `count` is filled with a stand-in in a copy of the tree whose root is never used.
const edgeOf = (tree: StateBoundedMerkleTree, count: bigint): CopyStep[] => {
  const stand = new Uint8Array(32).fill(1);
  return stepsOf(
    tree.update(count, { value: LEAF.toValue(stand), alignment: LEAF.alignment() }).rehash(),
    count,
    stand
  );
};

/** The path entries the vault's circuits take, from the steps a device keeps. */
export const pathEntriesOf = (steps: readonly CopyStep[]): MerkleTreePathEntry[] =>
  steps.map((s) => ({ sibling: { field: s.sibling }, goes_left: s.goesLeft }));

/** A path the vault's circuits take, from a copy's leaf and the steps a device keeps. */
export const copyPathOf = (leaf: Uint8Array, steps: readonly CopyStep[]): MerkleTreePath<Uint8Array> => ({
  leaf,
  path: pathEntriesOf(steps)
});

/**
 * The tree of `copies` for the secret committed to by `commitment`, in the order given.
 * @throws Error for no copies, more than the tree holds, or a copy that is not a 32-byte seat and its cells
 * (ChainCellsRefused for the cells).
 */
export function copiesTreeOf(
  circuits: CopiesTreeCircuits,
  commitment: Uint8Array,
  copies: readonly SealedCopy[]
): CopiesTree {
  if (copies.length === 0)
    throw new Error('a secret with no sealed copy can be opened by nobody. Nothing is approved.');
  if (copies.length > MOST_COPIES)
    throw new Error(
      `the tree of sealed copies holds at most ${MOST_COPIES}, one for each signer the account can seat, ` +
        `and ${copies.length} were given. Nothing is approved.`
    );
  for (const c of copies) {
    if (!(c.reader instanceof Uint8Array) || c.reader.length !== 32)
      throw new Error('a sealed copy names a 32-byte seat, and this does not. Nothing is approved.');
    bytesOfCells(c.parts, SEALED_KEY_BYTES);
  }
  const leaves = copies.map((c) => circuits.copyLeafOf(commitment, c.reader, [...c.parts]));
  const tree = leaves
    .reduce(
      (t, leaf, i) => t.update(BigInt(i), { value: LEAF.toValue(leaf), alignment: LEAF.alignment() }),
      new StateBoundedMerkleTree(COPIES_TREE_DEPTH)
    )
    .rehash();
  const root = tree.root();
  if (root === undefined)
    throw new Error('the root of the sealed copies could not be worked out. Nothing is approved.');
  const count = BigInt(copies.length);
  return {
    root: CompactTypeMerkleTreeDigest.fromValue(root.value).field,
    count,
    leaves,
    paths: leaves.map((leaf, i) => stepsOf(tree, BigInt(i), leaf)),
    edge: count < MOST_COPIES ? edgeOf(tree, count) : stepsOf(tree, 0n, leaves[0]!)
  };
}
