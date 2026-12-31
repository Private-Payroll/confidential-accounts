/** What payroll keeps in the wallet's store: its kinds of record, and the names of its caches. */
import type { Kind } from 'midnight-identity/store';

/** A record that the person's own key for the company seals, since the company's page keeps the same ones. */
const ownSealed = <const N extends string, const F extends Kind['atForget']>(name: N, atForget: F) => ({
  name: `payroll/${name}` as const,
  version: 1,
  kept: 'sealed-by-its-owner' as const,
  drawn: false,
  atForget
});

/** What is kept of a vault and its money on the way; each kind says what a forget does with it. */
export const VaultMoneyKinds = {
  deposit: ownSealed('deposit', 'until-its-day'),
  'public-deposit': ownSealed('public-deposit', 'until-its-day'),
  payment: ownSealed('payment', 'until-its-day'),
  charge: ownSealed('charge', 'goes'),
  /** One row for each coin, under its vault. */
  coins: ownSealed('coins', 'stays'),
  'one-off': ownSealed('one-off', 'until-its-day'),
  'vault-made': ownSealed('vault-made', 'goes')
} as const satisfies Record<string, Kind>;

export type InFlightKind = keyof typeof VaultMoneyKinds;

/** What the wallet keeps for payroll beside a vault's money. */
export const PayrollKinds = {
  /** A vault's secret, under its vault, until the company's records have it. */
  vaultSecret: { name: 'payroll/vault-secret', version: 1, kept: 'sealed', drawn: false, atForget: 'stays' },
  /** The sealed copies each secret was handed out in, under its vault, until they are filed. */
  vaultSecretRun: { name: 'payroll/vault-secret-run', version: 1, kept: 'sealed', drawn: false, atForget: 'stays' },
  /** A header of a company's records that this device signed or checked, named by a digest: the company is never in the clear. */
  headers: ownSealed('headers', 'goes')
} as const satisfies Record<string, Kind>;

/** Every kind payroll declares, for `openWalletStore`. */
export const PAYROLL_KINDS: readonly Kind[] = [...Object.values(VaultMoneyKinds), ...Object.values(PayrollKinds)];

/** The caches of a company's record tree: each is read again from the chain and the service. */
export const PAYROLL_CACHES = {
  heads: 'checked-heads',
  latest: 'checked-latest',
  windows: 'kept-recovery-windows',
  unnamed: 'kept-unnamed-notes'
} as const;
