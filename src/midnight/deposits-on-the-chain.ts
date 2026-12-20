/** A vault's private deposits on its own ledger: the coin a payer makes for it, and each record its signers open. */
import {
  convertBigintToBytes,
  ecMul,
  type JubjubPoint,
  jubjubSampleScalar,
  upgradeFromTransient
} from '@midnight-ntwrk/compact-runtime';

import type {
  DepositOpened,
  DepositRecord,
  Ledger as VaultLedger
} from '../../contracts/managed-vault/contract/index.js';
import { fromHex, type Hex, toHex } from '../core/crypto.js';
import type { VaultCoin } from './vault-coins.js';

/** What a deposit moves: a token and an amount in the token's base units. */
export interface DepositMoney {
  readonly token: Hex;
  readonly value: bigint;
}

/** The vault's fields a deposit is made against and opened from, as the compiled contract's `ledger()` gives them. */
export type DepositsLedger = Pick<VaultLedger, 'nonceCommitment' | 'depositKeys' | 'deposits'>;

type CircuitCoin = { nonce: Uint8Array; color: Uint8Array; value: bigint };

/** The vault's own pure circuits a deposit's nonce, record and note are worked out with. */
export interface DepositCircuits {
  depositNonceOf(shared: JubjubPoint): Uint8Array;
  depositScalarOf(secret: Uint8Array): bigint;
  depositOpenedOf(record: DepositRecord, scalar: bigint, held: Uint8Array): DepositOpened;
  heldCommitmentOf(coin: CircuitCoin, blinding: Uint8Array): Uint8Array;
  noteBlindingOf(vault: Uint8Array, coin: CircuitCoin): Uint8Array;
}

/** How many bytes of a payer's reference a deposit's record keeps. */
const DEPOSIT_REFERENCE_BYTES = 31;

const HALF = 16;
const UINT128_END = 2n ** 128n;
const REFERENCE_END = 2n ** BigInt(8 * DEPOSIT_REFERENCE_BYTES);

/** Refused when the vault's current secret has no deposit key on the chain, before anything is built. */
export class NoDepositKey extends Error {
  constructor() {
    super(
      "this vault's secret has no deposit key on the chain, so it takes no private deposit until its signers set a " +
        'new secret. Nothing was built or sent.'
    );
    this.name = 'NoDepositKey';
  }
}

/**
 * A payer's reference as the vault's `deposit` takes it: its bytes first and the last byte zero, the one the record drops.
 * @throws when the reference is longer than the record keeps.
 */
export function depositReferenceOf(reference: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (reference.length > DEPOSIT_REFERENCE_BYTES) {
    throw new Error(`a deposit's reference is at most ${DEPOSIT_REFERENCE_BYTES} bytes, so nothing was built or sent.`);
  }
  const placed = new Uint8Array(DEPOSIT_REFERENCE_BYTES + 1);
  placed.set(reference);
  return placed;
}

/**
 * A new deposit's coin and the sender scalar its call takes, made against the vault's current deposit key.
 * @throws {NoDepositKey} when the vault's current secret has none.
 */
export function depositCoinFor(
  ledger: Pick<DepositsLedger, 'nonceCommitment' | 'depositKeys'>,
  circuits: Pick<DepositCircuits, 'depositNonceOf'>,
  money: DepositMoney,
  sender: bigint = jubjubSampleScalar()
): { readonly coin: VaultCoin; readonly sender: bigint } {
  if (!ledger.depositKeys.member(ledger.nonceCommitment)) throw new NoDepositKey();
  const shared = ecMul(ledger.depositKeys.lookup(ledger.nonceCommitment), sender);
  return { coin: { nonce: toHex(circuits.depositNonceOf(shared)), token: money.token, value: money.value }, sender };
}

/** A deposit its signers opened: the note it made, under its held commitment, and the reference its payer gave. */
export interface OpenedDeposit {
  readonly held: Hex;
  readonly coin: VaultCoin;
  readonly reference: Uint8Array;
}

const halfOf = (field: bigint): Uint8Array | null =>
  field < UINT128_END ? convertBigintToBytes(HALF, field, 'a deposit record') : null;

const openedWith = (
  circuits: DepositCircuits,
  vault: Uint8Array,
  entry: readonly [held: Uint8Array, record: DepositRecord],
  scalar: bigint
): OpenedDeposit | null => {
  const [held, record] = entry;
  const opened = circuits.depositOpenedOf(record, scalar, held);
  const high = halfOf(opened.tokenHigh);
  const low = halfOf(opened.tokenLow);
  if (high === null || low === null || opened.value >= UINT128_END || opened.reference >= REFERENCE_END) return null;
  const coin = {
    nonce: circuits.depositNonceOf(ecMul(record.sender, scalar)),
    color: Uint8Array.from([...high, ...low]),
    value: opened.value
  };
  if (toHex(circuits.heldCommitmentOf(coin, circuits.noteBlindingOf(vault, coin))) !== toHex(held)) return null;
  return {
    held: toHex(held),
    coin: { nonce: toHex(coin.nonce), token: toHex(coin.color), value: coin.value },
    reference: upgradeFromTransient(opened.reference).slice(0, DEPOSIT_REFERENCE_BYTES)
  };
};

/**
 * Every deposit record the vault holds, each opened with the first of `secrets` that reproduces its note; a record none
 * of them opens is listed as unopened, by its held commitment.
 */
export function depositsOpened(
  ledger: Pick<DepositsLedger, 'deposits'>,
  circuits: DepositCircuits,
  input: { readonly vault: Hex; readonly secrets: readonly Hex[] }
): { readonly opened: readonly OpenedDeposit[]; readonly unopened: readonly Hex[] } {
  const vault = fromHex(input.vault);
  const scalars = input.secrets.map((secret) => circuits.depositScalarOf(fromHex(secret)));
  const opened: OpenedDeposit[] = [];
  const unopened: Hex[] = [];
  for (const entry of ledger.deposits) {
    let found: OpenedDeposit | null = null;
    for (const scalar of scalars) {
      found = openedWith(circuits, vault, entry, scalar);
      if (found !== null) break;
    }
    if (found === null) unopened.push(toHex(entry[0]));
    else opened.push(found);
  }
  return { opened, unopened };
}
