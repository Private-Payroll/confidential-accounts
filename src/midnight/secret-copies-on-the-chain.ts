/** Reads a vault's sealed copies of its secret, and the links back to its earlier secrets, off the vault's own ledger. */
import type { Ledger as VaultLedger } from '../../contracts/managed-vault/contract/index.js';
import { type Hex, toHex } from '../core/crypto.js';
import { bytes32 } from './on-chain-seal.js';

/** The vault's fields a copy and its earlier secrets are read from, as the compiled contract's `ledger()` gives them. */
export type CopiesLedger = Pick<
  VaultLedger,
  'nonceCommitment' | 'copiesWritten' | 'copiesCount' | 'copies' | 'earlierSecrets'
>;

/** The vault's own pure circuits a copy's place and an earlier secret are worked out with. */
export interface CopyCircuits {
  copyKeyOf(commitment: Uint8Array, reader: Uint8Array, place: bigint): Uint8Array;
  earlierSecretOf(kept: Uint8Array, secret: Uint8Array): Uint8Array;
  secretCommitmentOf(vault: Uint8Array, secret: Uint8Array): Uint8Array;
}

/** One seat's copy as a device carries it: the commitment it was read under and its cells, hex, or null. */
export interface OwnChainCopy {
  readonly commitment: string | null;
  readonly parts: readonly string[] | null;
}

const isEmpty = (b: Uint8Array): boolean => b.every((x) => x === 0);

/** The cells of the copy sealed to `reader` (a seat's leaf) under `commitment`, or null when the vault holds none. */
export function copyOnTheChain(
  ledger: Pick<CopiesLedger, 'copiesCount' | 'copies'>,
  circuits: Pick<CopyCircuits, 'copyKeyOf'>,
  input: { readonly commitment: Hex; readonly reader: Hex }
): Uint8Array[] | null {
  const commitment = bytes32("secret's commitment", input.commitment);
  const reader = bytes32('seat', input.reader);
  const count = ledger.copiesCount.member(commitment) ? ledger.copiesCount.lookup(commitment) : 0n;
  for (let place = 0n; place < count; place += 1n) {
    const key = circuits.copyKeyOf(commitment, reader, place);
    if (ledger.copies.member(key)) return [...ledger.copies.lookup(key)];
  }
  return null;
}

/**
 * The copy sealed to `reader` under the secret the vault holds now (`of: 'commitment'`), the one its copies were last
 * all written for (`of: 'copies-written'`), or the `commitment` named.
 */
export function readersCopyOnTheChain(
  ledger: CopiesLedger,
  circuits: Pick<CopyCircuits, 'copyKeyOf'>,
  input: { readonly reader: Hex; readonly of: 'commitment' | 'copies-written'; readonly commitment?: Hex }
): { readonly commitment: Hex | null; readonly parts: Uint8Array[] | null } {
  const under =
    input.commitment !== undefined
      ? bytes32("secret's commitment", input.commitment)
      : input.of === 'commitment'
        ? ledger.nonceCommitment
        : ledger.copiesWritten;
  if (isEmpty(under)) return { commitment: null, parts: null };
  const commitment = toHex(under);
  return { commitment, parts: copyOnTheChain(ledger, circuits, { commitment, reader: input.reader }) };
}

/** Every secret given, and every earlier one the vault links back to from the one it holds now; `repeated` when a link loops. */
export interface SecretsWalkedBack {
  readonly secrets: readonly Hex[];
  readonly repeated: boolean;
}

/**
 * Walks back from the given secret that the vault holds now, through each earlier secret the vault keeps masked by the
 * next one, so a device holding only its newest secret names the coins every earlier one made.
 */
export function secretsWalkedBack(
  ledger: Pick<CopiesLedger, 'earlierSecrets'>,
  circuits: Pick<CopyCircuits, 'earlierSecretOf' | 'secretCommitmentOf'>,
  input: { readonly vault: Hex; readonly commitment: Hex; readonly secrets: readonly Hex[] }
): SecretsWalkedBack {
  const vault = bytes32('vault', input.vault);
  const commitmentOf = (secret: Uint8Array) => toHex(circuits.secretCommitmentOf(vault, secret));
  const now = input.commitment.toLowerCase();
  const start = input.secrets.find((s) => commitmentOf(bytes32('secret', s)) === now);
  const out: Hex[] = [...input.secrets];
  if (start === undefined) return { secrets: out, repeated: false };
  const seen = new Set<string>([now]);
  let secret = bytes32('secret', start);
  let link = bytes32("secret's commitment", now);
  while (ledger.earlierSecrets.member(link)) {
    secret = circuits.earlierSecretOf(ledger.earlierSecrets.lookup(link), secret);
    const commitment = commitmentOf(secret);
    if (seen.has(commitment)) return { secrets: out, repeated: true };
    seen.add(commitment);
    const hex = toHex(secret);
    if (!out.includes(hex)) out.push(hex);
    link = bytes32("secret's commitment", commitment);
  }
  return { secrets: out, repeated: false };
}

const ownCopyFirst = (
  circuits: Pick<CopyCircuits, 'secretCommitmentOf'>,
  input: { readonly vault: Hex; readonly commitment: Hex; readonly secrets: readonly Hex[] },
  own: Hex,
  said: string[]
): readonly Hex[] => {
  if (
    toHex(circuits.secretCommitmentOf(bytes32('vault', input.vault), bytes32('secret', own))) ===
    input.commitment.toLowerCase()
  ) {
    return [own, ...input.secrets.filter((s) => s !== own)];
  }
  said.push(
    "this signer's own sealed copy of the vault's secret on the chain opens to a secret that is not the one the vault " +
      "holds now, so nothing is named with it, and this signer could not recover the vault's coins from that copy alone. " +
      "The vault's next change of secret, approved by its signers, seals this signer a new copy"
  );
  return input.secrets;
};

/**
 * What a rebuild names the vault's coins with: the secrets given (this seat's opened copy first, `copySecret`, when it is
 * the one the vault holds now), every earlier one walked back to, and the copy sealed to `copyFor` (a seat's leaf) to open.
 */
export function secretsForARebuild(
  ledger: () => CopiesLedger,
  circuits: CopyCircuits,
  input: {
    readonly vault: Hex;
    readonly commitment: Hex;
    readonly secrets: readonly Hex[];
    readonly copyFor?: Hex;
    readonly copySecret?: Hex;
  }
): { readonly copy: Uint8Array[] | null; readonly secrets: readonly Hex[]; readonly said: readonly string[] } {
  const said: string[] = [];
  const given =
    input.copySecret === undefined
      ? input.secrets
      : ownCopyFirst(circuits, input, input.copySecret.toLowerCase() as Hex, said);
  let copy: Uint8Array[] | null = null;
  if (input.copyFor !== undefined) {
    try {
      copy = readersCopyOnTheChain(ledger(), circuits, {
        reader: input.copyFor,
        of: 'commitment',
        commitment: input.commitment
      }).parts;
    } catch (e) {
      said.push(
        `this signer's sealed copy of the vault's secret could not be read off the chain: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }
  try {
    const walked = secretsWalkedBack(ledger(), circuits, { ...input, secrets: given });
    if (walked.repeated)
      said.push(
        "the vault's links back to its earlier secrets come back to a secret already met, so they are read no further"
      );
    return { copy, secrets: walked.secrets, said };
  } catch (e) {
    said.push(
      `the vault's earlier secrets could not be read off the chain, so only the secrets given name its coins: ${e instanceof Error ? e.message : String(e)}`
    );
    return { copy, secrets: given, said };
  }
}
