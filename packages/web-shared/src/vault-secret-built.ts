/** Builds and proves, in the proving worker, the calls that set a vault's nonce secret and write each signer's sealed copy. */
import type { ImpureCircuits } from 'vaults-contracts/vault';
import { SPENDS_NO_COIN } from 'vaults-core/midnight/contract-calls.js';
import { bytesOfCells, SEALED_KEY_BYTES } from 'vaults-core/midnight/on-chain-seal.js';
import type { PayoutChain } from 'vaults-core/midnight/one-block-read.js';
import {
  COPIES_TREE_DEPTH,
  type CopiesTreeCircuits,
  copyPathOf,
  type CopyStep,
  pathEntriesOf
} from 'vaults-core/midnight/sealed-copies-tree.js';
import { digestOfHex } from 'vaults-core/midnight/vault-start.js';

import {
  type ArgumentsOf,
  DIGITS,
  fromHex,
  HEX64,
  throwawayKeys,
  type VaultBuilderDeps,
  vaultCallWithTheAccount
} from './vault-builder.js';

/** A secret run as it crosses between the page and this worker, every number as decimal digits and every value as hex. */
export interface SecretRunOnTheWire {
  readonly vault: string;
  readonly previous: string;
  readonly commitment: string;
  readonly copiesRoot: string;
  readonly count: string;
  readonly edge: readonly { readonly sibling: string; readonly goesLeft: boolean }[];
  readonly details: string;
  readonly nonce: string;
  readonly salt: string;
  readonly asset: string;
  readonly root: string;
  readonly payees: string;
  readonly path: readonly { readonly sibling: string; readonly siblingSum: string; readonly goesLeft: boolean }[];
  readonly copies: readonly {
    readonly reader: string;
    readonly parts: readonly string[];
    readonly path: readonly { readonly sibling: string; readonly goesLeft: boolean }[];
  }[];
}

const digitsOf = (what: string, d: unknown): bigint => {
  if (typeof d !== 'string' || !DIGITS.test(d))
    throw new Error(`the secret run's ${what} is not a whole number, so nothing was built.`);
  return BigInt(d);
};
const hex32Of = (what: string, h: unknown): Uint8Array => {
  if (typeof h !== 'string' || !HEX64.test(h))
    throw new Error(`the secret run's ${what} is not thirty-two bytes, so nothing was built.`);
  return fromHex(h);
};
const digestOf = (what: string, h: unknown): { field: bigint } => {
  hex32Of(what, h);
  return digestOfHex(String(h));
};
const stepsOf = (steps: readonly { readonly sibling: string; readonly goesLeft: boolean }[]): CopyStep[] =>
  steps.map((s) => ({ sibling: digitsOf('path', s.sibling), goesLeft: s.goesLeft === true }));

/**
 * Sets the vault's nonce secret, its first or a replacement, under the run its signers approved: the vault asks the
 * account's `approveVaultChange` in the same call. A replacement passes `earlier`, which the vault keeps sealed under it.
 */
export async function buildSetNonceSecret(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly account: string;
    readonly run: SecretRunOnTheWire;
    /** The secret the run sets, which the vault takes only from a device that holds it; `earlier` the one it carries. */
    readonly secret: string;
    readonly earlier?: string;
    readonly proposal: string;
    readonly opensAt: string;
    readonly closesAt: string;
    readonly chain: PayoutChain;
  }
): Promise<{ proven: Uint8Array }> {
  const vault = String(input.vault).toLowerCase();
  const account = String(input.account).toLowerCase();
  const r = input.run;
  if (!Array.isArray(r?.edge) || r.edge.length !== COPIES_TREE_DEPTH) {
    throw new Error(
      "this secret run does not show where its copies end, so nothing was built. Read the vault's start again to get a complete run."
    );
  }
  if (!HEX64.test(vault) || !HEX64.test(account) || String(r?.vault).toLowerCase() !== vault) {
    throw new Error("this secret is not for this vault and this company's account, so nothing was built.");
  }
  const run = {
    terms: {
      proposal: hex32Of('identity', input.proposal),
      runVault: fromHex(vault),
      root: hex32Of('root', r.root),
      payees: digitsOf('number of leaves', r.payees),
      opensAt: digitsOf('opening', input.opensAt),
      closesAt: digitsOf('close', input.closesAt),
      required: 0n,
      salt: hex32Of('salt', r.salt)
    },
    nonce: hex32Of('nonce', r.nonce),
    asset: hex32Of('asset', r.asset),
    path: r.path.map((s) => ({
      sibling: digitsOf('path', s.sibling),
      siblingSum: digitsOf('path', s.siblingSum),
      goesLeft: s.goesLeft === true
    }))
  } satisfies Parameters<ImpureCircuits<unknown>['setNonceSecret']>[1];
  return vaultCallWithTheAccount(deps, {
    vault,
    account,
    circuitId: 'setNonceSecret',
    chain: input.chain,
    args: [
      run,
      hex32Of('previous secret', r.previous),
      hex32Of('commitment', r.commitment),
      digestOf('root of copies', r.copiesRoot),
      digitsOf('number of copies', r.count),
      pathEntriesOf(stepsOf(r.edge)),
      hex32Of('secret', input.secret),
      /* A first secret replaces none, so it carries zero. */
      input.earlier === undefined ? new Uint8Array(32) : hex32Of('earlier secret', input.earlier)
    ]
  });
}

/** One signer's sealed copy of the secret, written into the vault under the root of copies its signers approved. */
export async function buildWriteSecretCopy(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly run: SecretRunOnTheWire;
    /** Which copy of the run, by its place in the tree. */
    readonly place: number;
    readonly state: Uint8Array;
    readonly parameters: Uint8Array;
    /** The vault's own leaf of a copy, so the path handed in ends at the leaf the vault checks. */
    readonly circuits: CopiesTreeCircuits;
  }
): Promise<{ proven: Uint8Array }> {
  const vault = String(input.vault).toLowerCase();
  const copy = input.run?.copies?.[input.place];
  if (!HEX64.test(vault) || String(input.run?.vault).toLowerCase() !== vault || copy === undefined) {
    throw new Error("this sealed copy is not one of this vault's secret run, so nothing was built.");
  }
  if (!Array.isArray(copy.parts))
    throw new Error('a sealed copy is a list of cells, and this is not, so nothing was built.');
  if (!(input.parameters instanceof Uint8Array) || input.parameters.length === 0) {
    throw new Error("the chain's current ledger parameters were not handed over, so nothing was built or sent.");
  }
  const commitment = hex32Of('commitment', input.run.commitment);
  const reader = hex32Of('reader key', copy.reader);
  const parts = copy.parts.map((p) => hex32Of('sealed copy', p));
  bytesOfCells(parts, SEALED_KEY_BYTES);
  const args: ArgumentsOf<'writeSecretCopy'> = [
    commitment,
    reader,
    parts,
    copyPathOf(input.circuits.copyLeafOf(commitment, reader, parts), stepsOf(copy.path))
  ];
  const keys = throwawayKeys(deps);
  const built = await deps.contracts.buildCall(
    deps.zkConfig,
    {
      compiledContract: deps.compiled,
      circuitId: 'writeSecretCopy',
      contractAddress: vault,
      coinPublicKey: keys.coinPublicKey,
      network: deps.network,
      /* Writing a copy moves no coin, so the builder is given no commitment tree to read. */
      read: { contract: input.state, zswap: SPENDS_NO_COIN, parameters: input.parameters },
      args
    },
    keys.encryptionPublicKey
  );
  const proven = await deps.prove(built.private.unprovenTx, 'writeSecretCopy');
  return { proven: proven.serialize() };
}
