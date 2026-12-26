/**
 * What a contract holds in public money, read off the state its latest action left. Never the indexer's own balance
 * query, which answers for the contract's deploy. Imports nothing that runs, so a page can hold it.
 */
import type { Hex } from '../core/crypto.js';

/** One public token a contract holds, and how much of it in its smallest unit. */
export interface PublicHolding {
  /** The token's colour, 64 lower-case hex characters with no prefix. */
  readonly token: Hex;
  readonly amount: bigint;
}

/** The state was read and its public balance could not be. Never a zero. */
export class PublicBalanceUnreadable extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'PublicBalanceUnreadable';
  }
}

const isColour = (t: string): t is Hex => /^[0-9a-f]{64}$/u.test(t);

/** A colour as the chain spells it, so a comparison cannot fail on case or a prefix. */
export const bareColour = (t: string): string =>
  (t.startsWith('0x') || t.startsWith('0X') ? t.slice(2) : t).toLowerCase();

const colourIn = (raw: unknown): Hex | null => {
  const colour = typeof raw === 'string' ? bareColour(raw) : '';
  return isColour(colour) ? colour : null;
};

/**
 * Every public token the state says the contract holds, one row each, sorted by colour. The fee token and private colours
 * are passed over by name.
 * @throws `PublicBalanceUnreadable` on a balance or an entry it cannot read, since skipping one would understate it.
 */
export function publicHoldingsOf(state: unknown): PublicHolding[] {
  const { balance }: { readonly balance?: unknown } = typeof state === 'object' && state !== null ? state : {};
  if (!(balance instanceof Map)) {
    throw new PublicBalanceUnreadable(
      "the contract's state was read and carries no balance this client can read, so what it holds in public " +
        'money is not known. That does not mean it is empty'
    );
  }
  const held = new Map<Hex, bigint>();
  const entries: ReadonlyMap<unknown, unknown> = balance;
  for (const [key, amount] of entries) {
    const { tag, raw }: { readonly tag?: unknown; readonly raw?: unknown } =
      typeof key === 'object' && key !== null ? key : {};
    if (tag === 'dust' || tag === 'shielded') continue;
    const colour = tag === 'unshielded' ? colourIn(raw) : null;
    if (colour === null || typeof amount !== 'bigint' || amount < 0n) {
      throw new PublicBalanceUnreadable(
        "one entry of the contract's balance is not a public token and an amount this client can read. " +
          'Skipping it would understate what the contract holds, so nothing is answered'
      );
    }
    held.set(colour, (held.get(colour) ?? 0n) + amount);
  }
  return [...held].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([token, amount]) => ({ token, amount }));
}
