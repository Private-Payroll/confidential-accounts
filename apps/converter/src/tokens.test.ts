import { converterOn, wrappedColour } from 'native-token-converter';
import { NIGHT } from 'vaults-core/core/assets.js';
import type { ConverterToken } from 'vaults-core/core/converter-tokens.js';
import { describe, expect, it } from 'vitest';

import { pasted, rowsOf } from './tokens.js';
import type { HeldToken, Holdings } from './wallets/wallet.js';

const USD = 'ab'.repeat(32);
const ZED = 'cd'.repeat(32);
const NOBODYS = '12'.repeat(32);
const LIST: readonly ConverterToken[] = [
  { token: ZED, name: 'Zed', symbol: 'ZED', decimals: 2 },
  {
    token: USD,
    name: 'Test Dollar',
    symbol: 'tUSD',
    decimals: 6,
    verified: { issuer: 'x', how: 'y', on: '2026-12-31' }
  }
];

const bytesOf = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../gu) ?? [], (two) => Number.parseInt(two, 16));
const hexOf = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
/** The private id of a public token, by the converter's own rule. */
const privateOf = (token: string): string => hexOf(wrappedColour(bytesOf(token), converterOn('preprod').address));

const read = (...tokens: readonly HeldToken[]) => ({ of: 'read' as const, tokens });
const holding = (more: Partial<Holdings>): Holdings => ({ public: read(), private: read(), dust: 'not-told', ...more });

describe('the tokens a wallet can put in', () => {
  it('are the public ones, by the names on the list, and one off the list with no name', () => {
    const holdings = holding({
      public: read(
        { id: NOBODYS, amount: 9n },
        { id: USD, amount: 7n },
        { id: ZED, amount: 1n },
        { id: NIGHT, amount: 5n }
      )
    });
    const { rows, nightHeld, read: wasRead } = rowsOf(holdings, 'in', [], LIST);
    expect(rows.map(({ token, held, listed }) => [token, held, listed?.symbol, listed?.verified])).toEqual([
      [ZED, 1n, 'ZED', false],
      [USD, 7n, 'tUSD', true],
      [NOBODYS, 9n, undefined, undefined]
    ]);
    /* RED WHEN: NIGHT is offered, whose private form cannot pay the fee to turn it back. */
    expect([nightHeld, wasRead]).toEqual([true, true]);
  });

  it('are on the way back the private ones whose public token is known, from the list or from before', () => {
    const holdings = holding({
      private: read(
        { id: privateOf(NOBODYS), amount: 3n },
        { id: privateOf(USD), amount: 4n },
        { id: NOBODYS, amount: 8n },
        { id: privateOf(ZED), amount: 0n }
      )
    });
    /* RED WHEN: a private id is handed on as the public token's, and another token is asked for. */
    expect(rowsOf(holdings, 'back', [], LIST).rows).toEqual([
      { token: USD, heldAs: privateOf(USD), held: 4n, listed: expect.objectContaining({ symbol: 'tUSD' }) }
    ]);
    expect(rowsOf(holdings, 'back', [NOBODYS], LIST).rows.map(({ token, listed }) => [token, listed?.symbol])).toEqual([
      [USD, 'tUSD'],
      [NOBODYS, undefined]
    ]);
  });

  it('say of a side that could not be read that it was not', () => {
    /* RED WHEN: a side that was not read is shown as holding nothing. */
    expect(rowsOf(holding({ private: { of: 'not-read' } }), 'back', [], LIST).read).toBe(false);
  });
});

describe('an id a person pastes', () => {
  const holdings = holding({
    public: read({ id: NOBODYS, amount: 9n }, { id: NIGHT, amount: 5n }),
    private: read({ id: privateOf(NOBODYS), amount: 3n }, { id: privateOf(NIGHT), amount: 2n })
  });

  it('is the public token, both ways, and is checked against what is held', () => {
    expect(pasted(` ${NOBODYS.toUpperCase()} `, holdings, 'in', LIST)).toEqual({
      of: 'row',
      row: { token: NOBODYS, heldAs: NOBODYS, held: 9n, listed: null }
    });
    expect(pasted(NOBODYS, holdings, 'back', LIST)).toEqual({
      of: 'row',
      row: { token: NOBODYS, heldAs: privateOf(NOBODYS), held: 3n, listed: null }
    });
    /* RED WHEN: a private token's own id, or a public token nothing held stands for, is taken on the way back. */
    expect(pasted(privateOf(NOBODYS), holdings, 'back', LIST)).toEqual({ of: 'not-held' });
    expect(pasted(USD, holdings, 'back', LIST)).toEqual({ of: 'not-held' });
    expect(pasted('tUSD', holdings, 'in', LIST)).toEqual({ of: 'not-an-id' });
  });

  it('is refused as NIGHT on the way in, and lets private NIGHT come back', () => {
    expect(pasted(NIGHT, holdings, 'in', LIST)).toEqual({ of: 'night' });
    /* RED WHEN: a person who holds private NIGHT is given no way to turn it back. */
    expect(pasted(NIGHT, holdings, 'back', LIST)).toMatchObject({ of: 'row', row: { token: NIGHT, held: 2n } });
  });

  it('is not told as not held where that side was not read', () => {
    expect(pasted(USD, holding({ public: { of: 'not-read' } }), 'in', LIST)).toEqual({ of: 'not-read' });
  });
});
