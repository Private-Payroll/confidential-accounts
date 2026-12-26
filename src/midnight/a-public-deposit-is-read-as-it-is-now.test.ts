/**
 * A vault's public balance is read off its state; zero is an answer, an unreadable balance is not.
 */
import * as runtime from '@midnight-ntwrk/compact-runtime';
import { deserializeLedger9CompactContractState } from '@midnightntwrk/midnight-js-utils';
import type { Hex } from 'vaults-core/core/crypto.js';
import { PublicBalanceUnreadable, publicHoldingsOf } from 'vaults-core/midnight/public-balance.js';
import { describe, expect, it } from 'vitest';

const NIGHT = 'ab'.repeat(32) as Hex;
const OTHER = 'cd'.repeat(32) as Hex;

/** A contract state holding exactly these public amounts, as the chain serves it and the indexer client reads it. */
function servedState(held: [Hex, bigint][], extra: [runtime.TokenType, bigint][] = []) {
  const state = new runtime.ContractState();
  state.balance = new Map<runtime.TokenType, bigint>([
    ...held.map(([raw, v]) => [{ tag: 'unshielded', raw }, v] as [runtime.TokenType, bigint]),
    ...extra
  ]);
  return deserializeLedger9CompactContractState(state.serialize(), { caller: 'a public deposit is read as it is now' });
}

describe('zero is an answer and a balance that cannot be read is not', () => {
  it('a state whose balance names no public token answers ZERO for any token', () => {
    const holdings = publicHoldingsOf(servedState([]));
    /* RED WHEN an empty balance is refused as unreadable. */
    expect(holdings).toEqual([]);
  });

  it('passes over the fee token by name, and lists every public token once, summed', () => {
    const holdings = publicHoldingsOf(
      servedState(
        [
          [OTHER, 5n],
          [NIGHT, 9n]
        ],
        [[{ tag: 'dust' }, 1_000n]]
      )
    );
    /* RED WHEN the fee token is counted as a public token, or refused as unreadable. */
    expect(holdings).toEqual([
      { token: NIGHT, amount: 9n },
      { token: OTHER, amount: 5n }
    ]);
  });

  it.each([
    ['no state at all', null],
    ['a state with no balance', {}],
    ['a balance that is a list, not a map', { balance: [{ tokenType: NIGHT, balance: 5n }] }],
    ['an amount that is not a whole number', { balance: new Map([[{ tag: 'unshielded', raw: NIGHT }, '7']]) }],
    ['a negative amount', { balance: new Map([[{ tag: 'unshielded', raw: NIGHT }, -1n]]) }],
    ['a token with no colour', { balance: new Map([[{ tag: 'unshielded' }, 7n]]) }],
    ['a token of a kind this reader does not know', { balance: new Map([[{ tag: 'mystery', raw: NIGHT }, 7n]]) }]
  ])('REFUSES rather than answering zero: %s', (_why, state) => {
    /* RED WHEN the entry is skipped or the missing map read as empty: the reader answers [] or a partial list. */
    expect(() => publicHoldingsOf(state)).toThrow(PublicBalanceUnreadable);
  });
});
