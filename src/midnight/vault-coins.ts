/** The coins one call's Zswap outputs carry: what it kept in the vault and what it paid a person, read, never derived,
 * since the change's nonce comes from the kernel's `nonce_evolve` and not the standard library's `evolveNonce`. */
import { type Hex, toHex } from '../core/crypto.js';

/** A shielded coin as the vault must hold it to spend it again. */
export interface VaultCoin {
  nonce: Hex;
  token: Hex;
  value: bigint;
}

/** A call whose Zswap state has no readable outputs: never answered as "none", which would drop a note from the pool. */
export class UnreadableZswapState extends Error {
  constructor(
    readonly what: string,
    saw: string
  ) {
    super(
      `this call's Zswap local state has no readable "outputs", so nothing here can say what ` +
        `${what}. **This is not the same as there being none** — an outputs list that holds ` +
        'nothing addressed to us is a fact about the transaction, and a state we could not read ' +
        'is our ignorance. Answering "none" for it drops a note from the pool, and the pool is ' +
        'the record of the money: the commitment stays on chain and nobody can ever say which ' +
        `note it describes. Read the call's result again. (saw: ${saw})`
    );
    this.name = 'UnreadableZswapState';
  }
}

/** The field `key` of `v` when `v` is an object, read as property access reads it; undefined for anything else. */
const fieldOf = (v: unknown, key: string): unknown =>
  typeof v === 'object' && v !== null ? Reflect.get(v, key) : undefined;

/** The outputs of one call, refusing rather than coercing; `what` completes "nothing here can say what …". */
const outputsOf = (zswap: unknown, what: string): unknown[] => {
  const outputs = fieldOf(zswap, 'outputs');
  if (!Array.isArray(outputs)) {
    throw new UnreadableZswapState(
      what,
      zswap === undefined || zswap === null
        ? String(zswap)
        : `${typeof zswap}, outputs=${outputs === undefined ? 'absent' : typeof outputs}`
    );
  }
  return outputs;
};

/**
 * One half of an output in either spelling: the SDK's decoded hex string, or the circuit context's encoded bytes, bare
 * or wrapped as `{ bytes }`. Anything else is refused, since a dropped output reads as one addressed elsewhere.
 */
const hexOf = (half: unknown, what: string, saw: string): Hex | undefined => {
  if (typeof half === 'string') return half;
  if (half instanceof Uint8Array) return toHex(half);
  const bytes = fieldOf(half, 'bytes');
  if (bytes instanceof Uint8Array) return toHex(bytes);
  if (half === undefined || half === null) return undefined;
  throw new UnreadableZswapState(what, `${saw} is a ${typeof half} in neither spelling`);
};

/** One output's recipient in either spelling: `is_left` is a boolean in both, so a non-boolean is not an output. */
const recipientOf = (o: unknown, what: string): { toContract?: Hex; toPerson?: Hex } => {
  const r = fieldOf(o, 'recipient');
  const isLeft = fieldOf(r, 'is_left');
  if (typeof isLeft !== 'boolean') {
    throw new UnreadableZswapState(
      what,
      `an output whose recipient has no is_left (${r === undefined || r === null ? String(r) : typeof r})`
    );
  }
  return isLeft
    ? { toPerson: hexOf(fieldOf(r, 'left'), what, 'recipient.left') }
    : { toContract: hexOf(fieldOf(r, 'right'), what, 'recipient.right') };
};

/**
 * The coin on one output in either spelling, or a refusal: encoded it carries `color`, decoded `type`, so both at once
 * is a hand-built object and refused; a value that is not a bigint is refused, never coerced.
 */
const coinOn = (o: unknown, what: string): VaultCoin => {
  const c = fieldOf(o, 'coinInfo');
  const [color, type, value] = [fieldOf(c, 'color'), fieldOf(c, 'type'), fieldOf(c, 'value')];
  const nonce = hexOf(fieldOf(c, 'nonce'), what, 'coinInfo.nonce');
  if (color !== undefined && type !== undefined) {
    throw new UnreadableZswapState(what, 'an output whose coin carries BOTH color and type, which is neither spelling');
  }
  const token = hexOf(color ?? type, what, 'coinInfo.color/type');
  if (nonce === undefined || token === undefined || typeof value !== 'bigint') {
    throw new UnreadableZswapState(
      what,
      `an output whose coin is not readable (nonce ${nonce === undefined ? 'absent' : 'ok'}, ` +
        `token ${token === undefined ? 'absent' : 'ok'}, value ${typeof value})`
    );
  }
  return { nonce, token, value };
};

/* Only an output to this vault's own contract is kept: a payee's output, a person's or another contract's, is in the same list. */
const keptIn = (zswap: unknown, vaultAddress: Hex, what: string): VaultCoin[] =>
  outputsOf(zswap, what)
    .filter((o) => recipientOf(o, what).toContract === vaultAddress)
    .map((o) => coinOn(o, what));

/** Every coin one call kept in the vault, in the order its outputs carry them: a split keeps two, other steps at most one. */
export const coinsKeptBy = (zswap: unknown, vaultAddress: Hex): VaultCoin[] =>
  keptIn(zswap, vaultAddress, 'coins this call kept in the vault');

/**
 * The one coin a payment, a batch or a merge kept, or undefined when it spent its notes exactly.
 * @throws UnreadableZswapState for a state it cannot read, and an Error for more than one coin (a split: `coinsKeptBy`)
 */
export const changeCoinOf = (zswap: unknown, vaultAddress: Hex): VaultCoin | undefined => {
  const kept = keptIn(zswap, vaultAddress, 'coin this payout left the vault');
  if (kept.length > 1) {
    throw new Error(
      `expected at most one coin returning to the vault, found ${kept.length}. A payment, a batch or a merge ` +
        'keeps one coin at most; a split keeps two and is read with coinsKeptBy.'
    );
  }
  return kept[0];
};

/**
 * Every coin one call paid to a person's key, in output order: what the payer seals to the payee, since a shielded
 * payment tells them nothing; `paidCoinOf` in `vault-made-coins.ts` derives it when this was never captured.
 * @param recipient the payee's shielded public key, hex
 */
export const paidCoinsTo = (zswap: unknown, recipient: Hex): VaultCoin[] => {
  const what = 'coin this payment sent';
  return outputsOf(zswap, what)
    .filter((o) => recipientOf(o, what).toPerson === recipient)
    .map((o) => coinOn(o, what));
};
