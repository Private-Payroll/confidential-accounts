/** A test's vault and its company's account run as two contracts in one transaction: the account's state is handed to
 * the vault's call and the account's writes carried forward from it. */
import {
  CompactTypeBytes,
  CompactTypeMerkleTreeDigest,
  CompactTypeMerkleTreePath,
  ContractState,
  createConstructorContext,
  type Effects,
  type EncodedZswapLocalState,
  sampleContractAddress,
  StateBoundedMerkleTree
} from '@midnight-ntwrk/compact-runtime';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { CELL_BYTES, cellsOf, SEALED_KEY_BYTES } from 'vaults-core/midnight/on-chain-seal.js';
import { type PayoutLeafInput } from 'vaults-core/midnight/payout-tree.js';
import { copiesTreeOf, copyPathOf, pathEntriesOf } from 'vaults-core/midnight/sealed-copies-tree.js';

import { pureCircuits as P } from '../managed/contract/index.js';
import { type ImpureCircuits, ledger as vaultLedger, pureCircuits as V } from '../managed-vault/contract/index.js';
import {
  aDepositInto,
  newVault,
  vaultCallContext,
  type VaultCircuitArguments,
  type VaultCircuits,
  type VaultPrivate,
  type VaultState
} from './a-vault-spending-one-note.js';
import { provingKeysHere } from './keys-on-disk.js';
import { AccountSimulator, type Change, change, payoutTreeOf, privateStateFor, sumArgsOf } from './simulator.js';
import { carryTheAccount } from './start-a-vault.js';

/* A vault's call into its account binds to the account's verifier keys, read from this build's own keys folder. */
export const ACCOUNT_KEYS_ON_DISK = provingKeysHere(['account']);

export const A = privateStateFor(1);
export const B = privateStateFor(2);
export const C = privateStateFor(3);

export const NOW = 1_800_000_000;
export const OPENS = BigInt(NOW - 3_600);
export const CLOSES = BigInt(NOW + 3_600);
export const BLOCK = '0'.repeat(64);

export const bytes = (n: number) => new Uint8Array(32).fill(n);
export const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
export const ZERO = new Uint8Array(32);

export const TOKEN_BYTES = bytes(0x9b);
export const ALICE = bytes(0x0a);
/** A nonce secret: thirty-one bytes and a zero, the only shape the vault takes. */
export const secretOf = (n: number) => {
  const b = bytes(n);
  b[31] = 0;
  return b;
};
export const SECRET = secretOf(0x51);
export const NEXT_SECRET = secretOf(0x52);

export interface Coin {
  nonce: Uint8Array;
  color: Uint8Array;
  value: bigint;
}

/** One signer's sealed copy, as the vault stores it: the chain's cells of the sealed key, found by the reader's key. */
export interface Copy {
  reader: Uint8Array;
  parts: Uint8Array[];
}
export const copyFor = (n: number): Copy => ({
  reader: bytes(0x30 + n),
  /* A sealed key's bytes, each cell a byte of its own, cut into cells as the chain keeps them: zero past its end. */
  parts: cellsOf(
    Uint8Array.from({ length: SEALED_KEY_BYTES }, (_, i) => (n * 40 + Math.floor(i / CELL_BYTES) + 1) & 0xff),
    SEALED_KEY_BYTES
  )
});

// The tree of `copies` as the vault's circuits take it: its root's digest, its edge and each copy's path.
export const treeOf = (commitment: Uint8Array, copies: Copy[]) => {
  const tree = copiesTreeOf(V, commitment, copies);
  return {
    root: { field: tree.root },
    count: tree.count,
    edge: pathEntriesOf(tree.edge),
    paths: tree.paths.map((steps, i) => copyPathOf(tree.leaves[i]!, steps))
  };
};

export const NO_EDGE = pathEntriesOf(Array.from({ length: 10 }, () => ({ sibling: 0n, goesLeft: true })));

// The ledger's tree of copies placed as given, a gap where none is: its root, and the path entries to any place.
export const placedTree = (commitment: Uint8Array, placed: (Copy | undefined)[]) => {
  const leaf = new CompactTypeBytes(32);
  const aligned = (b: Uint8Array) => ({ value: leaf.toValue(b), alignment: leaf.alignment() });
  const filled = placed.reduce(
    (t, c, i) => (c === undefined ? t : t.update(BigInt(i), aligned(V.copyLeafOf(commitment, c.reader, c.parts)))),
    new StateBoundedMerkleTree(10)
  );
  const root = filled.rehash().root();
  if (root === undefined) throw new Error('the tree of copies has no root');
  // The ledger gives paths only to filled places; a path's siblings do not depend on its own leaf.
  const path = (place: number) => {
    const tree = (placed[place] === undefined ? filled.update(BigInt(place), aligned(ZERO)) : filled).rehash();
    return new CompactTypeMerkleTreePath(10, leaf).fromValue(tree.pathForLeaf(BigInt(place), aligned(ZERO)).value).path;
  };
  return { root: CompactTypeMerkleTreeDigest.fromValue(root.value), path };
};

export const secretLeaf = (
  vault: Uint8Array,
  previous: Uint8Array,
  commitment: Uint8Array,
  tree: { root: { field: bigint }; count: bigint },
  nonce: number
) => [
  { details: toHex(V.secretRunDetails(vault, previous, commitment, tree.root, tree.count)), nonce: toHex(bytes(nonce)) }
];

export class World {
  sim!: AccountSimulator;
  vault = newVault();
  addr = '';
  state!: VaultState;
  priv: Required<VaultPrivate> = { coin: { nonce: ZERO, color: TOKEN_BYTES, value: 0n, mt_index: 0n }, secret: SECRET };
  lastFx!: Effects;
  lastZswap: EncodedZswapLocalState | undefined;

  get self(): Uint8Array {
    return fromHex(this.addr);
  }
  get ledger() {
    return vaultLedger(this.state instanceof ContractState ? this.state.data : this.state);
  }

  static async make(devices = [A, B], threshold = 2n, adopt = true): Promise<World> {
    const w = new World();
    w.sim = await AccountSimulator.liveAccount(devices, threshold);
    w.sim.at(NOW);
    w.addr = String(sampleContractAddress());
    const init = await w.vault.initialState(createConstructorContext<VaultPrivate>({}, BLOCK), {
      bytes: fromHex(String(w.sim.address))
    });
    w.state = init.currentContractState;
    if (adopt) await w.sim.adoptVault(w.self, devices);
    return w;
  }

  /** A second vault of the same company: the same account, its own address and state. */
  static async beside(other: World, adopt = true, approvers = [A, B]): Promise<World> {
    const w = new World();
    w.sim = other.sim;
    w.addr = String(sampleContractAddress());
    const init = await w.vault.initialState(createConstructorContext<VaultPrivate>({}, BLOCK), {
      bytes: fromHex(String(w.sim.address))
    });
    w.state = init.currentContractState;
    if (adopt) await w.sim.adoptVault(w.self, approvers, 380 + Number(BigInt('0x' + w.addr.slice(0, 4)) % 100n));
    return w;
  }

  /** Calls one of the vault's circuits, carrying the vault's and the account's state forward. */
  async call<K extends keyof ImpureCircuits<VaultPrivate>>(circuit: K, ...args: VaultCircuitArguments<K>) {
    const circuits: VaultCircuits = this.vault.impureCircuits;
    const context = vaultCallContext(circuit, this.addr, this.state, this.priv, { sim: this.sim, now: NOW });
    const out = await circuits[circuit](context, ...args);
    this.state = out.context.callContext.currentQueryContext.state;
    this.lastFx = out.context.callContext.currentQueryContext.effects;
    this.lastZswap = out.context.callContext.currentZswapLocalState;
    carryTheAccount(this.sim, out.context);
    return out.result;
  }

  /** A run of `leaves` at `amounts` of `asset`, naming this vault, approved by `approvers` (the first by raising it). */
  async approved(
    leaves: PayoutLeafInput[],
    amounts: bigint[],
    seed: number,
    approvers = [A, B],
    runVault?: Uint8Array,
    asset = TOKEN_BYTES
  ) {
    const vault = runVault ?? this.self;
    const tree = payoutTreeOf(leaves, amounts, asset);
    const c: Change = change(0n, seed);
    await this.sim.as(this.sim.applying(approvers[0]!, c)).proposeRun({
      root: fromHex(tree.root),
      payees: tree.payees,
      from: OPENS,
      until: CLOSES,
      vault
    });
    const id = this.sim.proposalId(P.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 0n), c.salt, vault);
    for (const a of approvers.slice(1)) await this.sim.as(this.sim.applying(a, c)).approve(id);
    const runOf = (i: number) => ({
      terms: {
        proposal: id,
        runVault: vault,
        root: fromHex(tree.root),
        payees: tree.payees,
        opensAt: OPENS,
        closesAt: CLOSES,
        required: 0n,
        salt: c.salt
      },
      nonce: fromHex(leaves[i]!.nonce),
      asset: sumArgsOf(tree, i).asset,
      path: sumArgsOf(tree, i).path
    });
    return { id, runOf };
  }

  /** The vault's first or next secret, through an approved secret run, and every copy written. */
  async setSecret(
    secret: Uint8Array,
    copies: Copy[] = [copyFor(1)],
    seed = 401,
    previous = this.ledger.nonceCommitment,
    earlier: Uint8Array = this.priv.secret
  ) {
    const commitment = V.secretCommitmentOf(this.self, secret);
    const tree = treeOf(commitment, copies);
    const [leaf] = secretLeaf(this.self, previous, commitment, tree, seed % 256);
    const run = await this.approved([leaf!], [0n], seed);
    await this.call(
      'setNonceSecret',
      run.runOf(0),
      previous,
      commitment,
      tree.root,
      tree.count,
      tree.edge,
      secret,
      previous.every((b) => b === 0) ? ZERO : earlier
    );
    for (let i = 0; i < copies.length; i++) {
      await this.call('writeSecretCopy', commitment, copies[i]!.reader, copies[i]!.parts, tree.paths[i]!);
    }
    this.priv = { ...this.priv, secret };
    return { commitment, tree, run, leaf: leaf! };
  }

  /** Deposits `money` from `sender` against the vault's current deposit key, and hands the device the coin made. */
  async deposit(money: Pick<Coin, 'color' | 'value'>, sender: bigint): Promise<Coin> {
    const { coin, args } = aDepositInto(this.state, money, sender);
    await this.call('deposit', ...args);
    this.priv = { ...this.priv, coin: { ...coin, mt_index: 0n } };
    return coin;
  }

  held(coin: Coin): Uint8Array {
    return V.heldCommitmentOf(coin, V.noteBlindingOf(this.self, coin));
  }
  nullifierOf(coin: Coin): Uint8Array {
    return V.noteNullifierOf(this.self, coin);
  }
  notes(): string[] {
    return [...this.ledger.notes].map(hex).sort();
  }
}

export const paidRecord = (w: World) => [...w.sim.ledger.movements].map(hex).sort();

/** Every vault change the account records as carried, as hex, sorted. */
export const changeRecord = (w: World) => [...w.sim.ledger.vaultChanges].map(hex).sort();

/** The mark the account writes when it carries an approved change, never a payment's. */
export const changeMarkOf = (leaf: PayoutLeafInput) =>
  hex(P.changedMovementOf(P.payoutLeaf(fromHex(leaf.details), fromHex(leaf.nonce))));

/** The tokens a call minted, as [tag hex, amount]. */
export const mints = (w: World) => [...w.lastFx.unshieldedMints];

/** Every unshielded token a call claimed as sent, as [kind, token, recipient's kind, recipient, amount]. */
export const unshieldedSent = (w: World) =>
  [...w.lastFx.claimedUnshieldedSpends].map(([[token, to], amount]) => [
    token.tag,
    'raw' in token ? token.raw : undefined,
    to.tag,
    String(to.address),
    amount
  ]);

/** The coin commitments a call claimed as made, as hex. */
export const claimed = (w: World): string[] => [...w.lastFx.claimedShieldedSpends];
