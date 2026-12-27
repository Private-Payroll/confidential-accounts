/** What a deposit puts into a vault: the picked asset's private or public token, or a refusal before anything is asked. */
import { type Asset, StaticAssetRegistry } from 'vaults-core/core/assets.js';
import { describe, expect, it } from 'vitest';

import { depositMoneyOf } from './deposit-source.js';

const PRIVATE_ONLY = '5e'.repeat(32);
const PUBLIC_ONLY = 'cd'.repeat(32);
/* A token with both forms is one token: the ledger names its notes and its public balance alike. */
const BOTH = '6e'.repeat(32);

const asset = (symbol: string, code: string, shielded: string | null, unshielded: string | null): Asset => ({
  code,
  symbol,
  name: symbol,
  decimals: 0,
  ledger: { shielded, unshielded } as Asset['ledger'],
  enabled: true,
  sortOrder: 1
});
const REGISTRY = new StaticAssetRegistry([
  asset('BTH', BOTH, BOTH, BOTH),
  asset('PRV', PRIVATE_ONLY, PRIVATE_ONLY, null),
  asset('PUB', PUBLIC_ONLY, null, PUBLIC_ONLY)
]);

describe('THE MONEY A DEPOSIT PUTS IN', () => {
  it("is the asset's own token in the form asked for, and the amount as given", () => {
    /* RED WHEN: a deposit asks the wallet for another token, or another amount, than the person picked. */
    for (const [kind, code] of [
      ['private', BOTH],
      ['public', BOTH],
      ['private', PRIVATE_ONLY],
      ['public', PUBLIC_ONLY]
    ] as const)
      expect(depositMoneyOf(kind, { code, value: 40n }, REGISTRY)).toEqual({ token: code, value: 40n });
  });

  it('refuses an asset with no such form, saying nothing was sent and what to do', () => {
    /* RED WHEN: the asset registry's own refusal, worded for a payment, reaches the person. */
    expect(() => depositMoneyOf('private', { code: PUBLIC_ONLY, value: 1n }, REGISTRY)).toThrow(
      /^PUB cannot be put into a vault privately\. Nothing was sent\. Choose a token that can be held privately\.$/u
    );
    expect(() => depositMoneyOf('public', { code: PRIVATE_ONLY, value: 1n }, REGISTRY)).toThrow(
      /^PRV cannot be put into a vault publicly\. Nothing was sent\. Put it in privately instead\.$/u
    );
  });
});
