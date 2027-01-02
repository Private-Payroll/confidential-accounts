/** What payroll keeps in the wallet's store: its kinds of record, and the names of its caches. */
import type { Kind } from 'midnight-identity/store';

/** Stays in this browser. The person is told so before the wallet goes to another device. */
const STAYS = { by: 'never', isMissed: true } as const;
/** Goes in a file alone: a company can have more of these than two devices can show each other in codes. */
const IN_A_FILE = { by: 'file' } as const;

/** A record sealed with the person's own key for the company, since the company's page keeps the same records. */
const ownSealed = <const N extends string, const F extends Kind['atForget'], const L extends Kind['leaves']>(
  name: N,
  atForget: F,
  leaves: L
) => ({
  name: `payroll/${name}` as const,
  version: 1,
  kept: 'sealed-by-its-owner' as const,
  drawn: false,
  atForget,
  leaves
});

/** What is kept of a vault and its money on the way. A claim on money that is moving never leaves, so nothing moves it twice. */
export const VaultMoneyKinds = {
  deposit: ownSealed('deposit', 'until-its-day', STAYS),
  'public-deposit': ownSealed('public-deposit', 'until-its-day', STAYS),
  payment: ownSealed('payment', 'until-its-day', STAYS),
  charge: ownSealed('charge', 'goes', STAYS),
  /** One row for each coin, under its vault. */
  coins: ownSealed('coins', 'stays', IN_A_FILE),
  'one-off': ownSealed('one-off', 'until-its-day', STAYS),
  'vault-made': ownSealed('vault-made', 'goes', STAYS)
} as const satisfies Record<string, Kind>;

export type InFlightKind = keyof typeof VaultMoneyKinds;

/** What the wallet keeps for payroll beside a vault's money. */
export const PayrollKinds = {
  /** A vault's secret, under its vault, until the company's records have it. */
  vaultSecret: {
    name: 'payroll/vault-secret',
    version: 1,
    kept: 'sealed',
    drawn: false,
    atForget: 'stays',
    leaves: STAYS
  },
  /**
   * The sealed copies that each secret was handed out in, under its vault, until they are filed. The person is told of
   * them together with their secret.
   */
  vaultSecretRun: {
    name: 'payroll/vault-secret-run',
    version: 1,
    kept: 'sealed',
    drawn: false,
    atForget: 'stays',
    leaves: { by: 'never', isMissed: false }
  },
  /** A header of a company's records that this device signed or checked, named by a digest: the company is never in the clear. */
  headers: ownSealed('headers', 'goes', IN_A_FILE)
} as const satisfies Record<string, Kind>;

type Declared = typeof VaultMoneyKinds & typeof PayrollKinds;
/** The kinds that leave by one of these ways. */
type Leaving<By> = { [K in keyof Declared]: Declared[K]['leaves'] extends By ? K : never }[keyof Declared];

/**
 * Which line tells a person about a kind that another device will not have, in the order the lines are shown. A kind
 * that stays, or goes in a file alone, does not compile without a line here.
 */
const LINE_OF_WHAT_STAYS = {
  deposit: 'deposits',
  'public-deposit': 'deposits',
  payment: 'payments',
  'one-off': 'payments',
  charge: 'charges',
  'vault-made': 'vaults',
  vaultSecret: 'secrets',
  coins: 'records',
  headers: 'records'
} as const satisfies Record<Leaving<typeof STAYS | typeof IN_A_FILE>, string>;

/** Which line tells a person of a kind that came from a file, in the order of the lines. */
const LINE_OF_WHAT_CAME = {
  headers: 'headers',
  coins: 'coins'
} as const satisfies Record<Leaving<{ readonly by: 'file' | 'both' }>, string>;

/** Each line, and the names of the kinds it tells of. */
function linesFrom<Line extends string>(lineOf: Partial<Record<keyof Declared, Line>>): ReadonlyMap<Line, string[]> {
  const lines = new Map<Line, string[]>();
  const kinds: Readonly<Record<string, Kind>> = { ...VaultMoneyKinds, ...PayrollKinds };
  for (const [key, line] of Object.entries(lineOf)) {
    const name = kinds[key]?.name;
    if (name !== undefined) lines.set(line, [...(lines.get(line) ?? []), name]);
  }
  return lines;
}
export const LINES_OF_WHAT_STAYS = linesFrom(LINE_OF_WHAT_STAYS);
export const LINES_OF_WHAT_CAME = linesFrom(LINE_OF_WHAT_CAME);

/** Every kind payroll declares, for `openWalletStore`. */
export const PAYROLL_KINDS: readonly Kind[] = [...Object.values(VaultMoneyKinds), ...Object.values(PayrollKinds)];

/** The caches of a company's record tree: each is read again from the chain and the service. */
export const PAYROLL_CACHES = {
  heads: 'checked-heads',
  latest: 'checked-latest',
  windows: 'kept-recovery-windows',
  unnamed: 'kept-unnamed-notes'
} as const;
