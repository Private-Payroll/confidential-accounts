/** What a vault receives from an asset the person picked: the token's private or public form, and the amount. */
import { type AssetId, type AssetRegistry, assets, ledgerFormOf, ledgerTokenOf } from 'vaults-core/core/assets.js';
import type { Hex } from 'vaults-core/core/crypto.js';

/** What the person chose to bring: an asset, and an amount in its smallest unit. */
export interface Brought {
  readonly code: AssetId;
  readonly value: bigint;
}

const FORM = {
  private: {
    of: 'shielded',
    refused: 'cannot be put into a vault privately. Nothing was sent. Choose a token that can be held privately.'
  },
  public: {
    of: 'unshielded',
    refused: 'cannot be put into a vault publicly. Nothing was sent. Put it in privately instead.'
  }
} as const;

/** The token and amount a deposit of `kind` puts in. @throws before anything is asked, for an asset with no such form */
export function depositMoneyOf(
  kind: keyof typeof FORM,
  { code, value }: Brought,
  registry: AssetRegistry = assets
): { readonly token: Hex; readonly value: bigint } {
  const asset = registry.require(code);
  const form = FORM[kind];
  if (ledgerFormOf(asset, form.of).of !== 'token') throw new Error(`${asset.symbol} ${form.refused}`);
  return { token: ledgerTokenOf(code, form.of, registry) as Hex, value };
}
