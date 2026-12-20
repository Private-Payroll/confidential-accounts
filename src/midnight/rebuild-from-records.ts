/**
 * Names a vault's notes from its deposits opened on the chain, the company's records of what it paid and the chain's
 * commitments. It only proposes: a coin counts as money once `reconcileVaultPool` finds it in the vault's note set.
 */
import { type Hex, HEX64 } from '../core/crypto.js';
import { fromHex, toHex } from '../core/crypto.js';
import {
  nonceCircuitsFrom,
  NonceSecretNeeded,
  secretsOfTheVault,
  spentNullifierOf,
  splitPieceAmountOf,
  type VaultNonceCircuits,
  type VaultNonceSecrets
} from './vault-coin-nonces.js';
import type { VaultCoin } from './vault-coins.js';
import { changeNotesOf, splitPiecesOf } from './vault-made-coins.js';

/** What the company recorded, per token, in the token's base units. */
export interface CompanyRecords {
  /** Every amount paid out of this vault, to anybody. Repeats are one amount. */
  readonly paid: readonly { readonly token: Hex; readonly amount: bigint }[];
}

/** What a walk found, and what it cost. */
export interface RecordsWalk {
  /** Every coin found, spent or not, in the order found. */
  readonly coins: readonly VaultCoin[];
  /** How many of them are deposits, notes that stayed (a payment's change, a split's remainder) and split pieces. */
  readonly found: { readonly deposits: number; readonly changes: number; readonly pieces: number };
  /** Candidate coins put to the history. */
  readonly checks: number;
}

/** The ledger's commitment of a vault-owned coin, by the compiled vault's own `coinCommitmentOf` instead of a ledger output. */
export const compiledOutputCommitment = async (): Promise<(coin: VaultCoin, vault: Hex) => string> => {
  const { pureCircuits } = await import('../../contracts/managed-vault/contract/index.js');
  return (coin, vault) =>
    toHex(
      pureCircuits.coinCommitmentOf(
        { nonce: fromHex(coin.nonce), color: fromHex(coin.token), value: coin.value },
        fromHex(vault),
        false
      )
    );
};

const distinct = <T>(xs: readonly T[], keyOf: (x: T) => string): T[] => {
  const seen = new Map<string, T>();
  for (const x of xs) if (!seen.has(keyOf(x))) seen.set(keyOf(x), x);
  return [...seen.values()];
};

const recordsChecked = (input: { readonly records: CompanyRecords }) => {
  // One spelling per token, as the pool writes it: a second spelling would make the pool compare one coin wrongly.
  const oneSpelling = (token: string) => {
    if (!HEX64.test(token)) {
      throw new Error('a recorded token is not written as 64 lower-case hex characters; correct the record');
    }
  };
  for (const p of input.records.paid) {
    oneSpelling(p.token);
    if (p.amount <= 0n) throw new Error('a recorded payment of nothing names no coin; correct the record');
  }
  const paidByToken = new Map<string, bigint[]>();
  for (const p of distinct(input.records.paid, (x) => `${x.token}:${x.amount}`)) {
    paidByToken.set(p.token, [...(paidByToken.get(p.token) ?? []), p.amount]);
  }
  return paidByToken;
};

export const walkCompanyRecords = async (input: {
  /** The vault's own address. */
  readonly vault: Hex;
  /** The vault's live deposit notes, opened from its own deposit records (`depositsOpened`). */
  readonly deposits: readonly VaultCoin[];
  readonly records: CompanyRecords;
  /** The ledger's commitment of every coin the chain has ever created for the vault. */
  readonly everCreated: ReadonlySet<string>;
  /** The ledger's commitment of one coin owned by the vault. */
  readonly commitmentOf: (coin: VaultCoin, vault: Hex) => Promise<string> | string;
  /** Every nonce secret the company's record holds, oldest first; required when the records name any payment. */
  readonly nonceSecrets?: VaultNonceSecrets;
  /** The vault's split journal as the chain holds it: masked amount by spent note's nullifier, hex. Required with the secrets. */
  readonly splitJournal?: ReadonlyMap<string, string>;
  /** The vault contract's pure circuits; the compiled contract's own when not given. */
  readonly circuits?: Partial<VaultNonceCircuits>;
}): Promise<RecordsWalk> => {
  const paidByToken = recordsChecked(input);

  // A journal not read is not a vault that never split, so both the secrets and the journal are checked before the walk.
  let naming: { circuits: VaultNonceCircuits; secrets: readonly Hex[]; journal: Map<string, string> } | undefined;
  if (input.nonceSecrets !== undefined) {
    const circuits = nonceCircuitsFrom(
      input.circuits ?? (await import('../../contracts/managed-vault/contract/index.js')).pureCircuits
    );
    if (input.splitJournal === undefined) {
      throw new NonceSecretNeeded(
        "the vault's split journal was not given. A split's pieces are named from it, and a journal " +
          'not read is not a vault that never split: read it from the chain, where an empty one is a vault with no split.'
      );
    }
    naming = {
      circuits,
      secrets: secretsOfTheVault(circuits, input.vault, input.nonceSecrets),
      journal: new Map(
        [...input.splitJournal].map(([k, v]) => [
          k.toLowerCase().replace(/^0x/u, ''),
          v.toLowerCase().replace(/^0x/u, '')
        ])
      )
    };
  } else if (paidByToken.size > 0) {
    throw new NonceSecretNeeded(
      "the company's records name payments, and the change each one left is named only with the vault's nonce secret."
    );
  }

  let checks = 0;
  const made = async (coin: VaultCoin): Promise<boolean> => {
    checks += 1;
    const c = (await input.commitmentOf(coin, input.vault)).toLowerCase().replace(/^0x/u, '');
    return input.everCreated.has(c);
  };

  const coins: VaultCoin[] = [];
  const byNonce = new Set<string>();
  const found = { deposits: 0, changes: 0, pieces: 0 };
  const keep = (coin: VaultCoin, kind: keyof typeof found): boolean => {
    if (byNonce.has(coin.nonce)) return false;
    byNonce.add(coin.nonce);
    coins.push(coin);
    found[kind] += 1;
    return true;
  };

  for (const deposit of input.deposits) keep(deposit, 'deposits');

  // A note is spent once, so the first coin found made from it ends the search for it; a journalled split names
  // its piece exactly, any other note is tried against each amount paid in its token.
  for (let i = 0; naming !== undefined && i < coins.length; i += 1) {
    const note = coins[i]!;
    const nullifier = spentNullifierOf(naming.circuits, input.vault, note);
    const masked = naming.journal.get(nullifier);
    for (const secret of naming.secrets) {
      const under = { circuits: naming.circuits, vault: input.vault, secret };
      if (masked !== undefined) {
        const amount = splitPieceAmountOf(naming.circuits, secret, nullifier, masked, note.value);
        if (amount === undefined) continue;
        const [piece, rest] = splitPiecesOf(note, amount, under);
        const keptRest = !byNonce.has(rest.nonce) && (await made(rest)) && keep(rest, 'changes');
        const keptPiece = !byNonce.has(piece.nonce) && (await made(piece)) && keep(piece, 'pieces');
        if (keptRest || keptPiece) break;
        continue;
      }
      let kept = false;
      for (const change of changeNotesOf(note, paidByToken.get(note.token) ?? [], under)) {
        if (byNonce.has(change.nonce)) break;
        if (await made(change)) {
          kept = keep(change, 'changes');
          break;
        }
      }
      if (kept) break;
    }
  }

  return { coins, found, checks };
};
